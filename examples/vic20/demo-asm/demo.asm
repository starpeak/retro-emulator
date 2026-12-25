// VIC-20 without memory expansion: raster bars, a logo in changing colours, a scroller by single pixels and
// music with all four voices. Everything fits into 3.5 KB.
//
// Build: java -jar KickAss.jar demo.asm -debugdump

.const VIC_COLUMNS = $9002
.const VIC_BASE    = $9005      // addresses of screen and character set
.const VIC_BASS    = $900a      // then alto, soprano, noise
.const VIC_VOLUME  = $900e
.const VIC_COLOUR  = $900f      // background, bit 3: not reversed, border
.const VIA_LOW     = $9124      // timer 1 of VIA 2: counts the cycles of one picture
.const VIA_HIGH    = $9125
.const VIA_CONTROL = $912b
.const VIA_ENABLE  = $912e

.const FRAME  = 312 * 71        // cycles of a PAL picture
.const WIDTH  = 22
.const screen = $1e00
.const colour = $9600
.const chars  = $1800           // up to the screen there is room for 192 characters
.const romChars = $8000

.const SCROLL = 64              // first of the characters that the scroller draws into
.const BLOCK  = 96
.const LOGO_ROW   = 3
.const BARS_ROW   = 11
.const SCROLL_ROW = 20
.const BAR_LINES  = 64
.const BARS       = 3
.const BAR_HEIGHT = 9

.const ptr = $fb

* = $1001 "BASIC start"
BasicUpstart(start)

* = $1010 "Program"
start:
        sei
        lda #$7f                // no interrupts at all: the raster bars need every cycle
        sta VIA_ENABLE
        sta $911e
        jsr init
        jsr syncTimer

frame:
        jsr waitBars
        jsr showBars
        // The rest of the picture is time for everything else.
        jsr music
        jsr buildBars
        jsr colourLogo
        jsr scroll              // last, when the beam has passed that row
        inc frames
        jmp frame

// --- Raster bars ----------------------------------------------------------------------------------

.const BARS_LINE = 76 + BARS_ROW * 8        // first raster line
.const BARS_TIME = FRAME - (BARS_LINE - 2) * 71
.const READ_AT   = $f5          // the timer when VIA_LOW is read without delay
.const MARGIN    = 21

/// Returns at the same cycle of the picture every time.
waitBars:
        lda #>BARS_TIME
!:      cmp VIA_HIGH            // the next picture has to begin first
        bcs !-
!:      cmp VIA_HIGH            // late by up to six cycles
        bcc !-
        lda #READ_AT            // how late, 0 to 6 cycles
        sec
        sbc VIA_LOW
        sta delay + 1
        clv
delay:  bvc *
        .byte $a9, $a9, $a9, $a9, $a9, $a9, $a5, $ea   // one cycle less for each byte that is skipped
        ldx #MARGIN             // on to the end of the raster line
!:      dex
        bne !-
        rts

/// One colour per raster line: 71 cycles.
showBars:
        ldy #0
!:      lda bars,y              // 4
        sta VIC_COLOUR          // 4
        ldx #10                 // 2
wait:   dex                     // 10 * 5 - 1
        bne wait
        nop                     // 5
        bit $00
        iny                     // 2
        cpy #BAR_LINES          // 2
        bne !-                  // 3
        .errorif floor(showBars / 256) != floor(* / 256), "The loop crosses a page and would be too slow"
        lda #$08
        sta VIC_COLOUR
        rts

// --- Set up ---------------------------------------------------------------------------------------

init:
        ldx #0
!:      lda romChars,x          // letters and digits from the ROM
        sta chars,x
        lda romChars + $100,x
        sta chars + $100,x
        lda #0
        sta chars + $200,x      // the characters of the scroller start empty
        lda #' '
        sta screen,x
        sta screen + $100,x
        lda #1
        sta colour,x
        sta colour + $100,x
        inx
        bne !-

        ldx #7
        lda #$ff
!:      sta chars + BLOCK * 8,x
        dex
        bpl !-

        ldx #WIDTH - 1
!:      txa
        clc
        adc #SCROLL
        sta screen + SCROLL_ROW * WIDTH,x
        lda scrollColours,x
        sta colour + SCROLL_ROW * WIDTH,x
        lda title,x
        sta screen + 9 * WIDTH,x
        lda #3
        sta colour + 9 * WIDTH,x
        dex
        bpl !-

        ldx #logoEnd - logo - 1 // one bit per block
!:      lda logo,x
        cmp #'#'
        bne empty
        lda #BLOCK
        sta screen + LOGO_ROW * WIDTH,x
empty:  dex
        bpl !-

        lda #$fe                // screen $1e00, characters $1800
        sta VIC_BASE
        lda #$08
        sta VIC_COLOUR
        lda #<message
        sta textLow
        lda #>message
        sta textHigh
        lda #0
        sta step
        sta frames
        sta shift
        lda #1
        sta ticks
        rts

/// The timer runs exactly as long as a picture. So its value says where the raster beam is.
syncTimer:
        lda #$40
        sta VIA_CONTROL
        lda #<(FRAME - 2)
        sta $9126
!:      lda $9004               // wait for the top of the picture
        bne !-
!:      lda $9004
        cmp #1
        bne !-
        lda #>(FRAME - 2)
        sta VIA_HIGH            // starts it
        rts

// --- Colours --------------------------------------------------------------------------------------

/// Three bars that swing past each other.
buildBars:
        ldx #BAR_LINES - 1
        lda #$08
!:      sta bars,x
        dex
        bpl !-
        ldx #BARS - 1
nextBar:
        txa
        asl
        asl
        asl
        asl
        asl
        clc
        adc frames
        tay
        lda sine,y
        tay
        lda barStart,x
        stx saveX
        tax
        lda #BAR_HEIGHT
        sta count
!:      lda barColours,x
        sta bars,y
        inx
        iny
        dec count
        bne !-
        ldx saveX
        dex
        bpl nextBar
        rts

/// Every column of the logo has the colour of its left neighbour a moment later.
colourLogo:
        lda frames
        and #3
        bne done
        ldy #WIDTH - 1
nextColumn:
        tya
        clc
        adc logoPhase
        and #7
        tax
        lda logoColours,x
        .for (var row = 0; row < 5; row++) sta colour + (LOGO_ROW + row) * WIDTH,y
        dey
        bpl nextColumn
        inc logoPhase
done:   rts

// --- Scroller -------------------------------------------------------------------------------------

/// The VIC cannot shift the picture, so the bits move through 23 characters; the last one is not visible.
scroll:
        dec shift
        bpl move
        lda #7
        sta shift
        ldy #0
        lda textLow
        sta ptr
        lda textHigh
        sta ptr + 1
        lda (ptr),y
        cmp #$ff
        bne nextLetter
        lda #<message
        sta textLow
        lda #>message
        sta textHigh
        lda #' '
        bne draw
nextLetter:
        inc textLow
        bne draw
        inc textHigh
draw:   sta ptr                 // times eight
        lda #0
        sta ptr + 1
        asl ptr
        asl ptr
        asl ptr
        rol ptr + 1
        lda ptr + 1
        ora #>chars
        sta ptr + 1
        ldy #7
!:      lda (ptr),y
        sta chars + (SCROLL + WIDTH) * 8,y
        dey
        bpl !-
move:   ldx #7
!:      asl chars + (SCROLL + WIDTH) * 8,x
        .for (var i = WIDTH - 1; i >= 0; i--) rol chars + (SCROLL + i) * 8,x
        dex
        bmi !+
        jmp !-
!:      rts

// --- Music ----------------------------------------------------------------------------------------

.const SPEED = 7

/// Bass, chords, melody and a noise drum; 64 steps of 7 pictures.
music:
        dec ticks
        bne fade
        lda #SPEED
        sta ticks
        lda step
        and #63
        tax
        lsr
        lsr
        lsr
        lsr
        tay                     // chord
        txa
        and #1
        beq !+
        lda #0                  // the bass plays every second step
        beq bass
!:      lda bassNotes,y
bass:   sta VIC_BASS
        tya
        asl
        asl
        sta ptr
        txa
        and #3
        ora ptr
        tay
        lda chords,y
        sta VIC_BASS + 1
        lda melody,x
        beq !+
        sta VIC_BASS + 2
!:      txa
        and #7
        cmp #4
        beq snare
        cmp #0
        bne quiet
        lda #$90
        bne drum
snare:  lda #$f0
drum:   sta VIC_BASS + 3
quiet:  lda #12
        sta VIC_VOLUME
        inc step
        rts
fade:   lda ticks
        cmp #SPEED - 2
        bne !+
        lda #0
        sta VIC_BASS + 3
!:      lda VIC_VOLUME
        cmp #7
        beq !+
        dec VIC_VOLUME
!:      rts

// --- Data -----------------------------------------------------------------------------------------

.encoding "screencode_upper"
title:  .text " FOUR VOICES 3.5 KB   "
logo:
        .text "  # # # ###  ### ###  "
        .text "  # # # #      # # #  "
        .text "  # # # #    ### # #  "
        .text "  # # # #    #   # #  "
        .text "   #  # ###  ### ###  "
logoEnd:
message:
        .text "HELLO FROM THE VIC-20 OF 1981! 5 KB OF RAM, 22 COLUMNS, NO SPRITES AND NO FINE SCROLLING. "
        .text "SO THIS TEXT IS SHIFTED BIT BY BIT THROUGH 22 CHARACTERS, AND THE BARS ARE 64 COLOURS IN 64 RASTER LINES. "
        .text "SET A BREAKPOINT AT SCROLL AND HAVE A LOOK...      "
        .byte $ff

logoColours:   .byte 2, 2, 7, 7, 1, 7, 7, 2
scrollColours: .byte 6, 6, 4, 4, 2, 2, 7, 7, 1, 1, 1, 1, 1, 1, 7, 7, 2, 2, 4, 4, 6, 6

.function bar(background, border) { .return background << 4 | 8 | border }
barStart:   .fill BARS, i * BAR_HEIGHT
barColours:
        .byte bar(2, 2), bar(8, 2), bar(10, 2), bar(9, 7), bar(1, 1), bar(9, 7), bar(10, 2), bar(8, 2), bar(2, 2)
        .byte bar(6, 6), bar(14, 6), bar(3, 3), bar(11, 3), bar(1, 1), bar(11, 3), bar(3, 3), bar(14, 6), bar(6, 6)
        .byte bar(4, 4), bar(5, 5), bar(13, 5), bar(15, 7), bar(1, 1), bar(15, 7), bar(13, 5), bar(5, 5), bar(4, 4)

// Notes as in the handbook of the VIC-20
.const D3 = 147; .const E3 = 159; .const F3 = 163; .const G3 = 175; .const A3 = 183; .const H3 = 191; .const C3 = 135
.const C4 = 195; .const D4 = 201; .const E4 = 207; .const F4 = 209; .const G4 = 215; .const A4 = 219; .const H4 = 223; .const C5 = 225
bassNotes: .byte A3, F3, C4, G3
chords:    .byte A3, C4, E4, C4,  F3, A3, C4, A3,  G3, C4, E4, C4,  G3, H3, D4, H3
melody:
        .byte E4, 0, 0, D4, 0, 0, C4, 0,  D4, 0, C4, 0, A3, 0, 0, 0
        .byte C4, 0, 0, C4, 0, 0, D4, 0,  E4, 0, F4, 0, E4, 0, D4, 0
        .byte E4, 0, 0, G4, 0, 0, E4, 0,  C5, 0, H4, 0, G4, 0, E4, 0
        .byte D4, 0, 0, G4, 0, 0, D4, 0,  H3, 0, C4, 0, D4, 0, H3, 0

.align $100
sine:   .fill 256, round((BAR_LINES - BAR_HEIGHT) / 2 * (1 + sin(toRadians(i * 360 / 128))))

* = * "Variables" virtual
bars:      .fill BAR_LINES, 0
frames:    .byte 0
ticks:     .byte 0
step:      .byte 0
shift:     .byte 0
textLow:   .byte 0
textHigh:  .byte 0
logoPhase: .byte 0
saveX:     .byte 0
count:     .byte 0
.errorif * > chars, "Too long: the program runs into the character set"
