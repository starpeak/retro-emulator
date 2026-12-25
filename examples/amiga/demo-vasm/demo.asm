; Balls over water: an Amiga program for the shell, written for vasm.
;
; 14 balls that the blitter draws into two alternating pictures, a sky and a mirror image in the water by the copper,
; three voices. Runs on every Amiga with PAL; the left mouse button returns to the shell.
;
; Build: vasmm68k_mot -Fhunkexe -kick1hunks -linedebug -o demo demo.asm
; "Retro Emulator: Install Amiga Tools" installs vasm. F5 starts the program in the debugger.

ROW      = 40                   ; bytes in a line of one plane
DEPTH    = 3                    ; planes with balls; their lines alternate in memory
STRIDE   = ROW*DEPTH
HEIGHT   = 192                  ; lines above the water
WATER    = 64                   ; lines of the mirror image
SKY      = 24                   ; lines at the top that no ball reaches
TOP      = $2c                  ; first line on the screen
BALLS    = 14
BALL     = 32                   ; width and height
TEMPO    = 6                    ; pictures per note

; exec
OpenLibrary  = -552
CloseLibrary = -414
Forbid       = -132
Permit       = -138
; graphics
Text         = -60
TextLength   = -54
InitRastPort = -198
LoadView     = -222
WaitBlit     = -228
Move         = -240
SetFont      = -66
OpenFont     = -72
CloseFont    = -78
WaitTOF      = -270
SetAPen      = -342
InitBitMap   = -390
OwnBlitter   = -456
DisownBlitter = -462
ActiView     = 34
CopInit      = 38

; custom chips
VPOSR    = $004
INTENAR  = $01c
DMACONR  = $002
BLTCON0  = $040
BLTAFWM  = $044
BLTCPT   = $048
BLTBPT   = $04c
BLTAPT   = $050
BLTDPT   = $054
BLTSIZE  = $058
BLTCMOD  = $060
BLTAMOD  = $064
BLTDMOD  = $066
COP1LC   = $080
COPJMP1  = $088
DMACON   = $096
INTENA   = $09a
AUD0     = $0a0
BPLCON1  = $102
BPL1MOD  = $108
COLOR00  = $180

        section program,code

start:  move.l  4.w,a6
        lea     graphicsName,a1
        moveq   #0,d0
        jsr     OpenLibrary(a6)
        move.l  d0,graphics
        beq.s   .end
        bsr     makeSine
        bsr     makeBall
        bsr     writeText
        bsr     makeCopper
        bsr     takeOver
        bsr     mainLoop
        bsr     giveBack
        move.l  graphics,a1
        move.l  4.w,a6
        jsr     CloseLibrary(a6)
.end:   moveq   #0,d0
        rts

; --- The system steps aside and comes back

takeOver:
        move.l  4.w,a6
        jsr     Forbid(a6)
        move.l  graphics,a6
        move.l  ActiView(a6),oldView
        sub.l   a1,a1
        jsr     LoadView(a6)
        jsr     WaitTOF(a6)
        jsr     WaitTOF(a6)
        jsr     OwnBlitter(a6)
        jsr     WaitBlit(a6)
        lea     $dff000,a5
        move.w  INTENAR(a5),oldInterrupts
        move.w  DMACONR(a5),oldDma
        move.w  #$7fff,INTENA(a5)
        bsr     waitPicture
        move.w  #$01ff,DMACON(a5)
        move.l  #copper,COP1LC(a5)
        move.w  d0,COPJMP1(a5)
        lea     AUD0(a5),a0
        lea     waves,a1
        moveq   #3-1,d0
.voice: move.l  (a1)+,(a0)              ; wave, 16 words
        move.w  #16,4(a0)
        move.w  #500,6(a0)
        clr.w   8(a0)
        lea     16(a0),a0
        dbf     d0,.voice
        move.w  #$87c7,DMACON(a5)       ; planes, copper, blitter before the processor, three voices
        rts

giveBack:
        lea     $dff000,a5
        bsr     waitBlitter
        bsr     waitPicture
        move.w  #$05ff,DMACON(a5)
        clr.w   AUD0+8(a5)
        clr.w   AUD0+16+8(a5)
        clr.w   AUD0+32+8(a5)
        move.w  oldDma,d0
        or.w    #$8000,d0
        move.w  d0,DMACON(a5)
        move.l  graphics,a6
        move.l  CopInit(a6),COP1LC(a5)
        move.w  oldInterrupts,d0
        or.w    #$c000,d0
        move.w  d0,INTENA(a5)
        move.l  oldView,a1
        jsr     LoadView(a6)
        jsr     WaitTOF(a6)
        jsr     WaitTOF(a6)
        jsr     DisownBlitter(a6)
        move.l  4.w,a6
        jsr     Permit(a6)
        rts

; --- One turn per picture

mainLoop:
        lea     $dff000,a5
.again: bsr     waitPicture
        bsr     showPicture
        bsr     moveWater
        bsr     playMusic
        bsr     clearPicture
        bsr     drawBalls
        addq.w  #1,time
        btst    #6,$bfe001              ; left mouse button
        bne.s   .again
        rts

waitPicture:                            ; until the beam has left the screen
        move.l  VPOSR(a5),d0
        and.l   #$1ff00,d0
        cmp.l   #300<<8,d0
        beq.s   waitPicture             ; still in the same line as last time
.below: move.l  VPOSR(a5),d0
        and.l   #$1ff00,d0
        cmp.l   #300<<8,d0
        bne.s   .below
        rts

showPicture:                            ; the finished one gets visible, the other one is drawn next
        movem.l front,d0/d1
        exg     d0,d1
        movem.l d0/d1,front
        lea     copperPlanes,a0
        moveq   #DEPTH-1,d2
.plane: move.w  d0,6(a0)
        swap    d0
        move.w  d0,2(a0)
        swap    d0
        add.l   #ROW,d0
        addq.l  #8,a0
        dbf     d2,.plane
        rts

; --- Balls

clearPicture:
        bsr     waitBlitter
        move.l  back,d0                 ; only where balls fly: an A500 has no time for more
        add.l   #SKY*STRIDE,d0
        move.l  d0,BLTDPT(a5)
        move.l  #$01000000,BLTCON0(a5)
        clr.w   BLTDMOD(a5)
        move.w  #((HEIGHT-SKY)*DEPTH)<<6+ROW/2,BLTSIZE(a5)
        rts

drawBalls:
        bsr     waitBlitter
        move.l  #-1,BLTAFWM(a5)
        move.w  #ROW-6,BLTCMOD(a5)
        clr.l   BLTCMOD+2(a5)           ; B and A: nothing between the lines
        move.w  #ROW-6,BLTDMOD(a5)
        moveq   #0,d7
.ball:  bsr.s   ballPosition
        bsr.s   drawBall
        addq.w  #1,d7
        cmp.w   #BALLS,d7
        bne.s   .ball
        rts

ballPosition:                           ; d7 number -> d0 x, d1 y
        lea     sine,a0
        move.w  time,d2
        move.w  d2,d3
        lsr.w   #2,d3
        bsr.s   .wave                   ; the distance between them changes slowly
        asr.w   #8,d3
        asr.w   #3,d3
        add.w   #18,d3
        muls    d7,d3
        add.w   d2,d3
        move.w  d3,d4
        bsr.s   .wave
        muls    #((ROW-6)*8-8)/2,d3
        moveq   #14,d5
        asr.l   d5,d3
        add.w   #(ROW-6)*8/2,d3
        move.w  d3,d0
        move.w  d4,d3
        add.w   d4,d3
        add.w   d2,d3
        bsr.s   .wave
        muls    #(HEIGHT-BALL-28)/2,d3
        asr.l   d5,d3
        add.w   #(HEIGHT-BALL+24)/2,d3
        move.w  d3,d1
        rts
.wave:  and.w   #255,d3                 ; d3 angle -> sine, 16384 is 1
        add.w   d3,d3
        move.w  (a0,d3.w),d3
        rts

drawBall:                               ; d0 x, d1 y
        mulu    #STRIDE,d1
        move.w  d0,d2
        lsr.w   #4,d2
        add.w   d2,d2
        add.w   d2,d1
        add.l   back,d1
        and.w   #15,d0
        ror.w   #4,d0                   ; shift in the upper four bits
        move.w  d0,d2
        swap    d2
        move.w  d0,d2
        or.l    #$0fca0000,d2           ; ball where the mask is, otherwise what was there
        bsr.s   waitBlitter
        move.l  d2,BLTCON0(a5)
        move.l  d1,BLTCPT(a5)
        move.l  #ballImage,BLTBPT(a5)
        move.l  #ballMask,BLTAPT(a5)
        move.l  d1,BLTDPT(a5)
        move.w  #(BALL*DEPTH)<<6+3,BLTSIZE(a5)
        rts

waitBlitter:
        btst    #6,DMACONR(a5)          ; twice, because of a bug in the first Agnus
.busy:  btst    #6,DMACONR(a5)
        bne.s   .busy
        rts

; --- Water: every line of the mirror image is moved a little

moveWater:
        lea     sine,a0
        move.l  waterStart,a1
        move.w  time,d0
        lsl.w   #2,d0
        moveq   #0,d1
.line:  move.w  d0,d2
        and.w   #255,d2
        add.w   d2,d2
        move.w  (a0,d2.w),d2
        muls    d1,d2                   ; more towards the viewer
        swap    d2
        asr.w   #1,d2
        addq.w  #7,d2
        and.w   #15,d2
        move.w  d2,d3
        lsl.w   #4,d3
        or.w    d3,d2
        move.w  d2,(a1)
        lea     12(a1),a1               ; wait, colour, shift
        add.w   #23,d0
        addq.w  #1,d1
        cmp.w   #256-TOP-HEIGHT,d1
        bne.s   .same
        addq.l  #4,a1                   ; one more wait behind line 255
.same:  cmp.w   #WATER,d1
        bne.s   .line
        rts

; --- Music: bass, broken chords and melody; every note fades

playMusic:
        lea     volumes,a0
        lea     AUD0+8(a5),a1
        moveq   #3-1,d0
.fade:  move.w  (a0),d1
        sub.w   #1,d1
        bmi.s   .quiet
        move.w  d1,(a0)
.quiet: move.w  (a0)+,(a1)
        lea     16(a1),a1
        dbf     d0,.fade
        subq.w  #1,noteTime
        bpl.s   .done
        move.w  #TEMPO-1,noteTime
        move.w  step,d0
        addq.w  #1,step
        and.w   #63,d0
        lea     periods,a2
        lea     melody,a3
        moveq   #0,d1
        move.b  (a3,d0.w),d1
        beq.s   .chord                  ; the last note goes on
        moveq   #2,d2
        moveq   #40,d3
        bsr.s   playNote
.chord: move.w  d0,d4
        lsr.w   #4,d4
        lsl.w   #2,d4
        lea     chords,a3
        add.w   d4,a3                   ; four notes, the first one is the root
        move.w  d0,d4
        and.w   #3,d4
        moveq   #0,d1
        move.b  (a3,d4.w),d1
        add.w   #12,d1
        moveq   #1,d2
        moveq   #22,d3
        bsr.s   playNote
        move.w  d0,d4
        and.w   #7,d4
        lea     bassLine,a4
        moveq   #0,d1
        tst.b   (a4,d4.w)
        beq.s   .done
        move.b  (a3),d1
        moveq   #0,d2
        moveq   #60,d3
        bsr.s   playNote
.done:  rts

playNote:                               ; d1 note, d2 voice, d3 volume
        add.w   d1,d1
        move.w  (a2,d1.w),d1
        lea     volumes,a0
        add.w   d2,d2
        move.w  d3,(a0,d2.w)
        lsl.w   #3,d2
        lea     AUD0(a5),a0
        add.w   d2,a0
        tst.w   d2
        bne.s   .set
        add.w   d1,d1                   ; bass: an octave lower
.set:   move.w  d1,6(a0)
        move.w  d3,8(a0)
        rts

; --- Preparations, while the system is still running

makeSine:                               ; two parabolas are close enough
        lea     sine,a0
        lea     256(a0),a1
        moveq   #0,d0
.value: move.w  #128,d1
        sub.w   d0,d1
        mulu    d0,d1
        lsl.w   #2,d1
        move.w  d1,(a0)+
        neg.w   d1
        move.w  d1,(a1)+
        addq.w  #1,d0
        cmp.w   #128,d0
        bne.s   .value
        rts

makeBall:                               ; a lit ball in seven colours, and its mask
        lea     ballImage,a0
        lea     ballMask,a1
        moveq   #-(BALL-1),d1           ; -31, -29 ... 31
.line:  moveq   #-(BALL-1),d0
        moveq   #0,d6
.pixel: bsr.s   shade
        tst.w   d2
        beq.s   .next
        move.w  d6,d3
        lsr.w   #3,d3
        move.w  d6,d4
        not.w   d4                      ; bset takes the lowest three bits
        moveq   #DEPTH-1,d5
.plane: bset    d4,(a1,d3.w)
        lsr.w   #1,d2
        bcc.s   .empty
        bset    d4,(a0,d3.w)
.empty: addq.w  #6,d3
        dbf     d5,.plane
.next:  addq.w  #1,d6
        addq.w  #2,d0
        cmp.w   #BALL,d0
        blt.s   .pixel
        lea     6*DEPTH(a0),a0
        lea     6*DEPTH(a1),a1
        addq.w  #2,d1
        cmp.w   #BALL,d1
        blt.s   .line
        rts

shade:                                  ; d0 x, d1 y -> d2 colour, 0 outside
        move.w  d0,d2
        muls    d2,d2
        move.w  d1,d3
        muls    d3,d3
        add.w   d3,d2
        cmp.w   #(BALL-1)*(BALL-1),d2
        bhi.s   .outside
        moveq   #10,d2                  ; distance from the light
        add.w   d0,d2
        muls    d2,d2
        moveq   #12,d3
        add.w   d1,d3
        muls    d3,d3
        add.w   d3,d2
        ext.l   d2
        divu    #340,d2
        neg.w   d2
        addq.w  #7,d2
        rts
.outside:
        moveq   #0,d2
        rts

writeText:                              ; into a plane of its own
        move.l  graphics,a6
        lea     bitMap,a0
        moveq   #1,d0
        move.l  #STRIDE*8,d1            ; lines as far apart as those of the balls
        move.l  #HEIGHT,d2
        jsr     InitBitMap(a6)
        move.l  #textPlane,bitMap+8
        lea     rastPort,a1
        jsr     InitRastPort(a6)
        move.l  #bitMap,rastPort+4
        lea     rastPort,a1
        moveq   #1,d0
        jsr     SetAPen(a6)
        lea     topaz,a0                ; the font of the user may be too wide for a line
        jsr     OpenFont(a6)
        move.l  d0,font
        beq.s   .write
        move.l  d0,a0
        lea     rastPort,a1
        jsr     SetFont(a6)
.write: lea     title,a2
        moveq   #14,d2
        bsr.s   .centre
        lea     hint,a2
        moveq   #26,d2
        bsr.s   .centre
        move.l  font,d0
        beq.s   .done
        move.l  d0,a1
        jsr     CloseFont(a6)
.done:  rts

.centre:
        move.l  a2,a0
        moveq   #-1,d3
.count: addq.l  #1,d3
        tst.b   (a0)+
        bne.s   .count
        move.l  a2,a0
        move.l  d3,d0
        lea     rastPort,a1
        jsr     TextLength(a6)
        move.w  #ROW*8,d1
        sub.w   d0,d1
        lsr.w   #1,d1
        moveq   #0,d0
        move.w  d1,d0
        move.l  d2,d1
        lea     rastPort,a1
        jsr     Move(a6)
        move.l  a2,a0
        move.l  d3,d0
        lea     rastPort,a1
        jmp     Text(a6)

makeCopper:                             ; the fixed beginning is below; here a wait and a colour for each line
        lea     copperLines,a0
        move.l  #textPlane,d0
        move.w  d0,textLow
        swap    d0
        move.w  d0,textHigh
        lea     sky,a1
        moveq   #0,d7
.line:  cmp.w   #HEIGHT-1,d7
        bne.s   .water
        bsr     waitLine                ; the last line above is repeated
        move.l  #BPL1MOD<<16+(-ROW&$ffff),(a0)+
        move.l  #(BPL1MOD+2)<<16+(-ROW&$ffff),(a0)+
.water: cmp.w   #HEIGHT,d7
        bne.s   .colour
        lea     waterColours,a2         ; still in the line before
        move.w  #(TOP+HEIGHT-1)<<8+$df,(a0)+
        move.w  #$fffe,(a0)+
        move.w  #COLOR00,(a0)+
        move.w  water,(a0)+
        move.w  #COLOR00+2,d0
        moveq   #15-1,d1
.dark:  move.w  d0,(a0)+
        move.w  (a2)+,(a0)+
        addq.w  #2,d0
        dbf     d1,.dark
        move.l  #BPL1MOD<<16+(-(STRIDE+ROW)&$ffff),(a0)+  ; and now upwards
        move.l  #(BPL1MOD+2)<<16+(-(STRIDE+ROW)&$ffff),(a0)+
        lea     water,a1
.colour:
        cmp.w   #256-TOP,d7
        bne.s   .low
        move.l  #$ffdffffe,(a0)+        ; the copper counts only to 255
.low:   bsr.s   waitLine
        move.w  #COLOR00,(a0)+
        bsr.s   mixColour
        move.w  d0,(a0)+
        cmp.w   #HEIGHT,d7
        blt.s   .next
        bne.s   .shift
        move.l  a0,waterStart
        addq.l  #2,waterStart
.shift: move.l  #BPLCON1<<16,(a0)+
.next:  addq.w  #1,d7
        cmp.w   #HEIGHT+WATER,d7
        bne     .line
        move.l  #$fffffffe,(a0)+
        rts

waitLine:                               ; d7 line
        move.w  d7,d0
        add.w   #TOP,d0
        lsl.w   #8,d0
        or.w    #7,d0
        move.w  d0,(a0)+
        move.w  #$fffe,(a0)+
        rts

mixColour:                              ; d7 line, a1 colours 32 lines apart -> d0; a pattern hides the steps
        moveq   #31,d1
        and.w   d7,d1
        move.w  d7,d2
        cmp.w   #HEIGHT,d2
        blt.s   .above
        sub.w   #HEIGHT,d2
.above: lsr.w   #5,d2
        add.w   d2,d2
        movem.w (a1,d2.w),d3/d4
        moveq   #3,d5
        and.w   d7,d5
        lea     pattern,a2
        moveq   #0,d6
        move.b  (a2,d5.w),d6
        moveq   #0,d0
        lsl.w   #4,d3                   ; red, green and blue come to the top one after the other
        lsl.w   #4,d4
        bsr.s   .part
        bsr.w   .part
.part:  rol.w   #4,d3
        rol.w   #4,d4
        moveq   #15,d2
        and.w   d3,d2
        moveq   #32,d5
        sub.w   d1,d5
        mulu    d5,d2
        moveq   #15,d5
        and.w   d4,d5
        mulu    d1,d5
        add.w   d5,d2
        add.w   d6,d2
        lsr.w   #5,d2
        lsl.w   #4,d0
        or.w    d2,d0
        rts

        section tables,data

graphicsName: dc.b "graphics.library",0
topazName: dc.b "topaz.font",0
title:  dc.b    "ASSEMBLED WITH VASM",0
hint:   dc.b    "left mouse button: back to the shell",0
pattern: dc.b   4,20,12,28
        even
topaz:  dc.l    topazName               ; TextAttr
        dc.w    8                       ; height
        dc.b    0,1                     ; no style, from the ROM
sky:    dc.w    $001,$013,$025,$216,$427,$a36,$f94
water:  dc.w    $147,$025,$012
waterColours:
        dc.w    $123,$225,$436,$647,$858,$96a,$aac,$79b,$79b,$79b,$79b,$79b,$79b,$79b,$79b
waves:  dc.l    saw,square,soft
periods:                                ; from A 110 Hz on, for 32 bytes
        dc.w    1008,951,898,847,800,755,713,673,635,599,565,534
        dc.w    504,476,449,424,400,378,356,336,317,300,283,267
        dc.w    252,238,224,212,200,189,178,168,159,150,141,133,126
chords: dc.b    0,3,7,12, 8,12,15,20, 3,7,10,15, 10,14,17,22
bassLine: dc.b  1,0,0,1,0,0,1,0
melody: dc.b    24,0,0,0,27,0,26,0,24,0,0,0,19,0,0,0
        dc.b    20,0,0,0,24,0,22,0,20,0,0,0,15,0,0,0
        dc.b    19,0,0,0,22,0,24,0,27,0,0,0,22,0,0,0
        dc.b    26,0,0,0,24,0,22,0,17,0,19,0,22,0,0,0
        even
front:  dc.l    picture1                ; visible
back:   dc.l    picture2                ; being drawn

        section chipdata,data_c

saw:    dc.b    -120,-112,-104,-96,-88,-80,-72,-64,-56,-48,-40,-32,-24,-16,-8,0
        dc.b    8,16,24,32,40,48,56,64,72,80,88,96,104,112,120,0
square: dc.b    90,90,90,90,90,90,90,90,-40,-40,-40,-40,-40,-40,-40,-40
        dc.b    -40,-40,-40,-40,-40,-40,-40,-40,-40,-40,-40,-40,-40,-40,-40,-40
soft:   dc.b    0,24,48,70,89,105,117,124,127,124,117,105,89,70,48,24
        dc.b    0,-24,-48,-70,-89,-105,-117,-124,-127,-124,-117,-105,-89,-70,-48,-24

copper: dc.w    $1fc,0,$106,$c00        ; AGA as if it were not there
        dc.w    $08e,TOP<<8+$81,$090,$2cc1,$092,$38,$094,$d0
        dc.w    $100,$4200,$102,$77,$104,0,BPL1MOD,STRIDE-ROW,BPL1MOD+2,STRIDE-ROW
copperPlanes:
        dc.w    $0e0,0,$0e2,0,$0e4,0,$0e6,0,$0e8,0,$0ea,0
        dc.w    $0ec
textHigh: dc.w  0,$0ee
textLow: dc.w   0
        dc.w    $180,$001,$182,$310,$184,$620,$186,$a30,$188,$d51,$18a,$f82,$18c,$fb5,$18e,$ffd
        dc.w    $190,$cef,$192,$fff,$194,$fff,$196,$fff,$198,$fff,$19a,$fff,$19c,$fff,$19e,$fff
copperLines:
        ds.l    (HEIGHT+WATER)*3+32

        section variables,bss

graphics: ds.l  1
oldView: ds.l   1
font:   ds.l    1
waterStart: ds.l 1
oldInterrupts: ds.w 1
oldDma: ds.w    1
time:   ds.w    1
step:   ds.w    1
noteTime: ds.w  1
volumes: ds.w   3
sine:   ds.w    256
bitMap: ds.b    40
rastPort: ds.b  100

        section pictures,bss_c

picture1: ds.b  STRIDE*HEIGHT
picture2: ds.b  STRIDE*HEIGHT
textPlane: ds.b STRIDE*HEIGHT
ballImage: ds.b 6*DEPTH*BALL
ballMask: ds.b  6*DEPTH*BALL
