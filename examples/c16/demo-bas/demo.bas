10 rem c16 and c116 (also plus/4), basic 3.5: drawing and sound without a single poke
20 rem f5 or the play button in vs code builds demo.prg and starts it
100 color0,1:color4,1:color1,2,7
110 graphic1,1
120 vol6
130 char1,8,1,"circles, colours, basic 3.5"
200 rem --- a flower of ellipses, each in another colour
210 fori=0to11
220 color1,i+2,6
230 circle1,160,100,90,28,,,i*15
240 sound1,770+i*12,8
250 nexti
300 rem --- a frame of lines
310 fori=0to24
320 color1,2+(iand7),4
330 draw1,i*6,199toi*13,15
335 draw1,319-i*6,199to319-i*13,15
340 sound2,600+i*14,3
350 nexti
400 rem --- a ring in the middle
410 color1,8,7
420 circle1,160,100,22,18
440 color1,3,6:char1,17,12," c16 ",1
500 rem --- a tune that never ends, the border goes with it
510 dimn(15):fori=0to15:readn(i):next
520 do
530 fori=0to15
540 color4,3+(iand7),2+(iand3)
550 sound1,n(i),12:if(iand3)=0thensound2,n(i)-300,20
560 fort=1to90:nextt
570 nexti
580 loop
600 data 770,810,854,881,854,810,770,739,770,798,834,854,834,798,739,685
