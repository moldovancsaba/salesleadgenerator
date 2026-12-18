import math
W,H=1440,4600
centers=[(1180,330,40,1.0),(230,2450,44,1.15),(1200,4230,36,0.9)]
out=[f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}"><g fill="none" stroke="#1B2A4A" stroke-opacity="0.16" stroke-width="1">']
for ci,(cx,cy,n,sc) in enumerate(centers):
    for k in range(n):
        r=(34+k*26)*sc; t=k/n
        pts=[]
        for i in range(241):
            a=2*math.pi*i/240
            w=(9+30*t)*math.sin(3*a+k*0.21+ci)+(5+22*t)*math.sin(5*a-k*0.13+ci*2)+(3+12*t)*math.sin(9*a+k*0.4)
            rr=r+w
            pts.append(f'{cx+rr*math.cos(a)*1.45:.1f},{cy+rr*math.sin(a)*0.85:.1f}')
        out.append('<path d="M'+' L'.join(pts)+'Z"/>')
out.append('</g></svg>')
open('assets/waves-page-navy.svg','w').write(''.join(out))
