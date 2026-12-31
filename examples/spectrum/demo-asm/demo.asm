; ZX Spectrum: colours that run through a title, a scroller, moving stripes in the border and a tune from the beeper.
; F5 builds and starts it. The assembler, sjasmplus, comes with the extension.

BORDER  equ $fe                 ; port: bits 0-2 border, bit 4 beeper
ATTRS   equ $5800
TITLE   equ ATTRS + 8 * 32      ; the lines of the title
CHARS   equ $3c00               ; the font in the ROM starts at $3d00, with the space (32)
SCROLL  equ $50e0               ; pixels of the last line of the screen

        org $8000

start:  di
        ld sp,$ff00
        call clear
        ld hl,title
        ld de,$4800 + 32 + 10   ; line 9, column 10
        call print
        ld a,$be                ; a table with 257 times $bf: whatever is on the bus, the interrupt goes to $bfbf
        ld i,a
        ld hl,$be00
        ld de,$be01
        ld bc,256
        ld (hl),$bf
        ldir
        ld a,$c3                ; jp irq
        ld ($bfbf),a
        ld hl,irq
        ld ($bfc0),hl
        im 2
        ei

main:   halt                    ; once per frame
        call stripes
        jr main

; Once per frame, at the top of the picture.
irq:    push af,bc,de,hl
        ld hl,frame
        inc (hl)
        call colours
        call scroll
        call music
        pop hl,de,bc,af
        ei
        ret

; Black, with nothing on it.
clear:  ld hl,$4000
        ld de,$4001
        ld bc,$17ff
        ld (hl),0
        ldir
        ld hl,ATTRS
        ld de,ATTRS + 1
        ld bc,$2ff
        ld (hl),%01000111       ; bright white
        ldir
        ret

; hl: text up to a 0, de: where on the screen
print:  ld a,(hl)
        or a
        ret z
        push hl,de
        call glyph
        ld b,8
.row:   ld a,(hl)
        ld (de),a
        inc hl
        inc d                   ; the next line of a character is 256 bytes further
        djnz .row
        pop de,hl
        inc hl
        inc de
        jr print

; a: character -> hl: its 8 bytes in the ROM
glyph:  ld l,a
        ld h,0
        add hl,hl
        add hl,hl
        add hl,hl
        ld bc,CHARS
        add hl,bc
        ret

; The colours of three lines run from right to left.
colours:
        ld a,(frame)
        rrca
        rrca
        and 63
        ld c,a
        ld hl,TITLE
        ld b,96
.next:  ld a,c
        and 7
        jr nz,.visible
        inc a                   ; no black
.visible:
        or %01000000
        ld (hl),a
        inc hl
        inc c
        djnz .next
        ret

; One pixel to the left; a new character comes in every 8 frames.
scroll: ld a,(shift)
        dec a
        and 7
        ld (shift),a
        jr nz,.move
        ld hl,(position)
        ld a,(hl)
        or a
        jr nz,.known
        ld hl,message           ; from the beginning
        ld a,(hl)
.known: inc hl
        ld (position),hl
        call glyph
        ld de,buffer
        ld bc,8
        ldir
.move:  ld de,buffer
        ld hl,SCROLL + 31
        ld c,8
.row:   push hl
        ex de,hl
        rl (hl)                 ; its top bit moves into the line
        inc hl
        ex de,hl
        ld b,32
.byte:  rl (hl)
        dec l
        djnz .byte
        pop hl
        inc h
        dec c
        jr nz,.row
        ret

; Stripes in the border below the interrupt, and the tone: the beeper hangs on the same port.
stripes:
        ld a,(frame)
        ld e,a
        ld d,0                  ; the beeper
        ld a,(tone)
        ld c,a
        ld hl,560               ; ends before the next interrupt
.loop:  dec c
        jr nz,.same
        ld a,(tone)
        ld c,a
        ld a,d
        xor 16
        ld d,a
.same:  ld a,l
        add a,e
        rrca
        rrca
        rrca
        and 7
        or d
        out (BORDER),a
        dec hl
        ld a,h
        or l
        jr nz,.loop
        ret

; The next note every 8 frames.
music:  ld a,(frame)
        and 7
        ret nz
        ld a,(note)
        inc a
        and 15
        ld (note),a
        ld l,a
        ld h,0
        ld de,tune
        add hl,de
        ld a,(hl)
        ld (tone),a
        ret

title:  db "RETRO EMULATOR", 0
message:
        db "HELLO FROM THE ZX SPECTRUM ... Z80 ASSEMBLER WITH F5, BREAKPOINTS IN THE SOURCE AND NOTHING TO INSTALL ...      ", 0
tune:   db 40, 30, 27, 20, 40, 30, 27, 20, 45, 36, 30, 22, 45, 36, 30, 22

frame:  db 0
shift:  db 0
position:
        dw message
note:   db 0
tone:   db 40
buffer: ds 8
