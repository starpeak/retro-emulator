; Amiga demo for OCS and AGA, straight from the boot block, without the operating system.
;
; Glass cube (blitter lines and fill) in front of a plasma, logo and background coloured by the copper, 192 stars out of
; 8 hardware sprites, scroller with its reflection in water, four Paula voices. The mouse turns the cube.
;
;   A500  (OCS)  5 bitplanes, 32 colours out of 4096
;   A1200 (AGA)  8 bitplanes, 256 colours out of 16.7 million
;
; Build: node scripts/asm68k.mjs examples/amiga/demo-asm/demo.asm   (writes demo.adf and demo.dbg)
; Conventions: a5 = variables (in chip memory, behind the program), a6 = custom chips.

; --- Custom chips, relative to $dff000
DMACONR = $002
VPOSR   = $004
JOY0DAT = $00a
BLTCON0 = $040
BLTAFWM = $044
BLTCPT  = $048
BLTAPT  = $050
BLTDPT  = $054
BLTSIZE = $058
BLTCMOD = $060
BLTBMOD = $062
BLTAMOD = $064
BLTDMOD = $066
BLTBDAT = $072
BLTADAT = $074
COP1LC  = $080
COPJMP1 = $088
DMACON  = $096
INTENA  = $09a
INTREQ  = $09c
AUD0    = $0a0

; --- Picture: 320 x 256, first line $2c. Logo, plasma with cube, scroller, reflection.
LOGO_LINES = 72
MID        = 80                 ; first line of the plasma
MID_LINES  = 136
TEXT       = 224
WATER      = 240
PLASMA_LINES = MID_LINES+64     ; it moves up and down behind its window
STARS      = 24                 ; per sprite
SPRITE     = STARS*8+4          ; bytes
CUBE_PLANE = 40*MID_LINES
ROW        = 44                 ; bytes per line of the scroller

; --- Variables behind the program
frame    = 0                    ; pictures since the start
aga      = 2                    ; byte: 0 = OCS
crossed  = 3                    ; byte: the copper list has passed line 255
ready    = 4                    ; byte: a new cube waits to be shown
draw     = 6                    ; word: buffer to draw into, 0 or 1
planes   = 8                    ; word: bitplanes of the plasma, 3 or 6
angles   = 10                   ; 3 words, 8.8 fixed point
mouse    = 16                   ; word: last counter
lineSize = 18                   ; word: bytes per line in the copper list of the logo
cLogo    = 20                   ; places in the copper list
cPlasma  = 24
cCube    = 28
cWater   = 32
cBanks   = 36                   ; 8 longs: palette banks
textAt   = 68                   ; word: next character
column   = 70                   ; word: next column of it, 5 is the gap
seed     = 72
step     = 76                   ; word: music, 0 to 63
tick     = 78                   ; word: pictures left of this step
drum     = 80                   ; word: 2 = start, 1 = started
volumes  = 82                   ; 3 words
points   = 88                   ; 8 projected corners: x, y
bits     = 120                  ; 6 words: the next 16 pixels of the plasma
wave     = 136                  ; 256 bytes, sine from -31 to 31
rings    = wave+256             ; 4 shades of 128 colours: high and low nibbles
starX    = rings+4*128*4
sprites  = starX+8*STARS*2
silence  = sprites+8*SPRITE
kick     = silence+4
noise    = kick+2048
copper   = noise+1024
logo     = copper+6400
scroller = logo+40*LOGO_LINES+ROW
cube     = scroller+ROW*17
plasma   = cube+4*CUBE_PLANE
MEMORY   = plasma+6*40*PLASMA_LINES

; --- Boot block: a1 = open request of the disk drive, a6 = exec.library
        dc.b "DOS",0
        dc.l 0                  ; checksum, filled in by the assembler
        dc.l 880
boot:   move.l a1,-(sp)
        move.l #END-MAIN+MEMORY,d0
        move.l #$10002,d1       ; chip memory, cleared
        jsr -198(a6)            ; AllocMem
        move.l (sp)+,a1
        move.l d0,a4
        tst.l d0
        beq.s .failed
        move.w #2,28(a1)        ; CMD_READ
        move.l d0,40(a1)
        move.l #(END-MAIN+511)/512*512,36(a1)
        move.l #1024,44(a1)
        move.l a1,-(sp)
        jsr -456(a6)            ; DoIO
        move.l (sp)+,a1
        tst.l d0
        bne.s .failed
        move.w #9,28(a1)        ; TD_MOTOR, off
        clr.l 36(a1)
        jsr -456(a6)
        cmp.w #37,20(a6)
        blt.s .old
        jsr -636(a6)            ; CacheClearU
.old:   jmp (a4)
.failed: moveq #-1,d0
        rts
        dcb.b 1024-*,0

; --------------------------------------------------------------------------------------------------------------------
        section MAIN            ; loaded somewhere by the boot block; for the debugger
MAIN:   lea vectors(pc),a5
        jsr -30(a6)             ; Supervisor: where are the interrupt vectors?
        move.l d0,a4
        lea END(pc),a5
        lea $dff000,a6
        move.w #$7fff,INTENA(a6)
        move.w #$7fff,INTREQ(a6)
        bsr waitTop             ; otherwise a sprite in progress would leave a trace
        move.w #$7fff,DMACON(a6)

        moveq #3,d1             ; Alice, the AGA successor of Agnus, answers with $22 or $23 (NTSC $32, $33)
        move.w VPOSR(a6),d0
        and.w #$2e00,d0
        cmp.w #$2200,d0
        seq aga(a5)
        bne.s .ocs
        moveq #6,d1
.ocs:   move.w d1,planes(a5)
        move.l #$2f6e2b1,seed(a5)
        move.w #1,tick(a5)
        move.w JOY0DAT(a6),mouse(a5)

        bsr makeWave
        bsr makeRings
        bsr makeLogo
        bsr makeStars
        bsr makeSounds
        bsr makeCopper
        lea irq(pc),a0
        move.l a0,$6c(a4)
        move.l a5,a0
        add.l #copper,a0
        move.l a0,COP1LC(a6)
        move.w d0,COPJMP1(a6)
        bsr waitTop
        move.w #$87ef,DMACON(a6) ; bitplanes, copper, blitter (with priority), sprites, sound
        move.w #$c020,INTENA(a6)
        bsr makePlasma          ; takes a moment and grows from the top while the rest already runs

; The interrupt does everything that has to happen in every picture; the cube has the remaining time.
loop:   tst.b ready(a5)
        bne.s loop
        bsr turn
        bsr clearCube
        bsr drawCube
        bsr fillCube
        bsr waitBlitter
        st ready(a5)
        bra.s loop

vectors: moveq #0,d0            ; in supervisor mode
        btst #0,297(a6)         ; 68010 or better?
        beq.s .no
        dc.w $4e7a,$0801        ; movec vbr,d0
.no:    rte

waitTop: move.l VPOSR(a6),d0
        and.l #$1ff00,d0
        cmp.l #$12c00,d0
        bne.s waitTop
        rts

waitBlitter: tst.b DMACONR(a6)  ; the first look may come too early on the A1000
.wait:  btst #6,DMACONR(a6)
        bne.s .wait
        rts

; --------------------------------------------------------------------------------------------------------------------
; Once per picture
irq:    movem.l d0-d7/a0-a6,-(sp)
        lea END(pc),a5
        lea $dff000,a6
        move.w #$0020,INTREQ(a6)
        move.w #$0020,INTREQ(a6) ; twice for fast processors
        addq.w #1,frame(a5)
        bsr showCube
        bsr movePlasma
        bsr moveLogo
        bsr moveWater
        bsr moveStars
        bsr moveText
        bsr music
        bsr moveColours
        movem.l (sp)+,d0-d7/a0-a6
        rte

; Shows the finished cube, the other buffer is free then.
showCube: tst.b ready(a5)
        beq.s .no
        move.l a5,d0
        add.l #cube,d0
        tst.w draw(a5)
        beq.s .first
        add.l #2*CUBE_PLANE,d0
.first: move.l cCube(a5),a0
        moveq #1,d7
.plane: bsr setPointer
        add.l #CUBE_PLANE,d0
        dbra d7,.plane
        eor.w #1,draw(a5)
        clr.b ready(a5)
.no:    rts

; d0 = address, a0 = two copper moves
setPointer: move.w d0,6(a0)
        swap d0
        move.w d0,2(a0)
        swap d0
        addq.l #8,a0
        rts

; d0 = angle, returns the sine times 16384
sin:    lea sine(pc),a1
        and.w #255,d0
        add.w d0,d0
        move.w (a1,d0.w),d0
        rts

movePlasma: move.w frame(a5),d0
        lsr.w #1,d0
        bsr sin
        muls #32,d0
        moveq #14,d1
        asr.l d1,d0
        add.w #32,d0            ; 0 to 64
        cmp.w #63,d0
        ble.s .fits
        moveq #63,d0
.fits:  mulu #40,d0
        add.l a5,d0
        add.l #plasma,d0
        move.l cPlasma(a5),a0
        move.w planes(a5),d7
        subq.w #1,d7
.plane: bsr setPointer
        add.l #40*PLASMA_LINES,d0
        dbra d7,.plane
        rts

; The logo swings line by line, its colours run through it.
moveLogo: move.l cLogo(a5),a0
        lea sine(pc),a1
        move.l a5,a2
        add.l #rings+128*4,a2   ; the bright shade
        move.w frame(a5),d1
        move.w d1,d2
        lsl.w #2,d1             ; phase of the wave
        move.w lineSize(a5),d3
        moveq #LOGO_LINES-1,d7
.line:  move.w d1,d0
        and.w #255,d0
        add.w d0,d0
        move.w (a1,d0.w),d0     ; -16384 to 16384
        moveq #11,d4
        asr.w d4,d0
        addq.w #7,d0            ; 0 to 15
        bpl.s .positive
        moveq #0,d0
.positive: cmp.w #15,d0
        ble.s .small
        moveq #15,d0
.small: move.w d0,d4
        lsl.w #4,d4
        or.w d4,d0
        move.w d0,6(a0)
        move.w d2,d0
        and.w #63,d0
        add.w d0,d0
        add.w d0,d0
        move.w (a2,d0.w),10(a0)
        tst.b aga(a5)
        beq.s .ocs
        move.w 2(a2,d0.w),22(a0)
.ocs:   add.w d3,a0
        addq.w #5,d1
        addq.w #1,d2
        dbra d7,.line
        rts

moveWater: move.l cWater(a5),a0
        lea sine(pc),a1
        move.w frame(a5),d1
        lsl.w #3,d1
        moveq #15,d7
        moveq #13,d4
.line:  move.w d1,d0
        and.w #255,d0
        add.w d0,d0
        move.w (a1,d0.w),d0
        asr.w d4,d0
        addq.w #2,d0            ; 0 to 4 pixels
        move.w d0,6(a0)
        lea 16(a0),a0
        add.w #40,d1
        dbra d7,.line
        rts

; Every sprite shows 24 stars one below the other. Three layers: slow and dark to fast and bright.
moveStars: move.l a5,a0
        add.l #starX,a0
        move.l a5,a1
        add.l #sprites,a1
        moveq #7,d6
        moveq #1,d2             ; speed
.sprite: moveq #STARS-1,d7
.star:  move.w (a0),d0
        sub.w d2,d0
        cmp.w #$80,d0
        bge.s .inside
        add.w #320,d0
.inside: move.w d0,(a0)+
        lsr.w #1,d0
        scs d3                  ; lowest bit of x
        and.b #1,d3
        move.b d0,1(a1)
        move.b d3,3(a1)
        addq.l #8,a1
        addq.w #1,d2
        cmp.w #4,d2
        bne.s .next
        moveq #1,d2
.next:  dbra d7,.star
        addq.l #4,a1            ; the end of the sprite
        dbra d6,.sprite
        rts

; Two pixels to the left per picture: a new column on the right, then the blitter moves the whole text.
moveText: bsr waitBlitter
        move.w column(a5),d0
        moveq #0,d1
        cmp.w #5,d0
        beq.s .gap
        lea text(pc),a0
        move.w textAt(a5),d2
        moveq #0,d3
        move.b (a0,d2.w),d3
        sub.w #32,d3
        mulu #5,d3
        add.w d0,d3
        lea font(pc),a0
        move.b (a0,d3.w),d1
.gap:   move.l a5,a0
        add.l #scroller+ROW-1,a0
        moveq #6,d7
.dot:   lsr.b #1,d1
        scs d2
        and.b #3,d2
        or.b d2,(a0)
        or.b d2,ROW(a0)
        lea 2*ROW(a0),a0
        dbra d7,.dot
        addq.w #1,d0
        cmp.w #6,d0
        bne.s .same
        moveq #0,d0
        lea text(pc),a0
        move.w textAt(a5),d2
        addq.w #1,d2
        tst.b (a0,d2.w)
        bne.s .more
        moveq #0,d2
.more:  move.w d2,textAt(a5)
.same:  move.w d0,column(a5)
        move.l a5,d0
        add.l #scroller+ROW*16-2,d0 ; backwards from the last word: that shifts to the left
        move.l #$29f00002,BLTCON0(a6)
        move.l #$ffff3fff,BLTAFWM(a6) ; what leaves on the left must not enter the next row
        move.l d0,BLTAPT(a6)
        move.l d0,BLTDPT(a6)
        clr.w BLTAMOD(a6)
        clr.w BLTDMOD(a6)
        move.w #16*64+ROW/2,BLTSIZE(a6)
        rts

; The palette of the plasma turns. OCS takes every eighth of the 64 colours, AGA all of them with 24 bits.
moveColours: move.w frame(a5),d0
        lsr.w #1,d0
        and.w #63,d0
        add.w d0,d0
        add.w d0,d0
        move.l a5,a2
        add.l #rings,a2
        add.w d0,a2
        lea cBanks(a5),a3
        tst.b aga(a5)
        bne.s .aga
        move.l (a3),a0
        moveq #3,d6
.shade: moveq #7,d7
        move.l a2,a1
.colour: move.w (a1),2(a0)
        addq.l #4,a0
        lea 32(a1),a1
        dbra d7,.colour
        lea 128*4(a2),a2
        dbra d6,.shade
        move.l (a3),a0
        clr.w 2(a0)             ; colour 0 is the border
        rts
.aga:   moveq #3,d6
.shade2: move.l a2,a1
        moveq #1,d5
.bank:  move.l (a3)+,a0
        moveq #31,d7
.pair:  move.w (a1)+,2(a0)
        move.w (a1)+,2+33*4(a0)
        addq.l #4,a0
        dbra d7,.pair
        dbra d5,.bank
        lea 128*4(a2),a2
        dbra d6,.shade2
        move.l cBanks(a5),a0
        clr.w 2(a0)
        clr.w 2+33*4(a0)
        rts

; --------------------------------------------------------------------------------------------------------------------
; Music: bass, chords as fast arpeggio, melody, drums. Four bars of 16 steps, a step takes 6 pictures.
music:  tst.w drum(a5)
        beq.s .playing
        subq.w #1,drum(a5)
        bne.s .begin
        move.l a5,d0            ; started: go on with silence afterwards
        add.l #silence,d0
        move.l d0,AUD0+$30(a6)
        move.w #1,AUD0+$34(a6)
        bra.s .playing
.begin: move.w #$8208,DMACON(a6)
.playing: subq.w #1,tick(a5)
        bne .hold
        move.w #6,tick(a5)
        move.w step(a5),d5
        move.w d5,d6
        lsr.w #4,d6             ; bar
        move.w d5,d4
        and.w #15,d4            ; step in the bar

        lea bassLine(pc),a0
        move.b (a0,d4.w),d0
        bmi.s .noBass
        ext.w d0
        lea roots(pc),a0
        add.b (a0,d6.w),d0
        bsr period
        move.w d0,AUD0+$06(a6)
        move.w #52,volumes(a5)
.noBass: btst #0,d5
        bne.s .noChord
        move.w #30,volumes+2(a5)
.noChord: lea melody(pc),a0
        move.b (a0,d5.w),d0
        beq.s .noNote
        ext.w d0
        bsr period
        move.w d0,AUD0+$26(a6)
        move.w #44,volumes+4(a5)
.noNote: lea drums(pc),a0
        move.b (a0,d4.w),d0
        beq.s .noDrum
        move.w #8,DMACON(a6)
        move.w #2,drum(a5)
        move.l a5,d1
        cmp.b #1,d0
        bne.s .noise
        add.l #kick,d1
        move.w #1024,AUD0+$34(a6)
        move.w #320,AUD0+$36(a6)
        move.w #64,AUD0+$38(a6)
        bra.s .sample
.noise: add.l #noise,d1
        move.w #512,AUD0+$34(a6)
        move.w #200,AUD0+$36(a6)
        move.w #40,AUD0+$38(a6)
        cmp.b #2,d0
        beq.s .sample
        move.w #64,AUD0+$34(a6) ; hi-hat: short and quiet
        move.w #18,AUD0+$38(a6)
.sample: move.l d1,AUD0+$30(a6)
.noDrum: addq.w #1,d5
        and.w #63,d5
        move.w d5,step(a5)

.hold:  move.w step(a5),d0      ; the arpeggio changes with every second picture
        subq.w #1,d0
        and.w #63,d0
        lsr.w #4,d0
        mulu #3,d0
        moveq #0,d1
        move.w frame(a5),d1
        lsr.w #1,d1
        divu #3,d1
        swap d1
        add.w d1,d0
        lea chords(pc),a0
        move.b (a0,d0.w),d0
        ext.w d0
        bsr period
        move.w d0,AUD0+$16(a6)
        lea volumes(a5),a0      ; all three fade out
        lea AUD0+$08(a6),a1
        moveq #2,d7
.fade:  move.w (a0),d0
        move.w d0,(a1)
        lea $10(a1),a1
        subq.w #1,d0
        bpl.s .audible
        moveq #0,d0
.audible: move.w d0,(a0)+
        dbra d7,.fade
        rts

period: lea periods(pc),a1      ; d0 = note, 0 = C2
        add.w d0,d0
        move.w (a1,d0.w),d0
        rts

roots:    dc.b 9,5,0,7          ; A minor, F, C, G
bassLine: dc.b 0,-1,0,12,-1,0,-1,12,0,-1,0,12,-1,0,12,-1
chords:   dc.b 33,36,40, 29,33,36, 24,28,31, 31,35,38
drums:    dc.b 1,0,3,0,2,0,3,1,1,0,3,0,2,0,3,3
melody:   dc.b 40,0,0,0,36,0,0,0,33,0,0,36,0,40,0,0
          dc.b 41,0,0,0,40,0,0,36,0,0,33,0,0,0,36,0
          dc.b 43,0,0,0,40,0,0,0,36,0,0,40,0,43,0,0
          dc.b 38,0,0,0,40,0,38,0,35,0,0,0,31,0,35,0
        even
; Periods of the notes C2 to B5 for samples of 32 bytes
periods:
        dc.w 1695,1600,1510,1425,1345,1270,1198,1131,1068,1008,951,898
        dc.w 847,800,755,713,673,635,599,566,534,504,476,449
        dc.w 424,400,377,356,336,317,300,283,267,252,238,224
        dc.w 212,200,189,178,168,159,150,141,133,126,119,112

; --------------------------------------------------------------------------------------------------------------------
; The cube: turn and project its corners
DISTANCE = 260
ZOOM     = 180
turn:   move.w JOY0DAT(a6),d0   ; the mouse counts vertically in the high, horizontally in the low byte
        move.w mouse(a5),d1
        move.w d0,mouse(a5)
        move.w d0,d2
        sub.b d1,d2
        ext.w d2
        lsl.w #7,d2
        lsr.w #8,d0
        lsr.w #8,d1
        sub.b d1,d0
        ext.w d0
        lsl.w #7,d0
        add.w #210,d0
        add.w #330,d2
        add.w d0,angles(a5)
        add.w d2,angles+2(a5)
        add.w #120,angles+4(a5)

        lea corners(pc),a2
        lea points(a5),a3
        moveq #7,d7
.corner: movem.w (a2)+,d1-d3    ; x, y, z
        moveq #0,d0
        move.b angles(a5),d0
        exg d1,d3               ; around x: z and y
        bsr rotate
        exg d1,d3
        moveq #0,d0
        move.b angles+2(a5),d0
        exg d2,d3
        bsr rotate              ; around y: x and z
        exg d2,d3
        moveq #0,d0
        move.b angles+4(a5),d0
        bsr rotate              ; around z: x and y
        add.w #DISTANCE,d3
        muls #ZOOM,d1
        divs d3,d1
        add.w #160,d1
        muls #ZOOM,d2
        divs d3,d2
        add.w #MID_LINES/2,d2
        move.w d1,(a3)+
        move.w d2,(a3)+
        dbra d7,.corner
        rts

; Turns d1, d2 by the angle d0
rotate: add.w d0,d0
        lea sine(pc),a0
        move.w (a0,d0.w),d4
        add.w #64*2,d0
        and.w #255*2,d0
        move.w (a0,d0.w),d5     ; cosine
        move.w d1,d0
        muls d5,d0
        move.w d2,d6
        muls d4,d6
        sub.l d6,d0
        muls d4,d1
        muls d5,d2
        add.l d1,d2
        moveq #14,d6
        asr.l d6,d0
        asr.l d6,d2
        move.w d0,d1
        rts

; The blitter belongs to the interrupt, too: nobody may come between setting it up and starting it.
grab:   move.w #$4000,INTENA(a6)
        bra waitBlitter

drawBuffer: move.l a5,a0
        add.l #cube,a0
        tst.w draw(a5)
        beq.s .first
        add.l #2*CUBE_PLANE,a0
.first: rts

; Only the 160 pixels in the middle, the cube never leaves them. Both planes in one go.
clearCube: bsr drawBuffer
        lea 10(a0),a0
        bsr grab
        move.l #$01000000,BLTCON0(a6)
        move.l a0,BLTDPT(a6)
        move.w #20,BLTDMOD(a6)
        move.w #2*MID_LINES*64+10,BLTSIZE(a6)
        move.w #$c000,INTENA(a6)
        rts

; Every visible side gets a colour from 1 to 3 and draws its outline into the planes of that colour.
drawCube: lea faces(pc),a2
        lea points(a5),a3
        moveq #5,d7
.face:  moveq #0,d6
        move.b 1(a2),d6
        movem.w (a3,d6.w),d0-d1
        move.b 2(a2),d6
        movem.w (a3,d6.w),d2-d3
        move.b 3(a2),d6
        movem.w (a3,d6.w),d4-d5
        sub.w d2,d4             ; clockwise or not: that tells the front from the back
        sub.w d3,d5
        sub.w d0,d2
        sub.w d1,d3
        muls d5,d2
        muls d4,d3
        sub.l d3,d2
        bpl.s .hidden
        bsr drawBuffer
        btst #0,(a2)
        beq.s .second
        bsr.s outline
.second: btst #1,(a2)
        beq.s .hidden
        lea CUBE_PLANE(a0),a0
        bsr.s outline
.hidden: addq.l #6,a2
        dbra d7,.face
        rts

outline: lea 1(a2),a4
        swap d7                 ; the upper half counts the lines
        move.w #3,d7
.edge:  moveq #0,d6
        move.b (a4)+,d6
        movem.w (a3,d6.w),d0-d1
        move.b (a4),d6
        movem.w (a3,d6.w),d2-d3
        bsr.s line
        dbra d7,.edge
        swap d7
        rts

; Blitter line from d0, d1 to d2, d3 into the plane a0, as border for the fill: exactly one dot in every row but the
; first. The dots are inverted, so that nothing remains of an edge between two sides of the same colour.
line:   cmp.w d1,d3
        beq .none
        bgt.s .down
        exg d0,d2
        exg d1,d3
.down:  move.w d1,d4
        mulu #40,d4
        move.w d0,d5
        lsr.w #3,d5
        add.w d5,d4
        lea (a0,d4.w),a1
        sub.w d1,d3
        moveq #0,d5             ; octant
        sub.w d0,d2
        bpl.s .right
        neg.w d2
        moveq #8,d5
.right: cmp.w d3,d2
        blt.s .steep
        exg d2,d3
        lsr.w #1,d5
        or.w #$10,d5
.steep: add.w d2,d2             ; d2 = shorter side, d3 = longer side
        move.w d2,d6
        sub.w d3,d6
        bpl.s .plus
        or.w #$40,d5
.plus:  or.w #3,d5              ; line, one dot per row
        move.w d0,d1
        and.w #15,d1
        ror.w #4,d1
        or.w #$0b4a,d1
        bsr grab
        not.b d0
        bchg d0,(a1)            ; the line inverts its first dot back
        move.w d1,BLTCON0(a6)
        move.w d5,BLTCON0+2(a6)
        add.w d6,d6
        move.w d6,BLTAPT+2(a6)
        add.w d2,d2
        move.w d2,BLTBMOD(a6)
        move.w d3,d0
        add.w d0,d0
        add.w d0,d0
        sub.w d0,d2
        move.w d2,BLTAMOD(a6)
        move.w #40,BLTCMOD(a6)
        move.w #40,BLTDMOD(a6)
        move.l #$ffffffff,BLTAFWM(a6)
        move.w #$ffff,BLTBDAT(a6)
        move.w #$8000,BLTADAT(a6)
        move.l a1,BLTCPT(a6)
        move.l a1,BLTDPT(a6)
        addq.w #1,d3
        lsl.w #6,d3
        addq.w #2,d3
        move.w d3,BLTSIZE(a6)
        move.w #$c000,INTENA(a6)
.none:  rts

fillCube: bsr drawBuffer
        add.l #2*CUBE_PLANE-40+28,a0 ; backwards from the last word
        bsr grab
        move.l #$09f00012,BLTCON0(a6)
        move.l #$ffffffff,BLTAFWM(a6)
        move.l a0,BLTAPT(a6)
        move.l a0,BLTDPT(a6)
        move.w #20,BLTAMOD(a6)
        move.w #20,BLTDMOD(a6)
        move.w #2*MID_LINES*64+10,BLTSIZE(a6)
        move.w #$c000,INTENA(a6)
        rts

corners:
        dc.w -52,-52,-52
        dc.w 52,-52,-52
        dc.w -52,52,-52
        dc.w 52,52,-52
        dc.w -52,-52,52
        dc.w 52,-52,52
        dc.w -52,52,52
        dc.w 52,52,52
; Colour, then the corners around the side (times 4)
faces:
        dc.b 1,16,24,8,0,16
        dc.b 1,4,12,28,20,4
        dc.b 2,0,4,20,16,0
        dc.b 2,24,28,12,8,24
        dc.b 3,8,12,4,0,8
        dc.b 3,16,20,28,24,16

; --------------------------------------------------------------------------------------------------------------------
; Preparations
makeWave: lea sine(pc),a0
        lea wave(a5),a1
        move.w #255,d7
        moveq #9,d1
.next:  move.w (a0)+,d0
        asr.w d1,d0
        move.b d0,(a1)+
        dbra d7,.next
        rts

; Four shades of a circle of 64 colours (twice, so that nobody has to look for its end): the plasma itself and the
; plasma behind the three colours of the glass.
makeRings: move.l a5,a2
        add.l #rings,a2
        lea tints(pc),a3
        moveq #3,d7
.shade: moveq #0,d6             ; colour
.colour: moveq #0,d3            ; high nibbles
        moveq #0,d4             ; low nibbles
        moveq #0,d5             ; red, green, blue
.part:  move.w d5,d0
        mulu #75,d0             ; they run after each other
        move.w d6,d1
        lsl.w #2,d1
        add.w d1,d0
        bsr sin
        muls #127,d0
        moveq #14,d1
        asr.l d1,d0
        add.w #128,d0
        moveq #0,d1
        move.b (a3),d1          ; brightness in sixteenths
        mulu d1,d0
        lsr.w #4,d0
        move.b 1(a3,d5.w),d1
        add.w d1,d0
        move.w d0,d1
        lsr.w #4,d1
        lsl.w #4,d3
        or.w d1,d3
        and.w #15,d0
        lsl.w #4,d4
        or.w d0,d4
        addq.w #1,d5
        cmp.w #3,d5
        bne.s .part
        move.w d3,(a2)+
        move.w d4,(a2)+
        addq.w #1,d6
        cmp.w #128,d6
        bne.s .colour
        addq.l #4,a3
        dbra d7,.shade
        rts
tints:  dc.b 9,0,0,0, 8,120,120,127, 8,120,70,0, 7,0,60,140

; Letters of 5 x 7 blocks, below them a line of small text
makeLogo: lea name(pc),a2
        move.l a5,a1
        add.l #logo+4*40+5,a1
        moveq #4,d7
.letter: bsr glyph
        moveq #4,d6
.across: move.b (a0)+,d0
        move.l a1,a3
        moveq #6,d5
.down:  moveq #0,d1
        lsr.b #1,d0
        bcc.s .empty
        moveq #-2,d1            ; one pixel stays free between the blocks
.empty: moveq #6,d4
.row:   move.b d1,(a3)
        lea 40(a3),a3
        dbra d4,.row
        lea 40(a3),a3
        dbra d5,.down
        addq.l #1,a1
        dbra d6,.across
        addq.l #1,a1
        dbra d7,.letter

        lea ocsText(pc),a2
        tst.b aga(a5)
        beq.s .ocs
        lea agaText(pc),a2
.ocs:   move.l a5,a1
        add.l #logo+63*40+4,a1
.small: tst.b (a2)
        beq.s .end
        bsr glyph
        moveq #4,d6
        moveq #7,d3
.column: move.b (a0)+,d0
        move.l a1,a3
        moveq #6,d5
.dot:   lsr.b #1,d0
        bcc.s .off
        bset d3,(a3)
.off:   lea 40(a3),a3
        dbra d5,.dot
        subq.w #1,d3
        dbra d6,.column
        addq.l #1,a1
        bra.s .small
.end:   rts

; a2 = text, returns the five columns of the next character in a0
glyph:  moveq #0,d0
        move.b (a2)+,d0
        sub.w #32,d0
        mulu #5,d0
        lea font(pc),a0
        add.w d0,a0
        rts
name:    dc.b "AMIGA"
ocsText: dc.b "OCS  4096 COLOURS  32 AT ONCE",0
agaText: dc.b "AGA  16.7 MILLION  256 AT ONCE",0
        even

random: move.l seed(a5),d0      ; returns 0 to 65535 in d0
        mulu #25173,d0
        add.l #13849,d0
        move.l d0,seed(a5)
        lsr.l #4,d0
        and.l #$ffff,d0
        rts

makeStars: move.l a5,a0
        add.l #starX,a0
        move.l a5,a1
        add.l #sprites,a1
        moveq #1,d2             ; speed, in the same order as in moveStars
        moveq #0,d6
.sprite: move.w d6,d5
        divu #3,d5
        swap d5
        add.w #$2c,d5           ; line
        moveq #STARS-1,d7
.star:  bsr random
        divu #320,d0
        swap d0
        add.w #$80,d0
        move.w d0,(a0)+
        move.b d5,(a1)
        move.b d5,2(a1)
        addq.b #1,2(a1)
        btst #0,d2
        beq.s .even
        move.w #$8000,4(a1)
.even:  btst #1,d2
        beq.s .low
        move.w #$8000,6(a1)
.low:   addq.l #8,a1
        addq.w #3,d5
        addq.w #1,d2
        cmp.w #4,d2
        bne.s .next
        moveq #1,d2
.next:  dbra d7,.star
        addq.l #4,a1
        addq.w #1,d6
        cmp.w #8,d6
        bne.s .sprite
        rts

makeSounds: move.l a5,a0        ; bass drum: a sine that falls and fades
        add.l #kick,a0
        moveq #0,d3
        move.w #3200,d4
        move.w #2047,d7
.kick:  move.w d3,d0
        lsr.w #8,d0
        bsr sin
        move.w d7,d1
        lsr.w #4,d1
        muls d1,d0
        moveq #14,d1
        asr.l d1,d0
        move.b d0,(a0)+
        add.w d4,d3
        move.w d4,d1
        lsr.w #8,d1
        sub.w d1,d4
        dbra d7,.kick
        move.l a5,a0            ; snare and hi-hat: noise
        add.l #noise,a0
        move.w #1023,d7
.noise: bsr random
        ext.w d0
        move.w d7,d1
        lsr.w #3,d1
        muls d1,d0
        asr.l #7,d0
        move.b d0,(a0)+
        dbra d7,.noise

        lea waves(pc),a0
        lea AUD0(a6),a1
        moveq #2,d7
.voice: move.l a0,(a1)+
        move.w #16,(a1)+
        move.w #500,(a1)+
        clr.w (a1)+
        addq.l #6,a1
        lea 32(a0),a0
        dbra d7,.voice
        move.l a5,d0
        add.l #silence,d0
        move.l d0,(a1)+
        move.w #1,(a1)+
        move.w #500,(a1)+
        clr.w (a1)
        rts
waves:
        dc.b 110,103,96,89,82,75,67,60,53,46,39,32,25,18,11,4,-4,-11,-18,-25,-32,-39,-46,-53,-60,-67,-75,-82,-89,-96,-103,-110
        dc.b 90,90,90,90,90,90,90,90,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30,-30
        dc.b 0,33,58,72,74,65,52,40,36,40,52,65,74,72,58,33,0,-33,-58,-72,-74,-65,-52,-40,-36,-40,-52,-65,-74,-72,-58,-33

; The plasma: three sines that bend each other, 6 bits per pixel; OCS only gets the upper three.
; 0 is left out: that is the colour of the border.
makePlasma: move.l a5,a4
        add.l #plasma,a4
        lea wave(a5),a2
        moveq #0,d1             ; y
.line:  move.w d1,d7
        add.w d7,d7
        move.w d7,d6
        and.w #255,d6
        move.b (a2,d6.w),d6
        ext.w d6
        add.w d6,d6
        moveq #0,d0             ; x
.pixel: move.w d6,d2
        add.w d0,d2
        and.w #255,d2
        move.b (a2,d2.w),d3
        move.w d0,d2
        and.w #255,d2
        move.b (a2,d2.w),d2
        ext.w d2
        add.w d2,d2
        add.w d7,d2
        and.w #255,d2
        add.b (a2,d2.w),d3
        move.w d0,d2
        lsr.w #1,d2
        add.w d1,d2
        and.w #255,d2
        add.b (a2,d2.w),d3
        and.w #63,d3
        lea bits(a5),a0
        tst.b aga(a5)
        bne.s .six
        lsr.w #3,d3
        bne.s .three
        moveq #1,d3
        bra.s .three
.six:   tst.w d3
        bne.s .fine
        moveq #1,d3
.fine:  lsr.w #1,d3             ; one bit into every plane
        roxl.w (a0)+
        lsr.w #1,d3
        roxl.w (a0)+
        lsr.w #1,d3
        roxl.w (a0)+
.three: lsr.w #1,d3
        roxl.w (a0)+
        lsr.w #1,d3
        roxl.w (a0)+
        lsr.w #1,d3
        roxl.w (a0)+
        addq.w #1,d0
        move.w d0,d2
        and.w #15,d2
        bne .pixel
        lea bits(a5),a0
        move.l a4,a1
        move.w planes(a5),d3
        subq.w #1,d3
.plane: move.w (a0)+,(a1)
        lea 40*PLASMA_LINES(a1),a1
        dbra d3,.plane
        addq.l #2,a4
        cmp.w #320,d0
        bne .pixel
        addq.w #1,d1
        cmp.w #PLASMA_LINES,d1
        bne .line
        rts

; --------------------------------------------------------------------------------------------------------------------
; The copper list. The interrupt only changes values in it.
makeCopper: move.l a5,a0
        add.l #copper,a0
        lea header(pc),a1
        bsr copy
        move.l a5,d0            ; sprites
        add.l #sprites,d0
        move.w #$120,d1
        moveq #7,d7
.sprite: bsr pointer
        add.l #SPRITE,d0
        dbra d7,.sprite
        moveq #3,d7             ; colours of the stars, the same for all pairs
        move.w #$1a2,d1
.pair:  lea starColours(pc),a1
        moveq #2,d6
.star:  move.w d1,(a0)+
        move.w (a1)+,(a0)+
        addq.w #2,d1
        dbra d6,.star
        addq.w #2,d1
        dbra d7,.pair
        tst.b aga(a5)
        beq.s .noBanks
        moveq #1,d3
.bank:  bsr bank
        addq.w #1,d3
        cmp.w #8,d3
        bne.s .bank
        move.l #$01060c00,(a0)+
.noBanks: move.l a5,d0
        add.l #logo,d0
        move.w #$0e0,d1
        bsr pointer
        move.l #$01001200,(a0)+

        move.l a0,cLogo(a5)
        moveq #0,d7             ; line
.logo:  move.w d7,d0
        bsr wait
        move.l #$01020000,(a0)+
        move.l #$01820000,(a0)+
        move.w #$180,(a0)+      ; the sky gets lighter towards the plasma
        move.w d7,d0
        lsr.w #4,d0
        move.w d0,(a0)+
        tst.b aga(a5)
        beq.s .noFine
        move.l #$01060e00,(a0)+
        move.l #$01820000,(a0)+
        move.w #$180,(a0)+
        move.w d7,d0
        and.w #15,d0
        move.w d0,(a0)+
        move.l #$01060c00,(a0)+
.noFine: addq.w #1,d7
        cmp.w #LOGO_LINES,d7
        bne.s .logo
        move.l a0,d0
        sub.l cLogo(a5),d0
        divu #LOGO_LINES,d0
        move.w d0,lineSize(a5)

        moveq #LOGO_LINES,d0    ; palette and planes of the middle part
        bsr wait
        move.l #$01000200,(a0)+
        move.l #$01800000,(a0)+
        move.l #$01020000,(a0)+
        moveq #0,d3
        bsr bank
        tst.b aga(a5)
        beq.s .noBank
        move.l #$01060c00,(a0)+
.noBank: move.l a0,cPlasma(a5)
        move.w #$0e0,d1
        moveq #0,d0
        move.w planes(a5),d7
        subq.w #1,d7
.plane: bsr pointer
        dbra d7,.plane
        move.l a0,cCube(a5)
        move.l a5,d0
        add.l #cube+2*CUBE_PLANE,d0
        bsr pointer
        add.l #CUBE_PLANE,d0
        bsr pointer
        moveq #MID-2,d0
        bsr wait
        move.l #$0180068f,(a0)+
        moveq #MID-1,d0
        bsr wait
        move.l #$01800000,(a0)+
        moveq #MID,d0
        bsr wait
        move.l #$01005200,d0    ; 5 planes, on AGA 8
        tst.b aga(a5)
        beq.s .five
        move.l #$01000210,d0
.five:  move.l d0,(a0)+
        move.w #MID+MID_LINES,d0
        bsr wait
        move.l #$01000200,(a0)+
        move.w #MID+MID_LINES+1,d0
        bsr wait
        move.l #$0180068f,(a0)+
        move.w #MID+MID_LINES+2,d0
        bsr wait
        move.l #$01800000,(a0)+

        move.l a5,d0            ; scroller
        add.l #scroller,d0
        move.w #$0e0,d1
        bsr pointer
        move.l #$01080004,(a0)+
        move.w #TEXT,d7
        lea textColours(pc),a2
.text:  move.w d7,d0
        bsr wait
        move.l #$01001200,(a0)+
        move.w #$182,(a0)+
        move.w (a2)+,(a0)+
        addq.w #1,d7
        cmp.w #WATER,d7
        bne.s .text
        move.l #$0108ffac,(a0)+ ; from here on the lines are read upwards: 40 bytes shown and one row back
        move.l a0,cWater(a5)
.water: move.w d7,d0
        bsr wait
        move.l #$01020000,(a0)+
        move.w #$182,(a0)+
        move.w -(a2),d0
        lsr.w #1,d0             ; half as bright, and more blue than red
        and.w #$0377,d0
        or.w #$0004,d0
        move.w d0,(a0)+
        move.w #$180,(a0)+
        move.w d7,d0
        sub.w #WATER-4,d0
        lsr.w #2,d0
        move.w d0,(a0)+
        addq.w #1,d7
        cmp.w #256,d7
        bne.s .water
        move.w #256,d0
        bsr wait
        move.l #$01800000,(a0)+
        move.l #$01000200,(a0)+
        move.l #$fffffffe,(a0)+
        rts

copy:   move.l (a1)+,d0
        beq.s .end
        move.l d0,(a0)+
        bra.s copy
.end:   rts

; Waits for the start of line d0 of the picture. The copper only knows eight bits of a line.
wait:   add.w #$2c,d0
        cmp.w #256,d0
        blt.s .same
        tst.b crossed(a5)
        bne.s .same
        st crossed(a5)
        move.l #$ffdffffe,(a0)+
.same:  lsl.w #8,d0
        or.w #$07,d0
        move.w d0,(a0)+
        move.w #$fffe,(a0)+
        rts

; Address d0 into the pointer register d1, which moves on to the next one
pointer: move.w d1,(a0)+
        addq.w #2,d1
        swap d0
        move.w d0,(a0)+
        swap d0
        move.w d1,(a0)+
        addq.w #2,d1
        move.w d0,(a0)+
        rts

; Room for the 32 colours of bank d3; AGA sets the high nibbles first, then the low ones.
bank:   move.w d3,d4
        ror.w #3,d4
        or.w #$0c00,d4
        tst.b aga(a5)
        beq.s .ocs
        move.w #$106,(a0)+
        move.w d4,(a0)+
.ocs:   move.w d3,d5
        lsl.w #2,d5
        lea cBanks(a5),a1
        move.l a0,(a1,d5.w)
        bsr.s .colours
        tst.b aga(a5)
        beq.s .done
        or.w #$0200,d4
        move.w #$106,(a0)+
        move.w d4,(a0)+
.colours: move.w #$180,d5
.colour: move.w d5,(a0)+
        clr.w (a0)+
        addq.w #2,d5
        cmp.w #$1c0,d5
        bne.s .colour
.done:  rts

header: dc.w $1fc,0, $106,$0c00, $10c,$0011 ; AGA registers, the old chips ignore them
        dc.w $08e,$2c81, $090,$2cc1, $092,$0038, $094,$00d0
        dc.w $100,$0200, $102,0, $104,0, $108,0, $10a,0, $180,0
        dc.l 0
starColours: dc.w $0446,$088b,$0fff
textColours: dc.w $0fff,$0ffc,$0ff9,$0ff6,$0fe3,$0fd0,$0fb0,$0f90,$0f70,$0f50,$0e30,$0d20,$0c10,$0b00,$0a00,$0900

text:   dc.b "         HELLO AMIGA! ... FROM THE BOOT BLOCK STRAIGHT TO THE CHIPS: BLITTER LINES AND BLITTER FILL FOR THE CUBE, "
        dc.b "THE COPPER FOR COLOURS AND MIRROR, 192 STARS OUT OF 8 SPRITES, FOUR VOICES BY PAULA ... "
        dc.b "ONE DISK FOR ALL: 32 COLOURS ON THE A500 OF 1987, 256 ON THE A1200 OF 1992 ... "
        dc.b "MOVE THE MOUSE TO TURN THE CUBE ...          ",0
; 5 x 7 characters from space to Z, five columns each, bit 0 is the top
font:
        dc.b $00,$00,$00,$00,$00   ;  
        dc.b $00,$00,$5F,$00,$00   ; !
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $00,$05,$03,$00,$00   ; '
        dc.b $00,$1C,$22,$41,$00   ; (
        dc.b $00,$41,$22,$1C,$00   ; )
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $08,$08,$3E,$08,$08   ; +
        dc.b $00,$50,$30,$00,$00   ; ,
        dc.b $08,$08,$08,$08,$08   ; -
        dc.b $00,$60,$60,$00,$00   ; .
        dc.b $20,$10,$08,$04,$02   ; /
        dc.b $3E,$51,$49,$45,$3E   ; 0
        dc.b $00,$42,$7F,$40,$00   ; 1
        dc.b $42,$61,$51,$49,$46   ; 2
        dc.b $21,$41,$45,$4B,$31   ; 3
        dc.b $18,$14,$12,$7F,$10   ; 4
        dc.b $27,$45,$45,$45,$39   ; 5
        dc.b $3C,$4A,$49,$49,$30   ; 6
        dc.b $01,$71,$09,$05,$03   ; 7
        dc.b $36,$49,$49,$49,$36   ; 8
        dc.b $06,$49,$49,$29,$1E   ; 9
        dc.b $00,$36,$36,$00,$00   ; :
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $02,$01,$51,$09,$06   ; ?
        dc.b $00,$00,$00,$00,$00   ; not used
        dc.b $7E,$11,$11,$11,$7E   ; A
        dc.b $7F,$49,$49,$49,$36   ; B
        dc.b $3E,$41,$41,$41,$22   ; C
        dc.b $7F,$41,$41,$22,$1C   ; D
        dc.b $7F,$49,$49,$49,$41   ; E
        dc.b $7F,$09,$09,$09,$01   ; F
        dc.b $3E,$41,$49,$49,$7A   ; G
        dc.b $7F,$08,$08,$08,$7F   ; H
        dc.b $00,$41,$7F,$41,$00   ; I
        dc.b $20,$40,$41,$3F,$01   ; J
        dc.b $7F,$08,$14,$22,$41   ; K
        dc.b $7F,$40,$40,$40,$40   ; L
        dc.b $7F,$02,$0C,$02,$7F   ; M
        dc.b $7F,$04,$08,$10,$7F   ; N
        dc.b $3E,$41,$41,$41,$3E   ; O
        dc.b $7F,$09,$09,$09,$06   ; P
        dc.b $3E,$41,$51,$21,$5E   ; Q
        dc.b $7F,$09,$19,$29,$46   ; R
        dc.b $46,$49,$49,$49,$31   ; S
        dc.b $01,$01,$7F,$01,$01   ; T
        dc.b $3F,$40,$40,$40,$3F   ; U
        dc.b $1F,$20,$40,$20,$1F   ; V
        dc.b $3F,$40,$38,$40,$3F   ; W
        dc.b $63,$14,$08,$14,$63   ; X
        dc.b $07,$08,$70,$08,$07   ; Y
        dc.b $61,$51,$49,$45,$43   ; Z
        even
sine:
        dc.w 0,402,804,1205,1606,2006,2404,2801,3196,3590,3981,4370,4756,5139,5520,5897
        dc.w 6270,6639,7005,7366,7723,8076,8423,8765,9102,9434,9760,10080,10394,10702,11003,11297
        dc.w 11585,11866,12140,12406,12665,12916,13160,13395,13623,13842,14053,14256,14449,14635,14811,14978
        dc.w 15137,15286,15426,15557,15679,15791,15893,15986,16069,16143,16207,16261,16305,16340,16364,16379
        dc.w 16384,16379,16364,16340,16305,16261,16207,16143,16069,15986,15893,15791,15679,15557,15426,15286
        dc.w 15137,14978,14811,14635,14449,14256,14053,13842,13623,13395,13160,12916,12665,12406,12140,11866
        dc.w 11585,11297,11003,10702,10394,10080,9760,9434,9102,8765,8423,8076,7723,7366,7005,6639
        dc.w 6270,5897,5520,5139,4756,4370,3981,3590,3196,2801,2404,2006,1606,1205,804,402
        dc.w 0,-402,-804,-1205,-1606,-2006,-2404,-2801,-3196,-3590,-3981,-4370,-4756,-5139,-5520,-5897
        dc.w -6270,-6639,-7005,-7366,-7723,-8076,-8423,-8765,-9102,-9434,-9760,-10080,-10394,-10702,-11003,-11297
        dc.w -11585,-11866,-12140,-12406,-12665,-12916,-13160,-13395,-13623,-13842,-14053,-14256,-14449,-14635,-14811,-14978
        dc.w -15137,-15286,-15426,-15557,-15679,-15791,-15893,-15986,-16069,-16143,-16207,-16261,-16305,-16340,-16364,-16379
        dc.w -16384,-16379,-16364,-16340,-16305,-16261,-16207,-16143,-16069,-15986,-15893,-15791,-15679,-15557,-15426,-15286
        dc.w -15137,-14978,-14811,-14635,-14449,-14256,-14053,-13842,-13623,-13395,-13160,-12916,-12665,-12406,-12140,-11866
        dc.w -11585,-11297,-11003,-10702,-10394,-10080,-9760,-9434,-9102,-8765,-8423,-8076,-7723,-7366,-7005,-6639
        dc.w -6270,-5897,-5520,-5139,-4756,-4370,-3981,-3590,-3196,-2801,-2404,-2006,-1606,-1205,-804,-402
END:
