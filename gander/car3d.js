/* Gander garage: a 3D model of each car, generated from its proportions.
   The model is lofted from a side profile (hood, windshield, roof, rear glass, deck) and a rounded cross-section,
   then dressed with wheels, lights, glass and the garage mods. It is generated from numbers: it is not a scan of the photo.
   Exposes window.Car3D = { clean, spec, show, hide }. three.js loads on first use. */
(function(){
'use strict';
const THREE_URL='https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js';
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),lerp=(a,b,t)=>a+(b-a)*t;
const hexOk=h=>typeof h==='string'&&/^#[0-9a-f]{6}$/i.test(h)?h.toLowerCase():'';

/* ---------- Spec: millimetres and fractions that describe one car ----------
   l,w,h length, width, height · wb wheelbase · wd tyre diameter · gc ground clearance (mm)
   hd,ws,re,tl positions along the length from the front bumper (0..1): windshield base, windshield top, roof end, rear glass base
   bl,rr,dk heights as a fraction of h: beltline, roof at its rear end, trunk lid or bed rail
   dr doors (2|4) · rh roof color if it differs · wh wheel color
   gr grille · lp headlamps · tp tail lamps · tr window and grille trim · sk wheel spokes · sw steel wheels · cl black lower cladding · rl roof rails · ex exhaust tips */
const BASE={
  hatch:  {l:4050,w:1760,h:1480,wb:2560,wd:630,gc:150,hd:.27,ws:.40,re:.86,tl:.975,bl:.60,rr:.94,dk:.60,dr:4},
  sedan:  {l:4750,w:1830,h:1450,wb:2780,wd:660,gc:150,hd:.28,ws:.42,re:.70,tl:.86,bl:.62,rr:.95,dk:.64,dr:4},
  coupe:  {l:4550,w:1880,h:1310,wb:2700,wd:680,gc:125,hd:.34,ws:.48,re:.68,tl:.90,bl:.62,rr:.93,dk:.63,dr:2},
  suv:    {l:4650,w:1900,h:1700,wb:2750,wd:740,gc:210,hd:.26,ws:.37,re:.88,tl:.975,bl:.60,rr:.96,dk:.60,dr:4},
  truck:  {l:5600,w:2000,h:1900,wb:3550,wd:820,gc:240,hd:.25,ws:.34,re:.56,tl:.60,bl:.62,rr:.98,dk:.60,dr:4},
  van:    {l:5000,w:1950,h:1950,wb:3050,wd:700,gc:170,hd:.12,ws:.24,re:.96,tl:.99,bl:.55,rr:.99,dk:.55,dr:4},
  classic:{l:4900,w:1850,h:1380,wb:2850,wd:680,gc:150,hd:.33,ws:.45,re:.68,tl:.82,bl:.64,rr:.95,dk:.63,dr:2}
};
const TUNE={
  Economy:{l:.93,w:.97},Luxury:{l:1.05,w:1.02},Tuner:{gc:.8},
  Exotic:{set:{l:4560,w:1990,h:1180,wb:2680,wd:700,gc:110,hd:.24,ws:.42,re:.60,tl:.80,bl:.63,rr:.92,dk:.62,dr:2}},
  Utility:{l:1.04,h:1.06,wd:1.06,gc:1.1}
};
function clean(r){
  if(!r||typeof r!=='object')return null;
  const n=(a,b)=>{const v=+(r[a]!==undefined?r[a]:r[b]);return Number.isFinite(v)&&v>0?v:NaN};
  const mm=v=>v<30?v*1000:v,fr=v=>v>1.5?v/100:v,or=(v,d)=>Number.isFinite(v)?v:d;
  const g=(a,b)=>r[a]!==undefined?r[a]:r[b],one=(v,list)=>list.includes(v)?v:'',flag=v=>v===true||v===1?1:v===false||v===0?0:-1;
  let l=mm(n('l','len')),w=mm(n('w','wid')),h=mm(n('h','hgt'));
  if(!(l>0&&w>0&&h>0))return null;
  l=clamp(l,2400,6800);w=clamp(w,1300,2400);h=clamp(h,950,3000);
  const hd=clamp(or(fr(n('hd','hood')),.28),.06,.46),ws=clamp(or(fr(n('ws','wsTop')),hd+.13),hd+.05,.64);
  const re=clamp(or(fr(n('re','roofEnd')),.8),ws+.08,.985),tl=clamp(or(fr(n('tl','tail')),.95),re+.005,1);
  const bl=clamp(or(fr(n('bl','belt')),.6),.45,.76);
  return {l:Math.round(l),w:Math.round(w),h:Math.round(h),
    wb:Math.round(clamp(or(mm(n('wb','wb')),l*.58),l*.48,l*.74)),
    wd:Math.round(clamp(or(mm(n('wd','wheel')),h*.42),480,Math.min(1050,h*.6))),
    gc:Math.round(clamp(or(n('gc','clear'),170),80,380)),
    hd:+hd.toFixed(3),ws:+ws.toFixed(3),re:+re.toFixed(3),tl:+tl.toFixed(3),bl:+bl.toFixed(3),
    rr:+clamp(or(fr(n('rr','rearRoof')),.95),.7,1).toFixed(3),dk:+clamp(or(fr(n('dk','deck')),bl),.38,.8).toFixed(3),
    dr:+(r.dr!==undefined?r.dr:r.doors)===2?2:4,rh:hexOk(r.rh!==undefined?r.rh:r.roofHex),wh:hexOk(r.wh!==undefined?r.wh:r.wheelHex),
    gr:one(g('gr','grille'),['slats','mesh','split','none']),lp:one(g('lp','lamps'),['slim','block','round']),tp:one(g('tp','tails'),['bar','horizontal','vertical','round']),
    tr:one(g('tr','trim'),['chrome','black','body']),sk:Number.isFinite(+g('sk','spokes'))&&+g('sk','spokes')>0?clamp(Math.round(+g('sk','spokes')),4,12):0,
    sw:flag(g('sw','steelWheels'))===1?1:0,cl:flag(g('cl','cladding')),rl:flag(g('rl','rails'))===1?1:0,
    ex:Number.isFinite(+g('ex','exhausts'))&&g('ex','exhausts')!==''&&g('ex','exhausts')!==null&&g('ex','exhausts')!==undefined?clamp(Math.round(+g('ex','exhausts')),0,4):-1};
}
function hash(s){let h=2166136261;for(let i=0;i<s.length;i++){h^=s.charCodeAt(i);h=Math.imul(h,16777619)}return h>>>0}
/* The spec to draw: the car's own when it has one, else a template for its body style and class, varied a little per model. */
function spec(shape,cls,raw,seed){
  const own=clean(raw);if(own)return own;
  const t=TUNE[cls]||{},b=Object.assign({},t.set&&(shape==='coupe'||shape==='classic')?t.set:BASE[shape]||BASE.sedan);
  for(const k of ['l','w','h','wd','gc'])if(t[k])b[k]=b[k]*t[k];
  let h=hash(String(seed||shape));const j=()=>{h=Math.imul(h^(h>>>15),2246822519)>>>0;return (h%1000)/1000-.5};
  b.l*=1+j()*.05;b.h*=1+j()*.04;b.wb=b.wb*(1+j()*.03);b.hd+=j()*.02;b.re+=j()*.02;b.rr+=j()*.02;
  return clean(b);
}

/* ---------- Geometry ---------- */
const N=150,K=17,RING=2*K-2;
/* Styling choices the spec did not state, filled in from body style and model year. */
function style(sp,look){
  const sh=look.shape,old=sh==='classic'||(look.year&&look.year<1990),tall=sh==='truck'||sh==='suv'||sh==='van',yr=look.year||2016;
  return {gr:sp.gr||(tall||old?'slats':'mesh'),lp:sp.lp||(old?'round':yr>=2014?'slim':'block'),tp:sp.tp||(old?'round':sh==='truck'||sp.tl>=.93?'vertical':'horizontal'),
    sk:sp.sk||(sh==='truck'?6:5),steel:!!sp.sw,cl:sp.cl===0||sp.cl===1?!!sp.cl:sh==='truck'||sh==='suv',tr:sp.tr||(old?'chrome':'black'),rl:!!sp.rl,
    ex:sp.ex>=0?sp.ex:1,modern:!old&&yr>=2008,drl:!old&&yr>=2012,sport:look.cls==='Sport'||look.cls==='Exotic'||look.cls==='Tuner'};
}
function profile(sp,look,sty){
  const L=sp.l/1000,H=sp.h/1000,r=sp.wd/2000,gc=sp.gc/1000,wide=look.kit==='wide',W=sp.w/1000*(wide?1.05:1);
  const truck=look.shape==='truck',twoBox=!truck&&sp.tl>=.93,tall=truck||look.shape==='suv'||look.shape==='van';
  const beltY=sp.bl*H,cowlY=beltY-.03,deckY=Math.min(sp.dk*H,sp.rr*H-.05);
  const slope=tall?.1:look.shape==='coupe'?.2:.15,noseY=clamp(cowlY-Math.min(.3,sp.hd*L*slope*1.2),gc+.36,cowlY);
  const fo=clamp((L-sp.wb/1000)*(truck?.4:.46),r+.1,L-sp.wb/1000-r-.1),xa=[fo,fo+sp.wb/1000];
  const pts=[[0,noseY],[sp.hd,cowlY],[sp.ws,H-.025],[lerp(sp.ws,sp.re,.45),H],[sp.re,sp.rr*H]];
  if(truck)pts.push([Math.max(sp.tl,sp.re+.012),deckY],[1,deckY]);
  else if(twoBox)pts.push([sp.tl,beltY+.03],[1,Math.max(noseY,beltY-.16)]);
  else pts.push([sp.tl,deckY],[1,deckY-.05]);
  const top=new Float32Array(N+1);
  for(let i=0;i<=N;i++){const x=i/N;let k=0;while(k<pts.length-2&&x>pts[k+1][0])k++;
    const a=pts[k],b=pts[k+1];top[i]=lerp(a[1],b[1],clamp((x-a[0])/Math.max(1e-4,b[0]-a[0]),0,1))}
  for(let p=0;p<3;p++){const c=top.slice();for(let i=1;i<N;i++)top[i]=c[i-1]*.25+c[i]*.5+c[i+1]*.25}
  const st=[],band=sty.lp==='slim'?.075:sty.lp==='round'?.1:.125;
  for(let i=0;i<=N;i++){
    const xf=i/N,x=xf*L,d=Math.min(x,L-x);
    let yT=top[i]-(d<.14?.08*Math.pow(1-d/.14,2):0);
    const yB=Math.min(yT,beltY+(xf-.4)*.05*H*(tall?.4:1)),hg=yT-yB,g=clamp(hg/.2,0,1);
    let yb=gc+.05*Math.pow(clamp(1-x/Math.max(.05,xa[0]-r-.05),0,1),2)+.07*Math.pow(clamp(1-(L-x)/Math.max(.05,L-xa[1]-r-.05),0,1),2);
    let flare=0,sh=yB,arch=false;
    for(const a of xa){const dx=Math.abs(x-a),ra=r+.07;
      if(dx<ra)yb=Math.max(yb,r+Math.sqrt(ra*ra-dx*dx));
      if(dx<ra+.3)sh=Math.max(sh,(2*r+.15)*(1-.35*Math.pow(dx/(ra+.3),2)));
      if(dx<ra+.06)arch=true;
      const fl=(wide?.045:sty.cl?.014:.006),fw=ra+.1;if(dx<fw)flare=Math.max(flare,fl*(1-Math.pow(dx/fw,2)))}
    yb=Math.min(yb,sh-.13);
    const cf=.6,cr=.45,u=x<cf?1-x/cf:L-x<cr?1-(L-x)/cr:0,w=W/2*(1-.3*Math.pow(u,2.2))+flare;
    st.push({xf,X:L/2-x,yT,yB,sh,hg,g,yb,w,arch,bed:truck&&xf>sp.tl+.025});
  }
  return {L,W,H,r,gc,xa,st,truck,twoBox,tall,beltY,cowlY,deckY,noseY,wide,band};
}
/* One half cross-section, from the centre of the floor round to the centre of the roof. sh is the shoulder: the beltline,
   lifted into a fender ridge over each wheel where the hood or deck sits lower than the tyre. */
function half(s,P){
  const w=s.w,yb=s.yb,sh=s.sh,yT=Math.max(s.yT,s.yB),h=Math.max(0,yT-sh),sk=Math.min(.14,(sh-yb)*.45),low=yb+sk,crown=.012+.022*s.g;
  const zr=w*(1-.17*s.g),zg=t=>lerp(.955*w,zr*.94,t),drop=s.bed?Math.min(.45,P.deckY-P.gc-.3):0,over=Math.max(0,sh-yT);
  return [[0,yb],[.55*w,yb],[.9*w,yb],[.985*w,yb+.35*sk],[w,low],[w*1.004,low+(sh-low)*.45],[w*1.003,Math.max(sh-.035-P.band,low+(sh-low)*.62)],
    [.992*w,sh-Math.min(.035,(sh-low)*.2)],[.97*w,sh],
    [zg(.12),sh+.12*h],[zg(.55),sh+.55*h],[zg(.92),sh+.92*h],[zr*.9,sh+h*.985+crown*.2-over*.12],
    [zr*(s.bed?.84:.6),yT+over*.25+crown*.6-drop],[zr*.3,yT+crown*.88-drop],[zr*.08,yT+crown*.99-drop],[0,yT+crown-drop]];
}
function build(T,sp,look){
  const sty=style(sp,look),P=profile(sp,look,sty),{L,W,H,r,st}=P,grp=new T.Group(),M=materials(T,look,sp,sty);
  const pos=new Float32Array((N+1)*RING*3),halves=[];
  for(let i=0;i<=N;i++){
    const hp=half(st[i],P);halves.push(hp);
    for(let p=0;p<RING;p++){const q=p<K?hp[p]:hp[RING-p],o=(i*RING+p)*3;pos[o]=st[i].X;pos[o+1]=q[1];pos[o+2]=p<K?q[0]:-q[0]}
  }
  /* Which material each quad gets, from where it sits along the car (x) and around the ring (hs). */
  const sgEnd=P.truck?sp.re-.01:look.shape==='van'?sp.re-.02:sp.re+(sp.tl-sp.re)*(P.twoBox?.35:.45);
  const roofLen=sp.re-sp.ws,bp=sp.dr===2?sp.ws+roofLen*.62:sp.ws+roofLen*.4,cp=P.twoBox&&roofLen>.38?sp.ws+roofLen*.8:-1;
  const liv=look.livery,roofMat=liv==='roof'?'accent':sp.rh?'roof':'paint',sill=sty.tr==='chrome'?'chrome':sty.tr==='black'?'trim':'paint',pillar=sty.modern?'trim':roofMat;
  const sun=look.roof==='sunroof'?[sp.ws+.05,sp.ws+.05+roofLen*.42]:null,lampF=.03+.1/L,lampR=.025+.08/L;
  const mat=(i,hs)=>{
    const s=st[i],x=s.xf,side=s.g>.3&&x>sp.hd&&x<sgEnd;
    if(hs<=2)return 'under';
    if(hs===3)return sty.cl?'trim':'paint';
    if(hs===4)return liv==='offset'&&x>.06&&x<.94?'accent':'paint';
    if(hs===6){if(x<lampF&&sty.lp!=='round')return 'head';if(x>1-lampR&&sty.tp!=='round')return 'tail'}
    if(hs===5&&sty.tp==='vertical'&&x>1-lampR*.8)return 'tail';
    if(hs<=7)return 'paint';
    if(hs===8)return side?sill:'paint';
    if(hs===9||hs===10){
      if(side)return Math.abs(x-bp)>.009&&(cp<0||Math.abs(x-cp)>.009)?'glass':pillar;
      return sp.rh&&x>sp.hd&&x<sp.tl&&s.g>.3?'roof':'paint';
    }
    if(hs===11)return x>sp.hd&&x<sp.tl&&s.g>.3?roofMat:'paint';
    if(s.bed)return hs===12?'paint':'bed';
    if(x<sp.hd)return liv==='hood'&&x>.04?'accent':liv==='stripes'&&hs===14?'accent':'paint';
    if(x<sp.ws)return 'glass';
    if(x<sp.re){
      if(sun&&hs>=13&&x>sun[0]&&x<sun[1])return 'glass';
      return liv==='stripes'&&hs===14&&roofMat!=='accent'?'accent':roofMat;
    }
    if(x<sp.tl&&(sp.tl-sp.re>.03||P.truck))return 'glass';
    return liv==='stripes'&&hs===14?'accent':'paint';
  };
  const idx={};
  for(let i=0;i<N;i++)for(let p=0;p<RING;p++){
    const hs=p<K-1?p:RING-1-p,m=mat(i,hs),a=i*RING+p,b=i*RING+(p+1)%RING,c=a+RING,d=b+RING;
    (idx[m]=idx[m]||[]).push(a,b,d,a,d,c);
  }
  const geo=new T.BufferGeometry(),all=[],mats=[];
  geo.setAttribute('position',new T.BufferAttribute(pos,3));
  for(const k of Object.keys(idx)){geo.addGroup(all.length,idx[k].length,mats.length);mats.push(M[k]);for(const v of idx[k])all.push(v)}
  geo.setIndex(all);geo.computeVertexNormals();
  grp.add(new T.Mesh(geo,mats));
  /* End caps: flat faces closing the nose and tail. */
  for(const i of [0,N]){
    const v=[],hp=halves[i];let cy=0;for(const q of hp)cy+=q[1];cy/=K;
    v.push(st[i].X,cy,0);for(let p=0;p<=RING;p++){const q=p%RING<K?hp[p%RING]:hp[RING-p%RING];v.push(st[i].X,q[1],p%RING<K?q[0]:-q[0])}
    const ci=[];for(let p=1;p<=RING;p++)i?ci.push(0,p,p+1):ci.push(0,p+1,p);
    const cg=new T.BufferGeometry();cg.setAttribute('position',new T.Float32BufferAttribute(v,3));cg.setIndex(ci);cg.computeVertexNormals();
    grp.add(new T.Mesh(cg,M.paint));
  }
  const box=(sx,sy,sz,x,y,z,m,rz)=>{const b=new T.Mesh(new T.BoxGeometry(sx,sy,sz),m);b.position.set(x,y,z);if(rz)b.rotation.z=rz;grp.add(b);return b};
  const rod=(rad,len,x,y,z,m,seg)=>{const c=new T.Mesh(new T.CylinderGeometry(rad,rad,len,seg||20),m);c.rotation.z=Math.PI/2;c.position.set(x,y,z);grp.add(c);return c};
  const f=st[0],b=st[N],at=x=>st[clamp(Math.round(x*N),0,N)],hpF=halves[1],hpB=halves[N-1];

  /* ----- Face: grille, lower intake, lamps ----- */
  const fh=f.yT-f.yb,ly0=hpF[6][1],ly1=hpF[7][1],lh=Math.max(.04,ly1-ly0),lcy=(ly0+ly1)/2,gw=f.w*(sty.gr==='split'?1.0:1.12),ghh=Math.max(.07,Math.min(.2,fh*.3)),gy=lcy-(sty.lp==='slim'?ghh*.35:0);
  if(sty.gr!=='none'){
    const cells=sty.gr==='split'?[-.27,.27]:[0],cw=sty.gr==='split'?gw*.46:gw;
    for(const c of cells){
      box(.02,ghh,cw,f.X+.004,gy,c*gw,sty.gr==='mesh'?M.mesh:M.dark);
      if(sty.gr==='slats'){const n=Math.max(2,Math.round(ghh/.04));for(let k=0;k<n;k++)box(.012,.012,cw*.98,f.X+.014,gy-ghh/2+(k+.5)*ghh/n,c*gw,sty.tr==='chrome'?M.chrome:M.trim)}
      if(sty.tr==='chrome'){for(const sgn of [-1,1]){box(.014,.012,cw+.02,f.X+.014,gy+sgn*ghh/2,c*gw,M.chrome);box(.014,ghh,.012,f.X+.014,gy,c*gw+sgn*cw/2,M.chrome)}}
    }
  }else box(.012,.018,f.w*1.1,f.X+.004,gy,0,M.dark);
  box(.02,Math.min(.11,fh*.2),f.w*1.3,f.X+.004,f.yb+fh*.2,0,M.mesh);
  box(.035,.05,f.w*1.8,f.X+.002,f.yb+.035,0,M.trim);
  for(const z of [-1,1]){
    if(sty.lp==='round'){for(const k of [0,1]){const c=rod(.075,.03,f.X+.012,lcy,z*f.w*(.78-k*.24),M.lens,24);rod(.085,.02,f.X+.006,lcy,c.position.z,M.chrome,24)}}
    else{box(.026,lh,f.w*.4,f.X+.008,lcy,z*f.w*.7,M.head);if(sty.drl)box(.03,Math.max(.012,lh*.16),f.w*.4,f.X+.01,ly1-lh*.1,z*f.w*.7,M.drl)}
    box(.02,.035,f.w*.16,f.X+.006,f.yb+fh*.2,z*f.w*.82,M.lens);
  }
  /* ----- Tail: lamps, plate, bumper, exhaust ----- */
  const bh=b.yT-b.yb,ty0=hpB[6][1],ty1=hpB[7][1],th=Math.max(.045,ty1-ty0),tcy=(ty0+ty1)/2;
  if(sty.tp==='bar'){box(.022,th*.6,b.w*1.9,b.X-.008,tcy,0,M.tail);for(const z of [-1,1])box(.026,th,b.w*.3,b.X-.008,tcy,z*b.w*.78,M.tail)}
  for(const z of [-1,1]){
    if(sty.tp==='horizontal')box(.026,th,b.w*.52,b.X-.008,tcy,z*b.w*.62,M.tail);
    if(sty.tp==='vertical')box(.026,Math.min(.34,bh*.45),b.w*.2,b.X-.008,ty1-Math.min(.34,bh*.45)/2,z*b.w*.8,M.tail);
    if(sty.tp==='round')for(const k of [0,1])rod(.055,.03,b.X-.012,tcy,z*b.w*(.8-k*.2),M.tail,24);
  }
  const plateY=P.truck||P.twoBox?b.yb+bh*.5:b.yb+bh*.38;
  box(.012,.115,.36,b.X-.009,plateY,0,M.plate);
  box(.035,.06,b.w*1.8,b.X-.002,b.yb+.04,0,M.trim);
  if(sty.sport)box(.03,.07,b.w*1.2,b.X-.004,b.yb+.07,0,M.mesh);
  const exz=sty.ex>=4?[-.62,-.46,.46,.62]:sty.ex===2||sty.ex===3?[-.58,.58]:sty.ex===1?[-.55]:[];
  for(const z of exz){rod(.036,.12,b.X+.04,b.yb+.05,z*b.w,M.chrome,18);rod(.027,.125,b.X+.04,b.yb+.05,z*b.w,M.dark,18)}

  /* ----- Mirrors, handles, wipers, antenna, rails ----- */
  const mi=at(sp.hd+.03+.02/L);
  for(const z of [-1,1]){
    box(.1,.085,.15,mi.X,mi.sh+.075,z*(mi.w+.085),sp.rh||sty.tr==='black'?M.trim:M.paint);
    box(.012,.06,.115,mi.X-.052,mi.sh+.075,z*(mi.w+.085),M.chrome);
    box(.05,.025,.07,mi.X+.01,mi.sh+.04,z*(mi.w+.02),M.trim);
  }
  const fa=(P.xa[0]+r+.13)/L,ra=(P.xa[1]-r-.1)/L,cuts=sp.dr===2?[fa,Math.min(ra,bp+.03)]:[fa,bp,Math.min(ra+.04,sgEnd)];
  const lm=new T.LineBasicMaterial({color:0x000000,transparent:true,opacity:.5});
  for(const x of cuts){const i=clamp(Math.round(x*N),1,N-1),hp=halves[i];
    for(const z of [-1,1]){const pts=[];for(let j=3;j<=8;j++)pts.push(new T.Vector3(st[i].X,hp[j][1],z*(hp[j][0]+.004)));grp.add(new T.Line(new T.BufferGeometry().setFromPoints(pts),lm))}}
  for(let k=1;k<cuts.length;k++){const s=at(cuts[k]-.17/L);for(const z of [-1,1])box(.14,.024,.022,s.X,s.sh-.085,z*(s.w+.01),sty.tr==='chrome'?M.chrome:M.paint)}
  const wp=at(sp.hd+.006);for(const z of [-.52,.08])box(.02,.014,wp.w*.62,wp.X-.03,wp.yT+.03,z*wp.w+wp.w*.2,M.dark).rotation.y=.12;
  const rf=at(lerp(sp.ws,sp.re,.5));
  if(sty.modern&&!P.truck&&look.roof!=='rack'){const s=at(sp.re-.035);box(.16,.045,.035,s.X,s.yT+.04,0,roofMat==='paint'?M.paint:M[roofMat])}
  if(sty.rl&&look.roof!=='rack'){const a=at(sp.ws+.05),c=at(sp.re-.03);for(const z of [-1,1])box(Math.abs(a.X-c.X),.028,.03,(a.X+c.X)/2,rf.yT+.03,z*rf.w*.68,sty.tr==='chrome'?M.chrome:M.trim)}

  /* ----- Cabin, seen through the glass ----- */
  const cab0=at(sp.hd+.015),cabEnd=P.truck?sp.re-.01:Math.min(sgEnd+.03,sp.tl),cab1=at(cabEnd),cm=at((sp.hd+cabEnd)/2),floorY=P.gc+.1,cw=cm.w-.07;
  box(Math.abs(cab0.X-cab1.X),P.beltY-.04-floorY,cw*2,(cab0.X+cab1.X)/2,(floorY+P.beltY-.04)/2,0,M.cabin);
  box(.3,.1,cw*1.96,cab0.X-.16,P.beltY+.01,0,M.cabin);
  const sw=new T.Mesh(new T.TorusGeometry(.17,.018,10,28),M.dark);sw.position.set(cab0.X-.36,P.beltY+.07,-cw*.5);sw.rotation.y=Math.PI/2;sw.rotation.z=.35;grp.add(sw);
  const seat=(x,z,wd)=>{box(.14,.6,wd,x,P.beltY+.02,z,M.seat,-.2);box(.11,.17,Math.min(wd,.26),x-.07,P.beltY+.39,z,M.seat,-.2)};
  const fsx=L/2-(bp-.04)*L;seat(fsx,-cw*.5,.46);seat(fsx,cw*.5,.46);
  const rear=!(P.truck&&sp.dr===2)&&look.cls!=='Exotic'&&cabEnd-bp>.12;
  if(rear){const rx=L/2-(bp+(cabEnd-bp)*.72)*L;box(.14,.56,cw*1.8,rx,P.beltY+.01,0,M.seat,-.22);for(const z of [-.5,.5])box(.1,.15,.24,rx-.07,P.beltY+.36,z*cw,M.seat,-.22)}
  const hl0=at(sp.ws+.02),hl1=at(sp.re-.02);box(Math.abs(hl0.X-hl1.X),.012,rf.w*1.3,(hl0.X+hl1.X)/2,rf.yT-.045,0,M.liner);

  /* ----- Wheels ----- */
  const tw=clamp(W*.13,.19,.3);
  P.xa.forEach(xa=>{const s=at(xa/L);for(const z of [-1,1]){
    const wh=wheel(T,M,r,tw,sty);wh.position.set(L/2-xa,r,z*(s.w-tw/2-.012));if(z<0)wh.rotation.y=Math.PI;grp.add(wh);
    if(sty.cl||P.wide){const lip=new T.Mesh(new T.TorusGeometry(r+.075,P.wide?.035:.026,8,28,Math.PI),M.trim);lip.position.set(L/2-xa,r,z*(s.w-.006));grp.add(lip)}
  }});

  /* ----- Garage parts ----- */
  const tail=at(.975);
  if(look.spoiler==='lip')box(.14,.03,tail.w*1.7,tail.X+.02,tail.yT+.03,0,M.paint);
  if(look.spoiler==='wing'){const y=tail.yT+.24;box(.26,.03,tail.w*1.95,tail.X+.05,y,0,M.accent);for(const z of [-1,1])box(.05,.24,.03,tail.X+.06,y-.12,z*tail.w*.6,M.trim)}
  if(look.roof==='rack'){const a=at(sp.ws+roofLen*.22),c=at(sp.ws+roofLen*.72);
    for(const s of [a,c])box(.05,.03,s.w*1.5,s.X,s.yT+.09,0,M.trim);
    for(const z of [-1,1])box(Math.abs(a.X-c.X)+.3,.03,.035,(a.X+c.X)/2,rf.yT+.05,z*rf.w*.66,M.trim)}
  if(look.roof==='lightbar'){const s=at(sp.ws+.035);box(.07,.06,s.w*1.25,s.X,s.yT+.07,0,M.trim);box(.02,.045,s.w*1.2,s.X+.04,s.yT+.07,0,M.drl)}
  if(P.wide){const a=at(P.xa[0]/L+.12),c=at(P.xa[1]/L-.12);
    for(const z of [-1,1])box(Math.abs(a.X-c.X),.06,.05,(a.X+c.X)/2,P.gc+.02,z*(a.w-.01),M.trim);
    box(.1,.03,f.w*1.9,f.X+.02,f.yb+.01,0,M.trim)}
  if(P.truck){const s=at(1),dh=Math.min(.45,P.deckY-P.gc-.3);box(.04,dh,s.w*1.68,s.X+.02,P.deckY-dh/2,0,M.paint)}
  grp.traverse(o=>{if(o.isMesh)o.castShadow=true});
  grp.userData={L,W,H};
  return grp;
}
function wheel(T,M,r,tw,sty){
  const g=new T.Group(),rr=r*.64,face=tw/2-.03;
  const put=(mesh,z)=>{mesh.rotation.x=Math.PI/2;if(z)mesh.position.z=z;g.add(mesh);return mesh};
  const prof=[[rr,-tw/2],[r*.88,-tw/2],[r*.975,-tw*.4],[r,-tw*.22],[r,tw*.22],[r*.975,tw*.4],[r*.88,tw/2],[rr,tw/2]].map(p=>new T.Vector2(p[0],p[1]));
  put(new T.Mesh(new T.LatheGeometry(prof,48),M.tyre));
  put(new T.Mesh(new T.CylinderGeometry(rr,rr,tw*.94,40,1,true),M.barrel));
  const lip=new T.Mesh(new T.TorusGeometry(rr-.004,.011,8,48),M.rim);lip.position.z=tw/2-.012;g.add(lip);
  put(new T.Mesh(new T.CylinderGeometry(rr*.74,rr*.74,.022,36),M.disc),tw*.08);
  const cal=new T.Mesh(new T.BoxGeometry(rr*.5,rr*.26,.07),sty.sport?M.caliper:M.dark);cal.position.set(-rr*.2,rr*.52,tw*.1);cal.rotation.z=.36;g.add(cal);
  if(sty.steel){
    put(new T.Mesh(new T.CylinderGeometry(rr*.97,rr*.97,.018,40),M.rim),face);
    for(let k=0;k<8;k++){const a=k*Math.PI/4,h=put(new T.Mesh(new T.CylinderGeometry(rr*.085,rr*.085,.022,12),M.dark),face+.002);h.position.x=Math.cos(a)*rr*.62;h.position.y=Math.sin(a)*rr*.62}
    put(new T.Mesh(new T.CylinderGeometry(rr*.3,rr*.26,.035,24),M.rim),face+.02);
  }else{
    const n=sty.sk,twin=n>=9,wd=rr*(twin?.1:.9/n+.04);
    for(let k=0;k<n;k++){const a=k*2*Math.PI/n,s=new T.Mesh(new T.BoxGeometry(rr*.86,wd,.028),M.rim);
      s.position.set(Math.cos(a)*rr*.52,Math.sin(a)*rr*.52,face-.006*Math.abs(Math.cos(a*3)));s.rotation.z=a;g.add(s)}
    put(new T.Mesh(new T.CylinderGeometry(rr*.2,rr*.24,.04,24),M.rim),face+.008);
    put(new T.Mesh(new T.CylinderGeometry(rr*.1,rr*.1,.046,18),M.dark),face+.01);
  }
  return g;
}
function plateTex(T,text){
  const c=document.createElement('canvas');c.width=256;c.height=80;const g=c.getContext('2d');
  g.fillStyle='#ece9df';g.fillRect(0,0,256,80);g.strokeStyle='#1c1c22';g.lineWidth=4;g.strokeRect(4,4,248,72);
  if(text){g.fillStyle='#1c1c22';g.font='bold 44px Arial,Helvetica,sans-serif';g.textAlign='center';g.textBaseline='middle';g.fillText(String(text).slice(0,8),128,43)}
  const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;return t;
}
function meshTex(T){
  const c=document.createElement('canvas');c.width=c.height=64;const g=c.getContext('2d');
  g.fillStyle='#0b0b0d';g.fillRect(0,0,64,64);g.strokeStyle='#3a3a42';g.lineWidth=2;
  for(let i=-64;i<128;i+=16){g.beginPath();g.moveTo(i,0);g.lineTo(i+64,64);g.stroke();g.beginPath();g.moveTo(i+64,0);g.lineTo(i,64);g.stroke()}
  const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;t.wrapS=t.wrapT=T.RepeatWrapping;t.repeat.set(6,2);return t;
}
function materials(T,look,sp,sty){
  const fin={gloss:[.15,.26,1],metallic:[.72,.32,1],matte:[.05,.86,0],chrome:[1,.05,0]}[look.finish]||[.15,.26,1],D=T.DoubleSide;
  const coat=c=>new T.MeshPhysicalMaterial({color:c,metalness:fin[0],roughness:fin[1],clearcoat:fin[2],clearcoatRoughness:.05,envMapIntensity:look.finish==='chrome'?1.2:.7,side:D});
  const flat=(c,ro,me)=>new T.MeshStandardMaterial({color:c,roughness:ro,metalness:me||0,side:D});
  const glow=(c,k)=>new T.MeshStandardMaterial({color:c,emissive:c,emissiveIntensity:k,roughness:.25});
  const tint={stock:['#1d262e',.58],smoke:['#11161b',.76],limo:['#050709',.93]}[look.tint]||['#1d262e',.58];
  const plate=new T.MeshStandardMaterial({map:plateTex(T,look.plate),roughness:.55});
  return {paint:coat(look.hex),accent:coat(look.accent||'#efe9da'),roof:coat(sp.rh||look.hex),
    glass:new T.MeshPhysicalMaterial({color:tint[0],metalness:0,roughness:.03,transparent:true,opacity:tint[1],depthWrite:false,envMapIntensity:1,clearcoat:1,clearcoatRoughness:0}),
    trim:flat('#18181c',.6),dark:flat('#0d0d10',.7),under:flat('#0c0c0f',.95),bed:flat('#1d1d22',.9),cabin:flat('#17171b',.9),seat:flat('#2b2b31',.85),liner:flat('#bcb9b0',.95),
    mesh:new T.MeshStandardMaterial({map:meshTex(T),roughness:.6,metalness:.3}),chrome:flat('#e8eaee',.08,1),
    tyre:flat('#0c0c0e',.9),barrel:flat('#55585e',.5,.8),disc:flat('#8d9096',.4,.9),caliper:flat('#c21d1d',.4,.3),
    rim:flat(sp.wh||(sty.steel?'#9da1a7':'#c3c6cc'),.22,.95),plate,
    lens:new T.MeshStandardMaterial({color:'#eef2f6',emissive:'#fff6dc',emissiveIntensity:.35,roughness:.1,metalness:.3}),
    head:new T.MeshPhysicalMaterial({color:'#dfe6ee',emissive:'#f4f7ff',emissiveIntensity:.3,roughness:.06,metalness:.5,clearcoat:1,side:D}),
    drl:glow('#ffffff',2.2),tail:new T.MeshPhysicalMaterial({color:'#8f0c10',emissive:'#d40f0f',emissiveIntensity:.35,roughness:.12,clearcoat:1,side:D})};
}

/* ---------- Viewer: one WebGL canvas, moved into whichever element asks for it ---------- */
const V={T:null,rd:null,scene:null,cam:null,car:null,key:'',host:null,raf:0,yaw:.85,pitch:.16,zoom:1,auto:true,idle:0,last:0,ptr:new Map(),pinch:0,fx:{},fail:false};
let loading=null;
function loadThree(){
  if(window.THREE)return Promise.resolve(window.THREE);
  if(!loading)loading=new Promise((ok,no)=>{const s=document.createElement('script');s.src=THREE_URL;s.async=true;
    s.onload=()=>window.THREE?ok(window.THREE):no(new Error('three'));s.onerror=()=>{loading=null;no(new Error('three'))};document.head.appendChild(s)});
  return loading;
}
function radial(T,inner,outer){
  const c=document.createElement('canvas');c.width=c.height=128;const g=c.getContext('2d'),gr=g.createRadialGradient(64,64,4,64,64,64);
  gr.addColorStop(0,inner);gr.addColorStop(1,outer);g.fillStyle=gr;g.fillRect(0,0,128,128);
  const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;return t;
}
function init(T){
  const rd=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'default'});
  rd.setPixelRatio(Math.min(window.devicePixelRatio||1,2));rd.toneMapping=T.LinearToneMapping;rd.toneMappingExposure=1.0;
  rd.shadowMap.enabled=true;rd.shadowMap.type=T.PCFSoftShadowMap;
  const scene=new T.Scene(),cam=new T.PerspectiveCamera(28,1.5,.1,60);
  /* Reflections: a photo studio of soft boxes over a pale floor, baked into an environment map. */
  const env=new T.Scene(),pan=(w,h,x,y,z,k)=>{const m=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({color:new T.Color(k,k,k*.98),side:T.DoubleSide}));m.position.set(x,y,z);m.lookAt(0,0,0);env.add(m)};
  env.background=new T.Color(.3,.31,.33);
  pan(9,3.5,0,7,0,3.6);pan(8,3,-8,2.6,2,2.2);pan(8,3,8,2.6,-2,1.8);pan(6,2.4,0,2.4,9,1.5);pan(6,2.4,0,2.4,-9,1.5);pan(40,40,0,-3,0,.45);
  const pm=new T.PMREMGenerator(rd);scene.environment=pm.fromScene(env,.02).texture;pm.dispose();
  scene.add(new T.HemisphereLight(0xffffff,0xb9b6ae,.9));
  const key=new T.DirectionalLight(0xffffff,2.1);key.position.set(2.5,7,3.5);key.castShadow=true;key.shadow.mapSize.set(1024,1024);
  const sc=key.shadow.camera;sc.left=-4;sc.right=4;sc.top=4;sc.bottom=-4;sc.near=1;sc.far=16;key.shadow.radius=6;key.shadow.bias=-.0006;scene.add(key);
  const floor=new T.Mesh(new T.PlaneGeometry(30,30),new T.ShadowMaterial({opacity:.3}));floor.rotation.x=-Math.PI/2;floor.receiveShadow=true;scene.add(floor);
  const fx={};
  fx.shadow=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:radial(T,'rgba(20,18,27,.55)','rgba(20,18,27,0)'),transparent:true,depthWrite:false}));
  fx.shadow.rotation.x=-Math.PI/2;fx.shadow.position.y=.004;scene.add(fx.shadow);
  fx.glow=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({map:radial(T,'rgba(255,255,255,.95)','rgba(255,255,255,0)'),transparent:true,depthWrite:false}));
  fx.glow.rotation.x=-Math.PI/2;fx.glow.position.y=.007;scene.add(fx.glow);
  fx.lamp=new T.PointLight(0xffffff,0,6,2);fx.lamp.position.set(0,.12,0);scene.add(fx.lamp);
  const el=rd.domElement;el.style.cssText='display:block;width:100%;height:100%;touch-action:none;cursor:grab;outline-offset:2px';el.tabIndex=0;el.setAttribute('role','img');
  const touch=()=>{V.auto=false;V.idle=performance.now()};
  el.addEventListener('pointerdown',e=>{V.ptr.set(e.pointerId,[e.clientX,e.clientY]);try{el.setPointerCapture(e.pointerId)}catch(x){}touch();V.pinch=0});
  el.addEventListener('pointermove',e=>{
    const p=V.ptr.get(e.pointerId);if(!p)return;
    if(V.ptr.size===1){V.yaw-=(e.clientX-p[0])*.009;V.pitch=clamp(V.pitch+(e.clientY-p[1])*.006,.02,1.25)}
    V.ptr.set(e.pointerId,[e.clientX,e.clientY]);
    if(V.ptr.size===2){const a=[...V.ptr.values()],d=Math.hypot(a[0][0]-a[1][0],a[0][1]-a[1][1]);if(V.pinch)V.zoom=clamp(V.zoom*V.pinch/d,.55,1.8);V.pinch=d}
    touch();
  });
  const up=e=>{V.ptr.delete(e.pointerId);V.pinch=0};el.addEventListener('pointerup',up);el.addEventListener('pointercancel',up);
  el.addEventListener('wheel',e=>{e.preventDefault();V.zoom=clamp(V.zoom*(e.deltaY>0?1.08:.93),.55,1.8);touch()},{passive:false});
  el.addEventListener('keydown',e=>{const k=e.key;if(k==='ArrowLeft')V.yaw-=.15;else if(k==='ArrowRight')V.yaw+=.15;else if(k==='ArrowUp')V.pitch=clamp(V.pitch+.08,.02,1.25);else if(k==='ArrowDown')V.pitch=clamp(V.pitch-.08,.02,1.25);else return;e.preventDefault();touch()});
  el.addEventListener('webglcontextlost',e=>{e.preventDefault();V.fail=true});
  Object.assign(V,{T,rd,scene,cam,fx});
}
function dispose(o){o.traverse(m=>{if(m.geometry)m.geometry.dispose();const ms=Array.isArray(m.material)?m.material:m.material?[m.material]:[];ms.forEach(x=>x.dispose())})}
function tick(t){
  V.raf=0;
  if(!V.host||!V.host.isConnected||V.fail){V.host=null;return}
  const w=V.host.clientWidth,h=V.host.clientHeight;
  if(w&&h){
    const el=V.rd.domElement,pr=V.rd.getPixelRatio();
    if(el.width!==Math.round(w*pr)||el.height!==Math.round(h*pr)){V.rd.setSize(w,h,false);V.cam.aspect=w/h;V.cam.updateProjectionMatrix()}
    const dt=Math.min(.05,(t-V.last)/1000||0);V.last=t;
    if(!V.auto&&!V.ptr.size&&t-V.idle>7000&&!V.still)V.auto=true;
    if(V.auto&&!V.still)V.yaw+=dt*.32;
    const u=V.car.userData,R=.5*Math.hypot(u.L,u.W,u.H),fv=V.cam.fov*Math.PI/360,fh=Math.atan(Math.tan(fv)*V.cam.aspect);
    const d=R/Math.sin(Math.min(fv,fh))*V.zoom*.76,cy=u.H*.4;
    V.cam.position.set(Math.cos(V.yaw)*Math.cos(V.pitch)*d,cy+Math.sin(V.pitch)*d,Math.sin(V.yaw)*Math.cos(V.pitch)*d);V.cam.lookAt(0,cy,0);
    V.rd.render(V.scene,V.cam);
  }
  V.raf=requestAnimationFrame(tick);
}
/* Put the 3D model of this car into host. Safe to call after every redraw: it only rebuilds when the car or its look changed. */
async function show(host,sp,look,label){
  if(!host)return false;
  V.want=host;
  try{
    const T=await loadThree();
    if(V.want!==host||!host.isConnected)return false;
    if(!V.rd){if(V.fail)throw new Error('gl');try{init(T)}catch(e){V.fail=true;throw e}}
    if(V.fail)throw new Error('gl');
    const key=JSON.stringify([sp,look]);
    if(key!==V.key||!V.car){
      if(V.car){V.scene.remove(V.car);dispose(V.car)}
      V.car=build(T,sp,look);V.scene.add(V.car);V.key=key;
      const u=V.car.userData,gl=hexOk(look.glow);
      V.fx.shadow.scale.set(u.L*1.18,u.W*1.5,1);V.fx.glow.visible=!!gl;V.fx.lamp.intensity=gl?7:0;
      if(gl){V.fx.glow.material.color.set(gl);V.fx.glow.scale.set(u.L*1.55,u.W*2.5,1);V.fx.lamp.color.set(gl)}
    }
    const el=V.rd.domElement;el.setAttribute('aria-label',(label||'Car')+', 3D model. Drag or use the arrow keys to turn it.');
    if(el.parentNode!==host){host.textContent='';host.appendChild(el)}
    V.host=host;V.still=!!(window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches);
    if(!V.raf){V.last=performance.now();V.raf=requestAnimationFrame(tick)}
    return true;
  }catch(e){
    if(V.want===host&&host.isConnected){host.textContent='The 3D view could not start on this device. The build sheet shows the same car.';host.classList.add('off')}
    return false;
  }
}
function hide(){V.want=null;V.host=null}
window.Car3D={clean,spec,show,hide,_build:build,_profile:profile,_v:V};
})();
