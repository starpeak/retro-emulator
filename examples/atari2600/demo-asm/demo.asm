// Atari 2600: an evening sky whose colour changes every four lines, a mountain range from the playfield, a saucer that the joystick moves
// and a star that it has to catch. 4 KB of ROM, and of the 128 bytes of RAM a few.
//
// Build: java -jar KickAss.jar demo.asm -binfile -o demo.a26 -debugdump
// There is no memory for a picture: the program writes the registers of the TIA anew for every line, just before the beam gets there.

.const VSYNC  = $00
.const VBLANK = $01
.const WSYNC  = $02             // the CPU waits for the end of the line
.const NUSIZ0 = $04
.const COLUP0 = $06
.const COLUP1 = $07
.const COLUPF = $08
.const COLUBK = $09
.const CTRLPF = $0a
.const PF0    = $0d
.const PF1    = $0e
.const PF2    = $0f
.const RESP0  = $10             // writing it puts the player where the beam is
.const AUDC0  = $15
.const AUDF0  = $17
.const AUDV0  = $19
.const GRP0   = $1b
.const GRP1   = $1c
.const HMP0   = $20
.const HMOVE  = $2a
.const CXCLR  = $2c
.const CXPPMM = $37             // bit 7: the players have touched each other
.const INPT4  = $3c             // bit 7: 0 while the button is pressed
.const SWCHA  = $0280
.const INTIM  = $0284
.const TIM64T = $0296

.const LINES  = 192
.const GROUND = 40              // the last lines belong to the mountains
.const SHAPE  = 16              // height of saucer and star, two lines per byte
.const LEFT   = 8
.const RIGHT  = 140
.const TOP    = LINES - 4       // lines are counted downwards to 0
.const BOTTOM = GROUND + SHAPE + 4

* = $80 "RAM" virtual
frames:  .byte 0
saucerX: .byte 0
saucerY: .byte 0
starX:   .byte 0
starY:   .byte 0
score:   .byte 0
tone:    .byte 0                // pictures that the sound goes on
random:  .byte 0

* = $f000 "Program"
start:
        sei
        cld
        ldx #0
        txa
!:      dex                     // RAM and chips to 0, the stack to its top
        txs
        pha
        bne !-
        jsr init

picture:
        lda #2                  // three lines of VSYNC begin the picture
        sta VBLANK
        sta VSYNC
        sta WSYNC
        sta WSYNC
        sta WSYNC
        lda #0
        sta VSYNC
        lda #43                 // 37 lines above the picture: time to compute
        sta TIM64T
        jsr logic
        jsr place
!:      lda INTIM
        bne !-
        sta WSYNC
        sta VBLANK
        jsr draw
        lda #2
        sta VBLANK
        ldx #30                 // and 30 below it
!:      sta WSYNC
        dex
        bne !-
        jmp picture

// --- What happens ---------------------------------------------------------------------------------

init:
        lda #76
        sta saucerX
        lda #110
        sta saucerY
        lda #$5a
        sta random
        lda #1
        sta CTRLPF              // the right half of the playfield is the mirror of the left one
        lda #$c4
        sta COLUPF
        jmp newStar

/// Moves the saucer, and finds out whether it has the star.
logic:
        inc frames
        lda SWCHA               // a bit is 0 while the stick is in its direction
        asl
        bcs !+
        ldx saucerX
        cpx #RIGHT
        bcs !+
        inc saucerX
!:      asl
        bcs !+
        ldx saucerX
        cpx #LEFT + 1
        bcc !+
        dec saucerX
!:      asl
        bcs !+
        ldx saucerY
        cpx #BOTTOM + 1
        bcc !+
        dec saucerY
!:      asl
        bcs !+
        ldx saucerY
        cpx #TOP
        bcs !+
        inc saucerY
!:      bit CXPPMM
        bpl !+
        inc score
        lda #24
        sta tone
        jsr newStar
!:      sta CXCLR
        jsr sound
        lda #$1e
        sta COLUP1
        lda #$46
        bit INPT4
        bmi !+
        lda frames              // with the button it shines
        ora #$08
!:      sta COLUP0
        rts

newStar:
        jsr shuffle
        and #$7f
        clc
        adc #LEFT
        sta starX
        jsr shuffle
        and #$7f
        clc
        adc #BOTTOM
        cmp #TOP
        bcc !+
        sbc #64
!:      sta starY
        rts

/// A random number in A, never 0.
shuffle:
        lda random
        lsr
        bcc !+
        eor #$b4
!:      sta random
        rts

/// Three notes upwards for a star.
sound:
        ldx tone
        beq !+
        dec tone
        lda #4
        sta AUDC0
        txa
        lsr
        lsr
        lsr
        tay
        lda notes,y
        sta AUDF0
        ldx #10
!:      stx AUDV0
        rts

// --- The picture ----------------------------------------------------------------------------------

/// Where the players are: a loop of 15 dots until RESP0, the rest by HMOVE.
place:
        lda saucerX
        ldx #0
        jsr placeOne
        lda starX
        inx
        jsr placeOne
        sta WSYNC
        sta HMOVE
        rts

placeOne:
        sta WSYNC
        sec
!:      sbc #15
        bcs !-
        eor #7
        asl
        asl
        asl
        asl
        sta HMP0,x
        sta RESP0,x
        rts

/// Two lines for every pass: in the first one the sky and the saucer, in the second one the star and the mountains.
draw:
        ldx #LINES
line:
        txa                     // the saucer
        sec
        sbc saucerY
        adc #SHAPE - 1          // the carry is clear above it and set below
        bcs !+
        lda #0
        beq first
!:      lsr
        tay
        lda saucer,y
first:
        sta WSYNC
        sta GRP0
        txa
        lsr
        lsr
        tay
        lda sky,y
        sta COLUBK
        txa                     // the star
        sec
        sbc starY
        adc #SHAPE - 1
        bcs !+
        lda #0
        beq second
!:      lsr
        tay
        lda star,y
second:
        sta WSYNC
        sta GRP1
        cpx #GROUND
        bcs !+
        txa
        lsr
        tay
        lda ridge0,y
        sta PF0
        lda ridge1,y
        sta PF1
        lda ridge2,y
        sta PF2
!:      dex
        dex
        bne line
        stx GRP0
        stx GRP1
        sta WSYNC
        stx PF0
        stx PF1
        stx PF2
        stx COLUBK
        rts

// --- Data -----------------------------------------------------------------------------------------

* = $fe00 "Data"
saucer: .byte %00111100, %11111111, %10101011, %11111111, %01111110, %00100100, %00111100, %00011000
star:   .byte %10000001, %01000010, %00111100, %01111110, %01111110, %00111100, %01000010, %10000001
notes:  .byte 11, 14, 18, 23
/// From the horizon upwards, four lines each.
sky:    .byte $2e, $2e, $2e, $2e, $2e, $2e, $2e, $2e, $2e, $2c, $2c, $2a, $3a, $3a, $38, $38, $36, $46, $46, $44, $44, $54, $54, $52
        .byte $52, $62, $62, $60, $60, $70, $70, $72, $72, $82, $82, $82, $80, $80, $80, $80, $90, $90, $90, $90, $00, $00, $00, $00, $00

// The mountains from below; PF0 and PF2 are shown from bit 0 on, PF1 from bit 7 on.
.function ridge(row, column) {
        .return row < 9 + 6 * sin(column * 0.55) + 3 * sin(column * 1.7)
}
.function pf(row, first, count, step) {
        .var value = 0
        .for (var i = 0; i < count; i++) .if (ridge(row, first + i)) .eval value = value | (step > 0 ? 1 << (8 - count + i) : $80 >> i)
        .return value
}
ridge0: .fill GROUND / 2, pf(i, 0, 4, 1)
ridge1: .fill GROUND / 2, pf(i, 4, 8, -1)
ridge2: .fill GROUND / 2, pf(i, 12, 8, 1)

* = $fffc "Vectors"
        .word start
        .word start
