/**
 * GéoAstro — 4C3. Portage de ecliptic_layout.py et build_ecliptic_render_layout.
 * Les coordonnées astronomiques, maisons et axes restent ceux de Swiss Ephemeris.
 * Le dessin React EclipticChart est inchangé. Comparaison de la géométrie
 * complète par empreinte de validation Python avant utilisation du layout local.
 */
import type { EclipticLayoutPayload } from './api';

const SIGNS=['Bélier','Taureau','Gémeaux','Cancer','Lion','Vierge','Balance','Scorpion','Sagittaire','Capricorne','Verseau','Poissons'];
const ROMANS=['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
const COEFF:Record<string,number>={Soleil:1,Lune:1,Mercure:1.2,'Vénus':1.1,Mars:1.05,Jupiter:1.05,Saturne:1.15,Uranus:1.15,Neptune:1.05,Pluton:1.1};
const SIGN_COEFF=[1,1.02,.92,1,1.08,1.05,1,1.08,.92,1,1,1];
const G1=new Set(['Soleil','Lune','Mercure','Vénus','Mars']);
const LABELS=['AS','DS','MC','FC'] as const;
type Row=Record<string,unknown>;
type XY=[number,number];
type Planet={name:string;lon:number;real:number;adj:number;px:number;deg_in_sign:number;is_retro:boolean;crowded:boolean};
type Aspect={p1:string;p2:string;type:string};
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
const rec=(x:unknown):x is Row=>!!x&&typeof x==='object'&&!Array.isArray(x);
const mod=(x:number,m=360)=>{const r=x%m;return r<0?r+m:r;};
const rad=(x:number)=>x*(Math.PI/180);
const deg=(x:number)=>x*(180/Math.PI);
const circMean=(angles:number[])=>{
  const x=angles.reduce((s,a)=>s+Math.cos(rad(a)),0),y=angles.reduce((s,a)=>s+Math.sin(rad(a)),0);
  // Les cas singuliers sont volontairement renvoyés au serveur.
  if(Math.hypot(x,y)<1e-10)throw Error('Centre circulaire indéterminé');
  return mod(deg(Math.atan2(y,x))+360);
};
const unwrap=(ref:number,angles:number[])=>angles.map(a=>{while(a-ref>=180)a-=360;while(a-ref< -180)a+=360;return a;});
const short=(a:number,b:number)=>Math.abs(mod(b-a+180)-180);
const order=(a:number[])=>a.map((_,i)=>i).sort((i,j)=>a[i]-a[j]);
const clamp=(v:number,lo:number,hi:number)=>Math.max(lo,Math.min(hi,v));
const pyRound=(v:number)=>{const f=Math.floor(v);return v-f===.5?f+f%2:Math.round(v);};
function fmt(v:number):string{
  const a=Math.abs(v);
  if(Number.isInteger(a*8)&&a*8%2===1){
    const f=Math.floor(a*100);return (v<0?'-':'')+((f+f%2)/100).toFixed(2);
  }
  return v.toFixed(2);
}
function retro(p:Row):boolean{
  for(const k of ['retro','retrograde','rflag']){
    if(!(k in p))continue;
    const v=p[k];
    if(typeof v==='boolean')return v;
    if(finite(v))return Math.trunc(v)!==0;
    if(typeof v==='string'){
      if(/^[+-]?\d+$/.test(v.trim()))return Number(v)!==0;
      if(v.toUpperCase().startsWith('R'))return true;
    }
  }
  return finite(p.daily_motion)&&p.daily_motion<0;
}
function axisValue(axes:Row,...names:string[]):number|null{
  for(const name of names)if(finite(axes[name]))return axes[name] as number;
  return null;
}
const ROOT='/glyphes-v1';
function aspectStyle(t:string):[string,string|null,number]{
  if(['TRI','TRINE','SEX','SEXTILE'].includes(t))return ['#0077CC',null,1.8];
  if(['OPP','OPPOSITION','SQR','SQUARE'].includes(t))return ['#D62828','6 4',1.8];
  if(['QUINCUNX','QNX','INC','INCONJ'].includes(t))return ['#A855F7','4 4',1.5];
  if(t==='CONJ')return ['#0077CC',null,2];
  return ['#888888','3 4',1.3];
}
function aspectLine(a:XY,b:XY,color:string,width:number,dash:string|null,linecap='round'):string{
  return `<line x1="${fmt(a[0])}" y1="${fmt(a[1])}" x2="${fmt(b[0])}" y2="${fmt(b[1])}" stroke="${color}" stroke-width="${width}" stroke-linecap="${linecap}"${dash?' stroke-dasharray="'+dash+'"':''} class="aspect-line" />`;
}
export function buildLocalEcliptic(data:Row,language:'fr'|'en'){
  if(!Array.isArray(data.planets)||data.planets.length!==10||!rec(data.axes)||
     !Array.isArray(data.houses)||data.houses.length!==12||!Array.isArray(data.aspects))throw Error('Thème incomplet');
  const rawAxes=data.axes;
  const as=axisValue(rawAxes,'AS','Asc','Ascendant');
  const mc=axisValue(rawAxes,'MC','Midheaven','Medium Coeli');
  if(as===null||mc===null)throw Error('Axes manquants');
  const raw_axes={AS:as,DS:axisValue(rawAxes,'DS','Desc','Descendant')??mod(as+180),MC:mc,FC:axisValue(rawAxes,'FC','IC','Imum Coeli','Nadir')??mod(mc+180)};
  const toScreen=(lon:number)=>mod(lon-as+180);
  const width=1200,height=900,size=Math.trunc((Math.min(width,height)-60)*.80),cx=width/2,cy=height/2;
  const outer=size*.36,inner=size*.23,aspect=inner;
  const pxSign=Math.trunc(size*.048),pxPlanet=Math.trunc(size*.055),pxAxis=Math.trunc(size*.050);
  const planet=outer+Math.max(Math.trunc(size*.030),Math.trunc(pxPlanet*1.55)),signR=.5*(inner+outer);
  const gridBand=size*.020,grid_out=outer-1.5,grid_in=grid_out-gridBand,link_outer=(grid_in+grid_out)*.5;
  const grid2_in=inner+1,grid2_out=grid2_in+gridBand,link_inner=(grid2_in+grid2_out)*.5;
  const pol=(r:number,a:number):XY=>[cx+r*Math.cos(rad(a)),cy-r*Math.sin(rad(a))];
  const point=([x,y]:XY)=>({x,y});
  const segment=(a:XY,b:XY)=>({x1:a[0],y1:a[1],x2:b[0],y2:b[1]});
  const dx=(px:number)=>px/(2*Math.PI*planet)*360;
  const signs=SIGNS.map((name,index)=>{
    const angle=toScreen(index*30+15);
    return {index,name,angle,...point(pol(signR,angle)),px:Math.trunc(pxSign*SIGN_COEFF[index]),href:ROOT+'/Signes/'+name+'.svg'};
  });
  const house_marks=data.houses.flatMap((h:unknown,index:number)=>{
    if(!rec(h)||!finite(h.lon_start))throw Error('Cuspide manquante');
    const house=index+1;
    if([1,4,7,10].includes(house))return [];
    const angle=toScreen(h.lon_start);
    return [{house,roman:ROMANS[index],angle,mark:{...segment(pol(grid_out,angle),pol(link_outer,angle)),width:Math.max(2,Math.trunc(size*.0035))},label:point(pol(outer+Math.trunc(size*.018),angle))}];
  });
  const names=new Set<string>();
  const ps:Planet[]=data.planets.map((p:unknown)=>{
    if(!rec(p)||typeof p.name!=='string'||!Object.hasOwn(COEFF,p.name)||names.has(p.name)||!finite(p.lon))throw Error('Planète invalide');
    names.add(p.name);const real=toScreen(p.lon);
    return {name:p.name,lon:p.lon,real,adj:real,px:Math.trunc(pxPlanet*COEFF[p.name]),deg_in_sign:mod(p.lon,30),is_retro:retro(p),crowded:false};
  }).sort((a,b)=>a.real-b.real);
  const aspects:Aspect[]=data.aspects.map((a:unknown)=>{
    if(!rec(a)||typeof a.p1!=='string'||typeof a.p2!=='string'||!names.has(a.p1)||!names.has(a.p2)||typeof a.type!=='string')throw Error('Aspect invalide');
    return {p1:a.p1,p2:a.p2,type:a.type};
  });
  // Anti-chevauchement minimal (y compris les amas à cheval sur 0°).
  for(let i=1;i<ps.length;i++){
    const l=ps[i-1],r=ps[i],gap=dx(.85*(l.px+r.px));
    if(short(l.real,r.real)>2*gap)continue;
    if(r.adj-l.adj<gap){
      const mid=.5*(l.adj+r.adj),cap=dx(.60*Math.max(l.px,r.px));
      l.adj=clamp(mid-.5*gap,l.real-cap,l.real+cap);r.adj=clamp(mid+.5*gap,r.real-cap,r.real+cap);
      for(let j=i-1;j>0;j--){
        const a=ps[j-1],b=ps[j],need=dx(.85*(a.px+b.px));
        if(short(a.real,b.real)>2*need||b.adj-a.adj>=need)break;
        const m=.5*(a.adj+b.adj),ca=dx(.60*a.px),cb=dx(.60*b.px);
        a.adj=clamp(m-.5*need,a.real-ca,a.real+ca);b.adj=clamp(m+.5*need,b.real-cb,b.real+cb);
      }
    }
  }
  const threshold=(a:Planet,b:Planet)=>Math.max(dx(a.px+b.px),.75*(G1.has(a.name)&&G1.has(b.name)?18:!G1.has(a.name)&&!G1.has(b.name)?14:16));
  const groups:Planet[][]=[];
  let cur=[ps[0]];
  for(let k=1;k<ps.length;k++){
    const l=ps[k-1],r=ps[k];
    if(short(l.real,r.real)<threshold(l,r))cur.push(r);
    else{groups.push(cur);cur=[r];}
  }
  groups.push(cur);
  if(groups.length>1){
    const l=groups.at(-1)!.at(-1)!,r=groups[0][0];
    if(short(l.real,r.real)<threshold(l,r))groups[0]=[...groups.pop()!,...groups[0]];
  }
  for(const g of groups){
    if(g.length===1)continue;
    let min=1e9,max=0;
    for(let i=0;i<g.length-1;i++){min=Math.min(min,g[i+1].adj-g[i].adj);max=Math.max(max,dx(.85*(g[i].px+g[i+1].px)));}
    if(min>=max)continue;
    const mid=circMean(g.map(d=>d.adj)),start=mid-max*(g.length-1)/2;
    g.forEach((d,j)=>{d.adj=mod(start+j*max);d.crowded=true;});
  }
  // Packing rangé, limitation des déplacements puis correction monotone.
  for(const g of groups){
    if(g.length===1){g[0].crowded=false;continue;}
    const real=g.map(d=>d.real);
    let spanMin=0;for(let i=0;i<g.length-1;i++)spanMin+=dx(.85*(g[i].px+g[i+1].px));
    const sorted=[...g].sort((a,b)=>a.adj-b.adj);
    let spanCur=mod(sorted.at(-1)!.adj-sorted[0].adj);if(spanCur>180)spanCur=360-spanCur;
    const mid=circMean(real);let spacing=spanMin/(g.length-1);
    let start=mid-spacing*(g.length-1)/2;
    const spanTarget=spacing*(g.length-1),spanCap=Math.max(spanMin,spanCur*1.15);
    if(spanTarget>spanCap){spacing*=spanCap/spanTarget;start=mid-spacing*(g.length-1)/2;}
    g.forEach((d,j)=>{
      const target=mod(start+j*spacing),cap=1.60*dx(d.px),delta=clamp(mod(target-d.real+180)-180,-cap,cap);
      d.adj=mod(d.real+(.35+.65*Math.sin(Math.PI*j/(g.length-1)))*.90*delta+360);d.crowded=true;
    });
  }
  for(const g of groups){
    if(g.length<=1)continue;
    const real=g.map(d=>d.real),mid=circMean(real);
    const idx=order(unwrap(mid,real)),vals=unwrap(mid,g.map(d=>d.adj)).sort((a,b)=>a-b);
    idx.forEach((i,j)=>{g[i].adj=mod(vals[j]+360);g[i].crowded=true;});
  }
  for(const g of groups){
    if(g.length<2)continue;
    const adj=g.map(d=>d.adj),lin=unwrap(circMean(adj),adj),idx=order(lin);
    for(let step=0;step<2;step++){
      for(let k=1;k<idx.length;k++){
        const a=idx[k-1],b=idx[k],gap=lin[b]-lin[a],need=dx(.65*(g[a].px+g[b].px));
        if(gap<need){const shift=need-gap;lin[a]-=.5*shift;lin[b]+=.5*shift;}
      }
      for(let k=idx.length-2;k>=0;k--){
        const a=idx[k],b=idx[k+1],gap=lin[b]-lin[a],need=dx(.65*(g[a].px+g[b].px));
        if(gap<need){const shift=need-gap;lin[a]-=.5*shift;lin[b]+=.5*shift;}
      }
    }
    g.forEach((d,i)=>d.adj=mod(lin[i]+360));
  }
  // Filet global puis garantie de monotonie.
  const all=ps.map(d=>d.adj),lin=unwrap(circMean(all),all),idx=order(lin);
  for(let step=0;step<2;step++)for(let k=1;k<idx.length;k++){
    const a=idx[k-1],b=idx[k],need=dx(.60*(ps[a].px+ps[b].px)),gap=lin[b]-lin[a];
    if(gap<need)lin[b]+=need-gap;
  }
  ps.forEach((d,i)=>d.adj=mod(lin[i]+360));
  const rr=ps.map(d=>d.real),mid=circMean(rr),realOrder=order(unwrap(mid,rr)),adjLine=unwrap(mid,ps.map(d=>d.adj));
  if(realOrder.some((i,k)=>k>0&&adjLine[i]<adjLine[realOrder[k-1]])){
    const vals=adjLine.sort((a,b)=>a-b);realOrder.forEach((i,k)=>ps[i].adj=mod(vals[k]+360));
  }
  const axes=Object.fromEntries(LABELS.map(label=>{
    const sky_deg=raw_axes[label],a=toScreen(sky_deg),axisWidth=Math.max(3,Math.trunc(size*.004))+1;
    const rAxes=outer+Math.trunc(size*(['AS','DS'].includes(label)?.22:.20));
    const capMc=Math.trunc(size*.032),capFc=Math.trunc(size*.036),tick=Math.trunc(size*.026);
    const rEnd=label==='MC'?rAxes-capMc-axisWidth/2:label==='FC'?rAxes-capFc-axisWidth/2:rAxes;
    const gaps=[...new Set(ps.filter(d=>short(d.adj,a)<((.5*d.px+2)/Math.max(1,planet))*(180/Math.PI))
      .map(d=>Number(fmt(planet-(.5*d.px-1)))))].sort((a,b)=>a-b);
    const segments=[];let cursor=outer;
    for(const g of gaps){const r1=g-1,r2=g+1;if(r1>cursor)segments.push(segment(pol(cursor,a),pol(Math.min(r1,rEnd),a)));cursor=Math.max(cursor,r2);}
    if(cursor<rEnd)segments.push(segment(pol(cursor,a),pol(rEnd,a)));
    const tip=pol(rEnd,a);let decoration:Row;
    if(label==='AS'){
      const arm=Math.trunc(size*.060),at=(b:number)=>({x:tip[0]+arm*Math.cos(rad(b)),y:tip[1]-arm*Math.sin(rad(b))});
      decoration={type:'arrow',tip:point(tip),left:at(a+180+26),right:at(a+180-26)};
    }else if(label==='DS'){
      const ux=Math.cos(rad(a+90)),uy=Math.sin(rad(a+90));
      decoration={type:'crossbar',left:{x:tip[0]-tick*ux,y:tip[1]+tick*uy},right:{x:tip[0]+tick*ux,y:tip[1]-tick*uy}};
    }else{
      const [x,y]=pol(rAxes,a);
      decoration=label==='MC'?{type:'circle',cx:x,cy:y,r:capMc}:{type:'half_circle',cx:x,cy:y,r:capFc,start:a+90,extent:180};
    }
    const glyph=point(pol(label==='MC'||label==='FC'?rAxes:rEnd+Math.trunc(pxAxis*.5)+Math.trunc(size*.008),a));
    const language_label=label==='FC'&&language==='en'?'IC':label;
    return [label,{label,sky_deg,angle:a,width:axisWidth,segments,decoration,glyph:{...glyph,px:pxAxis,language_label},href:ROOT+'/Axes/'+language_label+'.svg'}];
  }));
  const realAngles=Object.fromEntries(ps.map(d=>[d.name,d.real]));
  const tipR=outer+(grid_out-link_outer)-1;
  const conjunction_links=aspects.filter(a=>a.type==='CONJ').map(p=>{
    let [a,b]=[realAngles[p.p1],realAngles[p.p2]].sort((x,y)=>x-y);
    if(b-a>180)[a,b]=[b,a+360];
    return {p1:p.p1,p2:p.p2,start:a-.15,extent:(b-a)+2*.15,radii:[tipR-3,tipR],color:'#0077CC',width:2};
  });
  const planets=ps.map(d=>{
    const a=d.real,b=d.adj,[x,y]=pol(planet,b),[tx,ty]=pol(planet+Math.trunc(size*.046),b);
    const degree_label={value:mod(pyRound(d.deg_in_sign),30),x:tx,y:ty,retro:d.is_retro,retro_x:tx+Math.trunc(size*.018),retro_y:ty};
    const elbow=pol(outer+Math.trunc(size*.022),a);
    const connectors=(d.crowded?[grid_out,link_outer]:[link_outer]).map(r=>({type:'radial',...segment(pol(r,a),elbow),width:2,color:'#4A4A4A'}));
    const vx=x-elbow[0],vy=y-elbow[1],dist=Math.hypot(vx,vy),stop=Math.max(dist-(.5*d.px+1),0);
    if(dist>0&&stop>0){const t=stop/dist;connectors.push({type:'oblique',...segment(elbow,[elbow[0]+vx*t,elbow[1]+vy*t]),width:2,color:'#4A4A4A'});}
    return {name:d.name,lon:d.lon,real_angle:a,glyph_angle:b,x,y,px:d.px,crowded:d.crowded,is_retro:d.is_retro,deg_in_sign:d.deg_in_sign,degree_label,connectors,
      href:ROOT+'/Planetes/'+(d.name==='Vénus'?'Venus':d.name)+'.svg',element_id:'natal_planet_'+d.name,class_name:'planet natal_planet'};
  });
  // Reprendre exactement le calcul des lignes/cursors du SVG Python.
  const cursorStart=inner+1,cursorEnd=(cursorStart+cursorStart+(outer/.36)*.020)*.5;
  const aspect_lines_svg:string[]=[];
  for(const p of aspects){
    const t=p.type.toUpperCase();if(t==='CONJ')continue;
    const a=realAngles[p.p1],b=realAngles[p.p2],[color,dash,w]=aspectStyle(t);
    aspect_lines_svg.push(aspectLine(pol(aspect,a),pol(aspect,b),color,w,dash));
    for(const angle of [a,b])aspect_lines_svg.push(aspectLine(pol(cursorStart,angle),pol(cursorEnd,angle),color,1.3,null,'butt'));
  }
  return {ok:true,meta:{language,title:language==='fr'?'Thème écliptique':'Ecliptic chart',width,height,center:{x:cx,y:cy},size},
    radii:{outer,inner,aspect,planet,signs:signR,grid_out,grid_in,link_outer,grid2_in,grid2_out,link_inner},
    zodiac_boundaries:Array.from({length:12},(_,index)=>{const angle=toScreen(index*30);return {index,angle,inner:pol(inner,angle),outer:pol(outer,angle)};}),
    signs,house_lines:[],house_marks,axes,conjunction_links,planets,raw_axes,width,height,viewBox:`0 0 ${width} ${height}`,asset_base_url:ROOT,language,transform:{center_dx:100,center_dy:12},aspect_lines_svg};
}
// Quantification à 10⁻⁵ pixel/degré, puis empreinte FNV-1a 64 bits.
// Les chaînes SVG, noms, types, ordre et attributs restent comparés exactement.
function normalize(x:unknown):unknown{
  if(finite(x))return Math.floor(x*100000+.5);
  if(Array.isArray(x))return x.map(normalize);
  if(rec(x))return Object.fromEntries(Object.keys(x).sort().map(k=>[k,normalize(x[k])]));
  if(x===null||typeof x==='boolean'||typeof x==='string')return x;
  throw Error('Valeur non finie');
}
export function layoutFingerprint(layout:unknown):string{
  const bytes=new TextEncoder().encode(JSON.stringify(normalize(layout)));
  let h=0xcbf29ce484222325n;
  for(const b of bytes)h=BigInt.asUintN(64,(h^BigInt(b))*0x100000001b3n);
  return h.toString(16).padStart(16,'0');
}
export function tryLocalEclipticLayout(data:Row|null,language:'fr'|'en',assetRoot?:string):EclipticLayoutPayload|null{
  try{
    if(!data||!rec(data.ecliptic_local_reference)||data.ecliptic_local_reference.version!==1||data.ecliptic_local_reference.language!==language)return null;
    const layout=buildLocalEcliptic(data,language);
    if(layoutFingerprint(layout)!==data.ecliptic_local_reference.fingerprint)return null;
    const root=assetRoot??(typeof window!=='undefined'?window.location.origin+ROOT:null);
    if(!root)return null;
    const href=(s:string)=>root+'/'+s.slice(ROOT.length+1).split('/').map(encodeURIComponent).join('/');
    layout.asset_base_url=root;
    for(const p of [...layout.planets,...layout.signs,...Object.values(layout.axes)])p.href=href(p.href);
    return layout as unknown as EclipticLayoutPayload;
  }catch{return null;}
}
