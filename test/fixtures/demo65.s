; cc65: ca65 -g demo65.s && ld65 -C demo65.cfg demo65.o -o demo65.prg --dbgfile demo65.dbg -Ln demo65.lbl
.macro border color
    lda #color
    sta $d020
.endmacro

.segment "LOADADDR"
    .word $0801
.segment "CODE"
    .word next, 10
    .byte $9e, "2061", 0
next:
    .word 0

start:
    ldx #0
loop:
    border 5
    jsr count
    inx
    jmp loop

count:
    inc counter
    rts

counter: .byte 0
