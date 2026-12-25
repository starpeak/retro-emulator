// Demo for the C128: two pictures at the same time, 128 KB, 2 MHz.
// Build: java -jar KickAss.jar demo.asm -debugdump     (creates demo.prg and demo.dbg)
//
//   VIC-II, 40 columns   text, raster bars, eight sprites
//   VDC, 80 columns      logo, colour plasma, scroller moved by the block copy of the chip
//   MMU                  32 pictures of the plasma, computed at the start, lie in RAM bank 1
//   8502                 2 MHz while the VIC-II draws the border, 1 MHz while it draws the picture
//
// In the emulator tab, "40 columns / 80 columns" in the toolbar switches between the pictures.
//
// Interrupts only change registers, the main program does the work once per frame:
//   line  40  irqPicture   back to 1 MHz
//   line 130  irqBars      raster bars
//   line 251  irqBorder    2 MHz, start of a new frame

.const MMU_CR    = $ff00        // configuration, reachable in every configuration
.const MMU_RCR   = $d506        // which RAM both banks share
.const BANK0     = %00111110    // RAM bank 0 everywhere, plus I/O
.const BANK1     = %01111110    // RAM bank 1
.const SPEED     = $d030        // 1 = 2 MHz
.const VDC_REG   = $d600
.const VDC_DATA  = $d601

.const SCREEN    = $0400
.const COLORS    = $d800
.const SPRITE    = $0e00        // free on the C128, same VIC bank as the screen
.const PLASMA    = $4000        // in bank 1
.const PHASES    = 32
.const PLASMA_ROWS = 12
.const PARTS     = 3            // a picture of the plasma is sent in this many frames
.const PART_SIZE = PLASMA_ROWS * 80 / PARTS

.const VDC_SCREEN = $0000
.const VDC_ATTR   = $0800
.const VDC_ATTR2  = $1000       // second page: one is shown, the plasma is written to the other
.const LOGO_ROW   = 1
.const PLASMA_ROW = 9
.const SCROLL_ROW = 22

.const BAR_LINE  = 138
.const BAR_LINES = 40

.const src = $fb                // zero page pointers
.const dst = $fd

* = $1c01 "BASIC start of the C128"
    .word endOfLine, 10
    .byte $9e                   // SYS
    .text "7181"
    .byte 0
endOfLine:
    .word 0

.errorif * != 7181, "SYS has to jump to the start"
start:
    sei
    lda #BANK0
    sta MMU_CR
    lda #%00001111              // 16 KB at the bottom and at the top belong to both banks:
    sta MMU_RCR                 // program, stack and interrupt vectors stay visible in bank 1
    lda #$7f                    // CIA interrupts off
    sta $dc0d
    sta $dd0d
    lda $dc0d
    lda $dd0d
    lda #0
    sta $d020
    sta $d021
    sta $d011                   // picture of the VIC-II off: 2 MHz all the time
    lda #1
    sta SPEED
    jsr initVdc
    jsr drawLogo
    jsr buildPlasma
    jsr drawVic
    jsr initSprites
    jsr initMusic
    jsr initInterrupts
    cli

idle:
    lda newFrame                // main program: waits for every frame
    beq idle
    lda #0
    sta newFrame
    jsr sendPlasma              // the big one first, as long as the CPU is fast
    jsr scroll
    jsr moveSprites
    jsr moveBars
    jsr playMusic
    inc frames
    bne idle
    inc frames + 1
    jmp idle

// ---------------------------------------------------------------- VDC: only two addresses for the CPU

vdcWrite:                       // register X = A
    stx VDC_REG
!:  bit VDC_REG                 // bit 7: the chip is ready
    bpl !-
    sta VDC_DATA
    rts

.macro vdcAddress(address) {    // following accesses to register 31 go there
    ldx #18
    lda #>address
    jsr vdcWrite
    inx
    lda #<address
    jsr vdcWrite
}

.macro vdcFill(address, value, count) {
    :vdcAddress(address)
    ldx #24                     // register 30 fills, it does not copy
    lda #$20
    jsr vdcWrite
    ldx #31
    lda #value
    jsr vdcWrite                // the first byte
    .var left = count - 1
    .while (left > 0) {
        .var part = min(left, 255)
        ldx #30
        lda #part
        jsr vdcWrite
        .eval left -= part
    }
}

initVdc:
    ldx #10                     // cursor off
    lda #$20
    jsr vdcWrite
    ldx #26                     // background black
    lda #$f0
    jsr vdcWrite
    :vdcFill(VDC_SCREEN, $20, 2000)
    :vdcFill(VDC_ATTR, $0f, 2000)
    :vdcFill(VDC_ATTR2, $0f, 2000)
    :vdcFill(VDC_SCREEN + PLASMA_ROW * 80, $a0, PLASMA_ROWS * 80)       // solid cells, only the colour changes
    :vdcFill(VDC_ATTR + SCROLL_ROW * 80, $07, 80)
    :vdcFill(VDC_ATTR2 + SCROLL_ROW * 80, $07, 80)
    rts

// Logo of 5 x 5 blocks per letter, made while assembling
.var font = Hashtable()
.eval font.put("C", List().add(" ####", "#    ", "#    ", "#    ", " ####"))
.eval font.put("O", List().add(" ### ", "#   #", "#   #", "#   #", " ### "))
.eval font.put("M", List().add("#   #", "## ##", "# # #", "#   #", "#   #"))
.eval font.put("D", List().add("#### ", "#   #", "#   #", "#   #", "#### "))
.eval font.put("R", List().add("#### ", "#   #", "#### ", "#  # ", "#   #"))
.eval font.put("E", List().add("#####", "#    ", "###  ", "#    ", "#####"))
.eval font.put(" ", List().add("     ", "     ", "     ", "     ", "     "))
.eval font.put("1", List().add("  #  ", " ##  ", "  #  ", "  #  ", " ### "))
.eval font.put("2", List().add("#### ", "    #", " ### ", "#    ", "#####"))
.eval font.put("8", List().add(" ### ", "#   #", " ### ", "#   #", " ### "))
.const LOGO = "COMMODORE 128"

drawLogo:
    .for (var row = 0; row < 5; row++) {
        .var shade = List().add($03, $07, $0f, $07, $03).get(row)
        :vdcFill(VDC_ATTR + (LOGO_ROW + row) * 80, shade, 80)
        :vdcFill(VDC_ATTR2 + (LOGO_ROW + row) * 80, shade, 80)
        :vdcAddress(VDC_SCREEN + (LOGO_ROW + row) * 80 + 1)
        ldy #0
    !:  lda logo + row * 78,y
        ldx #31
        jsr vdcWrite
        iny
        cpy #78
        bne !-
    }
    :vdcAddress(VDC_SCREEN + 7 * 80 + (80 - subtitleEnd + subtitle) / 2)
    ldy #0
!:  lda subtitle,y
    ldx #31
    jsr vdcWrite
    iny
    cpy #subtitleEnd - subtitle
    bne !-
    rts

// ---------------------------------------------------------------- Plasma

// 32 pictures of 960 attributes each into bank 1: 30 KB that BASIC would use for variables.
buildPlasma:
    lda #BANK1
    sta MMU_CR
    lda #<PLASMA
    sta dst
    lda #>PLASMA
    sta dst + 1
    lda #0
    sta phase
nextPhase:
    lda #0
    sta row
nextLine:
    lda phase                   // everything repeats after 32 phases
    asl
    asl
    asl
    sta waveA                   // phase * 8
    asl
    sta waveB                   // phase * 16 + row * 5
    lda row
    asl
    asl
    adc row
    adc waveB
    sta waveB
    ldx row                     // row * 11 - phase * 8
    lda times11,x
    sec
    sbc waveA
    tax
    lda sine,x
    sta rowPart
    ldy #0
nextCell:
    ldx waveA
    lda sine,x
    ldx waveB
    clc
    adc sine,x
    adc rowPart
    tax
    lda palette,x
    sta (dst),y
    lda waveA
    adc #3
    sta waveA
    inc waveB
    inc waveB
    iny
    cpy #80
    bne nextCell
    tya
    clc
    adc dst
    sta dst
    bcc !+
    inc dst + 1
!:  inc row
    lda row
    cmp #PLASMA_ROWS
    bne nextLine
    inc phase
    lda phase
    cmp #PHASES
    bne nextPhase
    lda #0
    sta phase
    sta part
    lda #BANK0
    sta MMU_CR
    rts

// A third of a picture from bank 1 to the hidden attributes of the VDC; after the last one they are shown.
sendPlasma:
    ldy part
    ldx #18
    lda partHigh,y
    clc
    adc hiddenPage
    jsr vdcWrite
    inx
    lda partLow,y
    jsr vdcWrite
    lda part
    bne !+
    ldy phase                   // a new picture
    lda phaseLow,y
    sta src
    lda phaseHigh,y
    sta src + 1
!:  ldx #31
    stx VDC_REG                 // stays selected, the address counts by itself
    lda #BANK1
    sta MMU_CR
    ldx #PART_SIZE / 80
    ldy #0
send:
    lda (src),y
!:  bit VDC_REG
    bpl !-
    sta VDC_DATA
    iny
    cpy #80
    bne send
    ldy #0
    lda src
    clc
    adc #80
    sta src
    bcc !+
    inc src + 1
!:  dex
    bne send
    lda #BANK0
    sta MMU_CR
    inc part
    lda part
    cmp #PARTS
    bne !+
    lda #0
    sta part
    ldx #20                     // start of the attributes, from the next picture of the VDC on
    lda #>VDC_ATTR
    clc
    adc hiddenPage
    jsr vdcWrite
    lda hiddenPage
    eor #>(VDC_ATTR2 - VDC_ATTR)
    sta hiddenPage
    lda phase
    clc
    adc #1
    and #PHASES - 1
    sta phase
!:  rts

// ---------------------------------------------------------------- Scroller

scroll:
    lda frames                  // every other frame
    lsr
    bcs scrollDone
    :vdcAddress(VDC_SCREEN + SCROLL_ROW * 80)
    ldx #24                     // register 30 copies
    lda #$a0
    jsr vdcWrite
    ldx #32
    lda #>(VDC_SCREEN + SCROLL_ROW * 80 + 1)
    jsr vdcWrite
    inx
    lda #<(VDC_SCREEN + SCROLL_ROW * 80 + 1)
    jsr vdcWrite
    ldx #30                     // 79 characters to the left, the chip does it alone
    lda #79
    jsr vdcWrite
readText:
    lda scrollText
    bne !+
    lda #<scrollText            // start over
    sta readText + 1
    lda #>scrollText
    sta readText + 2
    jmp readText
!:  pha
    :vdcAddress(VDC_SCREEN + SCROLL_ROW * 80 + 79)
    ldx #31
    pla
    jsr vdcWrite
    inc readText + 1
    bne scrollDone
    inc readText + 2
scrollDone:
    rts

// ---------------------------------------------------------------- VIC-II

drawVic:
    ldx #0
!:  lda #$20
    sta SCREEN,x
    sta SCREEN + $100,x
    sta SCREEN + $200,x
    sta SCREEN + $2e8,x
    lda #14
    sta COLORS,x
    sta COLORS + $100,x
    sta COLORS + $200,x
    sta COLORS + $2e8,x
    inx
    bne !-
    ldx #39
!:  lda vicText,x
    sta SCREEN + 1 * 40,x
    lda vicText + 40,x
    sta SCREEN + 3 * 40,x
    lda vicText + 80,x
    sta SCREEN + 4 * 40,x
    lda vicText + 120,x
    sta SCREEN + 18 * 40,x
    lda vicText + 160,x
    sta SCREEN + 20 * 40,x
    lda vicText + 200,x
    sta SCREEN + 21 * 40,x
    lda #1
    sta COLORS + 1 * 40,x
    lda #7
    sta COLORS + 18 * 40,x
    dex
    bpl !-
    rts

initSprites:
    ldx #62
!:  lda ball,x
    sta SPRITE,x
    dex
    bpl !-
    ldx #7
!:  lda #SPRITE / 64
    sta SCREEN + $3f8,x
    lda spriteColors,x
    sta $d027,x
    dex
    bpl !-
    lda #0
    sta $d017
    sta $d01c
    sta $d01d
    sta $d010
    lda #$ff
    sta $d015
    rts

moveSprites:
    ldx #7
    ldy #14
!:  txa                         // eight balls on one wave between text and bars
    asl
    asl
    asl
    asl
    clc
    adc frames
    adc frames
    stx spriteIndex
    tax
    lda sine,x
    lsr
    lsr
    clc
    adc #92
    sta $d001,y
    ldx spriteIndex
    lda spriteX,x
    sta $d000,y
    dey
    dey
    dex
    bpl !-
    rts

moveBars:
    lda frames
    and #63
    tax
    ldy #0
!:  lda barWave,x
    sta barColors,y
    inx
    iny
    cpy #BAR_LINES
    bne !-
    rts

// ---------------------------------------------------------------- Interrupts

initInterrupts:
    lda #<irqPicture
    sta $fffe
    lda #>irqPicture
    sta $ffff
    lda #<ignore                // RESTORE
    sta $fffa
    lda #>ignore
    sta $fffb
    lda #40
    sta $d012
    lda #$1b                    // picture on
    sta $d011
    lda #1
    sta $d01a
    sta $d019
    rts

.macro nextInterrupt(line, routine) {
    lda #line
    sta $d012
    lda #<routine
    sta $fffe
    lda #>routine
    sta $ffff
    lda #1
    sta $d019
}

irqPicture:
    pha
    lda #0
    sta SPEED
    :nextInterrupt(130, irqBars)
    pla
ignore:
    rti

irqBars:
    pha
    txa
    pha
    tya
    pha
    ldx #BAR_LINE
    ldy #0
nextBar:
    lda barColors,y
!:  cpx $d012                   // wait for this raster line
    bne !-
    sta $d021
    inx
    iny
    cpy #BAR_LINES
    bne nextBar
    lda #0
!:  cpx $d012
    bne !-
    sta $d021
    :nextInterrupt(251, irqBorder)
    pla
    tay
    pla
    tax
    pla
    rti

irqBorder:
    pha
    lda #1
    sta SPEED
    sta newFrame
    :nextInterrupt(40, irqPicture)
    pla
    rti

// ---------------------------------------------------------------- Music: bass, arpeggio, melody

.const TICKS = 7                // frames per note

initMusic:
    ldx #24
    lda #0
!:  sta $d400,x
    dex
    bpl !-
    lda #$0f
    sta $d418
    lda #$09                    // bass: short
    sta $d405
    lda #$00
    sta $d406
    lda #$08
    sta $d403
    sta $d40a
    lda #$08
    sta $d40c
    lda #$a4
    sta $d40d
    lda #$2a                    // melody: soft
    sta $d413
    lda #$88
    sta $d414
    lda #TICKS
    sta tick
    rts

playMusic:
    lda frames                  // arpeggio: another note of the chord in every frame
    ldx #0
    and #3
    tay
    lda step
    lsr
    lsr
    lsr
    and #3
    tax
    lda roots,x
    clc
    adc chord,y
    tax
    lda freqLow,x
    sta $d407
    lda freqHigh,x
    sta $d408
    dec tick
    bne musicDone
    lda #TICKS
    sta tick
    lda step
    and #31
    tay
    lsr
    lsr
    lsr
    tax
    lda #$40                    // key off, then on again: a new note
    sta $d404
    lda roots,x
    sec
    sbc #24
    clc
    adc bassLine,y
    tax
    lda freqLow,x
    sta $d400
    lda freqHigh,x
    sta $d401
    lda #$41
    sta $d404
    lda #$21
    sta $d40b
    lda #$05                    // quiet sawtooth for the chord
    sta $d40c
    lda melody,y
    beq !+
    tax
    lda #$10
    sta $d412
    lda freqLow,x
    sta $d40e
    lda freqHigh,x
    sta $d40f
    lda #$11
    sta $d412
!:  inc step
musicDone:
    rts

// ---------------------------------------------------------------- Variables and tables

newFrame:    .byte 0
frames:      .word 0
phase:       .byte 0
part:        .byte 0
hiddenPage:  .byte >(VDC_ATTR2 - VDC_ATTR)
row:         .byte 0
waveA:       .byte 0
waveB:       .byte 0
rowPart:     .byte 0
spriteIndex: .byte 0
tick:        .byte 0
step:        .byte 0
barColors:   .fill BAR_LINES, 0

times11:     .fill PLASMA_ROWS, i * 11
partLow:     .fill PARTS, <(VDC_ATTR + PLASMA_ROW * 80 + i * PART_SIZE)
partHigh:    .fill PARTS, >(VDC_ATTR + PLASMA_ROW * 80 + i * PART_SIZE)
phaseLow:    .fill PHASES, <(PLASMA + i * PLASMA_ROWS * 80)
phaseHigh:   .fill PHASES, >(PLASMA + i * PLASMA_ROWS * 80)

.align $100
sine:        .fill 256, round(42 + 42 * sin(toRadians(i * 360 / 256)))
// Colours of the VDC are RGB plus brightness: blue, cyan, white, yellow, red, purple
.var shades = List().add(2, 2, 3, 3, 6, 7, 7, 15, 13, 13, 12, 9, 9, 8, 10, 10)
palette:     .fill 256, shades.get(min(15, floor(i / 16)))

.var wave = List().add(6, 6, 14, 14, 3, 3, 1, 1, 1, 1, 3, 3, 14, 14, 6, 6, 9, 9, 8, 8, 7, 7, 1, 1, 1, 1, 7, 7, 8, 8, 9, 9)
barWave:     .fill 64 + BAR_LINES, wave.get(mod(i, 32))

ball:
.for (var y = 0; y < 21; y++) {
    .var bits = 0
    .for (var x = 0; x < 24; x++) {
        .var dx = x - 11.5
        .var dy = y - 10
        .var hole = (dx + 3.5) * (dx + 3.5) + (dy + 3.5) * (dy + 3.5) < 6       // a highlight
        .eval bits = bits * 2 + (dx * dx + dy * dy < 104 && !hole ? 1 : 0)
    }
    .byte (bits >> 16) & 255, (bits >> 8) & 255, bits & 255
}
spriteColors: .byte 2, 8, 7, 5, 13, 3, 14, 4
spriteX:      .fill 8, 44 + i * 28

// Notes as MIDI numbers minus 24
.var pal = 985248
freqLow:     .fill 96, <round(440 * pow(2, (i + 24 - 69) / 12) * 16777216 / pal)
freqHigh:    .fill 96, >round(440 * pow(2, (i + 24 - 69) / 12) * 16777216 / pal)
roots:       .byte 33, 29, 36, 31                       // A minor, F, C, G
chord:       .byte 0, 7, 12, 16
bassLine:    .fill 32, List().add(12, 0, 12, 24, 12, 0, 24, 12).get(mod(i, 8))
melody:      .byte 57, 0, 60, 0, 64, 0, 62, 60,  57, 0, 0, 53, 0, 57, 60, 0
             .byte 64, 0, 67, 0, 64, 0, 62, 60,  62, 0, 0, 59, 0, 62, 0, 0

.encoding "ascii"
logo:
.for (var line = 0; line < 5; line++) {
    .for (var i = 0; i < LOGO.size(); i++) {
        .var shape = font.get(LOGO.substring(i, i + 1)).get(line)
        .for (var x = 0; x < 6; x++) .byte x < 5 && shape.charAt(x) == '#' ? $a0 : $20
    }
}

.encoding "screencode_upper"
subtitle:
    .text "80 COLUMNS BY THE VDC - WHILE THE VIC-II SHOWS A PICTURE OF ITS OWN"
subtitleEnd:
vicText:
    .text "             COMMODORE 128              "
    .text "   TWO VIDEO CHIPS, TWO PICTURES. THIS  "
    .text "   ONE IS DRAWN BY THE VIC-II.          "
    .text "   SWITCH TO 80 COLUMNS TO SEE THE VDC  "
    .text "   2 MHZ IN THE BORDER, 1 MHZ IN THE    "
    .text "   PICTURE, 30 KB OF PLASMA IN BANK 1.  "
scrollText:
    .text "THIS LINE IS MOVED BY THE BLOCK COPY OF THE VDC, THE CPU ONLY WRITES ONE CHARACTER AT THE RIGHT ...   "
    .text "THE PLASMA CONSISTS OF 32 PICTURES THAT WERE COMPUTED AT THE START AND LIE IN RAM BANK 1 ...   "
    .text "SET A BREAKPOINT AT SENDPLASMA AND LOOK AT THE ATTRIBUTES ON THEIR WAY TO THE CHIP ...          "
    .byte 0
.print "End of the program: $" + toHexString(*)
.errorif * > $4000, "The program has to stay in the RAM that both banks share"
