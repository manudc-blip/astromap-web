/**
 * GéoAstro — Phase 4C2 : hiérarchie planétaire, familles RET et SVG en local.
 * Portage de ret_hp.py, hierarchisation_conditionaliste.py,
 * ret_families.py, signs_hierarchy.py (rank_signs) et ret_svg.py.
 * Aucune modification de la méthode en production. La référence Python
 * est comparée avant tout rendu local; en cas d'écart, le serveur reste maître.
 */
import { detectLocalAspects } from './localAspects.ts';
import { validatedLocalDomitude, localSign } from './localDomitude.ts';
import type { DomPlanet } from './localDomitude.ts';

const ORDER = ['Lune','Soleil','Mercure','Vénus','Mars','Jupiter','Saturne','Uranus','Neptune','Pluton'];
const SIGNS = ['Bélier','Taureau','Gémeaux','Cancer','Lion','Vierge','Balance','Scorpion','Sagittaire','Capricorne','Verseau','Poissons'];
const TYPES = ['CONJ','OPP','SQR','TRI','SXT'];
const MAJOR = new Set(TYPES.slice(0,4));
const SLOW = new Set(ORDER.slice(6));
const FAMILY_TIE = ['p','R','r','P','e','E','t','T'];
const FAMILIES:Record<string,string[]> = {
  R:['Soleil','Vénus','Mercure'],E:['Jupiter','Mars','Saturne'],T:['Uranus','Neptune','Pluton'],
  r:['Soleil','Jupiter','Uranus'],e:['Vénus','Mars','Neptune'],t:['Mercure','Saturne','Pluton'],
  P:['Soleil','Mars','Pluton'],
};
const SIGN_POINTS:Record<string,number>={Lune:10,Soleil:9,Mercure:8,'Vénus':7,Mars:6,Jupiter:5,Saturne:4,Uranus:3,Neptune:2,Pluton:1};
const finite=(x:unknown):x is number=>typeof x==='number'&&Number.isFinite(x);
const rec=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==='object'&&!Array.isArray(x);
const tie=(x:string)=>ORDER.indexOf(x);
const mod=(x:number,m=360)=>{const r=x%m;return r<0?r+m:r;};
const zone=(p:DomPlanet)=>Number(p.zone_16.split(' ')[1]);
const rankMap=(names:string[])=>Object.fromEntries(names.map((p,i)=>[p,i+1]));
type Planet={name:string;lon:number;ra?:number|null;decl?:number|null};
type Aspect={p1:string;p2:string;type:string;orb:number;exact?:number};
type Sub={planete:string;aspect_type:string;compte:number;cibles:string[]};
type Box='black'|'gray'|'white';
export type RetResult={
  version:number;ordered:string[];dominantes:string[];sous_dom:Sub[];nd:string[];
  colors:Record<string,Box>;ret_order:string[];family_scores:Record<string,number>;
  sign_rank:[string,number][];planet_signs:Record<string,string>;
};
function angleDistance(p:DomPlanet):number {
  // Python distance_a_axe reconstruit la domitude à partir de maison/position.
  const dom=mod(p.maison-1-9,12)*30+p.pos_maison_deg;
  let best=1e9;
  for(const a of [0,90,180,270]){
    const d=Math.abs(mod(dom-a+180)-180);
    if(d<best-1e-9)best=d;
  }
  return best;
}
function amasPrioritaire(names:string[],aspects:Aspect[]):string[]{
  const graph=new Map(names.map(n=>[n,new Set<string>()]));
  for(const a of aspects)if(a.type==='CONJ'&&graph.has(a.p1)&&graph.has(a.p2)){
    graph.get(a.p1)!.add(a.p2);graph.get(a.p2)!.add(a.p1);
  }
  const seen=new Set<string>(),groups:string[][]=[];
  for(const n of names){
    if(seen.has(n))continue;
    const queue=[n],group:string[]=[];seen.add(n);
    for(let i=0;i<queue.length;i++){
      const u=queue[i];group.push(u);
      for(const v of graph.get(u)!)if(!seen.has(v)){seen.add(v);queue.push(v);}
    }
    if(group.length>=3)groups.push(group.sort((a,b)=>tie(a)-tie(b)));
  }
  groups.sort((a,b)=>tie(a[0])-tie(b[0])||b.length-a.length);
  return groups[0]??[];
}
function subDominants(dominants:string[],aspects:Aspect[]):Sub[]{
  const rank=rankMap(dominants), target=new Set(dominants), results:Sub[]=[];
  for(const type of TYPES){
    const hits=new Map<string,{count:number;targets:Set<string>}>();
    for(const a of aspects){
      const t=a.type==='SEX'?'SXT':a.type;
      if(t!==type || (t==='SXT'&&(SLOW.has(a.p1)||SLOW.has(a.p2))))continue;
      if(target.has(a.p1)===target.has(a.p2))continue;
      const p=target.has(a.p1)?a.p2:a.p1,c=target.has(a.p1)?a.p1:a.p2;
      if(!hits.has(p))hits.set(p,{count:0,targets:new Set()});
      const hit=hits.get(p)!;hit.count++;hit.targets.add(c);
    }
    const candidates=[...hits].map(([p,h])=>({planete:p,aspect_type:type,compte:h.count,cibles:[...h.targets].sort((a,b)=>rank[a]-rank[b])}));
    candidates.sort((a,b)=>b.compte-a.compte||tie(a.planete)-tie(b.planete));
    results.push(...candidates);
  }
  return results;
}
function boxColors(ordered:string[],angular:Set<string>,aspects:Aspect[]):Record<string,Box>{
  const colors:Record<string,Box>=Object.fromEntries(ordered.map(p=>[p,'white' as const]));
  const ang=ordered.filter(p=>angular.has(p)),rest=ordered.filter(p=>!angular.has(p));
  const paint=(list:string[],c:Box)=>list.forEach(p=>colors[p]=c);
  if(ang.length===0){paint(ordered.slice(0,4),'black');paint(ordered.slice(4,7),'gray');}
  else if(ang.length>5){paint(ang.slice(0,5),'black');paint(ang.slice(5),'gray');}
  else if(ang.length>=3){paint(ang,'black');paint(rest.slice(0,ang.length===3?4:3),'gray');}
  else if(ang.length===2){
    paint(ang,'black');
    const extra=new Set<string>();
    for(const a of aspects)if(MAJOR.has(a.type)){
      if(angular.has(a.p1)&&!angular.has(a.p2))extra.add(a.p2);
      if(angular.has(a.p2)&&!angular.has(a.p1))extra.add(a.p1);
    }
    paint(rest.filter(p=>extra.has(p)).slice(0,1),'black');
    paint(ordered.filter(p=>colors[p]==='white').slice(0,4),'gray');
  }else{
    const i=ordered.indexOf(ang[0]);
    paint(ordered.slice(i,i+3),'black');
    paint(ordered.filter(p=>colors[p]==='white').slice(0,4),'gray');
  }
  return colors;
}
export function localFamilyRanking(ordered:string[]):{ret_order:string[];family_scores:Record<string,number>}{
  const hp=rankMap(ordered);
  const family_scores:Record<string,number>={};
  for(const [fam,members] of Object.entries(FAMILIES))family_scores[fam]=members.reduce((s,p)=>s+hp[p],0);
  const lune=Math.min(8,hp.Lune);
  const ret_order=Object.keys(FAMILIES).sort((a,b)=>family_scores[a]-family_scores[b]||FAMILY_TIE.indexOf(a)-FAMILY_TIE.indexOf(b));
  ret_order.splice(lune-1,0,'p');family_scores.p=lune;
  return {ret_order,family_scores};
}

/** Portage du comportement effectif de ret_hp.py et non de ses commentaires.
 * Avec angularités : les ND conservent l'ordre des planètes du payload.
 * Sans angularités : les ND sont triées par zones puis ordre planétaire.
 */
export function computeLocalRet(planets:Planet[],domitudes:DomPlanet[],aspects:Aspect[]):RetResult{
  const names=planets.map(p=>p.name);
  const byName=new Map(domitudes.map(p=>[p.planete,p]));
  const feats=names.map(n=>byName.get(n)!);
  const angular=new Set(feats.filter(d=>d.est_angulaire).map(d=>d.planete));
  const dominantes=angular.size
    ? feats.filter(d=>d.est_angulaire).sort((a,b)=>zone(a)-zone(b)||angleDistance(a)-angleDistance(b)||tie(a.planete)-tie(b.planete)).map(p=>p.planete)
    : amasPrioritaire(names,aspects);
  // Ordre des cibles : angularité en présence d'angulaires, ordre planétaire pour les amas.
  const rawSubs=subDominants(dominantes,aspects);
  const seen=new Set(dominantes),sous_dom:Sub[]=[];
  for(const s of rawSubs)if(!seen.has(s.planete)){seen.add(s.planete);sous_dom.push(s);}
  const nd=names.filter(p=>!seen.has(p));
  if(!angular.size)nd.sort((a,b)=>{
    const za=zone(byName.get(a)!),zb=zone(byName.get(b)!);
    const bucket=(z:number)=>z>=5&&z<=16?0:1;
    return bucket(za)-bucket(zb)||za-zb||tie(a)-tie(b);
  });
  const ordered=[...dominantes,...sous_dom.map(p=>p.planete),...nd];
  const hp=rankMap(ordered),colors=boxColors(ordered,angular,aspects);
  const signPoints:Record<string,number>=Object.fromEntries(SIGNS.map(s=>[s,0]));
  const planet_signs:Record<string,string>={};
  for(const p of planets){
    // rank_signs utilise δ/λ du thème; les petits glyphes utilisent sign_local
    // du moteur de domitude. Ces deux sources restent distinctes, comme Python.
    const s=finite(p.decl)?localSign(p.decl,p.lon):SIGNS[Math.floor(mod(p.lon)/30)];
    signPoints[s]+=SIGN_POINTS[p.name]+11-hp[p.name];
    planet_signs[p.name]=byName.get(p.name)!.sign_local;
  }
  const sign_rank:[string,number][]=SIGNS.map(s=>[s,signPoints[s]]);
  sign_rank.sort((a,b)=>b[1]-a[1]||SIGNS.indexOf(a[0])-SIGNS.indexOf(b[0]));
  return {version:1,ordered,dominantes,sous_dom,nd,colors,...localFamilyRanking(ordered),sign_rank,planet_signs};
}

function canonical(x:unknown):string{
  if(Array.isArray(x))return '['+x.map(canonical).join(',')+']';
  if(rec(x))return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
  return JSON.stringify(x)??'undefined';
}
export function validatedLocalRet(data:Record<string,unknown>|null):RetResult|null{
  if(!data||!rec(data.ret_local_reference)||data.ret_local_reference.version!==1||
    !Array.isArray(data.planets)||data.planets.length!==10||!Array.isArray(data.aspects))return null;
  const dom=validatedLocalDomitude(data);
  if(!dom)return null;
  const names=new Set<string>(),planets:Planet[]=[];
  for(const p of data.planets){
    if(!rec(p)||typeof p.name!=='string'||!ORDER.includes(p.name)||names.has(p.name)||!finite(p.lon)||
      (p.ra!=null&&!finite(p.ra))||(p.decl!=null&&!finite(p.decl)))return null;
    names.add(p.name);planets.push({name:p.name,lon:p.lon,ra:p.ra as number|null|undefined,decl:p.decl as number|null|undefined});
  }
  const aspects=detectLocalAspects(planets);
  // La Phase 4A reste la référence pour les orbes et les aspects affichés.
  // Une configuration serveur différente fait revenir au RET serveur.
  if(aspects.length!==data.aspects.length)return null;
  for(let i=0;i<aspects.length;i++){
    const a=aspects[i],b:unknown=data.aspects[i];
    if(!rec(b)||b.p1!==a.p1||b.p2!==a.p2||b.type!==a.type||b.orb!==a.orb||b.exact!==a.exact)return null;
  }
  const result=computeLocalRet(planets,dom.domitudes,aspects);
  if(result.ordered.length!==10||new Set(result.ordered).size!==10||
    canonical(result)!==canonical(data.ret_local_reference))return null;
  return result;
}

// -------------------- Rendu SVG fidèle à ret_svg.py --------------------
const SCALE:Record<string,number>={Soleil:1,Lune:1,Mercure:1.2,'Vénus':1.1,Mars:1.05,Jupiter:1.05,Saturne:1.15,Uranus:1.15,Neptune:1.05,Pluton:1.1};
const LEFT:Record<string,number>={Soleil:.93,Lune:.95,Mercure:1.07,'Vénus':1,Mars:.95,Jupiter:1,Saturne:1.05,Uranus:1.03,Neptune:.98,Pluton:1.03};
const SIGN_SCALE:Record<string,number>={'Bélier':1,Taureau:1.02,'Gémeaux':.95,Cancer:1,Lion:1.08,Vierge:1.05,Balance:1,Scorpion:1.08,Sagittaire:.92,Capricorne:1,Verseau:1,Poissons:1};
const YELLOW='#ffd000',RED='#ff3c2f',BLUE='#0090ff',WHITE='#ffffff';
const CODES:Record<string,[string,string|null]>={Lune:[WHITE,null],Soleil:[YELLOW,YELLOW],Mercure:[YELLOW,BLUE],'Vénus':[YELLOW,RED],Mars:[RED,RED],Jupiter:[RED,YELLOW],Saturne:[RED,BLUE],Uranus:[BLUE,YELLOW],Neptune:[BLUE,RED],Pluton:[BLUE,BLUE]};
const MARKERS:Record<string,[string,string]>={r:['circle',YELLOW],R:['diamond',YELLOW],e:['circle',RED],E:['diamond',RED],t:['circle',BLUE],T:['diamond',BLUE],p:['circle',WHITE],P:['diamond','#404040']};
const POS:Record<string,[number,number]>={Lune:[0,-4],Soleil:[0,-2],Jupiter:[-1,-1],'Vénus':[1,-1],Uranus:[-2,0],Mars:[0,0],Mercure:[2,0],Neptune:[-1,1],Saturne:[1,1],Pluton:[0,2]};
const LETTERS:Record<string,[number,number,number]>={R:[-.75,-2.75,-45],E:[-1.75,-1.75,-45],T:[-2.75,-.75,-45],r:[.75,-2.75,45],e:[1.75,-1.75,45],t:[2.75,-.75,45],p:[0,-5.55,0],P:[0,3.35,0]};
const FR:Record<string,string>={E:'Existence extensive',p:'pouvoir intensif',e:'existence intensive',R:'Représentation extensive',r:'représentation intensive',t:'transcendance intensive',P:'Pouvoir extensif',T:'Transcendance extensive'};
const EN:Record<string,string>={E:'Extensive existence',p:'Intensive power',e:'Intensive existence',R:'Extensive representation',r:'Intensive representation',t:'Intensive transcendence',P:'Extensive power',T:'Extensive transcendence'};
function fmt(x:number):string{
  const a=Math.abs(x);
  if(Number.isInteger(a*8)&&a*8%2===1){
    const f=Math.floor(a*100),rounded=(f+f%2)/100;
    return (x<0?'-':'')+rounded.toFixed(2);
  }
  return x.toFixed(2);
}
const esc=(x:string)=>x.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#x27;');
function text(x:number,y:number,value:string,size:number,fill='#111111',weight='700',anchor='middle',baseline='middle',rotate?:number):string{
  const transform=rotate!==undefined?` transform="rotate(${rotate} ${fmt(x)} ${fmt(y)})"`:'';
  return `<text x="${fmt(x)}" y="${fmt(y)}"${transform} font-family="Segoe UI, Arial, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" dominant-baseline="${baseline}">${esc(value)}</text>`;
}
function circle(x:number,y:number,r:number,fill:string,width=1):string{
  return `<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(r)}" fill="${fill}" stroke="#000000" stroke-width="${width}" />`;
}
function diamond(x:number,y:number,s:number,fill:string,width=1):string{
  const pts=[[x,y-s],[x+s,y],[x,y+s],[x-s,y]].map(p=>p.map(fmt).join(',')).join(' ');
  return `<polygon points="${pts}" fill="${fill}" stroke="#000000" stroke-width="${width}" />`;
}
function image(href:string,x:number,y:number,size:number,neutral=false):string{
  return `<image href="${esc(href)}" x="${fmt(x-size/2)}" y="${fmt(y-size/2)}" width="${fmt(size)}" height="${fmt(size)}" preserveAspectRatio="xMidYMid meet"${neutral?' opacity="0.72"':''} />`;
}
export function renderLocalRetSvg(data:RetResult,language:'fr'|'en',root:string):string{
  const en=language==='en',labels=en?EN:FR;
  const pHref=(p:string,box:Box='white')=>root+'/Planetes/'+encodeURIComponent((p==='Vénus'?'Venus':p)+(box==='black'?'_blanc.svg':'_noir.svg'));
  const sHref=(s:string)=>root+'/Signes/'+encodeURIComponent(s+'.svg');
  const parts=['<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="900" viewBox="0 0 1400 900">',
    '<rect width="100%" height="100%" fill="#FFFFFF" />',
    text(700,22,en?'RET and Planetary Hierarchy':'RET et Hiérarchie Planétaire',22,'#1f4fa3','700','middle','hanging')];
  const top=120,lineH=48,left=110,glyphX=164,codeX=222,signX=256;
  data.ordered.forEach((p,i)=>{
    const y=top+i*lineH+lineH/2;
    const [d,c]=CODES[p],s=data.planet_signs[p];
    parts.push(text(left,y,(i+1)+'.',16,'#000000','700','start'),image(pHref(p),glyphX,y,34*LEFT[p],true),diamond(codeX,y,22,d));
    if(c!==null)parts.push(circle(codeX,y,22*.52,c));
    if(s&&SIGN_SCALE[s]!==undefined)parts.push(image(sHref(s),signX,y,15*SIGN_SCALE[s]));
  });
  const cx=550,cy=410,step=105*.5;
  for(const [p,[dx,dy]] of Object.entries(POS)){
    const x=cx+dx*step,y=cy+dy*step,b=data.colors[p];
    parts.push(diamond(x,y,105/2,b==='black'?'#000000':b==='gray'?'#A0A0A0':'#FFFFFF',2),
      image(pHref(p,b),x,y,36*SCALE[p]));
  }
  for(const [letter,[dx,dy,angle]] of Object.entries(LETTERS)){
    parts.push(text(cx+dx*step,cy+dy*step,letter,['T','E','R','r','e','t'].includes(letter)?19:18,'#000000','700','middle','middle',angle));
  }
  const right=890;
  data.ret_order.forEach((f,i)=>{
    const y=130+(i+1)*50,[shape,color]=MARKERS[f];
    parts.push(text(right,y,(i+1)+'.',16,'#111111','700','start'),
      shape==='circle'?circle(right+38,y,12,color):diamond(right+38,y,21,color),
      text(right+68,y,f,19,'#111111','700','start'),
      text(right+92,y,'('+labels[f]+')',14,'#111111','700','start'));
  });
  const bottom=top+10*lineH+80;
  parts.push(text(left,bottom,en?'Dominant planets:':'Planètes dominantes :',15,'#111111','700','start'));
  let x=left+210;
  for(const p of data.ordered)if(data.colors[p]==='black'){parts.push(image(pHref(p),x,bottom,34*LEFT[p],true));x+=34;}
  parts.push(text(left,bottom+40,en?'Dominant signs:':'Signes dominants :',15,'#111111','700','start'));
  x=left+190;
  for(const [s,score] of data.sign_rank)if(score>15){parts.push(image(sHref(s),x,bottom+40,28*SIGN_SCALE[s]));x+=36;}
  parts.push('</svg>');
  return parts.join('');
}
export function tryLocalRetSvg(data:Record<string,unknown>|null,language:'fr'|'en',assetRoot?:string):string|null{
  try{
    const result=validatedLocalRet(data);
    const root=assetRoot??(typeof window!=='undefined'?`${window.location.origin}/glyphes-v1`:null);
    if(!result||!root)return null;
    const svg=renderLocalRetSvg(result,language,root);
    return svg.includes('NaN')||svg.includes('Infinity')?null:svg;
  }catch{return null;}
}
