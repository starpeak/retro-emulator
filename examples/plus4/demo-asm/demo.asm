// Plus/4, C16 and C116: plasma in the 121 colours of the TED, a logo that lights up in it, a scroller by
// single pixels and music with both voices. Needs 16 KB, so it runs on all three machines.
//
// Build: java -jar KickAss.jar demo.asm -debugdump

.const TED_VOICE1  = $ff0e      // low byte; the two upper bits are in $ff12
.const TED_VOICE2  = $ff0f      // ... in $ff10
.const TED_SOUND   = $ff11      // volume, bit 4: voice 1, bit 5: voice 2, bit 6: noise instead
.const TED_SCROLL  = $ff07      // fine scroll, bit 3: 40 columns
.const TED_REQUEST = $ff09
.const TED_ENABLE  = $ff0a
.const TED_LINE    = $ff0b
.const TED_PAPER   = $ff15
.const TED_BORDER  = $ff19
.const ROM_OFF     = $ff3f

.const colour = $0800
.const screen = $0c00
.const BLOCK  = $a0             // reversed space: only the colour counts

.const PLASMA_ROW  = 2
.const PLASMA_ROWS = 19
.const LOGO_ROW    = 9          // in the picture
.const LOGO_ROWS   = 5
.const SCROLL_ROW  = 23
.const SCROLL_LINE = SCROLL_ROW * 8 + 1 // the TED counts from the first line of the text
.const FRAME_LINE  = SCROLL_LINE + 11

.const ptr = $d0                // zero page that BASIC leaves alone
.const row = $d2
.const mix = $d3
.const logoPtr = $d4

* = $1001 "BASIC start"
BasicUpstart(start)

* = $1010 "Program"
start:
        sei
        sta ROM_OFF             // RAM instead of BASIC and KERNAL, so the vectors are ours
        jsr init
        cli

/// The picture is computed here, everything with a fixed time is in the interrupts.
main:
        jsr plasma
        inc pictures
        jmp main

// --- Set up ---------------------------------------------------------------------------------------

init:
        lda #0
        sta TED_BORDER
        sta TED_PAPER
        sta frames
        sta step
        sta pictures
        lda #1
        sta ticks
        lda #7
        sta fine
        lda #<message
        sta readText + 1
        lda #>message
        sta readText + 2

        ldx #0
!:      lda #' '
        .for (var i = 0; i < 4; i++) sta screen + i * 250,x
        lda #$71                // white
        .for (var i = 0; i < 4; i++) sta colour + i * 250,x
        inx
        cpx #250
        bne !-

        ldx #39
!:      lda title,x
        sta screen,x
        lda scrollColours,x
        sta colour + SCROLL_ROW * 40,x
        lda #BLOCK
        .for (var y = 0; y < PLASMA_ROWS; y++) sta screen + (PLASMA_ROW + y) * 40,x
        dex
        bmi !+
        jmp !-
!:
        lda #<irqScroll
        sta $fffe
        lda #>irqScroll
        sta $ffff
        lda #SCROLL_LINE
        sta TED_LINE
        lda #2                  // interrupt at a raster line, bit 0: ninth bit of the line
        sta TED_ENABLE
        sta TED_REQUEST
        rts

// --- Interrupts -----------------------------------------------------------------------------------

/// Above the scroller: only this row is shifted, with 38 columns so that the edges are clean.
irqScroll:
        pha
        lda fine
        sta TED_SCROLL
        lda #<irqFrame
        sta $fffe
        lda #>irqFrame
        sta $ffff
        lda #FRAME_LINE
        sta TED_LINE
        lda #2
        sta TED_REQUEST
        pla
        rti

/// Below it: back to normal, then text and music for the next picture.
irqFrame:
        pha
        txa
        pha
        tya
        pha
        lda #$08
        sta TED_SCROLL
        lda #<irqScroll
        sta $fffe
        lda #>irqScroll
        sta $ffff
        lda #SCROLL_LINE
        sta TED_LINE
        lda #2
        sta TED_REQUEST
        inc frames
        jsr scroll
        jsr music
        pla
        tay
        pla
        tax
        pla
        rti

// --- Plasma ---------------------------------------------------------------------------------------

/// Two waves across and one down. The sum picks a colour; the logo is bright, its surroundings are dark.
plasma:
        lda frames
        sta waveA + 1
        asl
        sta waveB + 1
        lda frames
        eor #$ff
        sta waveC + 1

        ldx #39                 // the part that depends on the column
columns:
        txa
        asl
        asl
        clc
waveA:  adc #0
        tay
        lda sine,y
        sta mix
        txa
        asl
        asl
        asl
        clc
waveB:  adc #0
        tay
        lda sine,y
        clc
        adc mix
        sta columnWave,x
        dex
        bpl columns

        lda #<(colour + PLASMA_ROW * 40)
        sta ptr
        lda #>(colour + PLASMA_ROW * 40)
        sta ptr + 1
        lda #<logo
        sta logoPtr
        lda #>logo
        sta logoPtr + 1
        lda #0
        sta row
nextRow:
        lda row
        asl
        asl
        asl
        clc
waveC:  adc #0
        tay
        lda sine,y
        clc
        adc frames              // lets the colours wander
        sta mix
        lda row
        sec
        sbc #LOGO_ROW - PLASMA_ROW
        cmp #LOGO_ROWS
        ldy #39
        bcs plain

inLogo: lda (logoPtr),y
        cmp #' '
        beq dark
        lda columnWave,y
        clc
        adc mix
        tax
        lda bright,x
        bne set                 // always
dark:   lda columnWave,y
        clc
        adc mix
        tax
        lda night,x
set:    sta (ptr),y
        dey
        bpl inLogo
        lda logoPtr
        clc
        adc #40
        sta logoPtr
        bcc rowDone
        inc logoPtr + 1
        bne rowDone             // always

plain:  lda columnWave,y
        clc
        adc mix
        tax
        lda dim,x
        sta (ptr),y
        dey
        bpl plain

rowDone:
        lda ptr
        clc
        adc #40
        sta ptr
        bcc !+
        inc ptr + 1
!:      inc row
        lda row
        cmp #PLASMA_ROWS
        bne nextRow
        rts

// --- Scroller -------------------------------------------------------------------------------------

scroll:
        dec fine
        dec fine
        bpl done
        lda #6
        sta fine
        ldx #0
!:      lda screen + SCROLL_ROW * 40 + 1,x
        sta screen + SCROLL_ROW * 40,x
        inx
        cpx #39
        bne !-
readText:
        lda message
        cmp #$ff
        bne !+
        lda #<message
        sta readText + 1
        lda #>message
        sta readText + 2
        bne readText            // always
!:      sta screen + SCROLL_ROW * 40 + 39
        inc readText + 1
        bne done
        inc readText + 2
done:   rts

// --- Music ----------------------------------------------------------------------------------------

.const SPEED = 6

/// Voice 1 plays broken chords, voice 2 bass and drums; 64 steps of 6 pictures.
music:
        dec ticks
        bne tail
        lda #SPEED
        sta ticks
        ldx step
        lda pattern,x
        tay
        lda notesLow,y
        sta TED_VOICE1
        lda $ff12               // the other bits belong to the picture
        and #$fc
        ora notesHigh,y
        sta $ff12
        txa
        and #3
        cmp #2
        beq drum
        txa
        lsr
        lsr
        lsr
        lsr
        tay
        lda bass,y
        tay
        lda notesLow,y
        sta TED_VOICE2
        lda notesHigh,y
        sta $ff10
        lda #$36                // both voices, volume 6
        bne play                // always
drum:   lda drums,x
        sta TED_VOICE2
        lda #3
        sta $ff10
        lda #$56
play:   sta TED_SOUND
        inx
        txa
        and #63
        sta step
        rts
tail:   lda ticks               // the drum is short, the melody fades
        cmp #SPEED - 2
        bne !+
        lda TED_SOUND
        and #$bf
        sta TED_SOUND
!:      cmp #2
        bne !+
        lda TED_SOUND
        and #$f0
        ora #4
        sta TED_SOUND
!:      rts

// --- Data -----------------------------------------------------------------------------------------

.encoding "screencode_upper"
title:  .text "   121 COLOURS   TED   1.76 MHZ   1984  "
.errorif * - title != 40, "The title needs 40 characters"

logo:
        .text "        ### #   # # ###    # # #        "
        .text "        # # #   # # #     #  # #        "
        .text "        ### #   # # ###   #  ###        "
        .text "        #   #   # #   #  #     #        "
        .text "        #   ### ### ### #      #        "
.errorif * - logo != 200, "The logo needs 5 x 40 characters"

message:
        .text "HELLO FROM THE PLUS/4! ... AND FROM ITS LITTLE BROTHERS, THE C16 AND THE C116. "
        .text "THE TED DOES IT ALL: PICTURE, SOUND, TIMERS AND KEYBOARD. 16 COLOURS IN 8 SHADES, ONE BLACK - THAT MAKES 121. "
        .text "THERE ARE NO SPRITES, BUT EVERY CHARACTER MAY HAVE ITS OWN COLOUR AND BRIGHTNESS.      "
        .byte $ff

scrollColours: .fill 40, ((7 - floor(abs(i - 19.5) / 3)) << 4) | (i < 20 ? 6 : 14)

// Frequency = 110840 / (1024 - value)
.function note(n) { .return round(1024 - 110840 / (440 * pow(2, (n - 69) / 12))) }
.const LOWEST = 45              // A, 110 Hz: anything lower does not fit into 10 bits
notesLow:  .fill 40, <note(LOWEST + i)
notesHigh: .fill 40, >note(LOWEST + i)
.const bars = List().add(List().add(57, 60, 64, 69), List().add(53, 57, 60, 65), List().add(48, 52, 55, 60), List().add(55, 59, 62, 67))
.const order = List().add(0, 1, 2, 3, 2, 1, 2, 3, 0, 2, 1, 3, 2, 3, 2, 1)
pattern:   .fill 64, bars.get(floor(i / 16)).get(order.get(i & 15)) + 12 - LOWEST
bass:      .byte 45 - LOWEST, 53 - LOWEST, 48 - LOWEST, 55 - LOWEST
drums:     .fill 64, (i & 7) == 6 ? $f0 : $a0

.align $100
/// 0 to 63; two of them per column and one per row, the sum may wrap.
sine:   .fill 256, round(31.5 + 31.5 * sin(toRadians(i * 360 / 256)))

.const hues = List().add(6, 14, 13, 3, 12, 5, 15, 10, 7, 8, 9, 2, 11, 4, 4, 14)
/// Dark and rising again within every hue, so that neighbours match.
.function shade(i) { .return round(3.5 - 3.5 * cos(toRadians((i & 15) * 360 / 16))) }
night:  .fill 256, (floor(shade(i) * 0.3) << 4) | hues.get(floor(i / 16))
dim:    .fill 256, (floor(shade(i) * 0.75) << 4) | hues.get(floor(i / 16))
bright: .fill 256, (min(7, 6 + floor(shade(i) / 4)) << 4) | hues.get(mod(floor(i / 16) + 8, 16))

* = * "Variables" virtual
columnWave: .fill 40, 0
frames:     .byte 0
pictures:   .byte 0
ticks:      .byte 0
step:       .byte 0
fine:       .byte 0
