// Atari 7800: a double helix of 26 balls in front of a sky with a colour of its own in every line. Left and right on the joystick
// change how fast it turns, button 1 holds it, button 2 changes its colours. 16 KB of ROM.
//
// Build: java -jar KickAss.jar demo.asm -binfile -o demo.a78 -debugdump
// An A78 file begins with a header of 128 bytes, which stands right before the cartridge here.

.const INPTCTRL = $01
.const INPT0    = $08           // bit 7: button 2 of the first joystick
.const INPT1    = $09           // bit 7: button 1
.const AUDC0    = $15
.const AUDF0    = $17
.const AUDV0    = $19
.const BACKGRND = $20
.const P0C1     = $21
.const WSYNC    = $24
.const P1C1     = $25
.const MSTAT    = $28           // bit 7: between two pictures
.const DPPH     = $2c
.const DPPL     = $30
.const CTRL     = $3c
.const SWCHA    = $0280
.const SWCHB    = $0282
.const CTLSWB   = $0283

.const ZONES      = 13          // with balls, 16 lines each
.const BALL_BYTES = 4           // 16 dots
.const SKY_LINES  = 224         // to the end of the last ball; the lines below keep the last colour
.const SETS       = 3           // of colours

.label lists = $1800            // for every zone the list of its objects, 16 bytes apart

* = $80 "Variables" virtual
frames:  .byte 0
angle:   .byte 0
speed:   .byte 0
colours: .byte 0                // which of the sets
held:    .byte 0                // the stick or button 2 in the picture before
zone:    .byte 0
list:    .word 0
step:    .byte 0
ticks:   .byte 0
loud:    .byte 0, 0

* = $c000 - 128 "Header"
        .byte 1
        .text "ATARI7800"
        .fill 7, 0
        .text "RETRO EMULATOR DEMO"
        .fill 32 - 19, 0
        .byte 0, 0, $40, 0      // size of the cartridge
        .byte 0, 0              // no banks, no POKEY
        .byte 1, 1              // two joysticks
        .byte 0                 // NTSC
        .fill 100 - 58, 0
        .text "ACTUAL CART DATA STARTS HERE"

// MARIA reads the lowest line of an object at the address in its list and every line above it 256 bytes further on.
* = $c000 "Ball"
.encoding "ascii"
.function dot(x, y) {
        .var dx = x - 7.5
        .var dy = y - 7.5
        .if (sqrt(dx * dx + dy * dy) > 7.8) .return 0
        .var light = sqrt((dx + 3) * (dx + 3) + (dy + 3) * (dy + 3))
        .return light < 3 ? 3 : light < 8 ? 2 : 1
}
.for (var line = 0; line < 16; line++) {
        .for (var b = 0; b < BALL_BYTES; b++) {
                .var value = 0
                .for (var x = 0; x < 4; x++) .eval value = value * 4 + dot(b * 4 + x, 15 - line)
                .byte value
        }
        .if (line < 15) .fill 256 - BALL_BYTES, 0
}

* = $d000 "Program"
start:
        sei
        cld
        ldx #$ff
        txs
        lda #$07                // the chips of the 7800, and no more changes
        sta INPTCTRL
        lda #0
        sta CTRL
        tax
!:      sta $40,x               // variables
        inx
        cpx #$a0
        bne !-
        jsr init

/// The picture is shown by MARIA alone; the CPU only changes the colour of the background while it runs. Moving the balls
/// takes longer than the 20 lines between two pictures, so it begins right below the last ball.
picture:
        jsr controls
        jsr helix
        jsr music
        inc frames
!:      bit MSTAT
        bpl !-
!:      bit MSTAT
        bmi !-
        ldx #0
!:      lda sky,x
        sta WSYNC
        sta BACKGRND
        inx
        cpx #SKY_LINES
        bne !-
        jmp picture

// --- Set up ---------------------------------------------------------------------------------------

init:
        lda #$14                // two buttons for each joystick
        sta CTLSWB
        lda #0
        sta SWCHB
        lda #2
        sta speed
        lda #1
        sta ticks
        jsr setColours
        jsr helix
        lda #<zoneList
        sta DPPL
        lda #>zoneList
        sta DPPH
!:      bit MSTAT               // switch on between two pictures
        bpl !-
        lda #$40
        sta CTRL
        rts

setColours:
        ldy colours
        ldx #0
!:      lda front,y
        sta P0C1,x
        lda back,y
        sta P1C1,x
        iny
        inx
        cpx #3
        bne !-
        rts

// --- Joystick -------------------------------------------------------------------------------------

controls:
        ldx #0                  // what is pressed now: 1 right, 2 left, 4 button 2
        lda SWCHA
        bmi !+
        inx
!:      asl
        bmi !+
        inx
        inx
!:      bit INPT0
        bpl !+
        txa
        ora #4
        tax
!:      txa
        cmp held                // only once for each press
        beq done
        sta held
        lsr
        bcc !+
        ldy speed
        cpy #8
        beq !+
        inc speed
!:      lsr
        bcc !+
        ldy speed
        cpy #$f8
        beq !+
        dec speed
!:      lsr
        bcc done
        lda colours
        clc
        adc #3
        cmp #SETS * 3
        bcc !+
        lda #0
!:      sta colours
        jsr setColours
done:
        bit INPT1
        bmi !+
        lda angle
        clc
        adc speed
        sta angle
!:      rts

// --- Helix ----------------------------------------------------------------------------------------

/// Two balls for every zone, opposite to each other. The one in front comes last in the list and covers the other one.
helix:
        lda #0
        sta zone
        lda #<lists
        sta list
        lda #>lists
        sta list + 1
        lda angle
nextZone:
        pha
        tax
        ldy #0
        cmp #$80                // the first strand is in front in one half of the turn
        bcc !+
        lda across,x
        jsr farBall
        txa
        eor #$80
        tax
        lda across,x
        jsr nearBall
        jmp finish
!:      txa
        eor #$80
        tax
        lda across,x
        jsr farBall
        txa
        eor #$80
        tax
        lda across,x
        jsr nearBall
finish:
        iny                     // the end of the list: a second byte of 0
        lda #0
        sta (list),y
        lda list
        clc
        adc #16
        sta list
        pla
        clc
        adc #11                 // how far the strand turns from zone to zone
        inc zone
        ldy zone
        cpy #ZONES
        bne nextZone
        rts

farBall:
        pha
        lda #$20 | (32 - BALL_BYTES) // palette 1
        bne ball
nearBall:
        pha
        lda #32 - BALL_BYTES    // palette 0
/// An object in the list: address, palette with width, position.
ball:
        pha
        lda #<$c000
        sta (list),y
        iny
        pla
        sta (list),y
        iny
        lda #>$c000
        sta (list),y
        iny
        pla
        sta (list),y
        iny
        rts

// --- Music ----------------------------------------------------------------------------------------

.const TICKS = 9                // pictures per step

music:
        ldx #1                  // both voices fade
!:      lda loud,x
        beq !+
        dec loud,x
!:      dex
        bpl !--
        dec ticks
        bne sound
        lda #TICKS
        sta ticks
        ldx step
        lda melody,x
        sta AUDF0
        lda #8
        sta loud
        lda bass,x
        beq !+
        sta AUDF0 + 1
        lda #10
        sta loud + 1
!:      inx
        txa
        and #15
        sta step
sound:
        lda #4                  // a pure tone
        sta AUDC0
        lda #6                  // a deep one
        sta AUDC0 + 1
        lda loud
        sta AUDV0
        lda loud + 1
        sta AUDV0 + 1
        rts

// --- Data -----------------------------------------------------------------------------------------

* = $e000 "Data"
across: .fill 256, round(72 + 56 * cos(toRadians(i * 360 / 256)))
sky:    .fill SKY_LINES, $80 + floor(i / 56) * $10 + floor(mod(i, 56) / 7)
.align $100
/// A zone: number of lines - 1, address of its list with the high byte first.
zoneList:
        .byte 15, >nothing, <nothing
        .for (var i = 0; i < ZONES; i++) .byte 15, >(lists + i * 16), <(lists + i * 16)
        .byte 15, >nothing, <nothing
        .byte 2, >nothing, <nothing
nothing: .byte 0, 0
front:  .byte $44, $48, $4f,  $c4, $c8, $cf,  $14, $18, $1f
back:   .byte $12, $16, $1a,  $62, $66, $6a,  $a2, $a6, $aa
melody: .byte 11, 14, 18, 23, 18, 14, 11, 14, 12, 15, 19, 24, 19, 15, 12, 15
bass:   .byte 15, 0, 0, 0, 15, 0, 0, 0, 20, 0, 0, 0, 20, 0, 23, 0

interrupt:
        rti

* = $fff8 "Vectors"
        .byte $ff, $c7          // region, and where the cartridge begins
        .word interrupt, start, interrupt
