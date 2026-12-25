/** Adapted from the owner-approved ZENWAY Mascot Kit v2 parametric rig.
 * Only the first-visit intro geometry is included. All markup is generated from
 * fixed vector constants and a clamped numeric clock; no user/network input.
 */

const INK='#141413', WHITE='#FFFFFF', RED='#EA2E00', SAGE='#9DBDB8', CREAM='#FAF6EE', PINK='#F4B7AA', PALE='#F3EFE7';
const PI=Math.PI;
const clamp=(v:number,a=0,b=1)=>Math.max(a,Math.min(b,v));
const ease=(x:number)=>{x=clamp(x);return x*x*(3-2*x)};
const mix=(a:number,b:number,t:number)=>a+(b-a)*t;
const n=(v:number)=>Number(v.toFixed(2));
const add=(a:number[],b:number[])=>[a[0]+b[0],a[1]+b[1]];
const sub=(a:number[],b:number[])=>[a[0]-b[0],a[1]-b[1]];
const mul=(a:number[],s:number)=>[a[0]*s,a[1]*s];
const len=(a:number[])=>Math.hypot(...a);
const norm=(a:number[])=>mul(a,1/(len(a)||1));
const perp=(a:number[])=>[-a[1],a[0]];
const point=(a:number[])=>a.map(n).join(' ');
const between=(a:number[],b:number[],t:number)=>[mix(a[0],b[0],t),mix(a[1],b[1],t)];
function P(d:string,fill=WHITE,sw=4.4,stroke=INK){return '<path d="'+d+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+sw+'" stroke-linecap="round" stroke-linejoin="round"/>'}
function line(d:string,stroke=INK,sw=3){return P(d,'none',sw,stroke)}
function E(x:number,y:number,rx:number,ry:number,fill:string,op=1){return '<ellipse cx="'+n(x)+'" cy="'+n(y)+'" rx="'+rx+'" ry="'+ry+'" fill="'+fill+'" opacity="'+op+'"/>'}
function C(x:number,y:number,r:number,fill:string,stroke='none',sw=0){return '<circle cx="'+n(x)+'" cy="'+n(y)+'" r="'+r+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+sw+'"/>'}
function R(x:number,y:number,w:number,h:number,rx:number,fill:string,stroke='none',sw=0){return '<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+rx+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+sw+'"/>'}
function G(content:string,transform='',opacity=1){return '<g transform="'+transform+'" opacity="'+n(opacity)+'">'+content+'</g>'}
function T(x:number,y:number,txt:string,size=14,weight=600,fill=INK,anchor='middle'){return '<text x="'+x+'" y="'+y+'" font-family="Segoe UI,Arial,sans-serif" font-size="'+size+'" font-weight="'+weight+'" fill="'+fill+'" text-anchor="'+anchor+'">'+txt+'</text>'}
function move(x:number,y:number){return 'translate('+n(x)+' '+n(y)+')'}
function rot(a:number,x=0,y=0){return 'rotate('+n(a)+' '+x+' '+y+')'}
// Two-bone geometry. Target is clamped BEFORE computing both angles, so the actual end is explicit.
function ik(a:number[],target:number[],L1:number,L2:number,bend:number){
 const delta=sub(target,a), d0=len(delta), u=d0>1e-6?mul(delta,1/d0):[0,1];
 const d=clamp(d0,Math.abs(L1-L2)+.05,L1+L2-.05);
 const end=add(a,mul(u,d)); const along=(L1*L1+d*d-L2*L2)/(2*d);
 const offset=Math.sqrt(Math.max(0,L1*L1-along*along));
 const joint=add(add(a,mul(u,along)),mul(perp(u),bend*offset));
 return {a,joint,end,error:len(sub(end,target)),L1,L2};
}
// Organic tapered contour: one continuous path through shoulder/elbow/paw, rather than two outlined capsules.
function limb(s:ReturnType<typeof ik>,widthA:number,widthJ:number,widthE:number,fill=WHITE){
 const {a,joint:j,end:e}=s, u=norm(sub(j,a)),v=norm(sub(e,j)), na=perp(u),ne=perp(v);
 let nj=norm(add(na,ne));if(len(nj)<.001)nj=na;
 const aP=add(a,mul(na,widthA)), aM=add(a,mul(na,-widthA));
 const jP=add(j,mul(nj,widthJ)),jM=add(j,mul(nj,-widthJ));
 const eP=add(e,mul(ne,widthE)),eM=add(e,mul(ne,-widthE));
 const endTip=add(e,mul(v,widthE*.9)), startTip=add(a,mul(u,-widthA*.7));
 return P('M'+point(aP)+' Q'+point(jP)+' '+point(eP)+' Q'+point(endTip)+' '+point(eM)+' Q'+point(jM)+' '+point(aM)+' Q'+point(startTip)+' '+point(aP)+' Z',fill,4.1);
}
function foot(x:number,y:number,profile=false,angle=0){
 const d=profile?'M-10 -7 Q-15 3 -11 9 Q-9 13 5 13 L19 13 Q29 13 26 5 Q22 -3 11 -4 Q0 -9 -10 -7 Z':'M-10 -8 Q-16 -4 -17 5 Q-18 13 -8 13 H9 Q19 13 17 5 Q15 -5 8 -8 Z';
 return G(P(d,WHITE,4.1)+line(profile?'M17 6 V11 M23 6 L24 10':'M-6 7 V11 M5 7 V11',INK,2.2),move(x,y)+' '+rot(angle));
}
function eye(x:number,y:number,expr:string,blink:boolean){
 if(expr==='happy'||expr==='celebrate')return line('M'+(x-6)+' '+(y+2)+' Q'+x+' '+(y-9)+' '+(x+6)+' '+(y+2),INK,4.4);
 if(expr==='focus')return line('M'+(x-6)+' '+(y-5)+' L'+(x+5)+' '+(y+1)+' L'+(x-5)+' '+(y+6),INK,3.7);
 if(blink)return line('M'+(x-5)+' '+y+' Q'+x+' '+(y+1)+' '+(x+5)+' '+y,INK,3.8);
 return E(x,y,5.2,expr==='curious'?8.4:7.4,INK)+C(x-1.5,y-2.3,1.65,WHITE);
}
function helmet(){
 return P('M-60 -53 C-62 -81 -40 -104 -8 -109 C20 -114 50 -102 62 -77 Q68 -64 65 -52 L52 -51 Q15 -66 -24 -54 L-50 -46 Z',RED,4.4)
 +P('M25 -56 Q50 -62 75 -53 Q82 -50 72 -44 L49 -44 Q40 -51 25 -56 Z',INK,2)
 +line('M-44 -77 Q-28 -97 -6 -98','#FF967A',4.5)
 +line('M-43 -48 L-29 -15 Q-26 -7 -15 -8',INK,3.6);
}
// Same floppy ear, soft tuft and cheeks in every view. Front and side are deliberate model sheets, not unrelated images.
function head(profile:boolean,expr:string,blink:boolean,ear:number,gear:boolean,helmetLift=0){
 let h='';
 if(profile){
  h+=G(P('M17 -89 Q56 -103 61 -70 Q62 -39 48 -32 Q32 -28 30 -51 Z',WHITE,4.4),rot(-ear*.5,26,-82));
  h+=P('M-55 -46 C-59 -72 -41 -91 -13 -93 Q-4 -104 8 -95 Q38 -96 50 -75 Q58 -60 58 -48 Q60 -43 75 -38 Q91 -32 87 -20 Q83 -7 63 -7 L45 -7 Q29 8 3 6 Q-28 5 -46 -10 Q-58 -24 -55 -46 Z');
  h+=E(51,-26,8,4.4,PINK)+eye(50,-47,expr,blink)+P('M76 -38 Q88 -39 90 -32 Q90 -26 82 -25 Q76 -27 73 -32 Z',INK,0,'none');
  h+=expr==='sad'?line('M57 -12 Q67 -20 76 -14',INK,3.4):expr==='celebrate'?P('M53 -18 Q67 -11 78 -19 Q72 1 60 -6 Z',INK,2):line('M55 -15 Q66 -5 77 -15',INK,3.5);
  h+=G(P('M-31 -89 Q-50 -98 -63 -75 Q-78 -41 -63 -26 Q-50 -15 -39 -34 Q-31 -51 -30 -67 L-23 -78 Q-20 -85 -31 -89 Z',WHITE,4.4)+line('M-55 -68 Q-65 -50 -56 -37','#DDD9D0',3.3),rot(ear,-35,-83));
 } else {
  h+=G(P('M34 -88 Q56 -103 70 -86 Q80 -64 68 -38 Q60 -25 47 -35 L39 -55 Z'),rot(-ear*.6,43,-86));
  h+=P('M-60 -53 C-63 -78 -46 -94 -22 -94 Q-14 -105 -3 -98 L5 -93 Q33 -99 52 -82 Q68 -66 63 -46 Q76 -34 68 -20 Q59 -4 35 3 Q0 11 -34 2 Q-61 -5 -68 -26 Q-72 -41 -60 -53 Z');
  h+=G(P('M-45 -89 Q-63 -103 -77 -80 Q-86 -60 -83 -38 Q-80 -19 -65 -21 Q-49 -22 -45 -47 Q-43 -66 -35 -77 Q-31 -85 -45 -89 Z')+line('M-70 -70 Q-80 -48 -71 -36','#DDD9D0',3.4),rot(ear,-45,-84));
  h+=E(-38,-30,8,4.5,PINK)+E(44,-30,8,4.5,PINK);
  h+=P('M-26 -24 Q-25 -38 -5 -35 Q5 -39 12 -34 Q32 -36 37 -23 Q41 -9 8 -5 Q-27 -7 -26 -24 Z',PALE,0,'none');
  h+=eye(-22,-50,expr,blink)+eye(25,-50,expr,blink);
  if(expr==='curious')h+=line('M18 -68 Q26 -74 33 -68',INK,2.8);
  if(expr==='sad')h+=line('M-31 -64 Q-26 -60 -17 -66 M18 -66 Q24 -60 33 -64',INK,2.8);
  h+=P('M-5 -32 Q4 -37 13 -32 Q18 -28 8 -22 Q4 -19 0 -22 Q-10 -29 -5 -32 Z',INK,0,'none');
  h+=expr==='sad'?line('M-6 -11 Q5 -19 17 -11',INK,3.4):expr==='celebrate'?P('M-13 -19 Q5 -12 22 -19 Q20 1 5 1 Q-9 0 -13 -19 Z',INK,2)+P('M-2 -1 Q5 -9 13 -1 Q5 3 -2 -1 Z',PINK,0,'none'):line('M4 -22 V-17 M-9 -17 Q-2 -8 4 -17 Q11 -8 19 -17',INK,3.4);
 }
 if(gear)h+=G(helmet(),move(profile?0:-2,-helmetLift-9),helmetLift>85?0:1);
 return h;
}
function backpack(){return P('M-25 -58 Q-51 -65 -56 -42 L-60 -11 Q-60 1 -47 4 L-27 3 L-17 -46 Z',SAGE,4.4)+line('M-54 -31 Q-41 -34 -32 -29',INK,2.8)+R(-54,-22,19,16,6,'#BED1CB',INK,2.5);}
function torso(profile:boolean,gear:boolean,tailAngle:number,tag=true){
 const tail=G(P(profile?'M-24 -6 Q-48 4 -61 -16 Q-68 -29 -76 -19 Q-83 -6 -67 8 Q-48 24 -23 10 Z':'M29 -4 Q50 4 61 -14 Q65 -23 70 -16 Q75 -7 66 5 Q51 21 30 12 Z',WHITE,4.1),rot(tailAngle,profile?-27:31,-3));
 const body=P(profile?'M-24 -67 Q3 -75 22 -60 C36 -44 39 -11 25 7 Q3 20 -19 10 Q-36 1 -35 -23 Q-34 -51 -24 -67 Z':'M-28 -67 Q0 -75 28 -67 C40 -46 41 -10 28 7 Q2 19 -24 9 Q-40 1 -37 -25 Q-35 -51 -28 -67 Z');
 return tail+(gear?backpack():'')+body+line(profile?'M22 -39 Q30 -19 22 -2':'M-19 -43 Q-23 -20 -17 -4','#E3DED4',3.4)
 +(gear?line('M-25 -59 Q-12 -36 -24 -14',SAGE,6.2):'')
 +(tag?P('M-31 -63 Q0 -49 31 -63 L29 -53 Q0 -40 -29 -53 Z',RED,3.2)+C(profile?13:0,-48,4.8,RED,INK,2.8):'');
}
function transformPoint(x:number,y:number,tilt:number,lx:number,ly:number){const a=tilt*PI/180;return [x+lx*Math.cos(a)-ly*Math.sin(a),y+lx*Math.sin(a)+ly*Math.cos(a)]}
type Pose = { profile:boolean; x:number; y:number; tilt:number; headTilt:number; expr:string; blink:boolean; ear:number; tail:number; helmet:boolean; backpack:boolean; feet:number[][]; hands:number[][]; footAngles:number[]; alpha:number; shadow:boolean; helmetLift?:number };
function basePose(profile=false): Pose {return {profile,x:240,y:230,tilt:0,headTilt:0,expr:'normal',blink:false,ear:0,tail:0,helmet:false,backpack:false,
 feet:profile?[[219,307],[254,307]]:[[217,307],[262,307]],hands:profile?[[207,223],[277,221]]:[[190,224],[290,224]],footAngles:[0,0],alpha:1,shadow:true};}
function rig(p: Pose,diagnostics?: {joint:string;error:number}[] | null,layer="all"){
 const {x,y,tilt,profile}=p, tf=(lx:number,ly:number)=>transformPoint(x,y,tilt,lx,ly);
 const hips=profile?[tf(-10,0),tf(12,0)]:[tf(-18,0),tf(18,0)];
 const shoulders=profile?[tf(-2,-52),tf(15,-53)]:[tf(-29,-52),tf(29,-52)];
 // Front and rear knees deliberately use the same side bend in profile and outward bends in front.
 const legs=hips.map((a,i)=>ik(a,p.feet[i],43,40,profile?-1:(i===0?1:-1)));
 const arms=shoulders.map((a,i)=>ik(a,p.hands[i],37,35,profile?1:(i===0?1:-1)));
 if(diagnostics) diagnostics.push(...legs.map((l,i)=>({joint:'foot'+i,error:l.error})),...arms.map((l,i)=>({joint:'hand'+i,error:l.error})));
 const l=(i:number)=>limb(legs[i],10.3,8.8,8, i===0&&profile?'#EFEEE9':WHITE)+foot(legs[i].end[0],legs[i].end[1],profile,p.footAngles[i]);
 const a=(i:number)=>limb(arms[i],9,7.6,8.2,i===0&&profile?'#EFEEE9':WHITE);
 const root=move(x,y)+' '+rot(tilt);
 const rear=l(0)+a(0), near=l(1)+G(torso(profile,p.backpack,p.tail),root)+a(1)+G(G(head(profile,p.expr,p.blink,p.ear,p.helmet,p.helmetLift||0),move(0,-67)+' '+rot(p.headTilt)),root); const body=layer==='far'?rear:layer==='near'?near:(p.shadow?E(x,321,Math.max(26,57-(230-y)*.24),5,INK,.10):'')+rear+near;
 return G(body,'',p.alpha);
}
function wheel(x:number,y:number,angle:number){
 let s=C(0,0,29,INK)+C(0,0,22,CREAM)+C(0,0,18,'#D9DAD4',INK,2.3);
 for(let i=0;i<6;i++)s+=G(line('M0 -16 V16','#6E706A',1.9),rot(i*30));
 return G(s+C(0,0,5,RED,INK,2),move(x,y)+' '+rot(angle));
}
function scooter(angle=0,dx=0,squash=0){
 let s=E(258,322,125,5,INK,.10)+wheel(160,291,angle)+wheel(350,291,angle);
 const chassis=line('M160 291 L197 275 H255 L300 249 L350 291',INK,8)+P('M175 263 Q185 249 207 248 H236 Q250 248 256 262 L267 279 L255 288 H196 Q179 286 175 263 Z',RED,4.5)+P('M196 266 Q215 260 237 266 L244 276 H205 Z','#FF795E',0,'none')+line('M350 291 L305 205 L294 188',INK,7)+line('M291 190 L277 195',INK,6)+line('M277 195 H291',RED,4.4)+P('M303 210 L318 215 L313 226 L302 222 Z',CREAM,3)+line('M204 254 L205 236',INK,6)+P('M177 232 Q200 227 224 232 Q236 237 225 242 H187 Q176 241 177 232 Z',INK,2)+line('M256 280 H285',INK,6);
 s+=G(chassis,move(0,squash));
 return G(s,move(dx,0));
}
function ground(scroll=0){
 let s=line('M22 321 H458','#D4D0C6',2);
 for(let i=-1;i<9;i++){const x=18+i*63-scroll%63;if(x>=0&&x<460)s+=line('M'+n(x)+' 331 h24','#D1CEC4',2.6)}
 return s;
}
function logo(){return G(P('M6 8 H22 L17 14.5 H6 Z','currentColor',0,'none')+P('M25.5 8 H34 L20 25.5 H34 V32 H6 Z','currentColor',0,'none')+C(8.5,21,3,RED)+T(43,27,'zenway',23,900,'currentColor','start'),move(125,124)+' scale(2.1)')}
function ridePose(t:number, dx=0,settle=0){
 const p=basePose(true);
 Object.assign(p,{x:205+dx,y:224+Math.sin(t*PI*2)*1.15+settle,tilt:15,headTilt:-9,expr:'normal',helmet:true,backpack:true,ear:Math.sin(t*PI*2)*5,tail:Math.sin(t*PI*3)*7,feet:[[273+dx,239+settle],[261+dx,267+settle]],hands:[[281+dx,196+settle],[287+dx,195+settle]],footAngles:[0,0],shadow:false});
 return p;
}

function mountVehicle(p: Pose,angle:number,dx:number,squash:number,diag?: {joint:string;error:number}[]){
 return G(P('M252 251 H302 L285 280 H254 Z','#AAA8A0',3),move(dx,squash))+rig(p,diag,'far')+scooter(angle,dx,squash)+rig(p,null,'near');
}

export const INTRO_DURATION_MS = 4500;
export function renderIntroFrame(seconds: number): string {
 const t=Number.isFinite(seconds)?clamp(seconds,0,INTRO_DURATION_MS/1000):0;
 let p: Pose, art: string;
 const standGround=ground();
  if(t<.8){return G(logo(),' ',ease(t/.38));}
  if(t<1.15){const f=(t-.8)/.35;return C(mix(147,121,f),mix(170,320,f)-65*Math.sin(f*PI),6,RED)+E(121,322,13,3,RED,.15);}
  if(t<2.15){
   p=basePose(true);Object.assign(p,{x:102,y:230,feet:[[84,307],[119,307]],hands:[[83,224],[148,223]],backpack:true,helmet:t>1.55,helmetLift:100*(1-ease((t-1.55)/.6)),alpha:ease((t-1.15)/.23),ear:-4});
   if(t>1.55){p.hands[1]=between([148,223],[146,134],Math.sin(clamp((t-1.55)/.6)*PI));}
   art=standGround+scooter(0)+rig(p);
   if(t<1.42){const f=(t-1.15)/.27;art+=E(103,318,34*f+9,5+10*f,RED,(1-f)*.5);}
  } else if(t<2.9){
   const f=ease((t-2.15)/.75), arc=Math.sin(f*PI);
   const dest=ridePose(0);
   p=basePose(true);p.x=mix(102,dest.x,f);p.y=mix(230,dest.y,f)-42*arc;p.tilt=mix(0,dest.tilt,f);p.headTilt=-7*f;p.helmet=true;p.backpack=true;p.ear=-20*arc;
   p.feet=[[mix(84,273,f),mix(307,239,f)-37*arc],[mix(119,261,f),mix(307,267,f)-39*arc]];
   p.hands=[[mix(83,281,f),mix(224,196,f)-34*arc],[mix(148,287,f),mix(223,195,f)-34*arc]];
   p.shadow=false;art=standGround+mountVehicle(p,0,0,0);
  }else{
   const f=ease((t-3.2)/1.24);const dx=f*355;const settle=t<3.22?3*Math.sin(clamp((t-2.9)/.32)*PI):0;p=ridePose(t-2.9,dx,settle);art=ground(f*150)+mountVehicle(p,f*800,dx,settle);
  }

 return art;
}
