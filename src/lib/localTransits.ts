/**
 * GéoAstro — 4C4 : dessin SVG des transits dans le navigateur.
 * Portage du renderer Python validé (y compris les sextiles Saturne+).
 * Aucun calcul d'éphémérides ni de hiérarchie transitante.
 * Les aspects exacts du serveur sont conservés (TN = T vers N, TT = T vers T).
 * Toute divergence avec l'empreinte Python déclenche le rendu historique.
 */
import { buildLocalEcliptic } from './localEcliptic.ts';

type Row = Record<string, unknown>;
type XY = [number, number];
type Point = { x: number; y: number };
type Segment = { x1: number; y1: number; x2: number; y2: number };
type Decoration =
  | { type: 'arrow'; tip: Point; left: Point; right: Point }
  | { type: 'crossbar'; left: Point; right: Point }
  | { type: 'circle'; cx: number; cy: number; r: number }
  | { type: 'half_circle'; cx: number; cy: number; r: number; start: number; extent: number };
type Mode = 'TN' | 'TT';
type Language = 'fr' | 'en';
type TransitPlanet = { name: string; lon: number; real: number; adj: number; px: number; retro: boolean };
const ROOT = '/glyphes-v1';
const W = 1400, H = 900;
const CX = W / 2, CY = H / 2;
const GREY = '#4A4A4A', PURPLE = '#b567d6';
const COEFF: Record<string, number> = { Soleil:1,Lune:1,Mercure:1.2,'Vénus':1.1,Mars:1.05,Jupiter:1.05,Saturne:1.15,Uranus:1.15,Neptune:1.05,Pluton:1.1 };
const rec = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const mod = (x: number, m = 360) => { const r = x % m; return r < 0 ? r + m : r; };
const rad = (x: number) => x * (Math.PI / 180);
const deg = (x: number) => x * (180 / Math.PI);
const pol = (cx: number, cy: number, r: number, a: number): XY => [cx + r * Math.cos(rad(a)),cy - r * Math.sin(rad(a))];
const p = (r: number, a: number): XY => pol(CX,CY,r,a);
const asXY = (v: Point): XY => [v.x,v.y];
const esc = (x: unknown) => String(x).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#x27;');
function fmt(v: number): string {
  const a = Math.abs(v);
  if (Number.isInteger(a * 8) && a * 8 % 2 === 1) {
    const f = Math.floor(a * 100);
    return (v < 0 ? '-' : '') + ((f + f % 2) / 100).toFixed(2);
  }
  return v.toFixed(2);
}
const pyRound = (v: number) => { const f = Math.floor(v); return v - f === .5 ? f + f % 2 : Math.round(v); };
const points = (pts: XY[]) => pts.map(([x,y])=>fmt(x)+','+fmt(y)).join(' ');
function line(a: XY,b: XY,stroke: string,width: number|string=1,dash: string|null=null,cap='round',extra=''): string {
  return `<line x1="${fmt(a[0])}" y1="${fmt(a[1])}" x2="${fmt(b[0])}" y2="${fmt(b[1])}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="${cap}"${dash?' stroke-dasharray="'+dash+'"':''}${extra} />`;
}
function segment(s:Segment,color:string,width:number|string,cap='round',extra=''): string {
  return line([s.x1,s.y1],[s.x2,s.y2],color,width,null,cap,extra);
}
function circle(x: number,y: number,r: number,color: string,width: number): string {
  return `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(r)}" stroke="${color}" stroke-width="${width}" fill="none" />`;
}
function label(x:number,y:number,value:string|number,size=12,fill='#000',weight='normal',baseline='middle'):string {
  return `<text x="${fmt(x)}" y="${fmt(y)}" font-family="Segoe UI, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="middle" dominant-baseline="${baseline}">${esc(value)}</text>`;
}
function image(href:string,x:number,y:number,px:number,outline=false):string {
  return `<image href="${esc(href)}" x="${fmt(x-px/2)}" y="${fmt(y-px/2)}" width="${fmt(px)}" height="${fmt(px)}" preserveAspectRatio="xMidYMid meet"${outline?' filter="url(#glyphWhiteOutline)"':''} />`;
}
function polyline(pts:XY[],color:string,width:number|string=1):string {
  return `<polyline points="${points(pts)}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" />`;
}
function arc(cx:number,cy:number,r:number,start:number,extent:number,steps:number):XY[] {
  return Array.from({length:steps+1},(_,i)=>pol(cx,cy,r,start+extent*(i/steps)));
}
function drawNatal(natal:Row,language:Language):string {
  const l = buildLocalEcliptic(natal,language,W,H);
  const {outer,inner}=l.radii;
  const parts=[
    '<rect width="100%" height="100%" fill="#FFFFFF" />',
    '<defs><filter id="glyphWhiteOutline" x="-30%" y="-30%" width="160%" height="160%"><feMorphology in="SourceAlpha" operator="dilate" radius="1.8" result="dilated"/><feFlood flood-color="#FFFFFF" result="white"/><feComposite in="white" in2="dilated" operator="in" result="outline"/><feMerge><feMergeNode in="outline"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>',
    '<g transform="translate(0.00,0.00)">',
    ...l.aspect_lines_svg,
    circle(CX,CY,outer,GREY,3),circle(CX,CY,inner,GREY,3),
  ];
  // Le quadrillage du SVG historique utilise une bande légèrement différente
  // des coordonnées des connecteurs du layout numérique.
  const band=Math.min(W,H)*.80*.020,go=outer-1.5,gi=go-band,lo=(go+gi)*.5;
  const g2i=inner+1,g2o=g2i+band,li=(g2i+g2o)*.5;
  const angles=l.zodiac_boundaries.map(z=>mod(deg(Math.atan2(CY-z.outer[1],z.outer[0]-CX))+360));
  const forward=(a:number,b:number)=>b<a?b-a+360:b-a;
  for(let i=0;i<12;i++){
    const a=angles[i],extent=forward(a,angles[(i+1)%12]);
    for(let k=0;k<6;k++){
      const a1=mod(a+extent*(k/6)),a2=mod(a+extent*((k+1)/6));
      if(k!==0){
        parts.push(line(p(go,a1),p(lo,a1),'#d0d0d0',1,null,'butt'));
        parts.push(line(p(g2i,a1),p(li,a1),'#d0d0d0',1,null,'butt'));
      }
      parts.push(polyline(arc(CX,CY,lo,a1,forward(a1,a2),8),'#cfcfcf'));
      parts.push(polyline(arc(CX,CY,li,a1,forward(a1,a2),8),'#cfcfcf'));
    }
  }
  for(const z of l.zodiac_boundaries)parts.push(line(z.inner,z.outer,GREY,3));
  for(const h of l.house_marks){parts.push(segment(h.mark,'#0b3d91',h.mark.width),label(h.label.x,h.label.y,h.roman,12,'#0b3d91'));}
  for(const s of l.signs)parts.push(image(s.href,s.x,s.y,s.px));
  for(const key of ['AS','DS','MC','FC']){
    const ax=l.axes[key],stop=outer+ax.width/2+.5;
    const cut=([x,y]:XY):XY=>Math.hypot(x-CX,y-CY)<stop?pol(CX,CY,stop,deg(Math.atan2(CY-y,x-CX))):[x,y];
    for(const s of ax.segments)parts.push(line(cut([s.x1,s.y1]),cut([s.x2,s.y2]),'#222222',ax.width));
    const d=ax.decoration as Decoration;
    if(d.type==='arrow')parts.push(line(asXY(d.tip),asXY(d.left),'#222222',ax.width),line(asXY(d.tip),asXY(d.right),'#222222',ax.width));
    else if(d.type==='crossbar')parts.push(line(asXY(d.left),asXY(d.right),'#222222',ax.width));
    else if(d.type==='circle')parts.push(circle(d.cx,d.cy,d.r,'#222222',ax.width));
    else if(d.type==='half_circle')parts.push(polyline(arc(d.cx,d.cy,d.r,d.start,d.extent,24),'#222222',ax.width));
    parts.push(image(ax.href,ax.glyph.x,ax.glyph.y,ax.glyph.px));
  }
  for(const c of l.conjunction_links)for(const r of c.radii)parts.push(polyline(arc(CX,CY,r,c.start,c.extent,28),c.color,c.width));
  for(const d of l.planets){
    const attrs=` class="planet-connector" data-planet="${esc(d.name)}"`;
    for(const s of d.connectors)parts.push(segment(s,'#FFFFFF',s.width+.9,'butt',attrs),segment(s,s.color,s.width,'butt',attrs));
    parts.push(`<g id="${esc(d.element_id)}" class="${d.class_name}" data-planet="${esc(d.name)}"><title>${esc(d.name)}</title>${image(d.href,d.x,d.y,d.px,true)}</g>`);
    const q=d.degree_label;parts.push(label(q.x,q.y,q.value,11,'#000000'));
    if(q.retro)parts.push(label(q.retro_x,q.retro_y,'R',9,'#000000'));
  }
  parts.push('</g>');
  return parts.join('');
}
function transitRetro(p:Row):boolean{
  let flag=false;
  for(const k of ['retro','retrograde','rflag']){
    if(!(k in p))continue;
    const v=p[k];
    if(typeof v==='boolean')flag=v;
    else if(finite(v))flag=Math.trunc(v)!==0;
    else if(typeof v==='string')flag=/^[+-]?\d+$/.test(v.trim())?Number(v)!==0:v.toUpperCase().startsWith('R');
    break;
  }
  return flag||(finite(p.daily_motion)&&p.daily_motion<0);
}
function planets(data:Row):{name:string;lon:number;raw:Row}[]{
  if(!Array.isArray(data.planets)||data.planets.length!==10)throw Error('Planètes manquantes');
  const seen=new Set<string>();
  return data.planets.map((x:unknown)=>{
    if(!rec(x)||typeof x.name!=='string'||!Object.hasOwn(COEFF,x.name)||seen.has(x.name)||!finite(x.lon))throw Error('Planète invalide');
    seen.add(x.name);return {name:x.name,lon:x.lon,raw:x};
  });
}
function computeTitle(natal:Row,transit:Row,lang:Language):string{
  const title=lang==='fr'?'Thème de transit':'Transit chart';
  if(!rec(natal.meta)||!rec(transit.meta)||typeof natal.meta.datetime_utc!=='string'||typeof transit.meta.datetime_utc!=='string')return title;
  const t=(Date.parse(transit.meta.datetime_utc)-Date.parse(natal.meta.datetime_utc))/86400000/365.2425;
  if(!Number.isFinite(t))return title;
  const a=fmt(t);
  return title+' ('+(lang==='fr'?a.replace('.',',')+' ans':a+' years')+')';
}
export function renderLocalTransitsSvg(natal:Row,transit:Row,language:Language,mode:Mode):string{
  if(!rec(natal.axes)||!finite(natal.axes.AS)||!Array.isArray(transit.aspects))throw Error('Transits incomplets');
  const as=natal.axes.AS;
  const toScreen=(lon:number)=>mod(lon-as+180);
  const n=planets(natal),t=planets(transit);
  const na=new Map(n.map(x=>[x.name,toScreen(x.lon)])),ta=new Map(t.map(x=>[x.name,toScreen(x.lon)]));
  const second=mode==='TT'?ta:na;
  const aspects=transit.aspects.map((a:unknown)=>{
    if(!rec(a)||typeof a.p1!=='string'||typeof a.p2!=='string'||typeof a.type!=='string'||!ta.has(a.p1)||!second.has(a.p2))throw Error('Aspect transit invalide');
    return {type:a.type,a:ta.get(a.p1)!,b:second.get(a.p2)!};
  });
  const size=Math.trunc((Math.min(W,H)-48)*.80);
  const outer=size*.36,inner=size*.23,base=Math.trunc(size*.055),band=size*.020;
  const gridOut=outer-1.5,gridIn=gridOut-band,conjR=gridOut+6;
  const grid2In=inner+1,cursorEnd=grid2In+band*.38;
  const rPlanet=outer+Math.max(Math.trunc(size*.030),Math.trunc(base*1.30))+Math.trunc(size*.13);
  const startR=gridIn+3,elbowR=(startR+rPlanet)/2;
  const parts=[
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    '<rect width="100%" height="100%" fill="#FFFFFF" />',
    '<defs><filter id="transitGlyphSoftHalo" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="0.8"/></filter></defs>',
    '<g transform="translate(0, 14)">',drawNatal(natal,language),
  ];
  for(const x of aspects)if(x.type==='CONJ'){
    const delta=mod(x.b-x.a+180)-180;
    for(const offset of [-1.8,1.8]){
      const pts=points(arc(CX,CY,conjR+offset,x.a,delta,28));
      parts.push(`<polyline points="${pts}" stroke="${PURPLE}" stroke-width="1.0" fill="none" stroke-linecap="round" stroke-linejoin="round" />`);
    }
  }
  for(const x of aspects)if(x.type!=='CONJ')parts.push(line(p(inner,x.a),p(inner,x.b),PURPLE,'1.0',['SQR','OPP'].includes(x.type)?'1 3':null,'butt'));
  for(const x of aspects)if(x.type!=='CONJ')for(const a of [x.a,x.b])parts.push(line(p(grid2In,a),p(cursorEnd,a),PURPLE,1,null,'butt'));
  const ps:TransitPlanet[]=t.map(x=>({name:x.name,lon:x.lon,real:ta.get(x.name)!,adj:ta.get(x.name)!,px:Math.trunc(base*COEFF[x.name]*.90),retro:transitRetro(x.raw)}));
  const angles=ps.map(d=>d.real);
  const sx=angles.reduce((s,a)=>s+Math.cos(rad(a)),0),sy=angles.reduce((s,a)=>s+Math.sin(rad(a)),0);
  if(Math.hypot(sx,sy)<1e-10)throw Error('Centre des transits indéterminé');
  const ref=mod(deg(Math.atan2(sy,sx))+360);
  const lin=angles.map(a=>{while(a-ref>=180)a-=360;while(a-ref< -180)a+=360;return a;});
  const order=lin.map((_,i)=>i).sort((a,b)=>lin[a]-lin[b]);
  const gapMin=(.85*(2*Math.max(...ps.map(d=>d.px)))/Math.max(rPlanet,1))*(180/Math.PI);
  const adj=[...lin];
  for(let i=0;i<2;i++){
    for(let j=1;j<order.length;j++){
      const a=order[j-1],b=order[j],gap=adj[b]-adj[a];
      if(gap<gapMin){const shift=gapMin-gap;adj[a]-=.5*shift;adj[b]+=.5*shift;}
    }
    for(let j=order.length-2;j>=0;j--){
      const a=order[j],b=order[j+1],gap=adj[b]-adj[a];
      if(gap<gapMin){const shift=gapMin-gap;adj[a]-=.5*shift;adj[b]+=.5*shift;}
    }
  }
  const mean=(values:number[])=>values.reduce((s,v)=>s+v,0)/values.length;
  const drift=mean(adj)-mean(lin);
  ps.forEach((d,i)=>d.adj=mod(adj[i]-(Math.abs(drift)>1e-9?drift:0)+360));
  const draw=ps.map(d=>{
    const [gx,gy]=p(rPlanet,d.adj),a=p(startR,d.real),b=p(elbowR,d.real);
    const pts:XY[]=[a,b],dx=gx-b[0],dy=gy-b[1],dist=Math.hypot(dx,dy),stop=Math.max(dist-(d.px*.5+1),0);
    if(dist>0&&stop>0){const f=stop/dist;pts.push([b[0]+dx*f,b[1]+dy*f]);}
    const q=points(pts);
    parts.push(`<polyline points="${q}" fill="none" stroke="#FFFFFF" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" opacity="0.72" />`);
    parts.push(polyline(pts,PURPLE));
    return {d,gx,gy};
  });
  for(const {d,gx,gy} of draw){
    const filename=(d.name==='Vénus'?'Venus':d.name)+'_transit.svg';
    const halo=`<circle cx="${fmt(gx)}" cy="${fmt(gy)}" r="${fmt(d.px/2+3)}" fill="#FFFFFF" opacity="0.70" filter="url(#transitGlyphSoftHalo)" />`;
    parts.push(`<g id="transit_planet_${esc(d.name)}" class="transit_planet transit" data-planet="${esc(d.name)}"><title>${esc(d.name)} (Transit)</title>${halo}${image(ROOT+'/Planetes/'+filename,gx,gy,d.px)}</g>`);
    const [tx,ty]=p(rPlanet+Math.trunc(size*.040),d.adj);
    parts.push(label(tx,ty,mod(pyRound(mod(d.lon,30)),30),Math.max(10,Math.trunc(size*.012)),PURPLE));
    if(d.retro)parts.push(label(tx+Math.trunc(d.px*.35),ty,'R',Math.max(9,Math.trunc(size*.010)),PURPLE));
  }
  parts.push('</g>',label(W/2,22,computeTitle(natal,transit,language),22,'#1f4fa3','700','hanging'),'</svg>');
  return parts.join('');
}
// Concordance sur le SVG complet (seuls les espaces inter-balises sont ignorés).
export function transitFingerprint(svg:string):string{
  const normalized=svg.replace(/>\s+</g,'><').replace(/\s+\/>/g,'/>');
  let h=0xcbf29ce484222325n;
  for(const b of new TextEncoder().encode(normalized))h=BigInt.asUintN(64,(h^BigInt(b))*0x100000001b3n);
  return h.toString(16).padStart(16,'0');
}
export function tryLocalTransitsSvg(data:Row,transit:Row,reference:unknown,language:Language,mode:Mode,renderNatal?:Row,assetRoot?:string):string|null{
  try{
    if(!rec(reference)||reference.version!==1||reference.language!==language||reference.mode!==mode)return null;
    const svg=renderLocalTransitsSvg(renderNatal??data,transit,language,mode);
    if(transitFingerprint(svg)!==reference.fingerprint)return null;
    const root=assetRoot??(typeof window!=='undefined'?window.location.origin+ROOT:null);
    if(!root)return null;
    // Uniquement les URL des glyphes, après validation du SVG canonique.
    return svg.replace(/(<image\b[^>]*?\shref=")\/glyphes-v1\/([^"]+)"/g,(_match,prefix:string,file:string)=>prefix+root+'/'+file.split('/').map(encodeURIComponent).join('/')+'"');
  }catch{return null;}
}
