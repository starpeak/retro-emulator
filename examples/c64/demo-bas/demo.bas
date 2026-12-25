10 rem *** demo in basic v2: sprites, sound, joystick ***
20 rem f5 or the play button in vs code builds demo.prg and starts it
30 rem
100 rem --- screen ---
110 poke53280,0:poke53281,0
120 print"{clr}{down}{wht}         retro emulator: basic v2"
130 print"{down}{cyn}  joystick 2 moves the big ball,"
140 print"  fire changes its colour"
150 fori=1to16:readc:c$=c$+chr$(c):next
160 fori=0to39:printmid$(c$,(iand15)+1,1);"{rvon} ";:next:print"{rvof}"
200 rem --- sprite shape at 832 = block 13 ---
210 fori=0to62:reada:poke832+i,a:next
220 v=53248:pokev+21,3
230 poke2040,13:poke2041,13
240 pokev+39,2:pokev+40,14
250 pokev+23,1:pokev+29,1:rem ball 0 is twice as big
260 x=150:y=140:rem ball 0, joystick
270 a=100:b=100:da=6:db=5:rem ball 1, bounces
300 rem --- sound: voice 1 melody, voice 2 bass ---
310 s=54272:fori=0to24:pokes+i,0:next
320 pokes+24,15:pokes+5,9:pokes+6,0:pokes+12,10:pokes+13,0
330 dimh(15),l(15),g(15),k(15)
340 fori=0to15:readf:h(i)=int(f/256):l(i)=f-256*h(i):next
350 fori=0to15:readf:g(i)=int(f/256):k(i)=f-256*g(i):next
400 rem --- main loop ---
410 n=(n+1)and15
420 pokes+1,h(n):pokes,l(n):pokes+4,16:pokes+4,17
430 if(nand1)=0thenpokes+8,g(n):pokes+7,k(n):pokes+11,32:pokes+11,33
440 fort=1to2
450 j=peek(56320)
460 if(jand1)=0theny=y-6
470 if(jand2)=0theny=y+6
480 if(jand4)=0thenx=x-6
490 if(jand8)=0thenx=x+6
500 if(jand16)=0thenpokev+39,(peek(v+39)and15)+1and15or1
510 ifx<24thenx=24
520 ifx>250thenx=250
530 ify<120theny=120
540 ify>205theny=205
550 a=a+da:ifa<30ora>245thenda=-da:a=a+da
560 b=b+db:ifb<110orb>225thendb=-db:b=b+db
570 pokev,x:pokev+1,y:pokev+2,a:pokev+3,b
580 next
590 goto410
800 rem --- colours of the line ---
810 data 28,28,150,150,129,129,158,158,30,30,153,153,154,154,31,31
900 rem --- ball ---
910 data 0,126,0,3,255,192,7,255,224,15,255,240,31,255,248,60,127,252
920 data 56,63,252,120,63,254,120,127,254,255,255,255,255,255,255,255,255,255
930 data 127,255,254,127,255,254,63,255,252,63,255,252,31,255,248,15,255,240
940 data 7,255,224,3,255,192,0,126,0
950 rem --- melody: a minor, f, c, g ---
960 data 7493,8911,11226,8911,5948,7493,8911,7493
970 data 8911,11226,13345,11226,6676,8411,9998,8411
980 rem --- bass ---
990 data 1873,0,1873,0,1487,0,1487,0,2228,0,2228,0,1669,0,1669,0
