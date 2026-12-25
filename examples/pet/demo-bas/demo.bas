10 rem pet 2001 to 4032, 40 columns: a kaleidoscope of petscii characters that plays
20 rem f5 or the play button in vs code builds demo.prg and starts it
100 dim c(9),n(9)
110 fori=0to9:readc(i):next
120 fori=0to9:readn(i):next
130 s=32768:print"{clr}"
140 poke59467,16:rem the shift register at cb2 is the speaker
200 rem --- a line that wanders, mirrored in both directions
210 x=int(rnd(1)*20):y=int(rnd(1)*12):k=int(rnd(1)*10)
220 u=int(rnd(1)*3)-1:v=int(rnd(1)*3)-1
230 forl=1to14
240 a=s+40*y:b=s+40*(24-y):z=c(k)
250 pokea+x,z:pokea+39-x,z:pokeb+x,z:pokeb+39-x,z
260 x=x+u:y=y+v
270 ifx<0orx>19thenu=-u:x=x+2*u
280 ify<0ory>11thenv=-v:y=y+2*v
290 ifl=1thenpoke59464,n(k):poke59466,15
300 ifl=7thenpoke59466,0
310 next
320 m=m+1:ifm<120then210
330 m=0:poke59466,0:print"{clr}":goto210
400 data 81,87,90,102,160,91,42,86,83,32
410 data 237,211,188,157,140,118,105,93,78,69
