/**
 * GéoAstro — Phase 4A : moteur d'aspects et matrice SVG côté navigateur.
 * Portage de astromap/core/aspects.py et aspects_svg.py.
 * Swiss Ephemeris fournit encore les positions via l'API authentifiée.
 * La matrice locale n'est utilisée que si tous ses aspects concordent avec
 * ceux du moteur Python : toute divergence conserve le rendu serveur.
 */

type Kind = 'CONJ' | 'OPP' | 'SQR' | 'TRI' | 'SEX';
type Planet = { name: string; lon: number; ra?: number | null; decl?: number | null };
export type LocalAspect = { p1: string; p2: string; type: Kind; orb: number; exact: number };

const KINDS: ReadonlyArray<readonly [Kind, number, number, number, number]> = [
  ['CONJ', 0, 18, 16, 14], ['OPP', 180, 18, 16, 14],
  ['SQR', 90, 9, 8, 7], ['TRI', 120, 9, 8, 7], ['SEX', 60, 5, 4, 3],
];
const GROUP2 = new Set(['Jupiter', 'Saturne', 'Saturn', 'Uranus', 'Neptune', 'Pluton', 'Pluto']);
const TRANS_SATURN = new Set(['Saturne', 'Saturn', 'Uranus', 'Neptune', 'Pluton', 'Pluto']);
const PLANET_FILES: Readonly<Record<string, string>> = {
  Soleil: 'Soleil.svg', Lune: 'Lune.svg', Mercure: 'Mercure.svg', 'Vénus': 'Venus.svg',
  Mars: 'Mars.svg', Jupiter: 'Jupiter.svg', Saturne: 'Saturne.svg', Uranus: 'Uranus.svg',
  Neptune: 'Neptune.svg', Pluton: 'Pluton.svg', Sun: 'Soleil.svg', Moon: 'Lune.svg',
  Mercury: 'Mercure.svg', Venus: 'Venus.svg', Saturn: 'Saturne.svg', Pluto: 'Pluton.svg',
};
const COEFF: Readonly<Record<string, number>> = {
  Soleil: 1, Lune: 1, Mercure: 1.2, 'Vénus': 1.1, Mars: 1.05, Jupiter: 1.05,
  Saturne: 1.15, Uranus: 1.15, Neptune: 1.05, Pluton: 1.1,
  Sun: 1, Moon: 1, Mercury: 1.2, Venus: 1.1, Saturn: 1.15, Pluto: 1.1,
};
const ASPECT_FILES: Record<Kind, string> = {
  CONJ: 'Conjonction.svg', OPP: 'Opposition.svg', SQR: 'Carré.svg', TRI: 'Trigone.svg', SEX: 'Sextile.svg',
};
const COLORS: Record<Kind, string> = {
  CONJ: '#FFD27F', OPP: '#FF9999', SQR: '#FF9999', TRI: '#A6C8FF', SEX: '#A6C8FF',
};
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const rad = (v: number) => v * Math.PI / 180;
const deg = (v: number) => v * 180 / Math.PI;
const mod = (v: number, m: number) => { const r = v % m; return r < 0 ? r + m : r; };

/** Arrondi au pair, comme Python round(), y compris les demi-unités exactes. */
function pyRound(value: number, digits = 0): number {
  if (value < 0) return -pyRound(-value, digits);
  const dyadic = value * 2 ** (digits + 1);
  if (Number.isInteger(dyadic) && dyadic % 2 === 1) {
    const scale = 10 ** digits;
    const floor = Math.floor(value * scale);
    return (floor + (floor % 2)) / scale;
  }
  return Number(value.toFixed(digits));
}

function separation(a: Planet, b: Planet): number {
  if (finite(a.ra) && finite(a.decl) && finite(b.ra) && finite(b.decl)) {
    const a1 = rad(a.ra), d1 = rad(a.decl), a2 = rad(b.ra), d2 = rad(b.decl);
    const cosd = Math.sin(d1) * Math.sin(d2) + Math.cos(d1) * Math.cos(d2) * Math.cos(a1 - a2);
    return deg(Math.acos(Math.max(-1, Math.min(1, cosd))));
  }
  return Math.abs(mod(a.lon - b.lon + 180, 360) - 180);
}

/** Même ordre des paires et des aspects que dans le moteur Python.
 * L'affichage conserve TOUS les sextiles. L'exclusion Saturne+ reste spécifique à la HP.
 */
export function detectLocalAspects(planets: readonly Planet[], excludeSextilesFromSaturn = false): LocalAspect[] {
  const out: LocalAspect[] = [];
  for (let i = 0; i < planets.length; i++) {
    for (let j = i + 1; j < planets.length; j++) {
      const a = planets[i], b = planets[j];
      const group = Number(GROUP2.has(a.name)) + Number(GROUP2.has(b.name));
      const sep = separation(a, b);
      for (const [type, angle, g1, mixed, g2] of KINDS) {
        if (type === 'SEX' && excludeSextilesFromSaturn && (TRANS_SATURN.has(a.name) || TRANS_SATURN.has(b.name))) continue;
        const delta = Math.abs(sep - angle);
        if (delta <= [g1, mixed, g2][group]) {
          out.push({ p1: a.name, p2: b.name, type, orb: pyRound(delta, 2), exact: pyRound(sep, 3) });
          break;
        }
      }
    }
  }
  return out;
}

const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
const fmt = (n: number) => pyRound(n, 2).toFixed(2);
const family = 'Segoe UI, Arial, sans-serif';
function text(x: number, y: number, value: string, size = 12, fill = '#111111', weight = 'normal', anchor = 'middle', baseline = 'middle'): string {
  return `<text x="${fmt(x)}" y="${fmt(y)}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" dominant-baseline="${baseline}">${esc(value)}</text>`;
}
function line(x1: number, y1: number, x2: number, y2: number, stroke: string, width = 1): string {
  return `<line x1="${fmt(x1)}" y1="${fmt(y1)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="${stroke}" stroke-width="${width}" />`;
}
function rect(x: number, y: number, w: number, h: number, fill: string, stroke: string, width = 1): string {
  return `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" fill="${fill}" stroke="${stroke}" stroke-width="${width}" />`;
}
function image(href: string, x: number, y: number, size: number): string {
  return `<image href="${esc(href)}" x="${fmt(x - size / 2)}" y="${fmt(y - size / 2)}" width="${fmt(size)}" height="${fmt(size)}" preserveAspectRatio="xMidYMid meet" />`;
}
function orbLabel(orb: number): string {
  let d = Math.floor(Math.abs(orb));
  let m = pyRound((Math.abs(orb) - d) * 60);
  if (m === 60) { d++; m = 0; }
  return `${d}°${String(m).padStart(2, '0')}'`;
}
const pairKey = (a: string, b: string) => [a, b].sort().join('|');

/** Reproduction du SVG existant (dimensions, glyphes, couleurs, ordre Lune/Soleil). */
export function renderLocalAspectsSvg(planets: readonly Planet[], aspects: readonly LocalAspect[], language: 'fr' | 'en', assetRoot: string): string {
  const raw = planets.map(p => p.name);
  const moon = raw.find(n => n === 'Lune' || n === 'Moon');
  const sun = raw.find(n => n === 'Soleil' || n === 'Sun');
  const names = [moon, sun].filter((n): n is string => !!n).concat(raw.filter(n => n !== moon && n !== sun));
  const map = new Map(aspects.map(a => [pairKey(a.p1, a.p2), a]));
  const width = 1400, height = 900, x0 = 240, y0 = 70;
  const n = names.length, cell = Math.max(25, Math.min(width - x0 - 34, height - y0 - 70) / (n + 1));
  const xRight = x0 + (n + 1) * cell, yBottom = y0 + (n + 1) * cell;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    '<rect width="100%" height="100%" fill="#FFFFFF" />',
    text(width / 2, 24, language === 'fr' ? 'Aspects planétaires' : 'Planetary aspects', 24, '#1f4fa3', '700', 'middle', 'hanging'),
  ];
  for (let k = 0; k < n + 2; k++) {
    const color = k === 0 || k === n + 1 || k === 1 ? '#808080' : '#d0d0d0';
    const w = k === 0 || k === n + 1 ? 2 : k === 1 ? 1.5 : 1;
    parts.push(line(x0, y0 + k * cell, xRight, y0 + k * cell, color, w));
    parts.push(line(x0 + k * cell, y0, x0 + k * cell, yBottom, color, w));
  }
  names.forEach((name, idx) => {
    const size = cell * 0.45 * (COEFF[name] ?? 1);
    const href = `${assetRoot}/Planetes/${encodeURIComponent(PLANET_FILES[name])}`;
    parts.push(image(href, x0 + (idx + 1) * cell + cell / 2, y0 + cell / 2, size));
    parts.push(image(href, x0 + cell / 2, y0 + (idx + 1) * cell + cell / 2, size));
  });
  parts.push(line(x0 + cell, y0 + cell, xRight, yBottom, '#c0c0c0'));
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      const a = map.get(pairKey(names[i], names[j]));
      if (!a) continue;
      const x1 = x0 + (j + 1) * cell, y1 = y0 + (i + 1) * cell;
      const x2 = x1 + cell, y2 = y1 + cell;
      parts.push(rect(x1 + 1, y1 + 1, x2 - x1 - 2, y2 - y1 - 2, COLORS[a.type], '#FFFFFF'));
      const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
      parts.push(image(`${assetRoot}/Aspects/${encodeURIComponent(ASPECT_FILES[a.type])}`, cx, cy - cell * 0.03, cell * 0.44));
      parts.push(text(cx, cy + cell * 0.33, orbLabel(a.orb), Math.max(8, Math.trunc(cell * 0.17))));
    }
  }
  parts.push(rect(x0, y0, (n + 1) * cell, (n + 1) * cell, 'none', '#808080', 2));
  parts.push(line(x0, y0 + cell, xRight, y0 + cell, '#808080', 1.5));
  parts.push(line(x0 + cell, y0, x0 + cell, yBottom, '#808080', 1.5));
  const legendY = yBottom + 12;
  if (legendY < height - 20) {
    parts.push(text(x0, legendY, language === 'fr' ? 'Légende des aspects' : 'Aspect legend', 12, '#333333', '700', 'start'));
    parts.push(text(x0, legendY + 16, language === 'fr' ? '☌ conjonction   ☍ opposition   □ carré   △ trigone   ✶ sextile' : '☌ conjunction   ☍ opposition   □ square   △ trine   ✶ sextile', 11, '#444444', 'normal', 'start'));
    parts.push(text(x0, legendY + 32, language === 'fr' ? 'Aspects calculés en sphère locale (déclinaison réelle)' : 'Aspects computed in local sphere (true declination)', 11, '#444444', 'normal', 'start'));
  }
  parts.push('</svg>');
  return parts.join('');
}

function getValidatedPlanets(data: Record<string, unknown>): Planet[] | null {
  if (!Array.isArray(data.planets) || data.planets.length !== 10) return null;
  const names = new Set<string>();
  const planets: Planet[] = [];
  for (const p of data.planets) {
    if (!p || typeof p.name !== 'string' || !Object.hasOwn(PLANET_FILES, p.name) || !finite(p.lon)) return null;
    if (p.ra != null && !finite(p.ra) || p.decl != null && !finite(p.decl)) return null;
    // Les alias FR/EN représentent les mêmes planètes : pas de doublons.
    const file = PLANET_FILES[p.name];
    if (names.has(file)) return null;
    names.add(file);
    planets.push({ name: p.name, lon: p.lon, ra: p.ra, decl: p.decl });
  }
  return planets;
}

/** Phase de comparaison en production : si la configuration serveur diffère,
 * ou si les données sont incomplètes, le code appelant utilise l'ancien SVG.
 */
export function tryLocalAspectsSvg(data: Record<string, unknown> | null, language: 'fr' | 'en', assetRoot?: string): string | null {
  try {
    if (!data || !Array.isArray(data.aspects)) return null;
    const planets = getValidatedPlanets(data);
    if (!planets) return null;
    const local = detectLocalAspects(planets);
    if (local.length !== data.aspects.length) return null;
    const reference = new Map<string, Record<string, unknown>>();
    for (const a of data.aspects) {
      if (!a || typeof a.p1 !== 'string' || typeof a.p2 !== 'string') return null;
      const key = pairKey(a.p1, a.p2);
      if (reference.has(key)) return null;
      reference.set(key, a);
    }
    for (const a of local) {
      const ref = reference.get(pairKey(a.p1, a.p2));
      if (!ref || ref.type !== a.type || ref.orb !== a.orb || ref.exact !== a.exact) return null;
    }
    const root = assetRoot ?? (typeof window !== 'undefined' ? `${window.location.origin}/glyphes-v1` : null);
    if (!root) return null;
    return renderLocalAspectsSvg(planets, local, language, root);
  } catch {
    // Jamais d'interruption de l'affichage à cause du moteur expérimental.
    return null;
  }
}
