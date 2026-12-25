// PET 8032: 80 columns of plasma in PETSCII characters, a logo that is cut out of it, a scroller and a melody at
// the CB2 speaker. No colours, no sound chip, no raster interrupt: only text and two timers.
//
// Build: java -jar KickAss.jar demo.asm -debugdump

.const CHROUT  = $ffd2
.const screen  = $8000
.const irqVector = $90          // BASIC 4
.const KEYBOARD  = $e812        // reading it acknowledges the interrupt of the picture
.const VIA_TIMER = $e848        // pitch
.const VIA_SHIFT = $e84a        // wave form: eight bits
.const VIA_CONTROL = $e84b

.const WIDTH       = 80
.const PLASMA_ROW  = 2
.const PLASMA_ROWS = 19
.const LOGO_ROW    = 9
.const LOGO_ROWS   = 5
.const SCROLL_ROW  = 23

.const ptr = $54                // zero page of the BASIC interpreter, which rests
.const logoPtr = $56
.const row = $58
.const mix = $59

* = $0401 "BASIC start"
BasicUpstart(start)

* = $0410 "Program"
start:
        lda #142                // upper case and graphics, no gap between the lines
        jsr CHROUT
        lda #147                // clear the screen
        jsr CHROUT
        jsr init

main:
        jsr plasma
        inc pictures
        jmp main

// --- Set up ---------------------------------------------------------------------------------------

init:
        sei
        ldx #WIDTH - 1
!:      lda title,x
        ora #$80                // reversed
        sta screen,x
        lda #$40                // a line above and below the text
        sta screen + (SCROLL_ROW - 1) * WIDTH,x
        sta screen + (SCROLL_ROW + 1) * WIDTH,x
        dex
        bpl !-
        lda #0
        sta frames
        sta pictures
        sta step
        lda #1
        sta ticks
        sta slow
        lda #<message
        sta readText + 1
        lda #>message
        sta readText + 2
        lda #<irq
        sta irqVector
        lda #>irq
        sta irqVector + 1
        lda #$10                // the shift register turns freely, clocked by timer 2
        sta VIA_CONTROL
        cli
        rts

/// Once per picture. The KERNAL has saved the registers.
irq:
        lda KEYBOARD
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

plasma:
        lda frames
        sta waveA + 1
        asl
        eor #$ff
        sta waveB + 1
        lsr
        sta waveC + 1

        ldx #WIDTH - 1          // the part that depends on the column
columns:
        txa
        asl
        clc
waveA:  adc #0
        tay
        lda sine,y
        sta mix
        txa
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

        lda #<(screen + PLASMA_ROW * WIDTH)
        sta ptr
        lda #>(screen + PLASMA_ROW * WIDTH)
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
        adc frames
        sta mix
        lda row
        sec
        sbc #LOGO_ROW - PLASMA_ROW
        cmp #LOGO_ROWS
        ldy #WIDTH - 1
        bcs plain

inLogo: lda (logoPtr),y
        cmp #' '
        beq hole
        lda #$a0                // solid
        bne set                 // always
hole:   lda columnWave,y
        clc
        adc mix
        tax
        lda thin,x
set:    sta (ptr),y
        dey
        bpl inLogo
        lda logoPtr
        clc
        adc #WIDTH
        sta logoPtr
        bcc rowDone
        inc logoPtr + 1
        bne rowDone             // always

plain:  lda columnWave,y
        clc
        adc mix
        tax
        lda density,x
        sta (ptr),y
        dey
        bpl plain

rowDone:
        lda ptr
        clc
        adc #WIDTH
        sta ptr
        bcc !+
        inc ptr + 1
!:      inc row
        lda row
        cmp #PLASMA_ROWS
        bne nextRow
        rts

// --- Scroller -------------------------------------------------------------------------------------

/// By whole characters: the PET cannot shift the picture.
scroll:
        dec slow
        bne done
        lda #4
        sta slow
        ldx #0
!:      lda screen + SCROLL_ROW * WIDTH + 1,x
        sta screen + SCROLL_ROW * WIDTH,x
        inx
        cpx #WIDTH - 1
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
!:      sta screen + SCROLL_ROW * WIDTH + WIDTH - 1
        inc readText + 1
        bne done
        inc readText + 2
done:   rts

// --- Music ----------------------------------------------------------------------------------------

.const SPEED = 8

/// One voice for everything: melody and bass take turns.
music:
        dec ticks
        bne tail
        lda #SPEED
        sta ticks
        ldx step
        lda melody,x
        beq rest
        sta VIA_TIMER
        lda waves,x
rest:   sta VIA_SHIFT
        inx
        txa
        and #63
        sta step
        rts
tail:   lda ticks
        cmp #2
        bne !+
        lda #0                  // a gap between two notes
        sta VIA_SHIFT
!:      rts

// --- Data -----------------------------------------------------------------------------------------

.encoding "screencode_upper"
title:  .text "   COMMODORE PET 8032      80 COLUMNS      6502 AT 1 MHZ      32 KB      1980   "
.errorif * - title != WIDTH, "The title needs 80 characters"

logo:
        .text "            ######  ######  ######      ######  ######  ######  ######          "
        .text "            ##  ##  ##        ##        ##  ##  ##  ##      ##      ##          "
        .text "            ######  ####      ##        ######  ##  ##   #####  ######          "
        .text "            ##      ##        ##        ##  ##  ##  ##      ##  ##              "
        .text "            ##      ######    ##        ######  ######  ######  ######          "
.errorif * - logo != LOGO_ROWS * WIDTH, "The logo needs 5 x 80 characters"

message:
        .text "HELLO FROM THE PET 8032! THIS PICTURE IS NOTHING BUT TEXT: 2000 CHARACTERS IN BLACK AND GREEN... "
        .text "THE SOUND COMES FROM A SHIFT REGISTER OF THE VIA, EIGHT BITS IN A CIRCLE, AND A TIMER SETS THE PITCH. "
        .text "ITS PIN CB2 IS ALL THE MUSIC THERE IS.          "
        .byte $ff

// From empty to solid and back: the sum of the waves may run over.
.const steps = List().add($20, $2e, $3a, $5b, $66, $7f, $e6, $a0)
density: .fill 256, steps.get(min(7, floor(8 * (0.5 - 0.5 * cos(toRadians(i * 360 / 128))))))
thin:    .fill 256, steps.get(min(1, floor(8 * (0.5 - 0.5 * cos(toRadians(i * 360 / 128))) / 4)))

/// Value of the timer for a note: eight bits per wave, each lasts 2 * (value + 2) cycles.
.function pitch(n) { .return n == 0 ? 0 : round(1000000 / (16 * 440 * pow(2, (n - 69) / 12))) - 2 }
.const tune = List().add(
        60, 0, 67, 0, 72, 71, 67, 64,  60, 0, 69, 0, 72, 69, 65, 0,
        62, 0, 69, 0, 74, 72, 69, 65,  59, 0, 67, 0, 71, 74, 71, 67,
        60, 0, 72, 0, 76, 74, 72, 67,  60, 0, 69, 72, 77, 76, 74, 72,
        62, 0, 74, 72, 69, 65, 69, 74,  67, 71, 74, 79, 77, 74, 71, 67)
melody: .fill 64, pitch(tune.get(i))
waves:  .fill 64, (i & 7) == 0 ? $0f : $1f    // the bass notes sound rounder

.align $100
sine:   .fill 256, round(31.5 + 31.5 * sin(toRadians(i * 360 / 256)))

* = * "Variables" virtual
columnWave: .fill WIDTH, 0
frames:     .byte 0
pictures:   .byte 0
ticks:      .byte 0
slow:       .byte 0
step:       .byte 0
