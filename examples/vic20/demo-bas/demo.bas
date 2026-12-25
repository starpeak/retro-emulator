10 rem vic-20 without expansion, basic v2: a ball paints and plays, the joystick steers it
20 rem f5 or the play button in vs code builds demo.prg and starts it
100 s=7680:c=38400:v=36878:dim n(7)
110 fori=0to7:readn(i):next
120 print"{clr}{blk}   painting ball":poke36879,25
130 print"{home}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{down}{blu} joystick:  steer it";
140 fori=0to21:pokes+44+i,64:pokec+44+i,0:pokes+418+i,64:pokec+418+i,0:next
150 x=3:y=5:p=1:q=1:f=2:k=0
200 rem --- one step
210 a=s+22*y+x:pokea,102:pokea+c-s,f
220 gosub 400
230 x=x+p:y=y+q:h=0
240 ifx<0orx>21thenp=-p:x=x+2*p:h=1
250 ify<3ory>18thenq=-q:y=y+2*q:h=2
260 a=s+22*y+x:pokea,81:pokea+c-s,0
270 ifh=0thenpokev-3,0:pokev-1,0:goto300
280 f=f+1:iff=8thenf=2
290 k=(k+h)and7:pokev-3,n(k):pokev-1,200
300 pokev-4,n((k+2)and7):ifhthenpokev-4,n(k)
310 pokev,10:goto210
400 rem --- joystick: a push changes the direction
410 poke37154,127:j=peek(37152)and128:poke37154,255:w=peek(37137)
420 ifj=0thenp=1
430 if(wand16)=0thenp=-1
440 if(wand4)=0thenq=-1
450 if(wand8)=0thenq=1
460 return
500 data 195,201,207,215,219,225,219,215
