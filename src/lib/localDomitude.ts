/**
 * GéoAstro — Phase 4C1. Portage de domitude_conditionaliste.py
 * et domitude_svg.py. Les entrées astronomiques exactes sont fournies
 * par Swiss Ephemeris sur Railway; les zones et le SVG sont calculés ici.
 * Les références Python restent présentes pendant la phase de validation.
 */
const NAMES = ['Soleil','Lune','Mercure','Vénus','Mars','Jupiter','Saturne','Uranus','Neptune','Pluton'];
const SIGNS = ['Bélier','Taureau','Gémeaux','Cancer','Lion','Vierge','Balance','Scorpion','Sagittaire','Capricorne','Verseau','Poissons'];
const COEFF: Record<string, number> = {Soleil:1,Lune:1,Mercure:1.2,'Vénus':1.1,Mars:1.05,Jupiter:1.05,Saturne:1.15,Uranus:1.15,Neptune:1.05,Pluton:1.1};
const PI = Math.PI;
const mod = (x: number, m = 360) => {const r=x%m;return r<0?r+m:r;};
const rad = (x: number) => x*(PI/180);
const deg = (x: number) => x*(180/PI);
const finite = (x: unknown): x is number => typeof x==='number' && Number.isFinite(x);
const close = (x: unknown, y: number) => finite(x) && Math.abs(x-y)<=1e-8;
const rec = (x: unknown): x is Record<string, unknown> => !!x && typeof x==='object' && !Array.isArray(x);
const pyRound = (x: number) => {const f=Math.floor(x);return x-f===0.5?f+f%2:Math.round(x);};

export function calculDomitude(ra: number, dec: number, lst: number, lat: number): number {
  const da=Math.asin(Math.max(-1,Math.min(1,Math.tan(lat)*Math.tan(dec))));
  const sad=PI/2+da, san=PI-sad;
  let dm=ra-lst;
  // Respecter la convention TSN de Python, y compris les longitudes extrêmes.
  if(dm<0) dm+=2*PI;
  if(dm<=sad) dm=dm*(PI/2)/sad;
  else if(dm>sad && dm-PI>=san) dm=(dm-2*PI)*(PI/2)/sad;
  else dm=(dm-PI)*(PI/2)/san+PI;
  return mod(deg(mod(dm,2*PI)));
}

export function zone16(m: number,p: number): string {
  let z: number;
  if((m===12&&p>=10)||(m===1&&p<=15)) z=1;
  else if((m===10&&p<=18)||(m===9&&p>=10)) z=2;
  else if((m===7&&p<=20)||(m===6&&p>=15)) z=3;
  else if((m===3&&p>=15)||(m===4&&p<=15)) z=4;
  else if(m===12) z=5;
  else if(m===9) z=6;
  else if(m===1) z=7;
  else if(m===10) z=8;
  else if(m===7) z=9;
  else if(m===6) z=10;
  else if(m===3) z=11;
  else if(m===4) z=12;
  else if(m===11) z=13;
  else if(m===8) z=14;
  else if(m===2) z=15;
  else z=16;
  return 'Zone '+z;
}
const LOCAL_ZONES: readonly (readonly [string,number,number])[] = [
  ['MC+',0,18],['MC-',340,0],['AS+',90,105],['AS-',70,90],
  ['FC+',180,195],['FC-',165,180],['DS+',270,290],['DS-',255,270],
];
function zoneLocale(d: number): string|null {
  for(const [name,s,e] of LOCAL_ZONES) if(s<=e?d>=s&&d<e:d>=s||d<e) return name;
  return null;
}
export function localSign(dec: number,lon: number): string {
  const c=Math.cos(rad(mod(lon)));
  const up=c>1e-12?true:c< -1e-12?false:dec<0;
  if(Math.abs(dec)<1e-12)return up?'Bélier':'Balance';
  const d=Math.abs(dec), band=d<11+48/60?0:d<20+16/60?1:2;
  return (dec>0?(up?['Bélier','Taureau','Gémeaux']:['Vierge','Lion','Cancer']):
    (up?['Poissons','Verseau','Capricorne']:['Balance','Scorpion','Sagittaire']))[band];
}
export type DomPlanet = {
  planete:string; domitude_deg:number; maison:number; pos_maison_deg:number;
  zone_locale:string|null; zone_16:string; est_angulaire:boolean; zone_angulaire:string|null; sign_local:string;
};
export type DomSign = {signe:string;index:number;lon_ecliptique_deg:number;domitude_deg:number};
export type DomitudeData = {domitudes: DomPlanet[];sign_domitudes:DomSign[]};

/** En cas de divergence (même une limite de zone), ne jamais utiliser le rendu local. */
export function validatedLocalDomitude(data: Record<string, unknown>|null): DomitudeData|null {
  if(!data || !rec(data.domitude_local_inputs))return null;
  const src=data.domitude_local_inputs;
  if(src.version!==1 || !finite(src.lst_rad)||!finite(src.latitude_rad)||
    !finite(src.sign_lst_rad)||!finite(src.sign_latitude_rad)||
    !Array.isArray(src.planets)||src.planets.length!==10||!Array.isArray(src.signs)||src.signs.length!==12||
    !Array.isArray(data.domitudes)||data.domitudes.length!==10||
    !Array.isArray(data.sign_domitudes)||data.sign_domitudes.length!==12)return null;
  const domitudes:DomPlanet[]=[], sign_domitudes:DomSign[]=[];
  for(let i=0;i<10;i++){
    const p:unknown=src.planets[i], ref:unknown=data.domitudes[i];
    if(!rec(p)||!rec(ref)||p.name!==NAMES[i]||ref.planete!==NAMES[i]||
      !finite(p.ra_rad)||!finite(p.decl_rad)||!finite(p.decl_deg)||!finite(p.lon_deg))return null;
    const d=calculDomitude(p.ra_rad,p.decl_rad,src.lst_rad,src.latitude_rad);
    if(!finite(d)||d===0||ref.domitude_deg===0||!close(ref.domitude_deg,d))return null;
    const maison=(Math.floor(d/30)+9)%12+1, pos=mod(d,30), z=zone16(maison,pos);
    const ang=['Zone 1','Zone 2','Zone 3','Zone 4'].includes(z), sign=localSign(p.decl_deg,p.lon_deg);
    const item:DomPlanet={planete:NAMES[i],domitude_deg:d,maison,pos_maison_deg:pos,
      zone_locale:zoneLocale(d),zone_16:z,est_angulaire:ang,zone_angulaire:ang?z:null,sign_local:sign};
    if(!close(ref.pos_maison_deg,pos)||!finite(ref.pos_maison_deg)||
      pyRound(ref.pos_maison_deg)!==pyRound(pos)||
      ref.maison!==maison||ref.zone_locale!==item.zone_locale||ref.zone_16!==z||
      ref.est_angulaire!==ang||ref.zone_angulaire!==item.zone_angulaire||ref.sign_local!==sign)return null;
    domitudes.push(item);
  }
  for(let i=0;i<12;i++){
    const p:unknown=src.signs[i], ref:unknown=data.sign_domitudes[i];
    if(!rec(p)||!rec(ref)||p.name!==SIGNS[i]||ref.signe!==SIGNS[i]||
      ref.index!==i+1||ref.lon_ecliptique_deg!==i*30||
      !finite(p.ra_rad)||!finite(p.decl_rad))return null;
    const d=calculDomitude(p.ra_rad,p.decl_rad,src.sign_lst_rad,src.sign_latitude_rad);
    if(!finite(d)||d===0||ref.domitude_deg===0||!close(ref.domitude_deg,d))return null;
    sign_domitudes.push({signe:SIGNS[i],index:i+1,lon_ecliptique_deg:i*30,domitude_deg:d});
  }
  // Cas de quasi-égalité exacte : classement des glyphes sensible aux arrondis.
  // Le serveur reste la référence pour ces cas limites.
  for(const list of [domitudes,sign_domitudes]){
    const angles=list.map(x=>x.domitude_deg).sort((a,b)=>a-b);
    for(let i=0;i<angles.length;i++){
      const gap=mod(angles[(i+1)%angles.length]-angles[i]);
      if(gap<1e-8)return null;
    }
  }
  return {domitudes,sign_domitudes};
}

type XY = [number,number];
type Glyph = {name:string;real:number;adj:number;px:number;crowded:boolean;pos:number};
const GREY='#4A4A4A', BLUE='#0b3d91';
const esc=(x:string)=>x.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#x27;');
function fmt(x:number):string {
  // Python f"{x:.2f}" : arrondi au pair pour les demi-centièmes exacts.
  if(Number.isInteger(Math.abs(x)*8)&&Math.abs(x)*8%2===1){
    const y=pyRound(Math.abs(x)*100)/100;
    return (x<0?'-':'')+y.toFixed(2);
  }
  return x.toFixed(2);
}
const pol=(cx:number,cy:number,r:number,a:number):XY=>[cx+r*Math.cos(rad(a)),cy-r*Math.sin(rad(a))];
const degFromPx=(px:number,r:number)=>px/(2*PI*r)*360;
const short=(a:number,b:number)=>Math.abs(mod(b-a+180)-180);
const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
function circMean(values:number[]):number {
  const sx=sum(values.map(d=>Math.cos(rad(d)))), sy=sum(values.map(d=>Math.sin(rad(d))));
  if(sx===0&&sy===0)return mod(values[0]+360);
  if(Math.hypot(sx,sy)<1e-10)throw Error('Moyenne circulaire indéterminée');
  return mod(deg(Math.atan2(sy,sx))+360);
}
function unwrap(ref:number,values:number[]):number[]{
  return values.map(d=>{let x=d;while(x-ref>=180)x-=360;while(x-ref< -180)x+=360;return x;});
}
function line(a:XY,b:XY,stroke:string,width:number,cap='round',extra=''):string {
  return `<line x1="${fmt(a[0])}" y1="${fmt(a[1])}" x2="${fmt(b[0])}" y2="${fmt(b[1])}" stroke="${stroke}" stroke-width="${width}" stroke-linecap="${cap}"${extra} />`;
}
function connector(a:XY,b:XY,name:string):string {
  const attrs=` class="planet-connector" data-planet="${esc(name)}"`;
  return line(a,b,'#FFFFFF',2.9,'butt',attrs)+line(a,b,GREY,2,'butt',attrs);
}
function circle(c:XY,r:number,stroke:string,width:number):string{
  return `<circle cx="${fmt(c[0])}" cy="${fmt(c[1])}" r="${fmt(r)}" stroke="${stroke}" stroke-width="${width}" fill="none" />`;
}
function text(c:XY,label:string,size:number,fill:string,weight='normal',baseline='middle'):string {
  return `<text x="${fmt(c[0])}" y="${fmt(c[1])}" font-family="Segoe UI, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="middle" dominant-baseline="${baseline}">${esc(label)}</text>`;
}
function image(href:string,c:XY,size:number,outline=false):string {
  return `<image href="${esc(href)}" x="${fmt(c[0]-size/2)}" y="${fmt(c[1]-size/2)}" width="${fmt(size)}" height="${fmt(size)}" preserveAspectRatio="xMidYMid meet"${outline?' filter="url(#glyphWhiteOutline)"':''} />`;
}
function arc(c:XY,r:number,start:number,extent:number,steps:number,stroke:string,width:number):string {
  const pts=Array.from({length:steps+1},(_,i)=>pol(...c,r,start+extent*(i/steps))).map(p=>p.map(fmt).join(',')).join(' ');
  return `<polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" />`;
}

/** Même algorithme de regroupement et de déplacement des glyphes que Python. */
function positionGlyphs(glyphs:Glyph[],r:number):void {
  const fast=(name:string)=>NAMES.indexOf(name)<5;
  const threshold=(a:Glyph,b:Glyph)=>Math.max(degFromPx(a.px+b.px,r),0.75*(fast(a.name)&&fast(b.name)?18:fast(a.name)||fast(b.name)?16:14));
  glyphs.sort((a,b)=>a.real-b.real);
  const groups:Glyph[][]=[];
  let cur=[glyphs[0]];
  for(let k=1;k<glyphs.length;k++){
    const a=glyphs[k-1],b=glyphs[k];
    if(short(a.real,b.real)<threshold(a,b))cur.push(b);else{groups.push(cur);cur=[b];}
  }
  groups.push(cur);
  if(groups.length>1){
    const last=groups[groups.length-1],a=last[last.length-1],b=groups[0][0];
    if(short(a.real,b.real)<threshold(a,b)){groups[0]=[...last,...groups[0]];groups.pop();}
  }
  const adjacent=(g:Glyph[],factor:number)=>g.slice(1).map((p,i)=>degFromPx(factor*(g[i].px+p.px),r));
  for(const g of groups){
    if(g.length===1){g[0].adj=g[0].real;g[0].crowded=false;continue;}
    const sorted=[...g].sort((a,b)=>a.adj-b.adj);
    const gaps=sorted.map((p,i)=>short(p.adj,sorted[(i+1)%sorted.length].adj));
    const need=Math.max(...adjacent(g,.85));
    if(Math.min(...gaps)>=need){g.forEach(p=>p.crowded=false);continue;}
    const mid=circMean(g.map(p=>p.adj)), spacing=need/(g.length-1),start=mid-spacing*(g.length-1)/2;
    g.forEach((p,j)=>{p.adj=mod(start+j*spacing);p.crowded=true;});
  }
  for(const g of groups){
    if(g.length<=1){g[0].crowded=false;continue;}
    const spanMin=sum(adjacent(g,.85)), sorted=[...g].sort((a,b)=>a.adj-b.adj);
    let spanCur=mod(sorted[sorted.length-1].adj-sorted[0].adj);
    if(spanCur>180) spanCur=360-spanCur;
    const mid=circMean(g.map(p=>p.real));
    let spacing=spanMin/(g.length-1), start=mid-spacing*(g.length-1)/2;
    const spanTarget=spacing*(g.length-1),cap=Math.max(spanMin,spanCur*(1+.15));
    if(spanTarget>cap){spacing*=cap/spanTarget;start=mid-spacing*(g.length-1)/2;}
    g.forEach((p,j)=>{
      const target=mod(start+j*spacing), delta=mod(target-p.real+180)-180;
      const limit=1.6*degFromPx(p.px,r), limited=Math.max(-limit,Math.min(limit,delta));
      const edge=.35+.65*Math.sin(PI*(j/(g.length-1)));
      p.adj=mod(p.real+edge*.90*limited+360);p.crowded=true;
    });
  }
  for(const g of groups){
    if(g.length<=1)continue;
    const mid=circMean(g.map(p=>p.real));
    const real=unwrap(mid,g.map(p=>p.real)), adj=unwrap(mid,g.map(p=>p.adj)).sort((a,b)=>a-b);
    const order=real.map((_,i)=>i).sort((a,b)=>real[a]-real[b]);
    order.forEach((i,j)=>{g[i].adj=mod(adj[j]+360);g[i].crowded=true;});
  }
  if(glyphs.length>=2){
    const values=glyphs.map(p=>p.adj), lin=unwrap(circMean(values),values);
    const order=lin.map((_,i)=>i).sort((a,b)=>lin[a]-lin[b]);
    for(let it=0;it<2;it++)for(let k=1;k<order.length;k++){
      const a=order[k-1],b=order[k], minGap=degFromPx(.60*(glyphs[a].px+glyphs[b].px),r);
      const gap=lin[b]-lin[a];
      if(gap<minGap){const shift=minGap-gap;lin[a]-=.5*shift;lin[b]+=.5*shift;}
    }
    glyphs.forEach((p,i)=>p.adj=mod(lin[i]+360));
  }
}

export function renderLocalDomitudeSvg(data:DomitudeData,language:'fr'|'en',root:string):string {
  const w=1400,h=900,c:XY=[w/2,h/2],size=Math.trunc((Math.min(w,h)-40)*.785);
  const outer=size*.36,inner=size*.23,houseOuter=size*.33;
  const pxPlanet=Math.trunc(size*.055),pxAxis=Math.trunc(size*.05),pxHouse=Math.trunc(size*.09);
  const rp=outer+Math.max(Math.trunc(size*.03),Math.trunc(pxPlanet*1.55));
  const gridOut=outer-1.5,linkOut=(gridOut-size*.02+gridOut)*.5;
  const gridIn=inner+1.5,linkIn=(gridIn+gridIn+size*.02)*.5;
  const screen=(d:number)=>mod(d+90), at=(r:number,a:number)=>pol(...c,r,a);
  const href=(folder:string,file:string)=>root+'/'+folder+'/'+encodeURIComponent(file);
  const parts=[
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    '<rect width="100%" height="100%" fill="#FFFFFF" />',
    '<defs><filter id="glyphWhiteOutline" x="-30%" y="-30%" width="160%" height="160%"><feMorphology in="SourceAlpha" operator="dilate" radius="1.8" result="dilated"/><feFlood flood-color="#FFFFFF" result="white"/><feComposite in="white" in2="dilated" operator="in" result="outline"/><feMerge><feMergeNode in="outline"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>',
    text([w/2,22],language==='en'?'Domitude chart':'Thème de domitude',24,BLUE,'700','hanging'),
    '<g transform="translate(0, 18)">'
  ];
  for(const [r1,r2] of [[gridOut,linkOut],[gridIn,linkIn]])for(let d=0;d<360;d+=5){
    if(d%30!==0)parts.push(line(at(r1,screen(d)),at(r2,screen(d)),'#d0d0d0',1));
  }
  for(let house=0;house<12;house++)for(let k=0;k<6;k++){
    const a1=screen(house*30+k*5),a2=screen(house*30+(k+1)*5),extent=(a2<a1?a2+360:a2)-a1;
    parts.push(arc(c,linkOut,a1,extent,8,'#cfcfcf',1),arc(c,linkIn,a1,extent,8,'#cfcfcf',1));
  }
  for(let i=0;i<12;i++)parts.push(line(at(inner,screen(i*30)),at(outer,screen(i*30)),GREY,3));
  parts.push(circle(c,outer,GREY,3),circle(c,inner,GREY,3));
  for(const s of [...data.sign_domitudes].sort((a,b)=>a.domitude_deg-b.domitude_deg)){
    const a=screen(s.domitude_deg),px=Math.trunc(size*.018);
    parts.push(line(at(gridOut,a),at(linkOut,a),BLUE,Math.max(2,Math.trunc(size*.0035))),
      image(href('Signes_domitude',s.signe+'.svg'),at(outer+px,a),px));
  }
  [10,11,12,1,2,3,4,5,6,7,8,9].forEach((house,i)=>{
    parts.push(image(href('Maisons','Maison '+house+'.svg'),at(.5*(inner+houseOuter)+size*.010,screen(i*30+15)),pxHouse));
  });
  const drawAxis=(label:string,d:number)=>{
    const a=screen(d),r=outer+Math.trunc(size*(label==='AS'||label==='DS'?.22:.20));
    const cm=Math.trunc(size*.032),cf=Math.trunc(size*.036), tick=Math.trunc(size*.026);
    const end=label==='MC'?r-cm-2:label==='FC'||label==='IC'?r-cf-2:r;
    const tip=at(end,a);
    parts.push(line(at(outer,a),tip,'#222222',4));
    if(label==='AS'){
      const len=Math.trunc(size*.06);
      parts.push(line(tip,pol(...tip,len,a+180+26),'#222222',4),line(tip,pol(...tip,len,a+180-26),'#222222',4));
    }else if(label==='DS'){
      const ux=Math.cos(rad(a+90)),uy=Math.sin(rad(a+90));
      parts.push(line([tip[0]-tick*ux,tip[1]+tick*uy],[tip[0]+tick*ux,tip[1]-tick*uy],'#222222',4));
    }else if(label==='MC')parts.push(circle(at(r,a),cm,'#222222',4));
    else parts.push(arc(at(r,a),cf,a+90,180,24,'#222222',4));
    // Le moteur Python ne dessine pas le glyphe IC en anglais : conserver son rendu actuel.
    if(label!=='IC'){
      const glyphR=label==='MC'||label==='FC'?r:end+Math.trunc(pxAxis*.5)+Math.trunc(size*.008);
      parts.push(image(href('Axes',label+'.svg'),at(glyphR,a),pxAxis));
    }
  };
  const glyphs:Glyph[]=[...data.domitudes].sort((a,b)=>a.domitude_deg-b.domitude_deg).map(p=>{
    const real=screen(p.domitude_deg);
    return {name:p.planete,real,adj:real,px:Math.trunc(pxPlanet*COEFF[p.planete]),crowded:false,pos:p.pos_maison_deg};
  });
  positionGlyphs(glyphs,rp);
  drawAxis('MC',0);drawAxis('AS',90);drawAxis(language==='en'?'IC':'FC',180);drawAxis('DS',270);
  for(const g of glyphs){
    const p=at(rp,g.adj),elbow=at(outer+Math.trunc(size*.022),g.real);
    parts.push(text(at(rp+Math.trunc(size*.046),g.adj),String(mod(pyRound(g.pos),30)),Math.max(11,Math.trunc(size*.017)),GREY));
    if(g.crowded)parts.push(connector(at(gridOut,g.real),elbow,g.name));
    parts.push(connector(at(linkOut,g.real),elbow,g.name));
    const dx=p[0]-elbow[0],dy=p[1]-elbow[1],dist=Math.hypot(dx,dy),stop=Math.max(dist-(g.px*.5+1),0);
    if(dist>0&&stop>0)parts.push(connector(elbow,[elbow[0]+dx*(stop/dist),elbow[1]+dy*(stop/dist)],g.name));
    const name=esc(g.name), file=(g.name==='Vénus'?'Venus':g.name)+'.svg';
    parts.push(`<g id="domitude_planet_${name}" class="planet natal_planet domitude_planet" data-planet="${name}"><title>${name}</title>${image(href('Planetes',file),p,g.px,true)}</g>`);
  }
  parts.push('</g></svg>');
  return parts.join('');
}

export function tryLocalDomitudeSvg(data:Record<string,unknown>|null,language:'fr'|'en',assetRoot?:string):string|null {
  try {
    const local=validatedLocalDomitude(data);
    const root=assetRoot??(typeof window!=='undefined'?`${window.location.origin}/glyphes-v1`:null);
    if(!local||!root)return null;
    const svg=renderLocalDomitudeSvg(local,language,root);
    return svg.includes('NaN')||svg.includes('Infinity')?null:svg;
  }catch{return null;}
}
