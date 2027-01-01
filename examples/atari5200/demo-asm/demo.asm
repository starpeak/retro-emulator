// Atari 5200: a title in all hues, a ship that follows the analog stick exactly, a beam for each of the two fire buttons, and the key
// that is pressed on the controller. 16 KB of ROM.
//
// Build: java -jar KickAss.jar demo.asm -binfile -o demo.a52 -debugdump
// The chips are those of the 8-bit computers at other addresses. The BIOS copies some of its variables to them with every picture.

.const SDLSTL = $05             // variables of the BIOS: display list, its switches, colours, sticks
.const SDMCTL = $07
.const PCOLR0 = $08
.const COLOR0 = $0c
.const COLOR4 = $10
.const PADDL0 = $11             // the first stick from left to right, 114 in the middle
.const PADDL1 = $12             // and from the top down
.const VVBLKD = $0204           // our part between two pictures

.const HPOSP0 = $c000
.const HPOSM0 = $c004
.const SIZEM  = $c00c
.const TRIG0  = $c010
.const COLPF0 = $c016
.const PRIOR  = $c01b
.const GRACTL = $c01d
.const CONSOL = $c01f
.const AUDF1  = $e800
.const AUDC1  = $e801
.const AUDCTL = $e808
.const KBCODE = $e809
.const IRQEN  = $e80e
.const SKSTAT = $e80f
.const POKMSK = $00             // what the BIOS takes for IRQEN
.const PMBASE = $d407
.const CHBASE = $d409
.const WSYNC  = $d40a
.const VCOUNT = $d40b
.const NMIEN  = $d40e

.label screen  = $1000
.label objects = $1800          // memory of missiles and players, two lines per byte
.label beams   = objects + $180
.label ship    = objects + $200

.const WIDTH   = 20             // characters in the modes 6 and 7
.const HEIGHT  = 12             // of the ship

* = $80 "Variables" virtual
frames: .byte 0
shipX:  .byte 0
shipY:  .byte 0
fired:  .byte 0                 // bit 0: the first button, bit 1: the second one
key:    .byte 0                 // what stands on it, as on the screen
ptr:    .word 0

.encoding "ascii"
.macro Codes(text) { .fill text.size(), text.charAt(i) - $20 } // the order of the characters on the screen

* = $8000 "Program"
start:
        sei
        cld
        jsr init
        lda #<vertical
        sta VVBLKD
        lda #>vertical
        sta VVBLKD + 1
        lda #$40
        sta NMIEN
        cli

/// Another hue for every few lines of the title.
main:
        lda VCOUNT
        asl
        asl
        asl
        clc
        adc frames
        and #$f0
        ora #$0a
        sta WSYNC
        sta COLPF0
        jmp main

// --- Set up ---------------------------------------------------------------------------------------

init:
        lda #0
        tax
!:      sta screen,x
        sta objects + $100,x
        sta objects + $200,x
        sta objects + $300,x
        inx
        bne !-
        sta frames
        sta key
        sta AUDCTL
        sta fired
        sta POKMSK              // the second button causes an interrupt, for which the BIOS has no routine; the keys are
        sta IRQEN               // read with every picture anyway
        ldx #titleEnd - title - 1
!:      lda title,x
        sta screen,x
        dex
        bpl !-
        lda #<list
        sta SDLSTL
        lda #>list
        sta SDLSTL + 1
        lda #$2e                // display list, players, two lines per byte, normal width
        sta SDMCTL
        lda #>objects
        sta PMBASE
        lda #$f8                // the characters in the BIOS
        sta CHBASE
        lda #3
        sta GRACTL
        sta SKSTAT
        lda #1
        sta PRIOR
        lda #4                  // the first controller, whose sticks have current
        sta CONSOL
        lda #$1a
        sta PCOLR0
        lda #$98
        sta COLOR0 + 1
        lda #$82
        sta COLOR4
        lda #HEIGHT * 2
        sta shipY
        rts

// --- With every picture ---------------------------------------------------------------------------

vertical:
        inc frames
        jsr controls
        jsr drawShip
        jsr drawBeams
        jsr sound
        pla                     // the BIOS has saved the registers
        tay
        pla
        tax
        pla
        rti

/// The stick says where the ship is, not where it goes: 6 is left and above, 220 right and below.
controls:
        lda PADDL0
        lsr
        clc
        adc #67
        sta shipX
        sta HPOSP0
        ldx #0
        lda TRIG0
        bne !+
        inx
!:      lda SKSTAT              // bit 3: 0 with the second button, bit 2: 0 with a key
        and #8
        bne !+
        inx
        inx
!:      stx fired
        lda SKSTAT
        and #4
        bne !+
        lda KBCODE
        lsr
        and #15
        tax
        lda keys,x
        sta key
!:      lda key
        sta screen + keyAt - title
        rts

drawShip:
        ldy shipY               // erase it where it was
        ldx #HEIGHT
        lda #0
!:      sta ship,y
        iny
        dex
        bne !-
        lda PADDL1
        lsr
        lsr
        clc
        adc #52
        sta shipY
        tay
!:      lda shape,x
        sta ship,y
        iny
        inx
        cpx #HEIGHT
        bne !-
        rts

/// Two missiles as beams from the ship upwards.
drawBeams:
        ldx #0
        ldy #0
!:      cpx shipY
        bcs !+
        cpx #44                 // below the text
        bcc !+
        ldy fired
        lda beamDots,y
        bcs draw
!:      lda #0
draw:   sta beams,x
        inx
        bpl !--
        lda shipX
        sta HPOSM0
        clc
        adc #6
        sta HPOSM0 + 1
        rts

/// A tone that becomes lower; the two buttons have different ones.
sound:
        ldx fired
        beq !+
        lda frames
        and #15
        asl
        adc pitch,x
        sta AUDF1
        lda #$a8
        bne set
!:      lda #0
set:    sta AUDC1
        rts

// --- Data -----------------------------------------------------------------------------------------

title:  Codes("    RETRO 5200      ")
        Codes(" MOVE  FIRE  TYPE   ")
        Codes("       KEY: ")
keyAt:  Codes("        ")
titleEnd:

list:   .byte $70, $70, $70
        .byte $47, <screen, >screen
        .byte $70, $06, $20, $06
        .byte $41, <list, >list

shape:  .byte %00011000, %00011000, %00111100, %00111100, %01111110, %01011010, %11011011, %11111111, %11111111, %10111101, %10011001, %00100100
beamDots: .byte 0, %00000010, %00001000, %00001010
pitch:  .byte 0, 30, 70, 50
/// By the number that the POKEY gives to a key.
keys:   Codes("-#0*R987P654S321")

* = $bfe8 "Name"
        Codes("  RETRO  EMULATOR   ") // the BIOS shows it at the start
        .byte $38, $33          // and this is the year
        .word start
