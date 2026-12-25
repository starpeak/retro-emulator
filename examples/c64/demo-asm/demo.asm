// Demo for the Retro Emulator: logo with colour waves, eight sprites, raster bars, 2x2 scroller, music.
// Build: java -jar KickAss.jar demo.asm -debugdump     (creates demo.prg and demo.dbg)
//
// One frame (PAL), one raster interrupt per section:
//   line 135  irqBars    raster bars, 56 lines tall
//   line 209  irqScroll  character set and fine scroll for the scroller
//   line 225  irqFrame   switch back, then compute everything for the next frame

.const SCREEN     = $0400
.const COLORS     = $d800
.const CHARSET    = $3000       // 2x2 character set, built from the character ROM at startup
.const LOGO_ROW   = 1
.const SCROLL_ROW = 20
.const TEXT_ROW   = 23
.const SCROLL_LINE = 51 + SCROLL_ROW * 8   // first raster line of the scroller
.const BAR_LINE   = 138
.const BAR_LINES  = 56
.const ROWS_PER_TICK = 6        // frames per note row

.const src = $fb                // zero page pointers
.const dst = $fd

BasicUpstart2(start)

start:
    sei
    lda #$7f                    // CIA interrupts off
    sta $dc0d
    sta $dd0d
    lda $dc0d
    lda $dd0d
    lda #0
    sta $d020
    sta $d021
    jsr clearScreen
    lda #$33                    // map in the character ROM
    sta $01
    jsr drawLogo
    jsr buildCharset
    lda #$35                    // RAM and I/O only
    sta $01
    jsr drawText
    jsr initSprites
    jsr initMusic
    jsr initInterrupts
    cli
idle:
    lda frameDone               // main program: waits for every frame
    beq idle
    lda #0
    sta frameDone
    inc frames
    bne idle
    inc frames + 1
    jmp idle

// ---------------------------------------------------------------- Setup

clearScreen:
    ldx #0
!:  lda #$20
    sta SCREEN, x
    sta SCREEN + $100, x
    sta SCREEN + $200, x
    sta SCREEN + $2e8, x
    lda #1
    sta COLORS, x
    sta COLORS + $100, x
    sta COLORS + $200, x
    sta COLORS + $2e8, x
    inx
    bne !-
    rts

// Every pixel of the ROM characters becomes a whole character cell.
drawLogo:
    lda #<(SCREEN + LOGO_ROW * 40)
    sta dst
    lda #>(SCREEN + LOGO_ROW * 40)
    sta dst + 1
    ldx #0                      // pixel row
logoRow:
    stx row
    ldy #0                      // column
    .for (var i = 0; i < 5; i++) {
        lda $d000 + "retro".charAt(i) * 8, x
        jsr logoByte
        ldx row
    }
    lda dst
    clc
    adc #40
    sta dst
    bcc !+
    inc dst + 1
!:  inx
    cpx #8
    bne logoRow
    rts

logoByte:
    ldx #8
!loop:
    asl
    pha
    lda #$20
    bcc !+
    lda #$a0
!:  sta (dst), y
    iny
    pla
    dex
    bne !loop-
    rts

buildCharset:
    lda #<$d000
    sta src
    lda #>$d000
    sta src + 1
    lda #<CHARSET
    sta dst
    lda #>CHARSET
    sta dst + 1
    lda #128                    // 64 characters, upper and lower half
    sta row
!:  jsr expandHalf
    dec row
    bne !-
    rts

// Double four pixel rows of one character into two characters.
expandHalf:
    lda #4
    sta count
!loop:
    ldy #0
    lda (src), y
    pha
    lsr
    lsr
    lsr
    lsr
    tax
    lda doubled, x
    sta (dst), y
    iny
    sta (dst), y
    pla
    and #15
    tax
    lda doubled, x
    ldy #8
    sta (dst), y
    iny
    sta (dst), y
    inc src
    bne !+
    inc src + 1
!:  inc dst
    inc dst
    dec count
    bne !loop-
    lda dst                     // skip the second half (right character)
    clc
    adc #8
    sta dst
    bcc !+
    inc dst + 1
!:  rts

drawText:
    ldx #79                     // empty scroller, space in our own character set
    lda #$20 * 4
!:  sta SCREEN + SCROLL_ROW * 40, x
    dex
    bpl !-
    ldx #39
!:  lda credit, x
    sta SCREEN + TEXT_ROW * 40, x
    lda #12
    sta COLORS + TEXT_ROW * 40, x
    dex
    bpl !-
    rts

initSprites:
    ldx #7
!:  lda #ball / 64
    sta SCREEN + $3f8, x
    lda ballColors, x
    sta $d027, x
    dex
    bpl !-
    lda #$ff
    sta $d015
    sta $d01c                   // multicolour
    lda #0
    sta $d01b
    sta $d017
    sta $d01d
    lda #1
    sta $d025
    lda #11
    sta $d026
    rts

initInterrupts:
    lda #<irqBars
    sta $fffe
    lda #>irqBars
    sta $ffff
    lda #<nmi
    sta $fffa
    lda #>nmi
    sta $fffb
    lda #$1b
    sta $d011
    lda #BAR_LINE - 3
    sta $d012
    lda #1
    sta $d01a
    sta $d019
    rts

nmi:                            // RESTORE key
    rti

// ---------------------------------------------------------------- Interrupts

.macro irqEnter() {
    pha
    txa
    pha
    tya
    pha
}

.macro irqLeave(handler, line) {
    lda #<handler
    sta $fffe
    lda #>handler
    sta $ffff
    lda #line
    sta $d012
    lda #1
    sta $d019
    pla
    tay
    pla
    tax
    pla
    rti
}

// Continue shortly before a line starts: at the right edge of the line above. The first cycles would
// be too late, the VIC halts the CPU there to fetch the characters of the new text row (bad line).
.macro waitLine(line) {
    ldy #line - 1
!:  cpy $d012
    bne !-
    .fill 25, NOP
}

irqBars:
    irqEnter()
    ldx #0
    ldy #BAR_LINE
barLoop:
    lda barBuffer, x
!:  cpy $d012
    bne !-
    sta $d021
    iny
    inx
    cpx #BAR_LINES
    bne barLoop
    lda #0
!:  cpy $d012
    bne !-
    sta $d021
    irqLeave(irqScroll, SCROLL_LINE - 2)

irqScroll:
    irqEnter()
    ldx #$10 | (CHARSET / $400)
    lda fine                    // 38 columns: the borders hide the new characters
    waitLine(SCROLL_LINE)
    stx $d018
    sta $d016
    irqLeave(irqFrame, SCROLL_LINE + 14)

irqFrame:
    irqEnter()
    ldx #$14
    lda #$c8
    waitLine(SCROLL_LINE + 16)
    stx $d018
    sta $d016
    jsr playMusic
    jsr moveScroller
    jsr moveSprites
    jsr drawBars
    jsr colorLogo
    inc frameDone
    irqLeave(irqBars, BAR_LINE - 3)

// ---------------------------------------------------------------- Movement

moveScroller:
    lda fine
    sec
    sbc #2
    bcs scrollStore             // no new character yet
    .for (var r = 0; r < 2; r++) {
        ldx #0
    !:  lda SCREEN + (SCROLL_ROW + r) * 40 + 1, x
        sta SCREEN + (SCROLL_ROW + r) * 40, x
        inx
        cpx #39
        bne !-
    }
    jsr nextColumn
    lda #6
scrollStore:
    sta fine
    ldx #39                     // colour wave runs against the text
    lda phase
    tay
!:  lda wave, y
    sta COLORS + SCROLL_ROW * 40, x
    sta COLORS + SCROLL_ROW * 40 + 40, x
    iny
    dex
    bpl !-
    rts

// Insert the next half character column on the right.
nextColumn:
    lda half
    bne !same+
readText:
    lda scrollText
    cmp #$ff
    bne !+
    lda #<scrollText            // start over
    sta readText + 1
    lda #>scrollText
    sta readText + 2
    jmp readText
!:  asl
    asl
    sta tile
    inc readText + 1
    bne !same+
    inc readText + 2
!same:
    lda tile
    ora half
    sta SCREEN + SCROLL_ROW * 40 + 39
    ora #2
    sta SCREEN + SCROLL_ROW * 40 + 79
    lda half
    eor #1
    sta half
    rts

moveSprites:
    inc phase
    lda #0
    sta xHigh
    ldx #7
!loop:
    txa                         // y: double speed, offset for each ball
    asl
    asl
    asl
    asl
    adc phase
    adc phase
    tay
    lda sineY, y
    pha
    txa
    asl
    asl
    asl
    asl
    asl
    adc phase
    tay
    txa
    asl
    sta row
    lda sineXhigh, y
    lsr
    rol xHigh
    lda sineX, y
    ldy row
    sta $d000, y
    pla
    sta $d001, y
    dex
    bpl !loop-
    lda xHigh
    sta $d010
    rts

drawBars:
    lda #0
    ldx #BAR_LINES - 1
!:  sta barBuffer, x
    dex
    bpl !-
    .for (var b = 0; b < 4; b++) {
        lda phase
        clc
        adc #b * 22
        tay
        ldx barSine, y
        .for (var i = 0; i < 9; i++) {
            lda barColors + b * 9 + i
            sta barBuffer + i, x
        }
    }
    // In every eighth line (bad line) the colour comes too late: keep the one of the line above there.
    .for (var i = 1; i < BAR_LINES; i++) {
        .if (mod(BAR_LINE + i, 8) == 3) {
            lda barBuffer + i - 1
            sta barBuffer + i
        }
    }
    rts

colorLogo:
    lda phase
    clc
    adc #39
    tay
    ldx #39
!:  .for (var r = 0; r < 7; r++) {
        lda wave + r * 2, y
        sta COLORS + (LOGO_ROW + r) * 40, x
    }
    dey
    dex
    bpl !-
    rts

// ---------------------------------------------------------------- Music
// Voice 1: bass and drums, voice 2: chords as arpeggio, voice 3: melody.

initMusic:
    ldx #$18
    lda #0
!:  sta $d400, x
    dex
    bpl !-
    lda #$09                    // bass: short attack
    sta $d405
    lda #$88
    sta $d406
    lda #$0a
    sta $d40c
    lda #$57
    sta $d40d
    lda #$2a
    sta $d413
    lda #$a9
    sta $d414
    lda #$08
    sta $d403
    lda #$f1                    // resonant filter on the bass
    sta $d417
    lda #$1f
    sta $d418
    lda #ROWS_PER_TICK - 1
    sta tick
    lda #$ff
    sta musicRow
    rts

playMusic:
    inc tick
    lda tick
    cmp #ROWS_PER_TICK
    bne !+
    lda #0
    sta tick
    jsr nextRow
!:  jsr playBass
    jsr playChord
    jsr playLead
    lda phase                   // filter sweep
    tay
    lda sineY, y
    lsr
    clc
    adc #12
    sta $d416
    rts

nextRow:
    inc musicRow
    lda musicRow
    and #127                    // eight bars of 16 rows
    sta musicRow
    tax
    lsr
    lsr
    lsr
    lsr
    tay
    lda roots, y
    sta root
    lda minor, y
    sta third
    lda melody, x
    beq !+                      // 0: note keeps sounding
    sta leadNote
    lda #0
    sta leadAge
    lda #$20                    // close the gate briefly so that the note is struck again
    sta $d412
!:  txa
    and #15
    tax
    lda drums, x
    sta drum
    lda bassLine, x
    clc
    adc root
    sta bassNote
    lda #$40
    sta $d404
    rts

playBass:
    lda drum
    beq bass
    lda tick
    cmp #3
    bcs bass
    ldx drum                    // drums: three frames per hit from the table
    clc
    adc drumStart - 1, x
    tax
    lda drumPitch, x
    sta $d401
    lda drumWave, x
    sta $d404
    rts
bass:
    ldx bassNote
    lda freqLow, x
    sta $d400
    lda freqHigh, x
    sta $d401
    lda #$41
    sta $d404
    rts

playChord:
    lda root
    clc
    adc #24
    ldx arpStep
    beq !store+                 // root note
    dex
    bne !fifth+
    clc
    adc third                   // third, 3 or 4 semitones
    bne !store+
!fifth:
    clc
    adc #7
!store:
    tax
    lda freqLow, x
    sta $d407
    lda freqHigh, x
    sta $d408
    ldx arpStep
    inx
    cpx #3
    bne !+
    ldx #0
!:  stx arpStep
    lda phase                   // pulse width drifts
    asl
    sta $d409
    lda #5
    adc #0
    sta $d40a
    ldx #$41                    // close the gate briefly on the off-beats
    lda musicRow
    and #3
    cmp #3
    bne !+
    dex
!:  stx $d40b
    rts

playLead:
    ldx leadNote
    beq !done+
    lda #$21
    sta $d412
    inc leadAge
    lda freqLow, x
    sta $d40e
    lda freqHigh, x
    sta $d40f
    lda leadAge                 // vibrato only after a quarter of a second
    cmp #12
    bcc !done+
    and #7
    tay
    lda freqLow, x
    clc
    adc vibrato, y
    sta $d40e
    bcc !done+
    lda freqHigh, x
    adc #0
    sta $d40f
!done:
    rts

// ---------------------------------------------------------------- Variables

row:       .byte 0
count:     .byte 0
fine:      .byte 6
half:      .byte 0
tile:      .byte 0
phase:     .byte 0
xHigh:     .byte 0
frameDone: .byte 0
frames:    .word 0
tick:      .byte 0
musicRow:  .byte 0
root:      .byte 0
third:     .byte 0
drum:      .byte 0
bassNote:  .byte 0
leadNote:  .byte 0
leadAge:   .byte 0
arpStep:   .byte 0

// ---------------------------------------------------------------- Tables

doubled:
    .for (var n = 0; n < 16; n++) .byte ((n & 8) * 24) | ((n & 4) * 12) | ((n & 2) * 6) | ((n & 1) * 3)

ballColors: .byte 2, 8, 7, 5, 3, 14, 6, 4

barColors:
    .byte  6, 6, 14, 3, 1, 3, 14, 6, 6
    .byte  9, 2, 10, 7, 1, 7, 10, 2, 9
    .byte 11, 5, 13, 13, 1, 13, 13, 5, 11
    .byte  6, 4, 10, 15, 1, 15, 10, 4, 6

.align $100
sineX:      .for (var i = 0; i < 256; i++) .byte <round(172 + 140 * sin(toRadians(i * 360 / 256)))
sineXhigh:  .for (var i = 0; i < 256; i++) .byte >round(172 + 140 * sin(toRadians(i * 360 / 256)))
sineY:      .for (var i = 0; i < 256; i++) .byte round(84 + 31 * sin(toRadians(i * 360 / 256)))
barSine:    .for (var i = 0; i < 256; i++) .byte round(23 + 23 * sin(toRadians(i * 720 / 256)))
.var gradient = List().add(6, 6, 14, 14, 3, 3, 1, 1, 3, 3, 14, 14, 6, 6, 11, 11, 9, 9, 2, 2, 8, 10, 7, 1, 7, 10, 8, 2, 2, 9, 9, 11)
wave:       .fill 256 + 16, gradient.get(mod(i, 32))
barBuffer:  .fill BAR_LINES, 0

// Pitches for PAL: note 57 = A4 = 440 Hz
freqLow:    .fill 96, <min(65535, round(440 * pow(2, (i - 57) / 12) * 16777216 / 985248))
freqHigh:   .fill 96, >min(65535, round(440 * pow(2, (i - 57) / 12) * 16777216 / 985248))

.function note(name) {
    .var names = Hashtable().put("C", 0, "C#", 1, "D", 2, "D#", 3, "E", 4, "F", 5, "F#", 6, "G", 7, "G#", 8, "A", 9, "A#", 10, "B", 11)
    .return names.get(name.substring(0, name.size() - 1)) + 12 * name.substring(name.size() - 1, name.size()).asNumber()
}

roots:      .byte note("A1"), note("F1"), note("C2"), note("G1"), note("A1"), note("F1"), note("G1"), note("E1")
minor:      .byte 3, 4, 4, 4, 3, 4, 4, 4
bassLine:   .byte 0, 0, 12, 0, 0, 12, 0, 12, 0, 0, 12, 0, 7, 12, 10, 12
drums:      .byte 1, 0, 3, 0, 2, 0, 3, 0, 1, 0, 1, 0, 2, 0, 3, 3   // 1 bass drum, 2 snare, 3 hi-hat
drumStart:  .byte 0, 3, 6
drumWave:   .byte $81, $41, $41,  $81, $81, $80,  $81, $80, $80
drumPitch:  .byte $30, $0a, $05,  $20, $38, $30,  $f0, $f0, $f0
vibrato:    .byte 0, 12, 24, 36, 48, 36, 24, 12

melody:
    .var tune = ""
    .eval tune = tune + "A4 . . C5 . . E5 . D5 . C5 . B4 . C5 . "
    .eval tune = tune + "A4 . . . F4 . A4 . C5 . . . B4 . A4 . "
    .eval tune = tune + "G4 . . . E4 . G4 . C5 . . D5 . . E5 . "
    .eval tune = tune + "D5 . . . . . B4 . G4 . A4 . B4 . D5 . "
    .eval tune = tune + "E5 . . . C5 . A4 . E5 . F5 . E5 . D5 . "
    .eval tune = tune + "C5 . . . A4 . C5 . F5 . . . E5 . C5 . "
    .eval tune = tune + "D5 . . . B4 . D5 . G5 . . . F5 . D5 . "
    .eval tune = tune + "E5 . . . . . G#4 . B4 . . . E4 . G#4 . "
    .var word = ""
    .for (var i = 0; i < tune.size(); i++) {
        .if (tune.charAt(i) == ' ') {
            .byte word == "." ? 0 : note(word)
            .eval word = ""
        } else .eval word = word + tune.charAt(i)
    }

credit:     .text "     a demo for the retro emulator      "

scrollText:
    .text "hello from the c64 in an editor tab!   this demo shows eight sprites, raster bars, "
    .text "a smooth scroller and music from the sid ...   try setting a breakpoint "
    .text "in nextcolumn and watch the next letter come in ...   "
    .byte $ff

// ---------------------------------------------------------------- Sprite: ball with highlight

* = $2000 "Sprite"              // not $1000-$1fff: the VIC sees the character ROM there
ball:
    .for (var y = 0; y < 21; y++) {
        .for (var c = 0; c < 3; c++) {
            .var bits = 0
            .for (var p = 0; p < 4; p++) {
                .var dx = (c * 8 + p * 2 + 1) - 12
                .var dy = y - 10
                .var d = sqrt(dx * dx + dy * dy)
                .var light = sqrt((dx + 4) * (dx + 4) + (dy + 4) * (dy + 4))
                // 00 transparent, 01 white, 10 ball colour, 11 shadow
                .var pixel = d > 10.4 ? 0 : (light < 3 ? 1 : (light > 11.5 ? 3 : 2))
                .eval bits = bits * 4 + pixel
            }
            .byte bits
        }
    }
    .byte 0

.errorif * > CHARSET, "Program overwrites the character set"
