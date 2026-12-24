// KickAssembler: java -jar KickAss.jar demo.asm -debugdump
BasicUpstart2(start)

.macro border(color) {
    lda #color
    sta $d020
}

start:
    ldx #0
loop:
    border(5)
    jsr count
    jsr $ffe4       // GETIN in the KERNAL
    inx
    jmp loop

count:
    inc counter
    jsr delay
    rts

delay:
    ldy #3
wait:
    dey
    bne wait
    rts

counter: .byte 0
