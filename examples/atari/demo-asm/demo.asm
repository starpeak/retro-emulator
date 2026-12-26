// Atari 400, 800, XL and XE: plasma in the 16 hues of the GTIA, four players in front of it, a title whose colour changes with
// every line, a scroller by single colour clocks and music with three voices. Needs 16 KB.
//
// Build: java -jar KickAss.jar demo.asm -binfile -o demo.xex -debugdump
// An XEX file is a list of segments with start and end address. The header stands right before the program and the run address
// right behind it, so the binary file of the assembler is one already.

.const VDSLST = $0200           // vector for display list interrupts
.const VVBLKD = $0224           // ... for the end of the one in the vertical blank
.const SDMCTL = $022f           // the operating system copies these to the chips with every picture
.const SDLSTL = $0230
.const GPRIOR = $026f
.const PCOLR0 = $02c0
.const COLOR0 = $02c4
.const COLOR4 = $02c8
.const ATRACT = $4d
.const HPOSP0 = $d000
.const SIZEP0 = $d008
.const COLPF0 = $d016
.const COLBK  = $d01a
.const PRIOR  = $d01b
.const GRACTL = $d01d
.const AUDF1  = $d200
.const AUDC1  = $d201
.const AUDCTL = $d208
.const SKCTL  = $d20f
.const HSCROL = $d404
.const PMBASE = $d407
.const WSYNC  = $d40a
.const NMIEN  = $d40e
.const SETVBV = $e45c
.const XITVBV = $e462

.label list    = $2c00          // display list, within 1 KB
.label field   = $3000          // the plasma, 40 bytes per row
.label players = $3800          // memory of the players, two lines per byte

.const ROWS      = 36
.const ROW_LINES = 4
.const BALLS     = 4
.const BALL_ROWS = 14
.const TOP       = 30           // of the balls, in the memory of a player

.const ptr    = $80
.const row    = $82
.const mix    = $83
.const count  = $84
.const ball   = $85
.label textAt = $86             // the address of the scroller in the display list
.const ptr2   = $88

.encoding "ascii"
.macro Codes(text) { .fill text.size(), text.charAt(i) - $20 } // the order of the characters on the screen

* = $2000 - 6 "Header"
        .word $ffff, start, end - 1

* = $2000 "Program"
start:
        jsr init
        lda #7                  // our part of the vertical blank, behind that of the system
        ldy #<picture
        ldx #>picture
        jsr SETVBV
        lda #$c0
        sta NMIEN

/// The picture is computed here, everything with a fixed time is in the interrupts.
main:
        jsr plasma
        inc pictures
        jmp main

// --- Set up ---------------------------------------------------------------------------------------

init:
        lda #0
        sta frames
        sta pictures
        sta phaseX
        sta phaseY
        sta step
        sta AUDCTL
        ldx #0
!:      sta players + $200,x
        sta players + $300,x
        inx
        bne !-
        lda #3
        sta SKCTL
        sta GRACTL              // players and missiles from memory
        lda #1
        sta ticks
        lda #7
        sta fine
        lda #>players
        sta PMBASE
        lda #$2e                // display list, players, two lines per byte, normal width
        sta SDMCTL
        lda #1                  // players in front of everything
        sta GPRIOR
        lda #0
        sta COLOR4
        lda #$1c
        sta COLOR0
        ldx #BALLS - 1
!:      lda ballColours,x
        sta PCOLR0,x
        lda #1
        sta SIZEP0,x            // twice as wide
        lda #TOP
        sta ballY,x
        dex
        bpl !-
        jsr buildList
        lda #<titleLines
        sta VDSLST
        lda #>titleLines
        sta VDSLST + 1
        lda #<list
        sta SDLSTL
        lda #>list
        sta SDLSTL + 1
        rts

/// Every row of the plasma is shown four times: an instruction with an address for each line.
buildList:
        ldx #listHeadEnd - listHead - 1
!:      lda listHead,x
        sta list,x
        dex
        bpl !-
        lda #<(list + listHeadEnd - listHead)
        sta ptr
        lda #>(list + listHeadEnd - listHead)
        sta ptr + 1
        ldx #0
nextRow:
        lda #ROW_LINES
        sta count
nextLine:
        ldy #0
        lda #$4f                // 40 bytes with an address
        cpx #ROWS - 1
        bne !+
        lda count
        cmp #1
        bne plain
        lda #$cf                // the last line calls the interrupt below
        jmp !+
plain:  lda #$4f
!:      sta (ptr),y
        iny
        lda rowLow,x
        sta (ptr),y
        iny
        lda rowHigh,x
        sta (ptr),y
        lda ptr
        clc
        adc #3
        sta ptr
        bcc !+
        inc ptr + 1
!:      dec count
        bne nextLine
        inx
        cpx #ROWS
        bne nextRow
        ldy #listTailEnd - listTail - 1
!:      lda listTail,y
        sta (ptr),y
        dey
        bpl !-
        lda ptr                 // where the address of the scroller is
        clc
        adc #2
        sta textAt
        lda ptr + 1
        adc #0
        sta textAt + 1
        rts

listHead:
        .byte $70, $70, $f0     // 24 empty lines, then the first interrupt
        .byte $47, <title, >title
        .byte $f0               // the second one
listHeadEnd:
listTail:
        .byte $70
        .byte $57, <message, >message
        .byte $41, <list, >list
listTailEnd:

// --- Plasma ---------------------------------------------------------------------------------------

plasma:
        ldx #39
        lda phaseX
        sta mix
!:      ldy mix
        lda sine,y
        sta across,x
        tya
        clc
        adc #5
        sta mix
        dex
        bpl !-
        lda #0
        sta row
plasmaRow:
        ldx row
        lda rowLow,x
        sta store + 1
        lda rowHigh,x
        sta store + 2
        txa
        asl
        asl
        asl
        adc phaseY
        tay
        lda sine,y
        ldy phaseX
        clc
        adc sine,y
        sta add + 1
        ldx #39
!:      lda across,x
        clc
add:    adc #0
        tay
        lda hues,y
store:  sta field,x
        dex
        bpl !-
        inc row
        lda row
        cmp #ROWS
        bne plasmaRow
        rts

// --- Interrupts -----------------------------------------------------------------------------------

/// With every picture, after the operating system has done its part.
picture:
        cld
        inc frames
        lda #0
        sta ATRACT              // no screen saver
        lda #<titleLines
        sta VDSLST
        lda #>titleLines
        sta VDSLST + 1
        inc phaseX
        lda phaseY
        clc
        adc #3
        sta phaseY
        jsr scroll
        jsr moveBalls
        jsr music
        jmp XITVBV

/// The title: another colour with each of its 16 lines.
titleLines:
        pha
        txa
        pha
        ldx #15
!:      txa
        asl
        asl
        clc
        adc frames
        and #$f0
        ora titleLight,x
        sta WSYNC
        sta COLPF0
        dex
        bpl !-
        lda #<plasmaBegin
        sta VDSLST
        lda #>plasmaBegin
        sta VDSLST + 1
        pla
        tax
        pla
        rti

plasmaBegin:
        pha
        lda #$c1                // 80 pixels per line, each with one of 16 hues
        sta WSYNC
        sta PRIOR
        lda #$06                // their brightness
        sta COLBK
        lda #<plasmaEnd
        sta VDSLST
        lda #>plasmaEnd
        sta VDSLST + 1
        pla
        rti

plasmaEnd:
        pha
        lda #1
        sta WSYNC
        sta PRIOR
        lda #0
        sta COLBK
        lda #$9c
        sta COLPF0
        pla
        rti

// --- Scroller -------------------------------------------------------------------------------------

/// The fine scroll moves by one colour clock; after eight of them ANTIC starts one character later.
scroll:
        dec fine
        bpl setFine
        lda #7
        sta fine
        ldy #0
        lda (textAt),y
        clc
        adc #1
        sta (textAt),y
        iny
        lda (textAt),y
        adc #0
        sta (textAt),y
        cmp #>messageEnd
        bne setFine
        dey
        lda (textAt),y
        cmp #<messageEnd
        bne setFine
        lda #<message
        sta (textAt),y
        iny
        lda #>message
        sta (textAt),y
setFine:
        lda fine
        sta HSCROL
        rts

// --- Balls ----------------------------------------------------------------------------------------

moveBalls:
        ldx #BALLS - 1
nextBall:
        stx ball
        lda playerLow,x
        sta ptr2
        lda playerHigh,x
        sta ptr2 + 1
        ldy ballY,x             // erase it where it was
        ldx #BALL_ROWS
        lda #0
!:      sta (ptr2),y
        iny
        dex
        bne !-
        ldx ball
        lda frames              // left and right
        clc
        adc ballPhase,x
        tay
        lda ballX,y
        sta HPOSP0,x
        lda frames              // up and down, a little faster
        asl
        clc
        adc ballPhase,x
        tay
        lda jump,y
        sta ballY,x
        tay
        ldx #0
!:      lda ballShape,x
        sta (ptr2),y
        iny
        inx
        cpx #BALL_ROWS
        bne !-
        ldx ball
        dex
        bpl nextBall
        rts

// --- Music ----------------------------------------------------------------------------------------

.const TICKS = 6                // pictures per step

/// Bass, broken chords and a melody; every voice fades by itself.
music:
        ldx #2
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
        lda bass,x
        beq !+
        sta tone
        lda #12
        sta loud
!:      lda chords,x
        sta tone + 1
        lda #8
        sta loud + 1
        lda melody,x
        beq !+
        sta tone + 2
        lda #14
        sta loud + 2
!:      inx
        txa
        and #63
        sta step
sound:
        ldx #2
        ldy #4
!:      lda tone,x
        sta AUDF1,y
        lda loud,x
        lsr
        ora #$a0                // a pure tone
        sta AUDC1,y
        dey
        dey
        dex
        bpl !-
        rts

// --- Data -----------------------------------------------------------------------------------------

frames:   .byte 0
pictures: .byte 0
phaseX:   .byte 0
phaseY:   .byte 0
fine:     .byte 0
ticks:    .byte 0
step:     .byte 0
tone:     .fill 3, 0
loud:     .fill 3, 0
ballY:    .fill BALLS, 0
across:   .fill 40, 0

rowLow:     .fill ROWS, <(field + i * 40)
rowHigh:    .fill ROWS, >(field + i * 40)
playerLow:  .fill BALLS, <(players + $200 + i * $80)
playerHigh: .fill BALLS, >(players + $200 + i * $80)

ballColours: .byte $1e, $5c, $9c, $cc
ballPhase:   .fill BALLS, i * 64
ballShape:   .byte %00111100, %01111110, %01101111, %11011111, %11011111, %11111111, %11111111
             .byte %11111111, %11111111, %11111111, %11111111, %01111110, %01111110, %00111100
titleLight:  .byte 4, 6, 8, 10, 12, 14, 14, 14, 14, 14, 14, 12, 10, 8, 6, 4

.align $100
sine:   .fill 256, round(40 + 40 * sin(toRadians(i * 360 / 256)))
/// Two pixels per byte; between two hues they differ. Hue 0 would be grey.
.function hue(i) { .return 1 + mod(floor(i / 8), 15) }
hues:   .fill 256, hue(i) * 16 + hue(i + 4)
ballX:  .fill 256, round(120 + 64 * sin(toRadians(i * 360 / 256)))
jump:   .fill 256, round(TOP + 55 - 55 * abs(sin(toRadians(i * 360 / 256))))

/// The divider for a note, 0 is the A above middle C.
.function note(n) { .return round(63337 / (2 * 440 * pow(2, n / 12))) - 1 }
.var roots = List().add(-12, -16, -21, -14)                             // A minor, F, C, G
.var thirds = List().add(3, 4, 4, 4)
.var tune = List().add(12,-1,-1,10, 12,-1,15,-1, 17,-1,15,-1, 12,-1,8,-1, 7,-1,-1,10, 12,-1,10,-1, 14,-1,10,-1, 7,-1,5,-1
                 , 12,-1,-1,15, 19,-1,17,-1, 20,-1,17,-1, 15,-1,12,-1, 19,-1,15,-1, 12,-1,10,-1, 14,-1,17,-1, 14,-1,10,-1)
bass:   .for (var i = 0; i < 64; i++) .byte mod(i, 4) == 0 || mod(i, 8) == 6 ? note(roots.get(mod(floor(i / 8), 4))) : 0
chords: .for (var i = 0; i < 64; i++) {
          .var root = roots.get(mod(floor(i / 8), 4)) + 12
          .byte note(root + List().add(0, thirds.get(mod(floor(i / 8), 4)), 7, 12).get(mod(i, 4)))
        }
melody: .for (var i = 0; i < 64; i++) .byte tune.get(i) < 0 ? 0 : note(tune.get(i))

title:  Codes("   RETRO EMULATOR   ")
message:
        Codes("                        ")
        Codes("THE ATARI 8-BIT COMPUTERS IN VS CODE ... ANTIC READS A DISPLAY LIST, THE GTIA PAINTS 16 HUES, ")
        Codes("FOUR PLAYERS JUMP IN FRONT OF THEM AND POKEY PLAYS ... SET A BREAKPOINT AND LOOK HOW IT IS DONE ... ")
messageEnd:
        Codes("                        ")
end:

* = end "Run address"
        .word $02e0, $02e1, start
