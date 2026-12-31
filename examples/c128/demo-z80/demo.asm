; Demo for the second CPU of the C128: text, colour bars, a scroller and a tune, all by the Z80.
; F5 builds it with the assembler of the extension (sjasmplus) and stops at start. The part for the 8502 that starts the Z80 is added
; by itself. The space bar gives the computer back to the 8502, and with it to BASIC.
;
; For the Z80 the chips are ports: OUT (C) with their address in BC. Below $1000 it sees its own ROM instead of the screen of
; BASIC, so we have one of our own.

SCREEN  equ $2c00
COLOURS equ $d800
BACK    equ $d021               ; background
RASTER  equ $d012
FINE    equ $d016               ; bits 0 to 2: how far the picture is moved to the right
SID     equ $d400
CPU     equ $d505               ; MMU: bit 0 set is the 8502
ROW     equ 21                  ; of the scroller
BARS    equ 93                  ; first raster line: in every eighth, like 91, the VIC stops the CPU for a while
BAR_COUNT equ 20

  macro poke port, value
    ld bc,port
    ld a,value
    out (c),a
  endm

  org SCREEN+$400

start:
  di                            ; nobody here handles interrupts
  ld sp,start
  call clear
  ld hl,title
  ld de,SCREEN+2*40+9
  call print
  ld hl,hint
  ld de,SCREEN+18*40+7
  call print
  poke $d020,0
  poke $d018,$b4                ; screen at $2c00, letters from the ROM
  call silence
  poke SID+24,12                ; volume
  poke SID+5,$09                ; attack and decay
  poke SID+6,$00

main:
  call bars
  ld e,ROW*8+44
  call wait
  ld a,(shift)
  ld bc,FINE
  out (c),a                     ; 38 columns, so that nothing pops up at the edges
  ld e,250
  call wait
  poke FINE,$08
  call scroll
  call music
  ld hl,frame
  inc (hl)
  poke $dc00,$7f                ; keyboard: the row with the space bar
  ld bc,$dc01
  in a,(c)
  and $10
  jp nz,main

  call silence
  poke BACK,11
  poke CPU,$b1                  ; the 8502 goes on behind the place where it started us
  nop
  jp start                      ; a second SYS wakes the Z80 here

; Waits for raster line e.
wait:
  ld bc,RASTER
.loop:
  in a,(c)
  cp e
  jr nz,.loop
  ret

; Four raster lines for each colour. It changes between two lines, where the picture does not show it.
bars:
  ld a,(frame)
  rrca
  and $1f
  ld l,a
  ld h,high colours
  ld e,BARS
  ld d,BAR_COUNT
.next:
  call wait
  call delay
  ld a,(hl)
  ld bc,BACK
  out (c),a
  inc l
  res 5,l                       ; the table has 32 colours
  ld a,e
  add a,4
  ld e,a
  dec d
  jr nz,.next
  call wait
  call delay
  poke BACK,0
  ret

; To the end of the line.
delay:
  ld b,4
.loop:
  djnz .loop
  ret

; Moves the text one pixel to the left; every eight pixels it goes on by one character.
scroll:
  ld hl,shift
  dec (hl)
  ret p
  ld (hl),7
  ld hl,(position)
  inc hl
  ld a,(hl)
  or a
  jr nz,.on
  ld hl,message
.on:
  ld (position),hl
  ld de,SCREEN+ROW*40
  ld b,40
.copy:
  ld a,(hl)
  or a
  jr nz,.char
  ld hl,message                 ; the text begins again behind its end
  ld a,(hl)
.char:
  and $3f                       ; ASCII to screen code
  ld (de),a
  inc hl
  inc de
  djnz .copy
  ret

; One note every eight frames.
music:
  ld a,(frame)
  and 7
  ret nz
  ld a,(note)
  inc a
  and NOTES-1
  ld (note),a
  add a,a
  ld e,a
  ld d,0
  ld hl,tune
  add hl,de
  ld bc,SID+4
  ld a,$20                      ; let go of the last one
  out (c),a
  ld a,(hl)
  ld bc,SID
  out (c),a
  inc hl
  ld a,(hl)
  inc c
  out (c),a
  poke SID+4,$21                ; sawtooth
  ret

silence:
  ld bc,SID+24
  xor a
.loop:
  out (c),a
  dec c
  jp p,.loop                    ; down to $d400
  ret

; Spaces everywhere, in white.
clear:
  ld hl,SCREEN
  ld bc,1000
.space:
  ld (hl),' '
  inc hl
  dec bc
  ld a,b
  or c
  jr nz,.space
  ld bc,COLOURS
.white:
  ld a,1
  out (c),a
  inc bc
  ld a,b
  cp high (COLOURS+$400)
  jr nz,.white
  poke BACK,0
  ret

; Text at hl with a 0 at its end to the screen at de.
print:
  ld a,(hl)
  or a
  ret z
  and $3f
  ld (de),a
  inc hl
  inc de
  jr print

frame:    db 0
shift:    db 7
note:     db 0
position: dw message

title:   db "RETRO EMULATOR ON Z80",0
hint:    db "SPACE GOES BACK TO BASIC",0
message: db "                                        "
         db "HELLO FROM THE OTHER CPU OF THE C128 ... THE 8502 SLEEPS WHILE THE Z80 DRAWS THE BARS, "
         db "MOVES THIS TEXT AND PLAYS THE TUNE ... ",0

tune:    dw $0ea3,$1167,$15ed,$1d45, $15ed,$1167,$0ea3,$1167
         dw $0ba0,$0ea3,$1167,$173b, $1167,$0ea3,$0ba0,$0ea3
         dw $1167,$15ed,$1a14,$22cd, $1a14,$15ed,$1167,$15ed
         dw $0d0a,$106d,$1389,$1a14, $1389,$106d,$0d0a,$106d
NOTES    equ ($-tune)/2

  align 256
colours: db 0,6,6,14,14,3,3,1, 1,3,3,14,14,6,6,0
         db 0,9,9,8,8,7,7,1, 1,7,7,8,8,9,9,0
