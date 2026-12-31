import { DateTime } from "luxon";
import Tooltip from "../components/Tooltip";
import EclipticChart from "../components/EclipticChart";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  addSvgFooter,
  buildGraphicLivrableHtml,
  buildInterpretationLivrableHtml,
  cropSvgViewBox,
  downloadTextFile,
  htmlToPlainText,
  inlineSvgImages,
  openPrintDocument,
  stripSvgChartTitle,
} from "../lib/export";
import AstroSidebar, {
  type AstroSidebarForm,
  type CoordsDisplayMode,
  type IdentMode,
  type SidebarSuggestion,
} from "../components/AstroSidebar";
import { DetailsPanel } from "../components/DetailsPanel";
import {
  buildThemeRequestPayload,
  buildTransitsRequestPayload,
  createDefaultFormState,
} from "../lib/datetime";
import {
  getThemeJson,
  getThemeFull,
  getTransitsInteractive,
  getSvgForTab,
  getInterpretationHtml,
  getEclipticLayout,
  searchCities,
  type EclipticLayoutPayload,
} from "../lib/api";
import {
  buildDnSubLabel,
  loadDnDatabase,
  searchDnRecords,
  type DnRecord,
} from "../lib/dn";

import { buildPlanetDetails, getPlanetNames } from "../lib/details";
import { tryLocalAspectsSvg } from "../lib/localAspects";
import { tryLocalDomitudeSvg } from "../lib/localDomitude";
import { tryLocalRetSvg } from "../lib/localRet";
import { tryLocalEclipticLayout } from "../lib/localEcliptic";
import type {
  AstroFormState,
  ChartPayload,
  DetailOrigin,
  TabKey,
} from "../types/astromap";

const TABS: { key: TabKey; fr: string; en: string }[] = [
  { key: "ecliptic", fr: "Écliptique", en: "Ecliptic" },
  { key: "domitude", fr: "Domitude", en: "Domitude" },
  { key: "ret", fr: "RET / HP", en: "RET / HP" },
  { key: "transits", fr: "Transits", en: "Transits" },
  { key: "aspects", fr: "Aspects", en: "Aspects" },
  { key: "interpretation", fr: "Interprétation", en: "Interpretation" },
];

const TRIAL_PERSON = "einstein";

function isTrialMode() {
  if (typeof window === "undefined") return false;

  const params = new URLSearchParams(window.location.search);
  const access = params.get("access")?.toLowerCase();

  if (access === "full") {
    window.localStorage.setItem("geoastro_astromap_access", "full");
    return false;
  }

  if (window.localStorage.getItem("geoastro_astromap_access") === "full") {
    return false;
  }

  return params.get("trial")?.toLowerCase() === TRIAL_PERSON;
}

function hasFullAccessMode() {
  if (typeof window === "undefined") return false;

  const params = new URLSearchParams(window.location.search);
  const access = params.get("access")?.toLowerCase();

  if (access === "full") {
    window.localStorage.setItem("geoastro_astromap_access", "full");
    return true;
  }

  return window.localStorage.getItem("geoastro_astromap_access") === "full";
}

function getInitialLanguage(): "fr" | "en" {
  if (typeof window === "undefined") return "fr";

  const params = new URLSearchParams(window.location.search);
  return params.get("lang")?.toLowerCase() === "en" ? "en" : "fr";
}

type CacheState = Partial<Record<TabKey, string>>;

// Compare the actual natal API parameters, not the transit date or TN/TT.
function sameNatalInputs(previous: AstroFormState | null, next: AstroFormState): boolean {
  if (!previous) return false;
  try {
    return JSON.stringify(buildThemeRequestPayload(previous)) ===
      JSON.stringify(buildThemeRequestPayload(next));
  } catch {
    return false;
  }
}

function sameTransitInputs(previous: AstroFormState | null, next: AstroFormState): boolean {
  return !!previous &&
    previous.transitDay === next.transitDay &&
    previous.transitMonth === next.transitMonth &&
    previous.transitYear === next.transitYear &&
    previous.transitAspectMode === next.transitAspectMode;
}

function withoutTransits(previous: CacheState): CacheState {
  const natal = { ...previous };
  delete natal.transits;
  return natal;
}
type CitySuggestion = SidebarSuggestion & {
  name: string;
  lat: number;
  lon: number;
  tz: string;
  score?: number;
};

type PageFormState = AstroFormState & {
  transitPanelExpanded: boolean;
};

type DnSuggestionItem = SidebarSuggestion & {
  record: DnRecord;
};

type IdCacheState = Pick<PageFormState, "name" | "cityQuery" | "latitude" | "longitude" | "tz">;

type ExportKind = "svg" | "json" | "pdf" | "txt";

type SvgPlanetPosition = {
  x: number;
  y: number;
};

function pad2(value: number) {
  return String(value).padStart(2, "0");
}

function withUiDefaults(base: AstroFormState): PageFormState {
  return {
    ...base,
    timeRef: base.timeRef ?? "HO",
    transitAspectMode: base.transitAspectMode ?? "TN",
    transitDay: base.transitDay ?? base.day ?? "",
    transitMonth: base.transitMonth ?? base.month ?? "",
    transitYear: base.transitYear ?? base.year ?? "",
    transitPanelExpanded: true,
  };
}

function shiftDate(
  source: PageFormState,
  prefix: "" | "transit",
  stepDays: number
): PageFormState {
  const next = { ...source } as PageFormState & Record<string, string | boolean>;
  const dayKey = prefix ? `${prefix}Day` : "day";
  const monthKey = prefix ? `${prefix}Month` : "month";
  const yearKey = prefix ? `${prefix}Year` : "year";

  const day = Number(next[dayKey]);
  const month = Number(next[monthKey]);
  const year = Number(next[yearKey]);

  if (!Number.isFinite(day) || !Number.isFinite(month) || !Number.isFinite(year)) {
    return source;
  }

  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) {
    return source;
  }

  date.setDate(date.getDate() + stepDays);

  next[dayKey] = pad2(date.getDate());
  next[monthKey] = pad2(date.getMonth() + 1);
  next[yearKey] = String(date.getFullYear());

  return next as PageFormState;
}

function shiftTime(source: PageFormState, stepMinutes: number): PageFormState {
  const hour = Number(source.hour);
  const minute = Number(source.minute);

  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    return source;
  }

  const date = new Date(2000, 0, 1, hour, minute);
  if (Number.isNaN(date.getTime())) {
    return source;
  }

  date.setMinutes(date.getMinutes() + stepMinutes);

  return {
    ...source,
    hour: pad2(date.getHours()),
    minute: pad2(date.getMinutes()),
  };
}

function shiftDatePart(
  source: PageFormState,
  part: "day" | "month" | "year" | "transitDay" | "transitMonth" | "transitYear",
  step: number
): PageFormState {
  const next = { ...source } as PageFormState & Record<string, string | boolean>;

  const isTransit = part.startsWith("transit");
  const dayKey = (isTransit ? "transitDay" : "day") as keyof typeof next;
  const monthKey = (isTransit ? "transitMonth" : "month") as keyof typeof next;
  const yearKey = (isTransit ? "transitYear" : "year") as keyof typeof next;

  const day = Number(next[dayKey]);
  const month = Number(next[monthKey]);
  const year = Number(next[yearKey]);

  if (!Number.isFinite(day) || !Number.isFinite(month) || !Number.isFinite(year)) {
    return source;
  }

  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) {
    return source;
  }

  if (part === "day" || part === "transitDay") {
    date.setDate(date.getDate() + step);
  } else if (part === "month" || part === "transitMonth") {
    date.setMonth(date.getMonth() + step);
  } else {
    date.setFullYear(date.getFullYear() + step);
  }

  next[dayKey] = pad2(date.getDate());
  next[monthKey] = pad2(date.getMonth() + 1);
  next[yearKey] = String(date.getFullYear());

  return next as PageFormState;
}

function shiftTimePart(
  source: PageFormState,
  part: "hour" | "minute",
  step: number
): PageFormState {
  const hour = Number(source.hour);
  const minute = Number(source.minute);

  if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
    return source;
  }

  const date = new Date(2000, 0, 1, hour, minute);
  if (Number.isNaN(date.getTime())) {
    return source;
  }

  if (part === "hour") {
    date.setHours(date.getHours() + step);
  } else {
    date.setMinutes(date.getMinutes() + step);
  }

  return {
    ...source,
    hour: pad2(date.getHours()),
    minute: pad2(date.getMinutes()),
  };
}

function normalizeLuxonZoneUi(tz: string) {
  const trimmed = (tz || "").trim();
  if (!trimmed) return "Europe/Paris";
  if (/^[+-]\d{2}:\d{2}$/.test(trimmed)) {
    return `UTC${trimmed}`;
  }
  return trimmed;
}

function parseCoordText(raw: string): number | null {
  const source = (raw || "").trim();
  if (!source) return null;

  const decimal = Number(source.replace(",", "."));
  if (Number.isFinite(decimal)) return decimal;

  const signFromDir = /[SsWwOo]/.test(source) ? -1 : /[NnEe]/.test(source) ? 1 : 0;

  const cleaned = source
    .replace(/,/g, ".")
    .replace(/[NSEWnsewOo]/g, " ")
    .replace(/[°º]/g, " ")
    .replace(/[′']/g, " ")
    .replace(/[″"]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return null;

  const negative = signFromDir < 0 || cleaned.startsWith("-");
  const tokens = cleaned
    .replace(/^[+-]/, "")
    .split(" ")
    .filter(Boolean)
    .map(Number);

  if (!tokens.length || tokens.some((n) => !Number.isFinite(n))) {
    return null;
  }

  const [deg, min = 0, sec = 0] = tokens;
  const value = Math.abs(deg) + min / 60 + sec / 3600;

  return negative ? -value : value;
}

function formatCoordForMode(value: number, mode: CoordsDisplayMode) {
  return mode === "DMS" ? formatCoordDms(value) : formatCoordDecimal(value);
}

function formatCoordDecimal(value: number) {
  const rounded = Math.round(value * 10000) / 10000;
  return String(rounded);
}

function formatCoordDms(value: number) {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);

  let deg = Math.floor(abs);
  let minFloat = (abs - deg) * 60;
  let min = Math.floor(minFloat);
  let sec = Math.round((minFloat - min) * 60);

  if (sec === 60) {
    sec = 0;
    min += 1;
  }
  if (min === 60) {
    min = 0;
    deg += 1;
  }

  return `${sign}${deg}° ${pad2(min)}' ${pad2(sec)}"`;
}

function convertCoordsDisplay(
  source: PageFormState,
  targetMode: CoordsDisplayMode
): PageFormState {
  const lat = parseCoordText(source.latitude);
  const lon = parseCoordText(source.longitude);

  if (lat === null || lon === null) {
    return source;
  }

  return {
    ...source,
    latitude: targetMode === "DMS" ? formatCoordDms(lat) : formatCoordDecimal(lat),
    longitude: targetMode === "DMS" ? formatCoordDms(lon) : formatCoordDecimal(lon),
  };
}

function toggleDisplayedTimeRef(source: PageFormState): PageFormState {
  const zone = normalizeLuxonZoneUi(source.tz);

  const year = Number(source.year);
  const month = Number(source.month);
  const day = Number(source.day);
  const hour = Number(source.hour);
  const minute = Number(source.minute);

  if (![year, month, day, hour, minute].every(Number.isFinite)) {
    return source;
  }

  const base =
    source.timeRef === "HO"
      ? DateTime.fromObject({ year, month, day, hour, minute }, { zone })
      : DateTime.fromObject({ year, month, day, hour, minute }, { zone: "utc" });

  if (!base.isValid) {
    return source;
  }

  const next = source.timeRef === "HO" ? base.toUTC() : base.setZone(zone);

  if (!next.isValid) {
    return source;
  }

  return {
    ...source,
    day: pad2(next.day),
    month: pad2(next.month),
    year: String(next.year),
    hour: pad2(next.hour),
    minute: pad2(next.minute),
    timeRef: source.timeRef === "HO" ? "TU" : "HO",
  };
}

type PlanetMatcher = {
  actualName: string;
  aliases: string[];
};

const PLANET_ALIAS_GROUPS = [
  ["soleil", "sun"],
  ["lune", "moon"],
  ["mercure", "mercury"],
  ["vénus", "venus"],
  ["mars"],
  ["jupiter"],
  ["saturne", "saturn"],
  ["uranus"],
  ["neptune"],
  ["pluton", "pluto"],
];

function buildPlanetMatchers(names: string[]): PlanetMatcher[] {
  return names.map((name) => {
    const key = name.toLowerCase().trim();
    const aliasSet = new Set<string>([key]);

    for (const group of PLANET_ALIAS_GROUPS) {
      if (group.includes(key)) {
        group.forEach((item) => aliasSet.add(item));
      }
    }

    return {
      actualName: name,
      aliases: Array.from(aliasSet),
    };
  });
}

function getElementHints(el: Element) {
  const directTitleNode = Array.from(el.children).find(
    (child) => child.tagName.toLowerCase() === "title"
  );

  return [
    el.getAttribute("id") || "",
    el.getAttribute("class") || "",
    el.getAttribute("data-planet") || "",
    el.getAttribute("data-name") || "",
    el.getAttribute("aria-label") || "",
    el.getAttribute("href") || "",
    el.getAttribute("xlink:href") || "",
    directTitleNode?.textContent || "",
  ]
    .join(" ")
    .toLowerCase();
}

function findPlanetFromSvgTarget(
  start: Element | null,
  matchers: PlanetMatcher[],
  activeTab: TabKey
): { planet: string; origin: DetailOrigin } | null {
  let node: Element | null = start;

  while (node) {
    const hints = getElementHints(node);

    for (const matcher of matchers) {
      if (matcher.aliases.some((alias) => hints.includes(alias))) {
        const origin: DetailOrigin =
          hints.includes("transit_planet") ||
          hints.includes("transit") ||
          hints.includes("_transit")
            ? "transits"
            : "natal";

        return {
          planet: matcher.actualName,
          origin: activeTab === "transits" ? origin : "natal",
        };
      }
    }

    node = node.parentElement;
  }

  return null;
}

function circDistDeg(a: number, b: number) {
  const d = Math.abs(norm360(a - b));
  return d > 180 ? 360 - d : d;
}

function clickAngleDeg(clientX: number, clientY: number, cx: number, cy: number) {
  const dx = clientX - cx;
  const dy = clientY - cy;
  return norm360((Math.atan2(-dy, dx) * 180) / Math.PI);
}

function norm360(v: number) {
  return ((v % 360) + 360) % 360;
}

const TRANSIT_PERCEPTION_COEFFS: Record<string, number> = {
  Soleil: 1.0,
  Sun: 1.0,
  Lune: 1.0,
  Moon: 1.0,
  Mercure: 1.2,
  Mercury: 1.2,
  Vénus: 1.1,
  Venus: 1.1,
  Mars: 1.05,
  Jupiter: 1.05,
  Saturne: 1.15,
  Saturn: 1.15,
  Uranus: 1.15,
  Neptune: 1.05,
  Pluton: 1.1,
  Pluto: 1.1,
};

function polToXY(cx: number, cy: number, r: number, deg: number) {
  const th = (deg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(th),
    y: cy - r * Math.sin(th),
  };
}

function degFromPx(px: number, r: number) {
  return (px / Math.max(r, 1)) * (180 / Math.PI);
}

function circMean(degs: number[]) {
  const sx = degs.reduce((s, d) => s + Math.cos((d * Math.PI) / 180), 0);
  const sy = degs.reduce((s, d) => s + Math.sin((d * Math.PI) / 180), 0);
  if (sx === 0 && sy === 0) return norm360(degs[0] ?? 0);
  return norm360((Math.atan2(sy, sx) * 180) / Math.PI);
}

function unwrapAround(ref: number, degs: number[]) {
  return degs.map((d) => {
    let x = d;
    while (x - ref >= 180) x -= 360;
    while (x - ref < -180) x += 360;
    return x;
  });
}

function toScreenAngle(lonRaw: unknown, ascRaw: unknown) {
  const lon = Number(lonRaw);
  const asc = Number(ascRaw);
  if (!Number.isFinite(lon) || !Number.isFinite(asc)) return null;
  return norm360(lon - asc + 180);
}

function findTransitPlanetByPackedFallback(args: {
  host: HTMLDivElement;
  event: MouseEvent;
  themePayload: ChartPayload | null;
  transitsPayload: ChartPayload | null;
}) {
  const { host, event, themePayload, transitsPayload } = args;

  const svg = host.querySelector("svg");
  const rect = (svg || host).getBoundingClientRect();

  const w = rect.width;
  const h = rect.height;
  const cx = rect.left + w / 2;
  const cy = rect.top + h / 2;

  const margin = 30;
  const size0 = Math.min(w, h) - 2 * margin;
  const size = size0 * 0.8;

  const rOuter = size * 0.36;
  const pxPlanetBase = size * 0.05;
  const outerGapMin = size * 0.03;
  const outerGapFactor = 1.3;
  const outerGap = Math.max(outerGapMin, pxPlanetBase * outerGapFactor);
  const rPlanetTransit = rOuter + outerGap + size * 0.13;

  const asc = Number(themePayload?.axes?.AS);
  if (!Number.isFinite(asc)) return null;

  const planets = (transitsPayload?.planets || [])
    .map((p) => {
      const name = String(p?.name || "").trim();
      const ang = toScreenAngle(p?.lon, asc);
      if (!name || ang === null) return null;

      const coeff = TRANSIT_PERCEPTION_COEFFS[name] ?? 1.0;
      const px = pxPlanetBase * coeff * 0.9;

      return {
        name,
        real: ang,
        adj: ang,
        px,
      };
    })
    .filter(Boolean) as { name: string; real: number; adj: number; px: number }[];

  if (!planets.length) return null;

  const anglesReal = planets.map((d) => d.real);
  const ref = circMean(anglesReal);
  const lin = unwrapAround(ref, anglesReal);

  const order = [...planets.keys()].sort((a, b) => lin[a] - lin[b]);
  const maxPx = Math.max(...planets.map((d) => d.px));
  const minGap = degFromPx(0.85 * (2 * maxPx), rPlanetTransit);

  const adjLin = [...lin];

  for (let iter = 0; iter < 2; iter += 1) {
    for (let k = 1; k < order.length; k += 1) {
      const iPrev = order[k - 1];
      const iCur = order[k];
      const gap = adjLin[iCur] - adjLin[iPrev];
      if (gap < minGap) {
        const shift = minGap - gap;
        adjLin[iPrev] -= 0.5 * shift;
        adjLin[iCur] += 0.5 * shift;
      }
    }

    for (let k = order.length - 2; k >= 0; k -= 1) {
      const iCur = order[k];
      const iNext = order[k + 1];
      const gap = adjLin[iNext] - adjLin[iCur];
      if (gap < minGap) {
        const shift = minGap - gap;
        adjLin[iCur] -= 0.5 * shift;
        adjLin[iNext] += 0.5 * shift;
      }
    }
  }

  const mean0 = lin.reduce((a, b) => a + b, 0) / lin.length;
  const mean1 = adjLin.reduce((a, b) => a + b, 0) / adjLin.length;
  const drift = mean1 - mean0;

  for (let i = 0; i < planets.length; i += 1) {
    planets[i].adj = norm360(adjLin[i] - drift);
  }

  const clickX = event.clientX;
  const clickY = event.clientY;

  let best: { name: string; dist: number; hitR: number } | null = null;

  for (const p of planets) {
    const pos = polToXY(cx, cy, rPlanetTransit, p.adj);
    const dx = clickX - pos.x;
    const dy = clickY - pos.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    const hitR = Math.max(16, p.px * 0.85);

    if (!best || dist < best.dist) {
      best = { name: p.name, dist, hitR };
    }
  }

  if (best && best.dist <= best.hitR) {
    return best.name;
  }

  return null;
}

function keepOnlyActiveTabCache(
  prev: CacheState,
  _activeTab: TabKey
): CacheState {
  return prev;
}

// À l'écran uniquement : remplacer les images bitmap des 12 maisons
// par du texte SVG natif, sans toucher au SVG conservé pour les exports.
function renderDomitudeHouseLabels(svg: string): string {
  const romans = [
    "I", "II", "III", "IV", "V", "VI",
    "VII", "VIII", "IX", "X", "XI", "XII",
  ];

  return svg.replace(/<image\b[^>]*\/>/gi, (tag) => {
    const href = tag.match(/\s(?:xlink:)?href\s*=\s*(["'])([^"']+)\1/i)?.[2];
    if (!href) return tag;

    // Accepter uniquement les chemins des maisons générés par AstroMap.
    let path: string;
    try {
      path = decodeURIComponent(new URL(href, "https://astromap-web.vercel.app").pathname);
    } catch {
      return tag;
    }
    const house = path.match(/^\/(?:glyphes-v1|glyphes)\/Maisons\/Maison (1[0-2]|[1-9])\.svg$/);
    if (!house || /\stransform\s*=/i.test(tag)) return tag;

    const numericAttr = (name: string) => {
      const match = tag.match(
        new RegExp(`\\s${name}\\s*=\\s*(["'])([^"']+)\\1`, "i")
      );
      return match ? Number(match[2]) : NaN;
    };
    const x = numericAttr("x");
    const y = numericAttr("y");
    const width = numericAttr("width");
    const height = numericAttr("height");
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
      return tag;
    }

    const fontSize = Math.min(width, height) * 0.53;
    return (
      `<text x="${(x + width / 2).toFixed(2)}" y="${(y + height / 2).toFixed(2)}" ` +
      `font-family="Segoe UI, Arial, sans-serif" font-size="${fontSize.toFixed(2)}" ` +
      `font-weight="400" fill="#4A4A4A" text-anchor="middle" dominant-baseline="central">` +
      `${romans[Number(house[1]) - 1]}</text>`
    );
  });
}


// Les tracés sont issus des dix glyphes vectoriels noirs de GéoAstro.
// Ils sont intégrés dans le code afin de ne pas charger d'images bitmap
// supplémentaires pour les planètes de transit et les cases noires du RET.
const SCREEN_PLANET_VECTORS: Record<string, { viewBox: string; paths: string[] }> = {
  "Jupiter": {
    "viewBox": "0 0 2049 3024",
    "paths": [
      "m 1448,2712.9525 v -310.8481 l -419.25,-0.6524 c -230.58752,-0.3588 -556.38752,-0.9455 -724.00002,-1.3037 L -2.5e-5,2399.4971 v -31.1495 -31.1495 l 15.73733,-14.4488 C 158.56146,2191.6194 231.28661,2122.3073 349.84844,2004.3186 413.56345,1940.9116 476.08018,1877.1718 518.56593,1832.3005 871.35,1459.7077 1041.6201,1191.3102 1097.4573,919.79113 c 7.3581,-35.7803 9.681,-55.3902 11.548,-97.4906 2.2928,-51.6986 0.358,-113.1087 -4.6156,-146.5 -2.0661,-13.8712 -8.4659,-42.455 -13.4694,-60.1594 -23.9602,-84.78 -62.0021,-150.761 -122.92032,-213.1964 -55.38274,-56.7621 -113.16583,-93.5734 -183.34824,-116.8038 -68.16809,-22.5636 -145.81401,-27.6498 -225.65176,-14.7811 -73.51867,11.8501 -145.56946,40.2999 -204.5,80.7484 -74.58288,51.1919 -134.73101,119.1848 -177.86711,201.0653 -14.96565,28.4076 -22.77,45.8173 -38.13933,85.0801 -8.37126,21.3854 -9.42024,23.5172 -11.89825,24.1799 -1.49468,0.3997 -14.2005,0.8708 -28.235156,1.0469 l -25.517552,0.3201 -2.041331,-2.5 c -1.810084,-2.2167 -1.981308,-3.4629 -1.511475,-11 0.578229,-9.276 7.372486,-47.4535 13.792251,-77.5 C 122.72294,386.76933 202.82281,241.93243 319.50846,144.79353 415.18338,65.145728 535.80456,15.902328 665.99998,3.3390283 c 107.55718,-10.3787 231.38524,5.3431 328.5,41.7079997 66.15522,24.772 131.36422,62.327002 178.50002,102.801202 42.5039,36.4969 92.8809,88.8951 119.7888,124.5947 30.8134,40.8811 67.5358,111.2225 84.2383,161.3576 21.0709,63.2476 26.9692,103.6153 26.9579,184.5 -0.011,81.5498 -4.8096,123.2943 -21.9148,190.6625 -43.4244,171.0242 -156.1084,372.93747 -329.3102,590.07547 -57.2559,71.78 -105.2351,126.6367 -219.72864,251.2252 -164.4178,178.9147 -309.46525,332.2189 -418.78138,442.6203 -24.3375,24.5792 -44.25,44.9655 -44.25,45.3029 0,0.3375 242.55,0.6136 539,0.6136 H 1448 v -349.3114 -349.3113 l 112.1261,-117.9387 c 61.6694,-64.8662 125.6819,-132.2129 142.25,-149.6592 l 30.1239,-31.7205 0.6052,126.2205 c 0.3329,69.4213 0.6704,209.7334 0.75,311.8045 0.08,102.0711 0.4444,274.0836 0.8106,382.25 l 0.6658,196.6661 H 1892.1658 2049 v 121 121 h -157 -157 v 312 312 H 1591.5 1448 Z"
    ]
  },
  "Lune": {
    "viewBox": "0 0 2631 3024",
    "paths": [
      "m 1070.6618,3022.9088 c -84.0078,-2.7007 -170.09347,-12.7379 -252.03234,-29.3858 -26.20743,-5.3246 -36.37715,-7.5905 -38.06955,-8.4822 -0.81262,-0.4281 2.94887,-4.1228 10.5,-10.3136 44.68321,-36.6335 107.03057,-96.9035 150.82139,-145.7962 163.7182,-182.7921 276.4472,-403.5442 327.3421,-641.0188 15.0868,-70.3948 23.9472,-136.1197 29.3134,-217.4408 1.6966,-25.7102 1.6923,-132.7716 -0.01,-157.5 -3.5562,-51.7706 -6.902,-84.5281 -12.7674,-125 C 1247.9523,1427.0735 1136.4104,1181.7519 963.8549,979.97775 918.90132,927.41215 863.29137,871.69395 810.59752,826.42195 606.05411,650.68805 354.70306,537.68665 87.586684,501.37365 c -17.38474,-2.3634 -20.59193,-2.5628 -22.73831,-1.4141 -2.10851,1.1284 -5.03891,1.0652 -18.76052,-0.4044 -8.94394,-0.9579 -22.71846,-2.2687 -30.61007,-2.9127 -7.8915997,-0.6441 -14.3391997,-1.5413 -14.3280097,-1.9938 0.0372,-1.5041 33.6668297,-36.8756 55.3248697,-58.1904 C 134.36672,359.80045 216.93211,293.93905 306.82615,236.75595 642.33586,23.332849 1047.5143,-49.382551 1436.2541,34.063049 c 110.9365,23.8132 216.2944,59.3061 324.1806,109.209501 15.2601,7.0587 62.477,30.9771 80.6958,40.8777 215.7481,117.243 402.0533,288.1811 537.6701,493.3212 142.6946,215.8461 227.5931,463.72405 246.9435,720.99995 5.4648,72.6585 5.4753,155.1262 0.029,226.5 -19.6082,256.9612 -102.9748,501.9922 -243.944,717 -127.2341,194.0588 -300.3212,358.2374 -501.5028,475.6912 -60.533,35.3403 -132.2,70.3852 -198.2141,96.9258 -193.9701,77.9847 -403.0319,115.0206 -611.4503,108.3204 z M 936.66611,2910.4217 c 136.94169,-15.0758 267.20589,-50.2054 393.16009,-106.0274 26.6155,-11.7958 80.0692,-38.4992 105.5043,-52.7059 239.0492,-133.5203 429.3081,-335.6989 547.4729,-581.7722 66.4594,-138.399 108.5099,-288.413 123.4612,-440.4448 4.8778,-49.6 5.5066,-64.2559 5.5347,-129 0.027,-63.2783 -0.4356,-75.633 -4.5347,-121 -21.3454,-236.2403 -107.2585,-464.5072 -247.0877,-656.49995 -191.1514,-262.4608 -472.0288,-445.1352 -789.3507,-513.3706 -173.81108,-37.3756 -354.44815,-39.079 -529.00004,-4.9887 -97.29345,19.0017 -188.87833,47.7877 -282.50001,88.7926 -18.12192,7.9372 -92.40434,44.4956 -91.74646,45.1535 0.20497,0.205 5.96928,-0.7211 12.80957,-2.058 79.1831,-15.4758 158.30072,-22.8675 244.9369,-22.8837 47.36965,-0.01 70.18603,0.891 112,4.4168 289.00326,24.3695 562.29544,146.2111 774.00004,345.0719 17.3187,16.268 55.4277,54.7498 70.1795,70.8662 154.8255,169.14615 261.7818,375.42795 310.3105,598.48205 49.1114,225.7321 36.8373,463.7198 -35.1748,682.0179 -53.1754,161.1969 -137.1447,309.7846 -247.7897,438.4763 -52.6773,61.2691 -116.3591,122.5068 -179.0255,172.1541 -90.6861,71.846 -195.9678,134.2356 -300.00005,177.7791 -9.35,3.9135 -18.35,7.756 -20,8.539 l -3,1.4236 3.33996,0.064 c 1.83698,0.035 13.76198,-1.0834 26.5,-2.4857 z"
    ]
  },
  "Mars": {
    "viewBox": "24.8559 25.2011 750.288 720.598",
    "paths": [
      "m 292.27955,745.05469 c -56.36543,-5.7778 -108.95887,-26.8614 -154.5,-61.9358 -12.52006,-9.6426 -41.583463,-38.915 -51.136613,-51.5044 -25.650297,-33.8026 -43.313361,-70.1112 -53.268669,-109.5 -10.70489,-42.3547 -11.353864,-92.79212 -1.75691,-136.54487 19.093889,-87.0495 78.639122,-162.64405 158.662192,-201.42666 32.61711,-15.80765 62.50631,-24.4838 98.5,-28.59231 19.82256,-2.26265 56.62633,-1.54573 76.23659,1.48506 54.63335,8.44366 103.4548,30.58687 146.58553,66.48459 l 8.82319,7.34354 75.42734,-66.5253 c 41.48504,-36.58892 75.57735,-66.907534 75.76068,-67.374694 0.18334,-0.46716 -0.94166,-0.85029 -2.5,-0.8514 -5.91757,-0.004 -160.59943,-9.93076 -161.00074,-10.33207 -0.36923,-0.36923 63.49612,-57.32907 67.62661,-60.31441 1.21308,-0.87676 24.94682,0.32544 100.31279,5.0812 54.29806,3.42633 98.88504,6.41816 99.08217,6.64849 0.19714,0.23034 -2.43341,44.89008 -5.84566,99.243864 l -6.20408,98.82507 -2.40221,2.33236 c -4.22826,4.10533 -67.27382,59.4815 -67.45025,59.24504 -0.0934,-0.12514 2.17916,-37.12753 5.05006,-82.22753 2.8709,-45.1 5.09053,-82.15438 4.93251,-82.34306 -0.26271,-0.31368 -141.08552,123.43392 -147.88511,129.95357 l -2.95058,2.82911 3.22365,4.28019 c 31.01453,41.17946 50.45349,87.41897 58.3428,138.78019 1.89751,12.35322 2.22727,18.57147 2.22727,42 0,23.55194 -0.32293,29.58173 -2.24935,42.00003 -10.47403,67.5189 -39.4557,124.1447 -87.26494,170.5025 -15.21972,14.7576 -25.51616,23.1003 -42.38683,34.3439 -35.36616,23.5699 -77.19872,39.6247 -120.48754,46.2416 -15.49259,2.368 -56.18785,3.4222 -71.5039,1.8522 z m 110.19431,-39.8438 c 29.34894,-6.4147 52.37352,-18.9843 73.3215,-40.028 14.23445,-14.2995 22.91735,-26.4293 31.90343,-44.5684 16.15438,-32.6089 23.37373,-65.7799 23.39636,-107.5 0.0159,-29.2719 -2.80698,-52.34389 -9.77967,-79.9319 -12.94551,-51.21992 -38.14995,-101.70977 -70.92016,-142.06813 -14.41547,-17.75347 -40.10774,-42.14476 -58.74052,-55.7661 -26.25871,-19.19622 -60.00696,-34.3631 -89.91953,-40.41095 -15.29029,-3.09145 -47.58287,-3.36194 -60.95572,-0.51058 -28.71654,6.12296 -52.49984,18.57321 -72.80587,38.11293 -16.26538,15.65155 -25.6602,28.88519 -36.25893,51.0747 -9.55078,19.99554 -15.72465,41.43689 -19.58005,68 -2.37172,16.34072 -2.36703,54.76948 0.009,72.88148 8.88794,67.75415 36.04546,131.25075 78.9615,184.61855 9.30137,11.5666 39.02811,40.6785 50.17446,49.1366 13.06113,9.9111 27.68901,19.426 39.5,25.6931 20.18326,10.7098 46.31268,19.5376 65.5,22.1293 4.95,0.6686 9.675,1.3803 10.5,1.5816 0.825,0.2012 9.375,0.1858 19,-0.034 12.54945,-0.2871 20.10096,-0.9688 26.69431,-2.4099 z"
    ]
  },
  "Mercure": {
    "viewBox": "0 0 444 800",
    "paths": [
      "m 202.5165,745.24998 v -53 h -47 -47 v -12.5 -12.5 h 47 47 v -53.49996 -53.5 l 3.25,-0.10285 c 1.7875,-0.0566 -1.45167,-0.74088 -7.19815,-1.52067 C 116.17253,547.44537 50.853574,484.60644 36.020234,402.25002 33.770254,389.75787 32.939003,362.26858 34.42867,349.61733 37.969497,319.54624 48.224182,290.84651 64.167608,266.38713 84.125385,235.7692 114.1889,210.12669 146.61183,196.0668 l 9.59533,-4.16093 -9.59533,-3.23844 C 121.35323,180.14258 97.726143,167.29774 78.300436,151.53001 66.808007,142.20168 49.182785,123.07607 41.524747,111.62371 22.840556,83.68208 12.470682,52.11467 12.543525,23.40065 l 0.02702,-10.65063 3.807767,9.60147 c 16.104144,40.60735 46.241205,76.95171 84.136568,101.4661 21.33466,13.80132 46.22878,23.75085 77.00162,30.77552 31.36869,7.16069 47.77025,7.30894 80.13389,0.72428 39.88124,-8.11418 64.27045,-18.59264 93.36611,-40.11338 35.66422,-26.37919 61.81181,-62.10631 76.03085,-103.88577 l 3.25641,-9.56822 0.75085,4.9563 c 1.13215,7.47322 -0.26493,31.78808 -2.45315,42.69495 -8.47005,42.21758 -33.17833,79.89155 -70.63718,107.7041 -17.84631,13.25058 -40.88157,25.25439 -60.16732,31.35354 -3.98451,1.26011 -7.25265,2.52104 -7.26252,2.80207 -0.01,0.28102 4.36956,2.41351 9.73206,4.73885 47.60484,20.64288 86.65887,63.38568 103.24681,112.99877 7.79268,23.30723 10.54377,42.32191 9.72082,67.18719 -1.3007,39.30023 -12.41573,72.0897 -35.69972,105.31465 -8.36273,11.93315 -30.75126,34.33942 -42.73364,42.76749 -26.42472,18.58643 -55.56402,30.18279 -86.33612,34.35857 -6.35872,0.86288 -8.78469,1.45807 -6.19815,1.52067 l 4.25,0.10285 v 53.5 53.49996 h 46 46 v 12.5 12.5 h -46 -46 v 53 53 h -22 -22 z m 80.13857,-212.3555 c 17.38934,-5.17564 29.16097,-12.10529 41.46513,-24.40945 27.24608,-27.24608 39.68759,-71.95101 33.88092,-121.74114 -10.18373,-87.32174 -73.22645,-165.77941 -145.48462,-181.05792 -12.44431,-2.63127 -32.74193,-2.4572 -44.27432,0.37968 -44.4335,10.93031 -73.527147,49.06205 -79.650977,104.39496 -5.688514,51.39948 12.545127,112.10705 47.137247,156.94003 23.39661,30.32308 53.69391,53.01507 84.01072,62.92215 14.85124,4.85315 22.45788,5.9201 39.27733,5.50923 12.49294,-0.30517 16.44383,-0.79615 23.63857,-2.93754 z",
      null
    ]
  },
  "Neptune": {
    "viewBox": "0 0 708 800",
    "paths": [
      "m 321.11384,706.0956 v -93 h -68.5 -68.5 v -17.5 -17.5 h 68.5 68.5 v -80.00003 c 0,-44 -0.20953,-80 -0.46562,-80 -0.25609,0 -5.54359,-0.70303 -11.75,-1.56229 C 234.47618,406.22973 164.47789,368.44101 116.36822,312.59557 70.993273,259.92457 46.423359,198.46248 43.305774,129.8285 l -0.69193,-15.23293 -20.78181,-0.5 -20.7818005,-0.5 L 34.332037,56.911375 C 52.637031,25.735075 67.959418,0.56565549 68.381786,0.97932549 68.804155,1.3929955 83.555301,27.125875 101.16211,58.163505 l 32.01238,56.432065 -20.03033,0.27071 -20.030316,0.2707 v 10.01871 c 0,33.02589 9.320286,69.8577 26.175466,103.43988 36.30174,72.3274 108.68221,124.65379 190.82453,137.95378 5.225,0.846 9.83922,1.53999 10.25383,1.5422 0.41461,0.002 0.63961,-57.03348 0.5,-126.74598 l -0.25383,-126.75 -16.11583,-0.5 -16.11584,-0.5 32.8965,-55.980675 C 339.37175,26.825525 354.50245,1.3069555 354.90245,0.90694549 355.521,0.28840549 420.11384,112.8012 420.11384,114.49718 c 0,0.32911 -7.425,0.59839 -16.5,0.59839 h -16.5 v 126.51182 126.51182 l 4.25,-0.60812 c 46.05677,-6.59009 90.46208,-25.47403 127.25,-54.11475 57.50327,-44.76835 94.30684,-116.25907 95.73677,-185.96809 l 0.26323,-12.83268 -19.76539,-0.5 -19.76539,-0.5 33.26539,-56.687905 c 24.80008,-42.26208 33.54554,-56.38560951 34.36626,-55.4999995 0.96214,1.0382 63.363,110.6724045 64.23246,112.8522145 0.18334,0.45963 -9.37916,0.83569 -21.25,0.83569 h -21.58333 v 11.75613 c 0,38.27299 -11.67913,84.70115 -31.00466,123.25316 -15.52192,30.9643 -34.012,56.07382 -59.66106,81.01973 -15.91681,15.48046 -25.76846,23.44012 -44.33914,35.82388 -31.154,20.77488 -70.02036,37.3533 -105.94187,45.18945 -7.89208,1.72163 -32.76229,5.91117 -35.30327,5.94706 -0.4125,0.006 -0.75,36.01059 -0.75,80.01059 v 80.00003 h 68 68 v 17.5 17.5 h -68 -68 v 93 93 h -33 -33 z"
    ]
  },
  "Pluton": {
    "viewBox": "0 0 2024 3024",
    "paths": [
      "m 898.00862,2763.1582 v -260.5 h -227.00003 -227 v -57 -57 h 227 227.00003 v -266 c 0,-166.6379 -0.3536,-266 -0.9465,-266 -2.7894,0 -48.00072,-6.5146 -63.02059,-9.0807 -30.3331,-5.1825 -66.2972,-13.6584 -101.53294,-23.9289 C 514.2386,1760.027 327.04298,1631.9737 193.82819,1455.1582 138.28286,1381.4331 92.32445,1299.0914 56.58723,1209.2695 43.31009,1175.8987 34.74513,1148.8267 20.16864,1094.1582 9.1023402,1052.6545 -1.3193298,1004.6528 0.36944025,1002.964 c 0.65789995,-0.6579 5.11875995,8.2386 16.91236975,33.729 45.07238,97.4184 92.11658,172.1047 153.41909,243.5646 35.98368,41.9459 80.73758,86.718 122.30769,122.3574 88.23312,75.6452 187.01725,135.8612 294.77617,179.6872 115.48211,46.967 240.08994,74.2705 371.72386,81.4502 27.494,1.4996 101.13208,0.6276 128.49998,-1.5216 158.5742,-12.4529 284.9571,-46.2594 420.5,-112.4808 127.2143,-62.1524 239.9639,-149.7316 339.992,-264.0918 64.0822,-73.264 112.1622,-148.7653 156.9736,-246.5 13.7043,-29.8893 17.8218,-38.5459 18.1691,-38.1987 2.0899,2.0899 -15.7831,80.6807 -28.0773,123.4615 -61.1007,212.6145 -191.969,401.4261 -370.5837,534.6635 -102.0837,76.1491 -216.6138,132.3572 -339.0637,166.4026 -47.5977,13.2338 -96.1818,22.9038 -157.0335,31.2553 l -8.6235,1.1835 -0.6275,134.1161 c -0.3451,73.7639 -0.9089,193.1787 -1.2528,265.3662 l -0.6255,131.25 h 225.1264 225.1264 v 57 57 h -225 -225 v 260.5 260.5 h -110 -109.99998 z m 86.5,-1177.1743 c -52.1878,-3.2751 -97.55199,-9.1691 -137.88547,-17.9149 -259.40975,-56.25 -473.23769,-237.5481 -570.16436,-483.4247 -36.90148,-93.6091 -55.45428,-191.3284 -55.43588,-291.9861 0.008,-41.6851 2.15929,-71.9812 8.04843,-113.3239 C 256.34679,487.8561 355.38194,310.0318 504.06738,185.5605 622.94601,86.0418 773.39209,21.7967 927.50862,4.7382 c 31.2576,-3.4598 49.0465,-4.3964 83.49998,-4.3964 35.6422,0 52.1098,0.9158 87.8421,4.8847 116.7166,12.9642 228.6443,50.7453 326.6579,110.2631 126.8429,77.0242 229.4958,189.1476 297.2455,324.6686 31.1837,62.3774 56.4419,137.8348 71.1311,212.5 6.2018,31.5238 7.1151,45.6811 7.8145,121.1282 0.8276,89.2914 -1.0126,125.4493 -8.213,161.3718 -45.4234,226.6161 -172.063,412.7474 -361.1541,530.8142 -96.534,60.275 -205.2578,98.7903 -319.324,113.1202 -46.6945,5.8661 -99.6135,8.7041 -128.49998,6.8913 z M 1161.5086,1483.638 c 64.7899,-2.9485 96.9303,-9.3748 141,-28.1923 48.5514,-20.731 90.5525,-48.867 126.5533,-84.7763 36.5869,-36.4938 63.1571,-74.0169 87.4588,-123.5112 28.5175,-58.0805 46.9073,-121.0431 55.9326,-191.5 4.1955,-32.7526 4.9946,-47.7906 5.022,-94.5 0.027,-46.7669 -0.4957,-57.6055 -4.5366,-94 -16.1738,-145.6705 -70.8818,-294.6008 -155.3929,-423.0226 -29.7726,-45.2419 -54.7207,-76.5441 -95.8995,-120.324 -67.5399,-71.8063 -136.4617,-125.4843 -208.1377,-162.1031 -52.2911,-26.7152 -113.2019,-47.1642 -162.49378,-54.5526 -55.9348,-8.384 -108.9822,-8.3458 -150.74973,0.1086 -95.93644,19.4191 -178.32409,70.4137 -238.57068,147.6657 -94.17369,120.7555 -131.98115,297.1556 -105.06956,490.228 11.51617,82.6208 36.70175,167.0743 77.06048,258.4029 25.98736,58.8073 51.54345,104.6669 86.15212,154.5971 116.93995,168.7102 275.90837,283.8102 439.67115,318.3408 23.4897,4.953 31.4002,6.1382 47.4088,7.1032 18.8146,1.1341 30.2917,1.1416 54.5912,0.036 z"
    ]
  },
  "Saturne": {
    "viewBox": "0 0 1559 3024",
    "paths": [
      "m 384.18719,2997.2336 v -26.7664 l 44.18789,-40.9836 C 596.55754,2773.497 747.15579,2624.3973 861.74872,2500.4225 1036.4493,2311.4188 1144.6831,2165.2121 1218.136,2019 c 55.2707,-110.0193 83.8835,-203.9287 93.2336,-306 1.6694,-18.2244 1.6554,-77.8546 -0.022,-94.5 -8.9569,-88.8688 -35.081,-160.7367 -80.8034,-222.2916 C 1137.7691,1271.3079 998.43673,1216.0415 845.68719,1243.5544 717.81863,1266.5858 614.26072,1339.22 544.21926,1455 c -12.27373,20.2887 -29.21887,55.238 -41.53564,85.6671 l -10.99643,27.1671 -8.5,0.8329 c -9.95063,0.975 -152.48423,0.8318 -190.75,-0.1917 l -26.25,-0.7021 V 1145.3866 723 h -133 H 0.18719193 V 622 521 H 133.18719 h 133 V 260.5 0 h 116.87868 116.87869 l 0.6182,49.75 c 0.34002,27.3625 0.90112,143.9484 1.2469,259.0796 0.46147,153.652 0.92776,209.4167 1.75311,209.657 0.61843,0.18 57.37442,0.8388 126.12442,1.464 183.45482,1.6683 253.50526,3.2661 260.75393,5.9477 l 2.24607,0.8309 -0.28653,92.8854 c -0.15759,51.087 -0.54091,95.1997 -0.85183,98.0282 l -0.56529,5.1428 -21.14818,0.6023 c -11.63149,0.3312 -98.99817,0.942 -194.14817,1.3572 l -173,0.7549 -0.87284,223.5 c -0.83157,212.9311 -0.0477,378.9219 1.79808,380.7523 1.30875,1.2978 5.0925,-4.5068 14.10267,-21.6346 15.82209,-30.0768 23.51649,-43.4002 35.00738,-60.6177 19.40367,-29.0737 35.96862,-49.2671 61.78905,-75.3235 65.47634,-66.0746 146.70421,-112.9415 238.67566,-137.7112 41.40337,-11.1508 65.8408,-14.0834 126,-15.1209 63.99591,-1.1036 116.77851,2.592 153.99991,10.7824 45.4357,9.9979 88.4273,24.7588 127.5,43.7762 25.1432,12.2377 37.2358,19.1641 60.5,34.6534 65.8731,43.8582 127.8019,107.6843 167.622,172.7576 61.218,100.0411 82.2066,214.2121 63.2733,344.186 -25.5164,175.1661 -140.425,386.5999 -335.8663,618 -42.1272,49.8781 -102.6744,116.4648 -245.51017,270 -131.50083,141.351 -162.8762,174.1538 -207.01874,216.4366 -70.49177,67.5221 -102.07176,96.7974 -238.79114,221.3645 L 445.1049,3024 h -30.45885 -30.45886 z"
    ]
  },
  "Soleil": {
    "viewBox": "0 0 3024 3023",
    "paths": [
      "m 1481.9503,3022.1193 c -54.3216,-0.6774 -111.7288,-3.6227 -143.5,-7.3624 -220.9801,-26.0111 -430.02748,-98.4492 -618.5,-214.3197 -52.56496,-32.3163 -111.70905,-73.8085 -157,-110.1424 C 497.52892,2637.8115 384.27597,2524.5384 332.49848,2459.802 169.05422,2255.4508 62.965787,2019.2827 20.074887,1764.302 5.0127574,1674.7596 0.72961737,1618.7441 0.72961737,1511.302 c 0,-90.4567 2.70382003,-137.1923 11.77321963,-203.5 34.13757,-249.585 126.222953,-479.71677 273.296903,-682.99997 50.92443,-70.3869 80.40429,-104.3457 157.60374,-181.5491 71.68805,-71.6916 103.33563,-99.6424 162.82252,-143.8029 124.53936,-92.4527 256.24412,-163.0141 399.7243,-214.154005 126.8599,-45.216 277.0643,-75.9707998 402.9894,-82.5132998 61.1097,-3.17499995 169.1278,-3.15209995 218.5106,0.046 32.0882,2.0783 75.2419,6.9839 114.5,13.0161998 249.7029,38.3681 483.95,138.026905 687.7498,292.598205 53.0861,40.2629 82.9436,66.9503 150.8175,134.8044 71.5933,71.5723 98.6613,102.219 143.757,162.763 154.9415,208.0197 251.269,442.70497 286.6165,698.29107 8.2047,59.3257 10.5145,90.6184 12.0036,162.623 0.9434,45.6151 0.04,116.4058 -1.9262,150.877 -4.0195,70.4839 -15.3271,148.204 -33.1619,227.9301 -49.1436,219.6855 -145.46,421.1797 -289.2297,605.0699 -52.7436,67.4623 -168.0586,183.6829 -237.6266,239.4928 -17.0945,13.7138 -58.9204,44.9807 -78.5,58.6825 -195.5107,136.8191 -413.7031,224.1848 -647.5,259.2633 -34.8211,5.2244 -75.2008,9.7609 -102.7244,11.5406 -19.349,1.2511 -95.5766,3.0611 -116.7756,2.7728 -8.25,-0.1122 -23.325,-0.3078 -33.5,-0.4347 z m 318,-194.3336 c 68.7196,-2.1385 104.6311,-5.9105 144,-15.1253 110.6324,-25.8951 216.1282,-77.207 305,-148.3484 56.359,-45.115 105.8922,-98.8731 150.6597,-163.51 101.3562,-146.3417 167.5032,-337.6196 183.2825,-530 5.9639,-72.7116 5.7254,-205.4489 -0.5184,-288.5 -4.5136,-60.0378 -15.8261,-131.682 -33.0798,-209.5 -66.4514,-299.7114 -211.1151,-587.25457 -410.7816,-816.49727 -33.4609,-38.4173 -87.7894,-94.5241 -121.8538,-125.8421 -179.9227,-165.4172 -376.5167,-273.4833 -578.7086,-318.1116 -41.3431,-9.1254 -68.524,-12.8135 -123.5,-16.7576 -24.3853,-1.7495 -121.7634,-1.7549 -141.5,-0.01 -25.148,2.226 -49.2804,5.8027 -75.5,11.1902 -133.00365,27.3286 -250.17365,86.0948 -350.5,175.792 -18.5563,16.5903 -53.99767,52.6543 -69.67572,70.8998 -88.56365,103.0667 -153.49759,227.6549 -194.83824,373.8346 -18.47597,65.3307 -31.71992,133.4026 -39.88441,204.99997 -4.94792,43.3901 -6.58317,80.9218 -6.57906,151 0.005,89.3727 2.86628,145.5294 10.51665,206.4218 43.10802,343.1143 194.26569,686.6812 419.98162,954.5782 56.54524,67.1122 120.44513,131.8285 184.76276,187.1231 183.517,157.772 392.1227,259.418 596.7164,290.7581 37.1084,5.6844 88.4981,7.5785 152,5.6025 z M 1490.0574,1700.6589 c -34.0584,-3.5601 -69.7504,-18.4743 -97.1071,-40.5771 -9.8947,-7.9943 -26.2523,-24.9141 -33.1409,-34.2798 -18.1981,-24.7419 -29.8908,-52.8784 -35.5313,-85.5 -2.5962,-15.0145 -2.359,-47.1302 0.4616,-62.5 5.0928,-27.7523 14.155,-50.1378 29.9568,-74 9.6021,-14.5001 32.055,-37.3883 45.7538,-46.6409 24.8404,-16.778 48.4413,-26.6576 77.8297,-32.5804 9.5945,-1.9336 14.3444,-2.2532 33.6703,-2.265 14.278,-0.01 25.2407,0.4698 30,1.3093 63.7359,11.2434 114.9367,49.6339 141.9834,106.4595 13.4213,28.1984 18.7855,54.7305 17.7286,87.6884 -0.8364,26.0811 -5.4671,47.8355 -14.728,69.1892 -33.2293,76.6197 -112.673,122.4986 -196.8769,113.6968 z"
    ]
  },
  "Uranus": {
    "viewBox": "0 0 2067 3024",
    "paths": [
      "m 983.99999,3023.1765 c -45.43319,-2.0468 -125.6277,-16.668 -176.5,-32.1797 -64.25219,-19.5914 -132.73467,-52.5561 -193.5,-93.143 -132.17425,-88.283 -230.90153,-214.7384 -285.45719,-365.6294 -18.14506,-50.1859 -33.95369,-113.6162 -38.51473,-154.5359 -2.74074,-24.5887 -3.86934,-115.3491 -2.01126,-161.742 1.16738,-29.1473 3.41381,-47.929 9.00143,-75.258 48.34538,-236.457 194.2806,-426.3918 406.54508,-529.1187 71.21238,-34.4637 124.94214,-51.4477 211.82349,-66.9572 13.81225,-2.4657 26.12568,-4.7034 27.36318,-4.9726 l 2.25,-0.4896 V 1161.6065 784.06267 l -195.75,0.4278 c -203.06535,0.4438 -210.92451,0.6089 -216.22767,4.5426 -2.95428,2.1914 -3.17491,3.1439 -6.5217,28.1554 -7.44202,55.6161 -27.66144,130.4352 -49.31957,182.5 -78.76131,189.33733 -227.33992,334.53323 -420.488581,410.91533 -16.677299,6.5951 -54.7385425,20.5847 -56.0045945,20.5847 -0.392056,0 -0.594715,-16.261 -0.450355,-36.1356 l 0.262475,-36.1355 21.4999995,-6.6257 c 25.725429,-7.9278 41.538587,-14.0825 61,-23.742 109.029106,-54.1161 188.206966,-164.0555 221.359946,-307.3612 11.53882,-49.87723 16.25412,-98.18453 15.35473,-157.30583 -2.0442,-134.3745 -35.52237,-261.7843 -102.92142,-391.6942 -36.80454,-70.9398 -72.52473,-123.988 -120.096626,-178.356 -16.407111,-18.751 -57.307058,-59.7325 -80.483594,-80.644 l -16.0705635,-14.5 -0.07124,-98.817403 -0.07124,-98.8174 2.25,0.6912 c 9.1111005,2.7988 50.4461025,17.9136 64.7499995,23.6768 125.106304,50.4072 239.251994,139.173303 321.178954,249.766803 42.4011,57.2374 74.81823,116.7981 99.25857,182.3699 19.9974,53.6518 37.80603,133.0082 43.0043,191.6301 0.85349,9.625 1.81062,19.8625 2.12694,22.75 l 0.57514,5.25 h 205.92805 205.92804 v -278.5 -278.5 H 1048 1151 v 278.5 278.5 l 143.75,-0.016 c 132.5574,-0.015 212.5863,-0.9947 226.25,-2.7693 l 5.5,-0.7143 4.1602,-32.7486 c 5.9831,-47.0993 10.3867,-71.9652 18.462,-104.2514 29.3399,-117.3041 83.6975,-221.4457 162.8511,-312 16.1891,-18.5209 53.7967,-55.6761 72.2751,-71.4057 38.1279,-32.4561 74.5446,-58.223903 115.603,-81.798203 47.3611,-27.1933 118.7373,-58.3645 156.3986,-68.302 L 2067,0.34636697 V 36.700267 c 0,33.7649 -0.1246,36.3895 -1.75,36.8554 -0.9625,0.2758 -6.6531,1.4536 -12.6458,2.6172 -34.1409,6.6292 -88.6444,31.527403 -124.8108,57.016003 -83.5705,58.8969 -144.8383,158.3936 -173.2036,281.2761 -8.7994,38.1206 -12.9493,88.3583 -12.9873,157.2239 -0.026,46.9298 0.7845,60.9029 5.4297,93.6182 20.3372,143.2327 78.8149,288.14 164.3846,407.34423 26.7943,37.3262 60.7797,76.6736 100.3235,116.1519 18.6285,18.5976 28.6757,27.512 44.9607,39.8914 l 9.2009,6.9943 0.2406,42.5 c 0.3273,57.8307 -0.1136,143.4599 -0.768,149.1503 l -0.5347,4.6502 -6.96,-1.9696 c -21.301,-6.028 -93.9981,-35.3603 -120.2491,-48.5189 -165.8821,-83.1503 -300.2799,-232.8591 -365.053,-406.64113 -19.4829,-52.2714 -31.111,-100.2547 -39.2392,-161.9209 l -3.7896,-28.75 H 1340.2745 1151 l 0.025,89.75 c 0.033,118.3264 1.8424,670.45203 2.1978,670.80303 0.1523,0.1504 14.395,3.4966 31.6505,7.4359 89.0743,20.3352 154.4858,46.1604 227.6264,89.8696 101.6737,60.7608 190.2924,149.0216 253.1637,252.1415 76.3825,125.2806 114.9119,276.8109 107.3012,422 -7.1241,135.9077 -48.5237,261.4647 -123.5557,374.7211 -84.4437,127.4627 -203.722,224.3504 -346.1477,281.1697 -69.2885,27.642 -150.3156,45.9644 -221.2615,50.0331 -25.5993,1.4682 -76.7129,2.0231 -98.00002,1.0641 z m 189.09701,-93.9797 c 24.2255,-1.0829 36.1126,-2.2178 52.903,-5.0511 41.9058,-7.0714 84.9804,-23.2435 124,-46.5551 24.622,-14.71 45.2068,-30.7819 68.1156,-53.1826 38.8965,-38.0337 61.4981,-70.7857 89.5921,-129.8286 28.0091,-58.8644 44.2177,-124.8314 50.4659,-205.3909 1.5809,-20.3829 1.5778,-84.1132 -0.01,-105 -5.8752,-77.5244 -19.991,-146.3425 -45.2284,-220.5 -63.1361,-185.5191 -187.7644,-350.3984 -336.6667,-445.3993 -74.647,-47.6255 -150.493,-75.8743 -230.28349,-85.7693 -20.61494,-2.5565 -70.68495,-2.5532 -90.49002,0.01 -87.39856,11.2934 -162.18684,48.3637 -222.53004,110.3015 -47.1797,48.4264 -79.60728,103.2098 -103.50428,174.8611 -16.65641,49.9415 -23.24262,79.5038 -26.51216,119 -1.65913,20.0423 -2.38174,127.5609 -1.07022,159.2409 1.51639,36.6289 3.06776,48.3053 11.72642,88.2591 21.08694,97.3019 56.75055,190.439 104.91877,274 98.36399,170.6394 247.84934,300.8013 402.47152,350.4452 41.859,13.4396 77.1184,19.6514 118.5,20.877 4.95,0.1466 9.675,0.3531 10.5,0.459 0.825,0.1058 11.2186,-0.242 23.097,-0.7729 z"
    ]
  },
  "Venus": {
    "viewBox": "0 0 1860 3024",
    "paths": [
      "m 826.00012,2765.2327 v -258.5 h -228.5 -228.5 v -60.9978 -60.9979 l 228.25,-0.2521 228.25,-0.2522 0.5873,-133.5 c 0.32301,-73.425 0.77301,-192.2227 1,-263.9949 l 0.4127,-130.495 -17,-2.2274 c -27.35786,-3.5845 -49.7803,-7.1622 -68.26141,-10.8917 C 605.34794,1815.499 461.21607,1747.7472 349.00012,1658.2746 284.48276,1606.8334 222.15583,1541.5237 174.79492,1475.7327 103.6226,1376.8643 53.821744,1267.8039 24.080795,1145.6795 7.5661851,1077.866 3.2139771,1043.0333 1.0250911,961.1544 -0.36530992,909.1442 1.5068881,847.9143 5.5785991,812.2327 11.321313,761.9076 27.761381,691.9559 47.529748,633.7327 135.02427,376.0373 330.1635,169.1911 582.00012,67.1979 780.85292,-13.337 1004.8249,-21.4635 1213.6018,44.2812 c 121.7208,38.3304 235.3297,103.3455 334.4823,191.4145 76.0203,67.5225 139.1016,145.3507 190.9077,235.537 11.9312,20.7704 35.4762,68.1143 45.256,91 32.6956,76.5109 55.3671,156.4102 66.6814,235 9.7763,67.9071 11.3783,181.0692 3.4613,244.5 -6.1298,49.1113 -20.1937,113.4112 -35.8672,163.9839 -32.0717,103.4835 -80.9882,199.2661 -145.6247,285.145 -26.4865,35.1912 -50.2019,62.2782 -84.8482,96.9111 -47.3301,47.3118 -90.8251,83.0639 -145.6965,119.7601 -94.0317,62.8853 -221.5201,114.9771 -337.9696,138.0946 -12.6252,2.5063 -23.8573,4.317 -47.1409,7.5994 -22.2308,3.134 -23.1312,3.405 -19.6869,5.9235 2.3209,1.6971 3.4196,8.1147 4.4484,25.9833 0.9056,15.7279 2.8566,265.1802 3.2818,419.5991 l 0.2134,77.5 205.5,0.7489 c 113.025,0.4119 212.8125,1.0223 221.75,1.3565 l 16.25,0.6075 v 60.8913 60.8914 l -222.75,0.2522 -222.75,0.2522 -0.2519,258.25 -0.2519,258.25 H 934.49821 826.00012 Z M 1149.0001,1740.8082 c 81.6155,-11.1046 153.825,-40.014 217,-86.8772 35.8014,-26.5574 72.6191,-63.228 100.7687,-100.3661 62.4538,-82.3959 102.6039,-187.6881 119.6708,-313.8322 8.2497,-60.9752 8.0434,-156.1519 -0.504,-232.5 -2.9181,-26.0646 -5.3756,-41.545 -11.4913,-72.3862 C 1548.2862,802.9334 1499.919,677.5277 1430.7323,562.2327 1365.6356,453.7533 1282.2174,357.3911 1187.5001,281.2579 1094.3711,206.4014 996.13136,156.8838 890.00012,131.3034 c -40.83528,-9.8424 -43.5896,-10.0707 -121.5,-10.0707 -74.565,0 -75.84415,0.087 -104,7.087 -56.45002,14.0341 -110.53616,37.7551 -156.41936,68.602 -39.80824,26.7628 -78.68043,63.1938 -109.16656,102.311 -115.23511,147.8596 -159.16145,368.9343 -119.41543,601 28.94051,168.9754 99.05397,335.4463 201.32185,478 51.39576,71.6418 111.93777,137.0639 177.1795,191.4613 15.33463,12.7857 45.92992,35.9459 63,47.69 104.02385,71.5681 217.89722,115.256 323.99998,124.3037 6.875,0.5862 14.075,1.2406 16,1.4542 1.925,0.2136 19.025,0.2504 38,0.082 28.2727,-0.2512 37.2978,-0.6872 50,-2.4154 z"
    ]
  }
};

const screenPlanetImageCache = new Map<string, string>();

function screenPlanetVectorUrl(name: string, variant: "blanc" | "transit"): string | null {
  if (!Object.prototype.hasOwnProperty.call(SCREEN_PLANET_VECTORS, name)) return null;
  const glyph = SCREEN_PLANET_VECTORS[name];
  if (!glyph) return null;
  const key = `${name}_${variant}`;
  const cached = screenPlanetImageCache.get(key);
  if (cached) return cached;
  const fill = variant === "blanc" ? "#FFFFFF" : "#008B8B";
  const [,,width,height] = glyph.viewBox.split(" ");
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${glyph.viewBox}">` +
    glyph.paths.map(d => `<path fill="${fill}" d="${d}"/>`).join("") +
    "</svg>";
  const href = "data:image/svg+xml," + encodeURIComponent(svg).replace(/'/g, "%27");
  screenPlanetImageCache.set(key, href);
  return href;
}

// Modifier uniquement les href d'images connus et uniquement dans la copie
// destinée à l'écran. Les SVG d'origine restent en cache pour les exports.
function renderFastPlanetVariants(svg: string, tab: "ret" | "transits"): string {
  return svg.replace(
    /(<image\b[^>]*?\s(?:xlink:)?href\s*=\s*)(["'])([^"']+)\2/gi,
    (_match, prefix: string, quote: string, href: string) => {
      let path: string;
      try {
        path = decodeURIComponent(new URL(href, "https://astromap-web.vercel.app").pathname);
      } catch {
        return _match;
      }
      const match = path.match(/^\/(?:glyphes-v1|glyphes)\/Planetes\/([A-Za-z]+)_(blanc|transit)\.svg$/);
      if (!match) return _match;
      const name = match[1];
      const variant = match[2] as "blanc" | "transit";
      if ((tab === "ret" && variant !== "blanc") || (tab === "transits" && variant !== "transit")) {
        return _match;
      }
      const optimizedHref = screenPlanetVectorUrl(name, variant);
      return optimizedHref ? `${prefix}${quote}${optimizedHref}${quote}` : _match;
    }
  );
}


// Tracés vectoriels dérivés des douze glyphes bleus d'origine de GéoAstro.
// Ils gardent le cadrage, la couleur et le dessin de chaque signe.
const SCREEN_DOMITUDE_SIGN_VECTORS: Record<string, { viewBox: string; fill: string; d: string }> = {
  "Balance": {
    "viewBox": "0 0 3024 2522",
    "fill": "#0b3d91",
    "d": "M109.00 2520.96C52.62 2520.58 5.28 2519.94 3.78 2519.54L1.06 2518.80 0.78 2477.15C0.63 2454.24 0.63 2392.19 0.78 2339.25L1.06 2243.00 1512.03 2243.00L3023.00 2243.00 3023.00 2381.83L3023.00 2520.67 2581.83 2521.33C2036.70 2522.16 248.74 2521.88 109.00 2520.96ZM0.00 1540.62L0.00 1400.24 407.75 1399.60C632.01 1399.25 819.89 1398.70 825.25 1398.39C830.61 1398.07 835.00 1397.41 835.00 1396.92C835.00 1396.44 829.97 1390.75 823.82 1384.27C817.67 1377.80 807.42 1366.42 801.05 1359.00C725.78 1271.26 677.22 1188.55 646.06 1095.00C630.26 1047.54 617.60 988.94 614.00 946.50C611.32 914.87 611.87 834.49 615.06 792.50C618.30 749.87 623.94 716.93 636.55 667.00C663.53 560.14 707.92 465.78 771.56 380.00C813.09 324.03 866.03 266.94 919.22 220.78C1021.56 131.96 1133.95 69.89 1256.50 34.51C1342.75 9.61 1413.39 0.03 1511.00 0.01C1619.88 -0.01 1700.55 11.73 1793.50 41.14C1909.21 77.76 2015.16 139.84 2114.00 228.96C2195.37 302.33 2258.88 378.50 2305.81 459.00C2373.16 574.53 2411.61 715.15 2414.64 856.98C2418.61 1043.37 2358.20 1202.03 2223.10 1360.00C2216.74 1367.42 2206.38 1379.35 2200.06 1386.50L2188.58 1399.50 2606.29 1399.75L3024.00 1400.00 3024.00 1540.50L3024.00 1681.00 2426.00 1681.00L1828.00 1681.00 1828.00 1551.01L1828.00 1421.02 1851.75 1403.35C1901.75 1366.17 1923.29 1347.85 1959.07 1312.07C1994.58 1276.56 2015.70 1251.43 2036.83 1219.54C2061.04 1182.99 2088.96 1126.20 2103.41 1084.09C2119.41 1037.48 2126.28 1000.80 2129.07 947.00C2130.68 915.85 2129.75 822.11 2127.68 807.31C2115.49 720.23 2084.92 639.59 2035.24 563.50C2014.48 531.72 1999.23 513.42 1962.00 475.65C1915.24 428.21 1889.44 406.06 1851.00 380.33C1785.09 336.22 1707.53 304.98 1625.61 289.55C1590.51 282.94 1563.45 280.88 1512.00 280.89C1464.49 280.91 1441.70 282.49 1408.50 288.09C1280.14 309.71 1168.54 368.00 1074.57 462.49C944.38 593.40 888.01 735.28 894.04 916.92C895.70 967.02 900.29 1004.70 909.16 1041.00C924.32 1103.07 955.16 1172.41 990.77 1224.50C1011.70 1255.10 1031.19 1278.26 1061.96 1309.08C1098.81 1345.99 1134.08 1375.48 1189.25 1415.49L1196.00 1420.39 1196.00 1550.69L1196.00 1681.00 598.00 1681.00L0.00 1681.00 0.00 1540.62Z"
  },
  "Bélier": {
    "viewBox": "0 0 3024 2872",
    "fill": "#0b3d91",
    "d": "M1417.07 2870.96C1405.49 2870.37 1402.40 2869.90 1401.45 2868.60C1400.07 2866.71 1399.45 2837.53 1397.97 2704.00C1395.24 2457.54 1388.62 2340.97 1365.93 2140.00C1311.68 1659.40 1215.40 1211.80 1100.15 904.45C1022.58 697.59 938.06 530.32 854.09 417.52C824.06 377.17 803.46 353.49 767.90 318.47C714.66 266.04 672.94 239.12 613.00 218.52C589.81 210.55 586.58 210.00 557.52 209.05C530.44 208.16 486.73 209.19 474.50 210.99C452.72 214.22 423.95 225.71 397.14 241.92C347.30 272.02 306.32 318.38 275.92 379.00C242.71 445.25 225.48 518.60 223.16 603.59C221.23 674.29 225.73 740.76 236.02 793.55C258.75 910.21 297.49 1010.64 370.42 1142.00L384.02 1166.50 373.26 1167.12C367.34 1167.47 316.78 1167.80 260.91 1167.87L159.32 1168.00 141.51 1131.75C110.87 1069.40 97.61 1040.60 81.30 1001.01C39.94 900.60 14.57 804.34 3.53 706.00C-1.21 663.82 -1.20 559.95 3.54 521.00C7.48 488.62 15.86 447.41 25.60 412.61C47.96 332.61 90.98 249.08 140.50 189.50C160.83 165.05 191.76 133.69 213.52 115.47C296.96 45.64 391.99 7.38 498.00 0.92C521.47 -0.51 565.23 0.28 586.00 2.50C711.50 15.93 822.64 70.15 925.73 168.25C1005.27 243.94 1079.76 345.62 1150.44 475.00C1164.37 500.50 1195.89 563.54 1208.93 592.00C1319.11 832.36 1400.39 1128.78 1451.46 1476.50C1465.56 1572.51 1477.17 1672.15 1489.52 1803.00C1491.46 1823.62 1493.29 1841.25 1493.57 1842.17C1494.20 1844.22 1497.35 1844.71 1515.11 1845.55L1528.72 1846.19 1529.35 1841.34C1529.70 1838.68 1532.91 1804.33 1536.50 1765.00C1540.09 1725.67 1544.15 1682.25 1545.54 1668.50C1590.08 1227.07 1683.55 857.31 1823.93 567.18C1893.38 423.64 1960.19 319.23 2039.96 229.53C2117.60 142.24 2184.98 89.70 2270.58 49.73C2333.37 20.40 2384.63 6.91 2452.00 1.98C2470.45 0.63 2516.98 0.65 2536.50 2.01C2582.97 5.26 2631.66 16.30 2675.87 33.61C2760.55 66.77 2835.49 124.94 2897.77 205.86C2948.32 271.53 2982.19 343.34 3003.49 430.00C3024.21 514.32 3029.45 617.68 3017.97 715.50C3004.83 827.41 2968.61 947.09 2909.19 1075.00C2898.44 1098.13 2867.16 1163.17 2866.43 1163.90C2866.19 1164.14 2859.13 1165.00 2850.75 1165.81C2838.73 1166.96 2815.90 1167.29 2743.00 1167.39C2692.12 1167.45 2648.39 1167.14 2645.82 1166.70L2641.14 1165.90 2642.56 1162.51C2643.34 1160.65 2652.35 1142.11 2662.59 1121.31C2703.75 1037.70 2722.79 994.01 2743.91 934.74C2765.06 875.42 2785.13 799.16 2792.44 750.39C2800.48 696.76 2802.19 571.83 2795.52 525.16C2783.41 440.38 2759.31 371.89 2721.74 315.50C2707.15 293.60 2692.23 276.29 2670.09 255.62C2640.01 227.53 2601.88 206.04 2563.45 195.51C2544.10 190.20 2535.48 189.50 2489.50 189.50C2442.65 189.50 2441.65 189.62 2412.43 199.09C2347.55 220.09 2304.63 249.73 2234.42 322.03C2168.82 389.59 2117.05 465.59 2053.93 587.00C1925.14 834.71 1831.74 1123.22 1754.62 1511.50C1684.09 1866.66 1642.07 2207.18 1628.53 2533.50C1625.07 2616.94 1623.05 2721.02 1623.02 2818.75L1623.00 2872.00 1527.25 2871.85C1474.59 2871.76 1425.01 2871.36 1417.07 2870.96Z"
  },
  "Cancer": {
    "viewBox": "0 0 3024 2365",
    "fill": "#0b3d91",
    "d": "M1247.00 2363.90C982.40 2355.42 694.16 2301.96 413.50 2209.32C279.41 2165.05 132.80 2107.79 11.86 2052.45L3.22 2048.50 2.58 2035.00C0.90 1999.83 0.02 1952.42 0.04 1899.00C0.07 1843.92 1.17 1796.49 2.45 1795.21C3.93 1793.73 23.02 1801.18 88.90 1828.96C140.83 1850.84 182.14 1867.76 216.00 1881.01C559.22 2015.27 874.28 2090.64 1208.50 2118.46C1299.79 2126.05 1367.28 2127.85 1496.44 2126.12C1605.84 2124.65 1625.22 2123.87 1685.00 2118.46C1833.21 2105.05 1948.66 2084.93 2052.00 2054.51C2106.65 2038.42 2169.56 2015.75 2172.43 2011.11C2173.25 2009.78 2166.26 2005.02 2141.43 1989.98C2092.58 1960.39 2061.84 1938.91 2028.95 1911.40C1916.54 1817.32 1851.73 1707.10 1828.50 1570.50C1821.59 1529.88 1819.00 1496.42 1819.01 1448.00C1819.01 1383.12 1825.20 1335.47 1840.64 1281.50C1875.05 1161.16 1961.78 1041.45 2073.50 960.06C2139.03 912.32 2215.82 877.50 2288.50 862.58C2342.29 851.53 2383.64 847.39 2430.90 848.30C2510.03 849.84 2584.21 864.46 2652.50 891.98C2668.75 898.53 2701.52 914.56 2718.00 924.02C2760.74 948.56 2803.93 982.09 2843.58 1021.50C2936.06 1113.42 2986.25 1205.14 3011.87 1329.00C3018.56 1361.36 3020.03 1382.69 3020.03 1448.04C3020.03 1515.36 3018.31 1537.68 3010.47 1571.69C2995.01 1638.78 2971.25 1698.99 2938.73 1753.50C2922.27 1781.08 2892.90 1822.26 2873.82 1844.51C2846.37 1876.51 2791.28 1930.97 2756.50 1960.48C2714.44 1996.16 2648.45 2041.59 2585.50 2078.19C2383.57 2195.61 2151.45 2275.33 1875.60 2322.01C1732.29 2346.26 1578.81 2360.67 1428.52 2364.00C1378.87 2365.10 1282.72 2365.05 1247.00 2363.90ZM2449.50 1889.98C2487.96 1888.37 2504.15 1886.31 2532.00 1879.49C2584.15 1866.71 2621.23 1850.72 2664.00 1822.58C2692.28 1803.97 2711.19 1788.72 2735.36 1765.04C2777.02 1724.24 2805.92 1681.96 2828.92 1628.18C2839.82 1602.70 2850.91 1566.43 2855.87 1540.00C2859.97 1518.20 2860.50 1507.82 2860.50 1450.00C2860.50 1389.30 2860.46 1388.70 2853.92 1357.50C2839.11 1286.87 2806.07 1219.61 2758.14 1162.50C2741.19 1142.31 2711.10 1113.31 2689.00 1095.85C2651.92 1066.58 2607.38 1042.80 2561.61 1027.85C2470.87 998.21 2365.51 999.37 2273.49 1031.04C2190.99 1059.43 2110.70 1120.77 2056.01 1197.19C2026.19 1238.87 2002.31 1291.24 1989.05 1344.03C1982.52 1370.05 1980.54 1389.89 1979.42 1440.50C1978.73 1471.94 1979.98 1504.75 1982.54 1522.00C1991.69 1583.74 2025.21 1661.67 2062.64 1708.21C2078.81 1728.31 2125.02 1775.89 2146.80 1794.85C2181.47 1825.04 2238.18 1855.68 2289.49 1871.95C2317.30 1880.77 2354.18 1888.49 2375.50 1889.95C2392.13 1891.09 2422.71 1891.10 2449.50 1889.98ZM553.00 1515.92C506.12 1512.95 455.66 1503.70 414.00 1490.44C357.60 1472.49 294.17 1439.20 243.53 1400.97C208.33 1374.40 147.18 1313.92 119.90 1278.71C93.66 1244.84 63.54 1192.15 45.45 1148.50C24.26 1097.33 7.19 1029.98 4.04 985.00C2.73 966.39 2.72 900.83 4.01 873.00C6.22 825.51 9.97 802.33 22.59 758.18C49.70 663.29 92.35 586.30 162.02 506.50C176.95 489.40 228.78 437.74 246.50 422.31C345.66 335.93 480.38 254.38 629.50 190.48C874.47 85.49 1158.01 24.13 1486.50 5.02C1561.86 0.63 1674.96 -1.13 1751.50 0.88C1917.61 5.24 2064.54 21.69 2226.30 54.03C2475.04 103.75 2712.07 181.38 2996.50 306.29L3022.50 317.71 3023.11 345.60C3024.28 398.62 3024.10 574.00 3022.88 574.00C3022.26 574.00 2995.37 562.78 2963.13 549.08C2835.89 494.99 2749.09 460.73 2666.50 432.00C2548.64 391.01 2455.14 362.73 2348.00 335.66C2134.67 281.76 1939.64 251.74 1736.50 241.53C1641.16 236.74 1517.59 236.54 1426.50 241.02C1208.37 251.74 1026.09 285.18 876.00 342.00C858.81 348.51 849.98 352.51 848.82 354.33C847.07 357.07 850.53 359.41 886.00 379.47C945.38 413.05 993.94 449.66 1038.50 494.41C1067.85 523.89 1086.27 546.00 1106.88 576.50C1152.16 643.50 1181.14 716.29 1194.49 796.50C1201.46 838.39 1203.38 864.33 1203.37 916.50C1203.35 958.27 1202.33 974.17 1197.39 1009.50C1182.56 1115.59 1140.60 1208.67 1068.73 1294.85C971.33 1411.68 835.75 1490.23 697.50 1509.93C655.63 1515.89 593.38 1518.47 553.00 1515.92ZM618.00 1357.01C641.40 1356.48 662.64 1355.49 670.12 1354.58C710.14 1349.72 755.66 1335.07 802.50 1311.96C833.19 1296.81 852.60 1284.12 880.50 1260.92C894.60 1249.20 933.81 1209.80 945.70 1195.41C973.13 1162.20 993.59 1130.82 1006.09 1102.81C1016.12 1080.32 1030.72 1036.99 1036.51 1012.50C1041.48 991.47 1043.55 967.44 1044.58 918.50C1045.59 870.67 1043.16 845.27 1033.98 808.02C1016.87 738.61 984.97 680.59 931.82 622.22C869.65 553.95 795.16 509.12 705.50 486.01C685.25 480.80 673.56 479.17 647.00 477.88C615.05 476.32 529.74 477.30 516.82 479.38C484.97 484.49 434.99 501.00 401.50 517.48C357.79 538.99 322.35 566.03 277.11 612.38C247.37 642.85 222.58 677.57 203.47 715.50C179.41 763.23 166.02 810.54 161.01 865.50C159.39 883.17 159.74 940.48 161.57 958.24C171.01 1049.83 202.57 1126.87 258.38 1194.50C270.44 1209.11 314.85 1253.60 328.20 1264.43C369.31 1297.82 413.67 1322.30 461.21 1337.86C493.24 1348.35 530.91 1356.12 555.50 1357.33C568.08 1357.94 579.72 1357.89 618.00 1357.01Z"
  },
  "Capricorne": {
    "viewBox": "0 0 3024 2881",
    "fill": "#0b3d91",
    "d": "M864.45 2809.25C864.78 2769.79 865.31 2726.18 865.63 2712.34L866.22 2687.19 878.36 2686.61C885.04 2686.30 914.12 2685.57 943.00 2684.99C1053.33 2682.79 1090.50 2680.47 1135.22 2672.97C1232.57 2656.63 1300.26 2630.13 1352.99 2587.69C1364.21 2578.66 1389.40 2552.89 1398.64 2540.99C1446.28 2479.61 1501.64 2370.12 1564.76 2212.48C1592.19 2143.98 1613.84 2086.05 1651.55 1980.33L1671.95 1923.15 1657.92 1897.33C1612.67 1814.04 1580.71 1738.26 1565.64 1678.50C1550.04 1616.63 1540.87 1555.09 1483.50 1127.00C1420.71 658.52 1409.64 585.35 1384.87 475.00C1363.16 378.31 1330.94 268.29 1313.65 231.89C1309.10 222.31 1308.09 221.39 1304.22 223.39C1291.14 230.15 1210.04 343.63 1165.85 417.00C1097.02 531.29 1027.63 678.52 970.06 832.40C907.93 998.50 861.49 1166.68 836.53 1316.00C825.64 1381.15 819.27 1442.53 815.97 1514.00C814.96 1536.09 813.09 1648.48 813.03 1691.25L813.00 1713.00 696.10 1713.00L579.20 1713.00 578.62 1700.75C578.30 1694.01 577.78 1675.90 577.48 1660.50C574.50 1508.20 568.10 1427.66 547.41 1282.00C508.45 1007.61 445.74 710.23 392.38 546.80C365.25 463.74 340.90 413.79 307.69 373.13C289.91 351.36 264.00 326.07 244.62 311.58C212.40 287.49 169.42 267.86 131.70 260.00C103.67 254.15 85.06 252.46 15.91 249.44L1.32 248.81 0.66 215.15C-0.22 170.11 -0.09 73.21 0.87 64.62C1.42 59.62 2.16 57.34 3.57 56.26C5.24 54.97 12.04 54.85 54.50 55.39C148.75 56.58 231.50 59.59 253.50 62.61C295.01 68.32 340.40 82.34 375.32 100.24C419.66 122.96 463.77 162.63 493.09 206.16C521.58 248.43 558.59 335.81 588.97 432.50C631.12 566.61 666.88 718.36 712.00 954.50C719.43 993.36 723.68 1012.91 725.03 1014.37C726.18 1015.60 728.23 1008.22 743.49 948.15C750.93 918.87 759.96 884.24 763.56 871.21C824.52 650.64 905.62 456.47 1008.03 285.86C1044.02 225.92 1081.90 170.28 1125.40 113.50C1157.39 71.75 1169.82 57.66 1176.21 55.94C1193.26 51.35 1417.33 8.63 1456.50 2.51C1477.14 -0.72 1481.46 -0.75 1483.47 2.31C1487.89 9.06 1518.85 91.34 1533.00 133.95C1576.23 264.13 1616.06 436.36 1649.89 639.50C1679.55 817.54 1715.80 1064.12 1742.51 1269.50C1768.51 1469.48 1777.95 1524.71 1802.46 1620.50C1809.87 1649.45 1813.10 1660.12 1814.50 1660.27C1816.13 1660.45 1822.37 1651.52 1832.16 1635.00C1875.60 1561.74 1894.98 1532.83 1928.07 1492.00C1960.70 1451.72 2004.14 1407.48 2042.51 1375.44C2120.14 1310.63 2203.73 1269.19 2300.65 1247.48C2341.07 1238.43 2371.45 1235.42 2433.50 1234.35C2498.75 1233.21 2541.87 1237.45 2592.67 1250.01C2676.81 1270.80 2751.25 1309.62 2821.64 1369.42C2837.30 1382.72 2884.92 1430.20 2898.45 1446.00C2945.01 1500.36 2982.14 1569.90 3002.41 1640.69C3018.31 1696.23 3024.88 1749.00 3023.66 1811.50C3021.19 1938.10 2989.53 2046.29 2927.53 2140.00C2888.84 2198.47 2834.01 2256.67 2777.50 2299.22C2714.60 2346.59 2642.71 2378.92 2559.07 2397.46C2526.72 2404.63 2510.50 2405.86 2438.00 2406.68C2365.07 2407.50 2341.22 2405.96 2294.50 2397.42C2189.73 2378.26 2087.57 2336.53 1996.56 2275.71C1959.28 2250.80 1939.32 2234.79 1888.49 2189.02C1874.74 2176.63 1860.01 2163.42 1855.76 2159.65L1848.04 2152.79 1844.42 2160.65C1838.06 2174.44 1834.30 2183.35 1810.51 2241.00C1735.22 2423.45 1685.61 2527.62 1631.20 2617.50C1546.45 2757.53 1467.99 2818.32 1325.50 2854.34C1239.37 2876.11 1172.10 2880.93 953.68 2880.98L863.86 2881.00 864.45 2809.25ZM2466.00 2231.05C2532.10 2222.74 2592.87 2201.35 2641.00 2169.44C2661.67 2155.74 2678.98 2141.13 2703.08 2117.06C2739.81 2080.36 2761.79 2050.76 2781.84 2011.00C2804.91 1965.25 2821.07 1909.79 2825.11 1862.50C2826.80 1842.73 2826.85 1772.84 2825.19 1755.50C2819.30 1694.07 2795.58 1630.21 2759.33 1578.22C2727.38 1532.39 2678.80 1486.93 2632.50 1459.52C2591.74 1435.39 2536.71 1417.27 2491.50 1413.09C2460.95 1410.27 2416.53 1410.88 2387.03 1414.54C2345.04 1419.73 2294.33 1435.87 2256.00 1456.24C2149.29 1512.92 2061.67 1610.12 1985.33 1756.50C1959.50 1806.02 1939.66 1850.02 1911.06 1921.26C1901.09 1946.09 1900.05 1949.24 1901.28 1950.99C1908.49 1961.28 1959.11 2012.40 1987.01 2037.58C2018.84 2066.29 2042.32 2085.87 2066.00 2103.44C2168.04 2179.15 2271.66 2221.82 2378.03 2231.95C2390.21 2233.11 2454.89 2232.45 2466.00 2231.05Z"
  },
  "Gémeaux": {
    "viewBox": "0 0 2946 3024",
    "fill": "#0b3d91",
    "d": "M2.63 3021.25C-0.29 3007.87 -0.65 2904.97 1.98 2836.00C3.37 2799.46 3.04 2801.34 8.29 2799.92C18.62 2797.13 152.85 2764.35 183.50 2757.13C350.32 2717.83 470.58 2695.29 640.50 2671.48C666.90 2667.78 688.99 2664.63 689.58 2664.47C691.01 2664.10 692.00 2006.66 692.00 1063.85L692.00 356.21 685.37 355.05C681.72 354.41 657.30 351.44 631.12 348.44C575.74 342.09 569.08 341.26 531.00 335.91C389.39 316.01 235.23 285.00 88.50 246.92C31.11 232.03 5.42 224.70 3.22 222.59C0.33 219.83 -0.23 197.34 0.30 105.00C0.77 21.82 1.35 2.32 3.41 0.25C3.58 0.09 28.92 6.24 59.72 13.91C144.27 34.99 200.26 47.68 272.00 62.02C546.88 117.00 854.02 149.34 1207.00 160.47C1372.10 165.67 1574.99 165.87 1732.50 160.98C2112.07 149.19 2445.15 111.99 2739.50 48.52C2791.77 37.25 2905.39 10.07 2940.59 0.42C2944.88 -0.75 2945.16 5.74 2945.72 118.07L2946.23 222.64 2928.37 227.82C2867.20 245.55 2761.89 271.53 2687.00 287.37C2553.41 315.64 2438.68 334.30 2302.00 350.00C2282.47 352.24 2263.62 354.57 2260.11 355.17L2253.71 356.26 2254.49 1470.88C2254.92 2083.92 2255.55 2603.23 2255.89 2624.89L2256.50 2664.28 2310.50 2672.06C2507.47 2700.43 2631.92 2724.85 2845.50 2777.07C2915.09 2794.09 2940.95 2800.62 2941.69 2801.36C2942.60 2802.27 2943.67 2826.14 2945.07 2876.89C2946.86 2941.68 2945.51 3020.51 2942.56 3023.75C2942.44 3023.89 2937.42 3022.61 2931.42 3020.92C2889.45 3009.08 2775.92 2983.32 2664.96 2960.46C2382.69 2902.31 2146.84 2873.80 1772.00 2852.52C1719.80 2849.56 1676.82 2849.02 1489.00 2849.02C1299.37 2849.02 1242.80 2849.66 1179.00 2852.52C826.75 2868.34 495.82 2910.94 184.33 2980.55C142.53 2989.89 107.72 2998.18 49.69 3012.61C24.50 3018.87 3.74 3024.00 3.56 3024.00C3.38 3024.00 2.96 3022.76 2.63 3021.25ZM1023.50 2642.05C1170.04 2628.87 1202.20 2627.52 1397.00 2626.42C1512.44 2625.77 1696.30 2627.15 1739.50 2628.99C1797.08 2631.44 1833.90 2633.97 1900.00 2640.04C1968.82 2646.36 1980.07 2647.27 1980.81 2646.53C1981.19 2646.15 1981.80 2637.21 1982.17 2626.67C1983.18 2597.89 1985.41 532.00 1984.52 446.67L1983.76 372.84 1981.62 373.38C1978.01 374.29 1939.46 376.88 1898.50 378.98C1787.93 384.64 1735.24 385.44 1473.00 385.44C1189.57 385.45 1148.06 384.68 1012.50 376.92C993.25 375.81 973.67 374.49 969.00 373.96C964.33 373.44 959.88 373.01 959.13 373.01C956.19 372.99 960.54 2586.28 963.58 2636.75C964.16 2646.39 964.32 2647.00 966.35 2647.00C967.53 2647.00 993.25 2644.77 1023.50 2642.05Z"
  },
  "Lion": {
    "viewBox": "0 0 2363 3024",
    "fill": "#0b3d91",
    "d": "M1831.00 3023.41C1782.24 3019.19 1748.08 3012.53 1707.74 2999.40C1634.01 2975.39 1570.56 2936.72 1516.92 2883.08C1464.71 2830.87 1429.03 2772.80 1405.05 2701.04C1388.77 2652.30 1384.97 2621.63 1384.98 2538.84C1384.98 2485.01 1386.75 2464.85 1395.58 2418.10C1419.84 2289.65 1468.22 2138.37 1543.52 1955.50C1583.55 1858.26 1601.57 1818.07 1704.08 1597.36C1823.38 1340.50 1840.49 1302.72 1865.31 1241.50C1909.43 1132.68 1940.14 1032.00 1957.91 938.00C1965.15 899.64 1965.66 893.39 1967.16 823.17C1968.92 741.26 1967.60 714.46 1959.51 667.50C1948.56 603.95 1931.75 550.47 1906.07 497.49C1844.48 370.38 1744.12 277.09 1613.50 225.52C1537.45 195.50 1448.24 182.13 1343.50 185.06C1306.94 186.09 1287.34 187.97 1255.00 193.55C1131.79 214.83 1029.81 268.61 948.15 355.38C913.62 392.07 889.17 428.73 865.00 480.07C834.65 544.54 819.68 604.48 813.93 684.59C812.06 710.71 813.24 788.67 815.88 812.69C827.12 914.96 852.01 1011.25 898.04 1130.58C917.18 1180.19 928.37 1205.40 979.06 1313.09C1049.55 1462.82 1075.44 1520.96 1101.27 1587.50C1161.40 1742.38 1173.18 1848.69 1143.04 1964.50C1117.39 2063.06 1066.28 2148.49 985.36 2228.06C923.63 2288.75 855.73 2332.93 781.37 2360.79C738.53 2376.85 693.67 2387.08 642.00 2392.57C622.04 2394.69 562.03 2395.55 535.73 2394.10C484.06 2391.24 439.01 2382.45 389.16 2365.52C314.84 2340.29 255.04 2304.82 195.00 2250.37C87.32 2152.73 23.36 2034.28 5.55 1899.50C1.74 1870.68 0.92 1859.22 0.31 1826.00C-1.10 1750.28 8.79 1683.84 30.76 1621.50C48.88 1570.07 78.29 1515.08 111.01 1471.50C142.71 1429.25 197.75 1374.34 240.50 1342.29C299.55 1298.03 375.26 1263.62 446.56 1248.65C484.46 1240.69 516.65 1237.63 563.00 1237.58C620.59 1237.53 648.18 1240.98 717.00 1256.82C728.83 1259.54 740.23 1262.07 742.34 1262.45C746.00 1263.09 746.14 1263.02 745.47 1260.81C743.99 1255.99 739.74 1246.62 726.49 1219.00C662.81 1086.28 619.57 958.82 600.57 847.89C595.15 816.21 594.79 809.62 594.27 732.88C593.65 639.99 594.95 612.94 601.59 580.00C604.81 564.01 612.70 532.56 618.43 512.86C653.56 392.02 718.15 291.67 821.23 197.82C897.24 128.62 985.03 77.07 1082.33 44.51C1146.36 23.08 1226.81 6.24 1285.50 1.98C1324.57 -0.86 1432.40 -0.24 1474.00 3.06C1702.11 21.16 1896.60 118.65 2026.64 280.07C2058.72 319.89 2078.91 351.48 2103.93 401.00C2135.01 462.52 2151.03 505.31 2165.61 565.75C2177.86 616.50 2184.76 662.63 2190.20 730.00C2192.18 754.52 2191.84 853.34 2189.68 884.00C2181.79 995.67 2171.35 1052.92 2143.29 1138.50C2111.79 1234.54 2073.67 1324.34 1934.00 1631.50C1777.26 1976.21 1731.76 2082.00 1679.81 2222.50C1639.38 2331.85 1611.97 2427.37 1605.35 2482.00C1603.21 2499.69 1602.93 2557.41 1604.89 2576.50C1608.18 2608.60 1616.88 2637.42 1633.12 2670.00C1656.12 2716.17 1681.24 2746.24 1720.00 2774.02C1747.01 2793.37 1780.52 2809.14 1806.00 2814.50C1835.82 2820.77 1901.42 2821.77 1930.43 2816.40C1971.67 2808.76 2026.67 2787.01 2075.09 2759.20C2118.69 2734.16 2154.58 2709.07 2200.32 2671.67C2224.33 2652.03 2231.21 2647.00 2234.02 2647.00C2236.04 2647.00 2249.99 2661.79 2317.96 2735.98L2363.29 2785.46 2355.90 2792.31C2294.25 2849.40 2203.99 2914.82 2139.00 2949.53C2066.77 2988.10 1987.71 3012.98 1910.00 3021.59C1897.25 3023.00 1841.22 3024.29 1831.00 3023.41ZM596.91 2228.96C650.54 2226.15 693.69 2215.29 739.65 2193.02C761.22 2182.58 772.48 2176.10 792.11 2162.82C833.59 2134.79 876.30 2093.15 903.28 2054.44C933.93 2010.46 962.54 1939.09 970.00 1888.00C972.93 1867.89 974.30 1834.76 973.55 1802.00C972.52 1757.50 970.42 1738.55 963.50 1711.50C950.76 1661.66 924.50 1604.51 897.89 1568.73C881.84 1547.16 848.28 1512.11 825.50 1493.13C764.56 1442.35 700.15 1414.73 621.00 1405.41C602.53 1403.23 548.92 1402.39 527.78 1403.94C468.72 1408.28 406.84 1430.00 352.34 1465.54C327.76 1481.57 308.59 1497.27 285.96 1519.94C228.15 1577.82 189.17 1649.77 173.54 1727.44C158.75 1800.97 163.65 1883.21 187.10 1954.70C208.78 2020.82 240.92 2069.03 302.79 2128.23C337.88 2161.81 372.47 2183.72 419.94 2202.46C456.28 2216.79 497.32 2226.90 527.50 2228.96C544.22 2230.10 575.27 2230.10 596.91 2228.96Z"
  },
  "Poissons": {
    "viewBox": "0 0 2435 3024",
    "fill": "#0b3d91",
    "d": "M9.14 3013.85C90.89 2925.21 150.19 2854.50 211.52 2772.50C331.33 2612.31 424.06 2449.95 492.52 2280.50C538.00 2167.91 574.17 2048.59 595.88 1939.50C612.52 1855.91 624.09 1767.39 628.95 1686.50C629.51 1677.15 630.67 1650.60 631.53 1627.50C632.39 1604.40 633.48 1579.88 633.95 1573.00C634.42 1566.12 634.59 1560.28 634.32 1560.00C634.05 1559.72 496.40 1559.37 328.42 1559.21L23.00 1558.92 23.00 1450.99L23.00 1343.07 327.92 1342.79C495.62 1342.63 633.06 1342.27 633.34 1341.99C633.94 1341.39 630.86 1301.20 627.98 1272.00C614.04 1130.95 581.33 984.97 533.31 849.56C492.52 734.54 437.00 614.51 373.01 503.00C287.30 353.64 184.25 211.20 49.97 56.50C18.12 19.81 4.00 3.10 4.00 2.12C4.00 0.60 52.75 0.00 174.99 0.00L297.65 0.00 325.71 31.75C402.99 119.20 450.57 177.85 503.61 251.00C671.05 481.95 796.81 749.19 863.37 1015.50C886.67 1108.73 899.91 1181.37 916.97 1309.50C919.24 1326.55 921.29 1341.06 921.52 1341.75C921.85 1342.75 982.01 1343.00 1217.84 1343.00L1513.74 1343.00 1514.35 1338.75C1514.69 1336.41 1517.46 1315.60 1520.51 1292.50C1532.03 1205.09 1540.27 1157.39 1556.53 1084.00C1588.51 939.67 1634.86 798.34 1694.26 664.00C1724.15 596.40 1761.82 521.81 1798.66 457.24C1883.56 308.41 1991.00 162.44 2122.68 17.00L2137.62 0.50 2252.06 0.19C2368.43 -0.13 2431.00 0.54 2431.00 2.09C2431.00 3.12 2416.94 19.71 2381.53 60.50C2111.80 371.16 1940.76 676.19 1856.11 997.50C1830.08 1096.30 1811.15 1209.22 1803.55 1311.00C1802.71 1322.28 1801.80 1333.79 1801.52 1336.60L1801.02 1341.69 1813.76 1342.34C1820.77 1342.70 1958.24 1342.99 2119.25 1343.00L2412.00 1343.00 2412.00 1450.97L2412.00 1558.94 2106.58 1559.22C1938.60 1559.37 1800.93 1559.74 1800.64 1560.02C1800.36 1560.31 1800.52 1566.39 1801.01 1573.52C1801.51 1580.66 1802.61 1605.85 1803.47 1629.50C1806.50 1712.74 1810.76 1763.19 1820.60 1832.00C1858.25 2095.43 1952.32 2351.05 2100.29 2592.00C2187.78 2734.46 2292.43 2869.82 2429.55 3017.89L2435.47 3024.27 2279.48 3023.57C2193.69 3023.19 2122.82 3022.65 2122.00 3022.38C2119.49 3021.55 2075.97 2969.95 2043.67 2929.50C1936.23 2794.97 1836.93 2638.88 1756.63 2478.26C1642.01 2249.03 1565.10 2014.62 1533.10 1797.00C1523.03 1728.48 1516.23 1652.76 1513.38 1577.25L1512.70 1559.00 1217.50 1559.00L922.30 1559.00 921.62 1574.75C913.90 1753.90 891.88 1893.44 846.42 2051.24C791.85 2240.67 711.17 2429.80 608.50 2609.00C529.90 2746.18 446.63 2865.17 336.08 2998.25L314.70 3024.00 157.24 3024.00L-0.22 3024.00 9.14 3013.85Z"
  },
  "Sagittaire": {
    "viewBox": "0 0 3024 3021",
    "fill": "#0b3d91",
    "d": "M98.01 2923.32L-0.14 2825.64 447.67 2377.83L895.49 1930.01 837.45 1871.76C805.52 1839.72 693.05 1726.65 587.50 1620.50C481.95 1514.35 371.12 1402.92 341.20 1372.88L286.81 1318.27 358.11 1245.88C397.33 1206.07 442.59 1160.22 458.69 1144.00L487.96 1114.50 792.91 1419.44L1097.87 1724.37 1296.69 1526.28C1556.45 1267.45 2367.11 456.18 2382.41 439.73C2388.94 432.70 2394.11 426.79 2393.89 426.59C2393.33 426.06 2240.04 404.41 1890.50 355.48C1516.12 303.08 1371.13 282.55 1368.25 281.51C1367.56 281.26 1367.00 279.55 1367.00 277.70C1367.00 270.56 1389.23 121.31 1403.08 35.50C1405.83 18.45 1407.83 3.49 1407.52 2.25C1407.01 0.18 1407.30 0.00 1411.23 0.01C1416.06 0.02 1449.08 3.79 1477.50 7.58C1576.27 20.74 1646.65 30.50 2148.50 100.56C2673.62 173.88 2807.75 192.97 2819.06 196.02C2821.21 196.59 2824.09 198.07 2825.47 199.28C2827.89 201.43 2828.31 204.00 2839.02 281.00C2854.28 390.80 2869.74 501.22 2923.51 884.50C3010.49 1504.57 3024.00 1602.26 3024.00 1611.44C3024.00 1613.83 3023.47 1615.02 3022.25 1615.39C3010.16 1619.05 2768.61 1656.13 2750.00 1657.19C2744.59 1657.49 2744.47 1657.44 2742.80 1654.00C2740.17 1648.61 2738.25 1636.18 2720.48 1509.50C2711.38 1444.60 2683.04 1242.78 2657.50 1061.00C2631.96 879.23 2608.11 709.23 2604.50 683.23C2600.88 657.24 2597.67 635.30 2597.36 634.48C2595.64 630.01 2592.22 632.85 2551.78 672.35C2487.76 734.89 2187.50 1035.21 1726.79 1497.50L1300.26 1925.50 1303.02 1929.00C1304.53 1930.92 1441.71 2068.85 1607.85 2235.50L1909.92 2538.50 1813.71 2634.50C1760.79 2687.30 1714.91 2732.69 1711.75 2735.37L1706.00 2740.25 1683.34 2718.37C1670.89 2706.34 1533.54 2569.05 1378.13 2413.27L1095.57 2130.03 1034.54 2190.80C1000.97 2224.22 872.03 2352.32 748.00 2475.47C623.97 2598.61 491.00 2730.67 452.50 2768.93C275.09 2945.25 198.35 3021.00 197.14 3021.00C196.60 3021.00 152.00 2977.04 98.01 2923.32Z"
  },
  "Scorpion": {
    "viewBox": "0 0 2749 3024",
    "fill": "#0b3d91",
    "d": "M2388.05 3022.09C2385.86 3018.00 2384.91 2988.03 2384.14 2898.75C2383.70 2847.74 2383.02 2805.68 2382.62 2805.29C2381.82 2804.49 2343.79 2803.70 2227.50 2802.06C2098.29 2800.23 2064.09 2799.02 2040.00 2795.41C2025.79 2793.28 1990.10 2785.92 1969.97 2780.97C1879.17 2758.64 1812.65 2723.67 1756.13 2668.56C1672.82 2587.33 1626.40 2480.42 1602.61 2315.00C1596.92 2275.37 1596.32 2258.61 1595.06 2103.00C1594.06 1978.83 1593.68 1893.13 1591.97 1416.00C1590.06 879.65 1588.21 624.50 1585.95 586.50C1582.93 535.54 1573.73 465.79 1563.47 416.01C1548.41 342.89 1530.26 290.42 1501.47 236.73C1493.14 221.20 1489.40 215.64 1487.90 216.56C1485.70 217.92 1438.56 277.60 1416.85 306.50C1350.40 394.97 1288.89 503.24 1238.73 620.00C1198.21 714.31 1164.29 816.67 1135.06 932.82L1127.00 964.85 1127.00 1670.42L1127.00 2376.00 1011.12 2376.00L895.25 2376.00 894.63 2202.75C894.29 2107.46 893.78 1924.65 893.48 1796.50C891.90 1102.82 889.87 675.96 887.97 632.51C885.13 567.75 871.59 463.85 857.56 399.29C850.20 365.39 840.26 328.98 832.61 307.89C820.32 274.00 798.41 224.49 793.91 220.42C790.39 217.23 785.75 221.59 761.36 251.00C681.44 347.34 607.25 464.41 550.98 583.00C507.85 673.88 478.14 751.53 441.35 869.50L429.50 907.50 429.00 1641.50L428.50 2375.50 312.37 2375.75L196.25 2376.01 195.62 2004.25C193.77 917.83 192.66 638.08 190.02 596.00C185.34 521.39 167.63 419.02 146.47 344.22C117.04 240.19 76.81 155.39 15.65 68.50L0.16 46.50 42.33 45.89C139.33 44.49 232.13 45.26 247.68 47.58L251.86 48.21 268.81 77.35C315.44 157.52 342.27 214.31 368.85 289.16C387.25 340.97 412.25 429.05 422.45 478.00C425.41 492.18 426.80 497.00 427.95 497.00C429.23 497.00 434.98 485.39 447.45 457.62C500.59 339.28 557.53 236.71 613.61 158.31C639.86 121.61 675.79 75.07 692.75 55.82C701.59 45.77 702.46 45.07 707.33 44.02C713.22 42.74 925.14 -0.00 925.55 -0.00C925.97 0.00 938.87 16.39 947.19 27.50C977.84 68.43 1014.69 132.86 1039.26 188.50C1063.09 242.47 1085.78 315.60 1102.40 392.00C1108.36 419.41 1110.90 432.71 1117.52 471.01C1123.83 507.56 1125.72 517.12 1126.87 518.27C1127.96 519.36 1133.75 506.64 1146.78 474.50C1181.02 390.09 1218.19 317.92 1268.33 238.50C1302.07 185.05 1348.11 119.74 1389.91 66.03C1397.38 56.43 1403.98 47.94 1404.56 47.18C1405.16 46.40 1412.99 44.31 1422.56 42.37C1450.92 36.62 1579.86 11.53 1607.10 6.45C1636.73 0.92 1633.40 0.39 1643.34 12.32C1650.49 20.89 1670.39 50.88 1683.28 72.50C1764.85 209.35 1806.90 344.23 1817.98 504.50C1820.58 542.05 1822.20 788.18 1824.00 1415.50C1825.80 2040.38 1827.58 2237.11 1832.04 2301.00C1835.06 2344.35 1843.72 2386.18 1856.12 2417.31C1865.66 2441.26 1881.99 2469.17 1898.64 2490.00C1915.32 2510.88 1941.74 2533.75 1965.55 2547.93C2009.18 2573.92 2067.20 2593.23 2127.99 2601.97C2154.10 2605.72 2189.63 2606.90 2328.25 2608.59L2384.00 2609.27 2384.03 2588.89C2384.12 2509.38 2387.03 2384.56 2388.86 2381.29C2389.55 2380.05 2394.84 2384.71 2477.98 2459.89C2646.01 2611.86 2745.43 2703.20 2747.98 2707.96C2748.79 2709.48 2747.59 2711.11 2740.73 2717.77C2707.52 2749.98 2441.98 2983.28 2400.31 3016.85C2395.46 3020.76 2390.95 3023.96 2390.29 3023.98C2389.62 3023.99 2388.61 3023.14 2388.05 3022.09Z"
  },
  "Taureau": {
    "viewBox": "0 0 2894 3024",
    "fill": "#0b3d91",
    "d": "M1394.50 3023.39C1276.46 3017.31 1152.14 2988.43 1056.00 2944.76C1033.16 2934.39 988.22 2912.15 970.50 2902.45C907.49 2867.96 847.98 2825.40 784.00 2769.08C765.78 2753.04 706.19 2694.07 689.89 2675.96C632.88 2612.60 586.93 2549.25 550.28 2483.50C496.74 2387.43 460.44 2280.87 443.13 2169.00C436.98 2129.27 436.04 2113.78 435.32 2040.50C434.45 1952.67 436.27 1915.18 443.49 1871.98C460.50 1770.27 487.46 1685.91 531.51 1596.50C552.03 1554.85 571.83 1520.57 597.15 1482.81C638.08 1421.78 678.02 1373.87 734.14 1318.47C799.95 1253.52 862.75 1204.71 952.50 1148.74C978.93 1132.26 992.00 1123.47 992.00 1122.15C992.00 1120.72 978.04 1113.34 947.48 1098.60C896.96 1074.25 871.25 1060.03 839.56 1038.94C755.78 983.18 693.91 917.01 617.60 801.55C586.68 754.76 562.87 714.52 496.00 596.00C410.02 443.63 393.68 416.46 363.93 376.50C340.87 345.52 323.84 325.74 297.55 299.41C255.62 257.39 222.58 232.92 178.89 211.50C145.60 195.18 118.96 186.84 86.14 182.44C76.35 181.13 30.91 179.18 6.75 179.04L0.00 179.00 0.00 89.50L0.00 0.00 7.25 0.01C23.66 0.02 122.77 3.03 139.00 4.01C181.45 6.56 205.08 10.30 237.50 19.62C361.10 55.16 482.65 152.28 593.81 304.32C631.65 356.08 655.30 394.63 748.51 556.50C815.53 672.91 828.23 694.30 851.48 730.00C904.82 811.92 964.40 881.60 1022.50 930.02C1116.01 1007.94 1221.74 1046.61 1372.50 1058.03C1395.51 1059.78 1465.67 1060.38 1495.50 1059.09C1574.89 1055.66 1625.10 1047.94 1684.24 1030.07C1812.03 991.45 1901.33 923.75 2001.63 789.47C2035.25 744.45 2057.52 708.63 2148.02 554.00C2228.77 416.01 2248.53 383.23 2273.35 346.00C2334.44 254.38 2405.10 173.94 2471.50 120.42C2523.24 78.71 2573.21 49.60 2628.01 29.23C2651.33 20.56 2680.37 12.63 2700.00 9.56C2733.67 4.30 2793.79 1.03 2857.25 1.01L2894.00 1.00 2894.00 90.00L2894.00 179.00 2890.25 179.05C2866.72 179.35 2820.34 181.11 2812.50 182.00C2708.14 193.86 2605.58 267.97 2515.70 396.47C2492.64 429.44 2482.10 447.17 2413.49 568.50C2321.61 730.98 2288.30 786.63 2251.58 839.00C2186.99 931.14 2130.48 987.78 2050.50 1040.57C2020.31 1060.49 2002.04 1070.74 1949.75 1097.07C1923.49 1110.29 1902.00 1121.52 1902.00 1122.03C1902.00 1123.46 1910.86 1129.64 1933.50 1143.99C1986.78 1177.76 2006.01 1190.67 2038.36 1214.40C2177.46 1316.41 2290.00 1448.61 2361.93 1594.50C2450.14 1773.42 2479.25 1972.68 2447.45 2180.00C2419.19 2364.24 2334.28 2535.35 2197.12 2684.47C2183.40 2699.39 2141.60 2741.14 2125.50 2756.02C2015.81 2857.35 1895.10 2929.94 1762.95 2974.04C1683.49 3000.56 1607.52 3015.12 1515.00 3021.56C1493.99 3023.02 1411.64 3024.27 1394.50 3023.39ZM1483.00 2785.00C1552.52 2782.80 1572.24 2780.74 1618.50 2770.83C1750.35 2742.58 1865.90 2682.96 1966.89 2591.07C1982.84 2576.56 2018.08 2541.32 2032.97 2525.00C2087.87 2464.81 2128.50 2403.46 2160.79 2332.00C2197.49 2250.79 2215.55 2176.62 2222.16 2080.00C2223.76 2056.54 2223.78 1986.85 2222.18 1966.00C2212.41 1838.38 2177.85 1730.41 2113.86 1627.61C2059.72 1540.65 1976.14 1452.62 1890.85 1392.74C1807.19 1334.00 1713.70 1294.81 1605.50 1273.14C1560.29 1264.08 1532.01 1261.79 1448.50 1260.43C1373.96 1259.22 1339.69 1262.38 1273.16 1276.61C1163.30 1300.10 1059.24 1348.71 969.65 1418.40C936.10 1444.49 862.01 1517.14 834.41 1551.00C800.15 1593.03 763.94 1650.08 741.77 1696.96C699.18 1786.99 676.87 1875.83 670.92 1979.00C669.59 2002.05 670.20 2066.69 671.94 2087.00C677.78 2155.22 689.80 2214.21 709.86 2273.00C721.04 2305.77 732.09 2331.63 749.38 2365.50C784.20 2433.69 826.39 2491.64 884.00 2550.36C990.58 2659.02 1111.70 2730.54 1246.50 2764.41C1283.36 2773.67 1316.29 2778.99 1376.00 2785.31C1383.77 2786.13 1453.48 2785.93 1483.00 2785.00Z"
  },
  "Verseau": {
    "viewBox": "0 0 3024 2029",
    "fill": "#0b3d91",
    "d": "M2833.68 2018.25C2823.22 1997.78 2804.14 1953.42 2732.69 1783.50C2665.23 1623.05 2642.01 1569.36 2639.36 1567.72C2637.38 1566.50 2606.29 1586.60 2302.50 1785.50C1942.55 2021.16 1937.91 2024.13 1929.27 2024.39C1925.85 2024.49 1925.53 2024.21 1922.77 2018.66C1918.28 2009.63 1895.84 1957.78 1849.34 1849.00C1749.11 1614.50 1729.01 1569.00 1725.65 1569.00C1722.73 1569.00 1607.46 1644.15 1321.50 1832.50C1043.28 2015.74 1024.48 2028.00 1021.54 2028.00C1020.67 2028.00 1018.58 2024.81 1016.46 2020.25C1014.49 2015.99 978.19 1931.50 935.82 1832.50C826.19 1576.40 821.75 1566.41 818.26 1567.72C812.31 1569.95 713.29 1634.45 313.50 1896.49C127.21 2018.59 112.71 2028.00 110.88 2028.00C105.64 2028.00 92.95 2010.65 48.32 1942.50C22.63 1903.27 4.76 1874.78 2.61 1869.63C1.73 1867.50 1.00 1864.31 1.00 1862.54C1.00 1859.46 1.93 1858.70 23.25 1844.48C69.36 1813.73 326.87 1644.19 547.00 1499.67C825.87 1316.58 908.37 1263.00 911.41 1263.00C913.28 1263.00 931.51 1304.47 1032.71 1539.00C1094.00 1681.03 1111.82 1720.80 1114.58 1721.70C1117.17 1722.55 1167.05 1690.26 1454.00 1502.00C1804.72 1271.91 1813.66 1266.09 1820.20 1263.62C1822.11 1262.90 1823.29 1262.89 1824.00 1263.60C1825.41 1265.01 1838.62 1295.66 1914.01 1472.50C1991.40 1654.02 2011.33 1700.47 2017.40 1713.44L2021.96 1723.20 2029.40 1719.18C2047.68 1709.32 2058.28 1702.44 2356.00 1507.00C2681.34 1293.44 2711.59 1273.78 2726.21 1266.33C2732.10 1263.32 2733.40 1262.98 2734.53 1264.13C2736.03 1265.67 2756.85 1314.03 2828.98 1483.50C2928.89 1718.24 3018.37 1929.92 3022.11 1940.37C3023.49 1944.23 3023.48 1944.24 3019.82 1947.41C3017.80 1949.15 3010.52 1953.37 3003.63 1956.78C2976.16 1970.38 2843.49 2029.00 2840.19 2029.00C2839.63 2029.00 2836.70 2024.16 2833.68 2018.25ZM1015.55 754.75C995.51 708.82 970.33 649.92 913.49 516.00C833.88 328.42 824.52 306.67 823.25 306.25C820.48 305.33 768.70 338.54 555.50 478.01C294.13 648.99 186.19 719.22 146.00 744.46C113.33 764.97 109.64 766.49 104.87 761.34C93.88 749.46 0.00 606.34 0.00 601.46C-0.00 599.95 -53.66 635.55 416.00 325.51C834.81 49.05 891.24 12.15 909.93 2.53C913.14 0.88 913.43 0.87 914.59 2.46C916.54 5.12 946.19 73.35 1025.20 257.00C1101.57 434.50 1113.68 462.00 1115.48 462.00C1118.30 462.00 1141.78 446.72 1437.00 252.83C1764.80 37.54 1818.40 2.39 1820.90 1.05C1822.27 0.32 1823.09 0.41 1823.89 1.37C1828.07 6.40 1854.53 66.83 1945.01 278.00C2018.55 449.62 2023.18 460.23 2024.78 460.76C2027.30 461.60 2072.60 432.49 2241.50 321.48C2341.90 255.50 2333.02 261.34 2492.50 156.35C2666.49 41.80 2687.86 27.90 2715.31 11.39C2729.58 2.80 2733.47 1.07 2735.02 2.62C2736.40 4.00 2745.92 25.84 2794.65 139.39C2937.60 472.47 3024.00 677.39 3024.00 683.37C3024.00 685.70 3019.44 689.47 3012.55 692.82C3005.96 696.04 2895.81 744.24 2875.00 753.01C2850.22 763.46 2838.73 767.95 2837.96 767.47C2837.01 766.89 2826.81 742.92 2753.69 569.50C2660.55 348.60 2645.38 313.59 2640.27 307.79C2638.91 306.25 2638.47 306.22 2635.95 307.53C2630.88 310.15 2597.50 331.77 2468.50 416.00C2060.10 682.66 1970.47 740.87 1940.61 758.85C1931.82 764.14 1928.39 765.74 1927.45 764.96C1924.92 762.86 1904.28 715.54 1829.54 540.50C1754.20 364.08 1745.46 343.97 1733.93 320.49C1728.35 309.14 1726.35 305.94 1725.06 306.27C1722.00 307.08 1622.78 372.29 1154.50 681.34C1056.43 746.06 1022.92 768.00 1022.13 768.00C1021.69 768.00 1018.73 762.04 1015.55 754.75Z"
  },
  "Vierge": {
    "viewBox": "0 0 2482 3024",
    "fill": "#0b3d91",
    "d": "M1833.87 3000.22C1791.00 2939.09 1778.63 2918.11 1741.15 2843.00C1718.63 2797.84 1704.69 2767.67 1689.19 2730.50C1675.36 2697.30 1672.39 2691.00 1670.59 2691.00C1668.44 2691.00 1650.20 2699.09 1608.00 2718.77C1553.64 2744.13 1521.97 2757.53 1477.50 2774.00C1385.79 2807.96 1281.05 2835.20 1158.61 2856.94C1146.02 2859.17 1134.89 2861.00 1133.86 2861.00C1132.08 2861.00 1132.00 2859.34 1132.02 2820.25C1132.04 2767.01 1133.74 2681.14 1134.98 2670.22C1135.51 2665.49 1136.53 2661.05 1137.23 2660.35C1137.93 2659.65 1152.00 2655.89 1168.50 2651.99C1274.38 2626.99 1342.34 2607.40 1415.50 2580.80C1466.01 2562.44 1496.58 2549.00 1561.00 2516.85C1604.54 2495.12 1616.70 2488.50 1622.71 2483.29L1625.92 2480.50 1622.44 2454.50C1609.90 2360.82 1608.13 2341.95 1606.01 2279.50C1604.38 2231.30 1603.12 2056.20 1602.51 1793.50C1600.54 935.53 1599.25 661.92 1596.96 620.97C1590.72 509.12 1572.01 399.80 1546.14 324.00C1532.14 282.99 1503.88 221.00 1499.18 221.00C1497.52 221.00 1454.75 271.64 1434.98 297.00C1347.83 408.82 1273.15 548.35 1210.67 716.10C1183.95 787.83 1162.76 855.96 1137.57 951.11L1130.00 979.72 1130.00 1686.86L1130.00 2394.00 1011.00 2394.00L892.00 2394.00 891.96 2166.75C891.87 1702.11 890.02 789.23 889.04 724.00C887.31 609.72 886.09 589.40 876.91 521.00C863.05 417.84 844.17 338.10 819.44 278.27C811.28 258.56 794.91 225.10 792.25 222.71C790.30 220.96 790.11 221.08 783.99 227.71C775.72 236.68 745.83 274.05 729.38 296.00C642.20 412.31 571.52 535.26 511.80 674.50C484.83 737.38 460.18 803.74 434.11 883.62L422.00 920.74 422.00 1657.37L422.00 2394.00 304.67 2394.00L187.33 2394.00 186.67 2100.75C186.30 1939.46 185.99 1663.95 185.97 1488.50C185.93 978.56 184.25 677.94 180.98 592.00C178.87 536.65 175.39 510.14 161.90 447.00C132.72 310.44 94.50 212.81 21.16 87.50C7.20 63.65 -0.18 49.27 0.19 46.66C0.43 45.04 1.46 44.36 4.50 43.82C6.70 43.43 61.06 43.09 125.29 43.06L242.08 43.00 257.40 66.25C289.34 114.73 307.14 147.35 331.47 202.00C366.56 280.81 393.82 366.73 412.07 456.00C418.01 485.04 421.07 498.40 422.02 499.39C423.86 501.30 427.73 493.64 451.01 442.00C520.72 287.41 602.52 154.13 688.06 55.75C694.64 48.19 700.46 42.00 701.00 42.00C701.54 42.00 725.28 37.54 753.74 32.08C782.21 26.63 832.88 17.14 866.35 11.00L927.21 -0.18 930.21 2.66C939.66 11.59 959.65 39.38 977.20 68.00C998.67 103.01 1025.25 154.23 1040.29 189.56C1078.52 279.39 1101.59 363.89 1124.96 499.66C1127.73 515.71 1130.47 530.11 1131.06 531.66C1132.00 534.14 1132.26 534.28 1133.10 532.79C1133.63 531.85 1139.62 516.10 1146.42 497.79C1163.81 450.96 1170.99 433.43 1187.58 397.36C1227.97 309.50 1283.81 217.72 1351.76 127.50C1370.31 102.87 1410.61 51.61 1415.50 46.42L1419.50 42.18 1490.00 29.09C1595.63 9.47 1632.87 3.00 1640.13 3.00C1642.97 3.00 1644.84 3.80 1647.55 6.18C1657.48 14.90 1681.02 49.97 1705.41 92.38C1769.61 204.04 1808.62 317.78 1827.38 448.00C1834.90 500.23 1835.48 515.24 1837.02 700.50C1838.49 877.52 1840.08 1008.91 1840.83 1015.50L1841.52 1021.50 1851.38 995.50C1886.21 903.72 1920.54 824.46 1955.56 755.00C1976.74 712.98 1998.76 674.96 2023.63 637.42C2038.17 615.49 2041.30 611.94 2048.69 609.06C2076.22 598.36 2216.48 547.09 2228.27 543.42C2233.30 541.85 2234.23 541.81 2235.45 543.06C2237.70 545.36 2258.44 580.35 2281.96 621.50C2307.09 665.48 2314.96 679.95 2328.74 707.50C2398.26 846.54 2443.42 989.23 2468.95 1150.50C2479.51 1217.18 2480.70 1235.72 2481.64 1349.00C2482.47 1448.16 2481.03 1480.14 2473.00 1540.50C2453.99 1683.47 2419.42 1808.23 2363.72 1935.00C2354.05 1957.00 2321.63 2022.13 2309.45 2044.00C2258.94 2134.77 2197.83 2223.22 2126.02 2309.50C2107.84 2331.35 2096.63 2343.85 2070.00 2371.97C2029.95 2414.27 1953.33 2490.87 1923.50 2518.45C1900.42 2539.78 1888.96 2551.29 1886.94 2555.18C1885.04 2558.84 1885.05 2558.94 1887.43 2571.68C1895.37 2614.12 1908.25 2656.43 1927.84 2704.50C1962.56 2789.67 2002.07 2855.78 2086.50 2970.00C2115.65 3009.43 2121.85 3018.48 2120.57 3019.77C2120.24 3020.09 2109.07 3020.71 2095.74 3021.14C2068.19 3022.02 1912.05 3024.02 1875.00 3023.97L1850.50 3023.93 1833.87 3000.22ZM1859.10 2309.50C1912.58 2253.42 1958.17 2198.61 1999.67 2140.50C2139.70 1944.43 2220.37 1731.65 2241.94 1501.50C2246.35 1454.40 2246.50 1450.33 2246.50 1375.00C2246.50 1299.78 2246.34 1295.41 2241.98 1248.96C2230.56 1127.56 2203.21 1014.99 2155.74 894.00C2143.68 863.27 2126.55 825.00 2124.85 825.00C2124.36 825.00 2117.52 833.66 2109.65 844.25C2050.22 924.19 2007.13 994.45 1963.54 1082.50C1920.35 1169.76 1890.87 1242.71 1847.92 1368.65L1839.00 1394.80 1839.00 1861.23C1839.00 2117.77 1839.32 2327.98 1839.70 2328.37C1840.09 2328.75 1841.82 2327.59 1843.55 2325.78C1845.29 2323.98 1852.29 2316.65 1859.10 2309.50Z"
  }
};

// Convertir uniquement les petites images de signes de la domitude en
// tracés SVG natifs. La copie du thème destinée aux exports est intacte.
function renderDomitudeSignLabels(svg: string): string {
  return svg.replace(/<image\b[^>]*\/>/gi, (tag) => {
    const href = tag.match(/\s(?:xlink:)?href\s*=\s*(["'])([^"']+)\1/i)?.[2];
    if (!href || /\stransform\s*=/i.test(tag)) return tag;

    let path: string;
    try {
      path = decodeURIComponent(new URL(href, "https://astromap-web.vercel.app").pathname);
    } catch {
      return tag;
    }
    const match = path.match(/^\/(?:glyphes-v1|glyphes)\/Signes_domitude\/([^/]+)\.svg$/);
    if (!match || !Object.prototype.hasOwnProperty.call(SCREEN_DOMITUDE_SIGN_VECTORS, match[1])) {
      return tag;
    }
    const glyph = SCREEN_DOMITUDE_SIGN_VECTORS[match[1]];

    const numericAttr = (name: string) => {
      const match = tag.match(
        new RegExp(`\\s${name}\\s*=\\s*(["'])([^"']+)\\1`, "i")
      );
      return match ? Number(match[2]) : NaN;
    };
    const x = numericAttr("x");
    const y = numericAttr("y");
    const width = numericAttr("width");
    const height = numericAttr("height");
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
      return tag;
    }

    // Même cadrage que preserveAspectRatio="xMidYMid meet", sans SVG
    // imbriqué : les styles responsives de la roue ne peuvent pas l'agrandir.
    const [vx, vy, vw, vh] = glyph.viewBox.split(" ").map(Number);
    const scale = Math.min(width / vw, height / vh);
    const tx = x + (width - vw * scale) / 2 - vx * scale;
    const ty = y + (height - vh * scale) / 2 - vy * scale;

    return (
      `<g transform="translate(${tx} ${ty}) scale(${scale})">` +
      `<path fill="${glyph.fill}" fill-rule="evenodd" d="${glyph.d}" />` +
      "</g>"
    );
  });
}


function readSvgPlanetPositions(host: HTMLDivElement) {
  const positions = new Map<string, SvgPlanetPosition>();

  host.querySelectorAll<SVGGElement>("g.planet[data-planet]").forEach((group) => {
    const name = group.getAttribute("data-planet");
    const image = group.querySelector<SVGImageElement>("image");

    if (!name || !image) return;

    const x = Number(image.getAttribute("x"));
    const y = Number(image.getAttribute("y"));
    const width = Number(image.getAttribute("width"));
    const height = Number(image.getAttribute("height"));

    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height)
    ) {
      return;
    }

    positions.set(name, {
      x: x + width / 2,
      y: y + height / 2,
    });
  });

  return positions;
}


function waitForNextPaint() {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}


export default function AstroMapPage() {
function AstroMapLoader({ isEn }: { isEn: boolean }) {
  return (
    <div className="astromap-loader-overlay" aria-live="polite">
      <div className="astromap-loader-card">
        <div className="astromap-loader-wheel" aria-hidden="true">
          <svg viewBox="0 0 120 120" className="astromap-loader-svg">
            <circle cx="60" cy="60" r="42" className="astromap-loader-ring" />
            <circle cx="60" cy="60" r="28" className="astromap-loader-inner" />

            {Array.from({ length: 12 }).map((_, i) => {
              const angle = (i * Math.PI) / 6;
              const x1 = 60 + Math.cos(angle) * 31;
              const y1 = 60 + Math.sin(angle) * 31;
              const x2 = 60 + Math.cos(angle) * 42;
              const y2 = 60 + Math.sin(angle) * 42;

              return (
                <line
                  key={i}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  className="astromap-loader-tick"
                />
              );
            })}

            <path
              d="M60 18 A42 42 0 0 1 102 60"
              className="astromap-loader-accent"
            />
          </svg>
        </div>

        <div className="astromap-loader-text">
          {isEn ? "Calculating chart…" : "Calcul du thème…"}
        </div>
      </div>
    </div>
  );
}
  const [form, setForm] = useState<PageFormState>(() => {
    const initial = withUiDefaults(createDefaultFormState());

    return {
      ...initial,
      language: getInitialLanguage(),
    };
  });
  const [submittedForm, setSubmittedForm] = useState<PageFormState | null>(null);
  const submittedFormRef = useRef<PageFormState | null>(null);
  const commitSubmittedForm = (next: PageFormState | null) => {
    submittedFormRef.current = next;
    setSubmittedForm(next);
  };
  const [activeTab, setActiveTab] = useState<TabKey>("ecliptic");
  const [cache, setCache] = useState<CacheState>({});
  const [themePayload, setThemePayload] = useState<ChartPayload | null>(null);
  // Phase 4A : associer strictement le thème autorisé à ses paramètres natals.
  // Une fermeture React ancienne ne peut donc pas réutiliser un autre thème.
  const localThemeSnapshotRef = useRef<{ data: ChartPayload; form: AstroFormState } | null>(null);
  const commitThemePayload = (data: ChartPayload, currentForm: AstroFormState) => {
    localThemeSnapshotRef.current = { data, form: { ...currentForm } };
    setThemePayload(data);
  };
  const localAspectsForForm = (currentForm: AstroFormState) => {
    const snapshot = localThemeSnapshotRef.current;
    if (!snapshot || !sameNatalInputs(snapshot.form, currentForm)) return null;
    return tryLocalAspectsSvg(snapshot.data, currentForm.language);
  };
  const localDomitudeForForm = (currentForm: AstroFormState) => {
    const snapshot = localThemeSnapshotRef.current;
    if (!snapshot || !sameNatalInputs(snapshot.form, currentForm)) return null;
    return tryLocalDomitudeSvg(snapshot.data, currentForm.language);
  };
  const localRetForForm = (currentForm: AstroFormState) => {
    const snapshot = localThemeSnapshotRef.current;
    if (!snapshot || !sameNatalInputs(snapshot.form, currentForm)) return null;
    return tryLocalRetSvg(snapshot.data, currentForm.language);
  };
  const localEclipticForForm = (currentForm: AstroFormState) => {
    const snapshot = localThemeSnapshotRef.current;
    if (!snapshot || !sameNatalInputs(snapshot.form, currentForm)) return null;
    return tryLocalEclipticLayout(snapshot.data, currentForm.language);
  };
  const [eclipticLayout, setEclipticLayout] =
    useState<EclipticLayoutPayload | null>(null);
  const [transitsPayload, setTransitsPayload] = useState<ChartPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [showPremiumLoader, setShowPremiumLoader] = useState(false);
  const [isVisualUpdating, setIsVisualUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [coordsLocked, setCoordsLocked] = useState(false);
  const [citySuggestions, setCitySuggestions] = useState<CitySuggestion[]>([]);
  const [showCitySuggestions, setShowCitySuggestions] = useState(false);
  const [dnRecords, setDnRecords] = useState<DnRecord[]>([]);
  const [dnSuggestions, setDnSuggestions] = useState<DnSuggestionItem[]>([]);
  const [showDnSuggestions, setShowDnSuggestions] = useState(false);
  const [dnSource, setDnSource] = useState("");
  const [dnSelectedActive, setDnSelectedActive] = useState(false);
  const [dnBirthSnapshot, setDnBirthSnapshot] = useState<string | null>(null);
  const [currentThemeOwnerTitle, setCurrentThemeOwnerTitle] = useState("");
  const [idStateCache, setIdStateCache] = useState<IdCacheState | null>(null);
  const [selectedPlanet, setSelectedPlanet] = useState<string | null>(null);
  const [selectedOrigin, setSelectedOrigin] = useState<DetailOrigin>("natal");
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [exportKind, setExportKind] = useState<ExportKind>("pdf");
  const [exportBusy, setExportBusy] = useState(false);
  const svgHostRef = useRef<HTMLDivElement | null>(null);
  const autoCalcTimerRef = useRef<number | null>(null);
  const citySelectionRef = useRef(false);
  const immediateAutoCalcRef = useRef(false);
  const computeSeqRef = useRef(0);
  const tabDataRevisionRef = useRef(0);
  const transitDataRevisionRef = useRef(0);
  const autoComputeRunningRef = useRef(false);
  const pendingAutoComputeFormRef = useRef<PageFormState | null>(null);
  const visualUpdateTimerRef = useRef<number | null>(null);
  const spinPreviewActiveRef = useRef(false);
  const spinPreviewBaseFormRef = useRef<PageFormState | null>(null);
  const trialEinsteinLoadedRef = useRef(false);
  const previousPlanetPositionsRef = useRef<Map<string, SvgPlanetPosition>>(
    new Map()
  );
  const previousAnimationTabRef = useRef<string | null>(null);
  const stopVisualUpdatingSoon = useCallback(() => {
    if (visualUpdateTimerRef.current !== null) {
      window.clearTimeout(visualUpdateTimerRef.current);
    }

    visualUpdateTimerRef.current = window.setTimeout(() => {
      setIsVisualUpdating(false);
      visualUpdateTimerRef.current = null;
    }, 120);
  }, []);

  useEffect(() => {
    return () => {
      if (visualUpdateTimerRef.current !== null) {
        window.clearTimeout(visualUpdateTimerRef.current);
      }
    };
  }, []);

  const [identMode, setIdentMode] = useState<IdentMode>("ID");
  const [coordsDisplayMode, setCoordsDisplayMode] =
    useState<CoordsDisplayMode>("DEC");

  const language = form.language;
  const isEn = language === "en";
const params = new URLSearchParams(window.location.search);
const accessParam = params.get("access")?.toLowerCase();
const trialParam = params.get("trial")?.toLowerCase();

const trialMode = trialParam === TRIAL_PERSON;
const fullAccessMode = trialMode ? false : accessParam === "full" || hasFullAccessMode();

  const goPrevTab = () => {
    const currentIndex = TABS.findIndex((tab) => tab.key === activeTab);
    const prevIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    setActiveTab(TABS[prevIndex].key);
  };

  const goNextTab = () => {
    const currentIndex = TABS.findIndex((tab) => tab.key === activeTab);
    const nextIndex = (currentIndex + 1) % TABS.length;
    setActiveTab(TABS[nextIndex].key);
  };


  const leaveDnMode = () => {
    setIdentMode("ID");
    setDnSelectedActive(false);
    setDnSource("");
    setDnSuggestions([]);
    setShowDnSuggestions(false);
    setDnBirthSnapshot(null);
    setCurrentThemeOwnerTitle("");
  };

  const patchForm = (patch: Partial<AstroSidebarForm>) => {
    if (
      trialMode &&
      Object.keys(patch).some(
        (key) =>
          key !== "language" &&
          key !== "transitAspectMode" &&
          key !== "transitPanelExpanded"
      )
    ) {
      return;
    }

    if (identMode === "WORLD" && "name" in patch) {
      setDnSelectedActive(false);
      setDnSource("");
      setDnBirthSnapshot(null);
      setCurrentThemeOwnerTitle("");
      setDnSuggestions([]);
      setShowDnSuggestions(false);
    }

    const mustLeaveDnMode =
      identMode === "WORLD" &&
      [
        "day",
        "month",
        "year",
        "hour",
        "minute",
        "timeRef",
        "cityQuery",
        "latitude",
        "longitude",
        "tz",
      ].some((key) => key in patch);

    if (mustLeaveDnMode) {
      leaveDnMode();

      setForm((prev) => ({
        ...prev,
        ...patch,
        name: "",
      }));

      return;
    }

    setForm((prev) => ({
      ...prev,
      ...patch,
    }));
  };

  useEffect(() => {
    if (identMode !== "WORLD" || !dnBirthSnapshot) return;

    const currentBirthKey = [
      form.day,
      form.month,
      form.year,
      form.hour,
      form.minute,
      form.cityQuery,
      form.latitude,
      form.longitude,
      form.tz,
    ].join("|");

    if (currentBirthKey !== dnBirthSnapshot) {
      leaveDnMode();
      setForm((prev) => ({
        ...prev,
        name: "",
      }));
    }
  }, [
    identMode,
    dnBirthSnapshot,
    form.day,
    form.month,
    form.year,
    form.hour,
    form.minute,
    form.cityQuery,
    form.latitude,
    form.longitude,
    form.tz,
  ]);


  useEffect(() => {
    if (identMode !== "WORLD" || dnSelectedActive) {
      setDnSuggestions([]);
      setShowDnSuggestions(false);
      return;
    }

    const query = form.name.trim();

    if (query.length < 2 || !dnRecords.length) {
      setDnSuggestions([]);
      setShowDnSuggestions(false);
      return;
    }

    const timer = window.setTimeout(() => {
      const matches = searchDnRecords(dnRecords, query);

      const items: DnSuggestionItem[] = matches.map((rec, index) => ({
        id: `dn-${rec.nom}-${rec.prenom}-${rec.dateRaw}-${index}`,
        label: rec.displayName,
        subLabel: buildDnSubLabel(rec),
        record: rec,
      }));

      setDnSuggestions(items);
      setShowDnSuggestions(items.length > 0);
    }, 180);

    return () => {
      window.clearTimeout(timer);
    };
  }, [identMode, dnSelectedActive, form.name, dnRecords]);

useEffect(() => {
  if (citySelectionRef.current) {
    citySelectionRef.current = false;
    return;
  }

  const query = form.cityQuery.trim();

    if (query.length < 2) {
      setCitySuggestions([]);
      setShowCitySuggestions(false);
      return;
    }

    let cancelled = false;

    const timer = window.setTimeout(async () => {
      try {
        const results = await searchCities(query, language);

        if (cancelled) return;

const normalizeCityText = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[-’']/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const qNorm = normalizeCityText(query);

const mapped: CitySuggestion[] = results
  .map((item, index) => {
    const label = item.name || item.display;
    const display = item.display || label;
    const labelNorm = normalizeCityText(label);
    const displayNorm = normalizeCityText(display);

    let score = 0;

    if (labelNorm === qNorm) score += 100;
    if (labelNorm.startsWith(qNorm)) score += 50;
    if (displayNorm.includes(qNorm)) score += 20;
    if (displayNorm.includes("france")) score += 5;

    return {
      id: `${item.name}-${item.lat}-${item.lon}-${index}`,
      label,
      subLabel: display,
      name: label,
      lat: item.lat,
      lon: item.lon,
      tz: item.tz,
      score,
    };
  })
  .filter((item) => item.score > 0)
  .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
  .slice(0, 8);

        setCitySuggestions(mapped);
        setShowCitySuggestions(mapped.length > 0);
      } catch {
        if (!cancelled) {
          setCitySuggestions([]);
          setShowCitySuggestions(false);
        }
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [form.cityQuery, language]);


  const handleToggleIdentMode = useCallback(() => {
    if (identMode === "ID") {
      setIdStateCache({
        name: form.name,
        cityQuery: form.cityQuery,
        latitude: form.latitude,
        longitude: form.longitude,
        tz: form.tz,
      });

      setIdentMode("WORLD");
      setDnSelectedActive(false);
      setDnSource("");
      setDnSuggestions([]);
      setShowDnSuggestions(false);

      setForm((prev) => ({
        ...prev,
        name: "",
      }));
      return;
    }

    setIdentMode("ID");
    setDnSelectedActive(false);
    setDnSource("");
    setDnSuggestions([]);
    setShowDnSuggestions(false);

    setForm((prev) => ({
      ...prev,
      name: idStateCache?.name ?? "",
      cityQuery: idStateCache?.cityQuery ?? prev.cityQuery,
      latitude: idStateCache?.latitude ?? prev.latitude,
      longitude: idStateCache?.longitude ?? prev.longitude,
      tz: idStateCache?.tz ?? prev.tz,
    }));

    const latOk = !!(idStateCache?.latitude || "").trim();
    const lonOk = !!(idStateCache?.longitude || "").trim();
    setCoordsLocked(latOk && lonOk);
  }, [identMode, form, idStateCache]);


  const handleSelectDnSuggestion = useCallback(
    async (item: SidebarSuggestion) => {
      const rec = (item as DnSuggestionItem).record;
      if (!rec) return;

      const [dd = "", mm = "", yyyy = ""] = rec.date ? rec.date.split("-") : [];
      const [hh = "", mi = ""] = rec.time ? rec.time.split(":") : [];

      const nextLat = rec.lat;
      const nextLon = rec.lon;
      const nextCity = [rec.lieu, rec.pays].filter(Boolean).join(", ");

      // Fuseau horaire directement issu de la base DN.
      const finalTz = (rec.fuseau || "").trim();

      // Ne jamais réutiliser le fuseau d'une autre personnalité.
      if (!finalTz) {
        setError(
          language === "en"
            ? `Missing time zone in the DN database for ${nextCity}.`
            : `Fuseau horaire absent dans la base DN pour ${nextCity}.`
        );
        return;
      }

      setCurrentThemeOwnerTitle(
        [rec.prenom, rec.nom].filter(Boolean).join(" ").trim()
      );

      setForm((prev) => ({
        ...prev,
        name: rec.displayName,
        day: dd || prev.day,
        month: mm || prev.month,
        year: yyyy || prev.year,
        hour: hh || prev.hour,
        minute: mi || prev.minute,
        timeRef: "HO",
        cityQuery: nextCity,
        latitude:
          nextLat != null ? formatCoordForMode(nextLat, coordsDisplayMode) : "",
        longitude:
          nextLon != null ? formatCoordForMode(nextLon, coordsDisplayMode) : "",
        tz: finalTz,
      }));

      setCoordsLocked(nextLat != null && nextLon != null);
      setDnSource(language === "en" ? `Source: ${rec.source}` : `Source : ${rec.source}`);
      setDnSelectedActive(true);
      setDnBirthSnapshot(
        [
          dd || "",
          mm || "",
          yyyy || "",
          hh || "",
          mi || "",
          nextCity,
          nextLat != null ? formatCoordForMode(nextLat, coordsDisplayMode) : "",
          nextLon != null ? formatCoordForMode(nextLon, coordsDisplayMode) : "",
          finalTz
        ].join("|")
      );
      setDnSuggestions([]);
      setShowDnSuggestions(false);
    },
    [coordsDisplayMode, language]
  );


  const sidebarForm = useMemo<AstroSidebarForm>(
    () => ({
      name: form.name,
      day: form.day,
      month: form.month,
      year: form.year,
      hour: form.hour,
      minute: form.minute,
      timeRef: form.timeRef,

      cityQuery: form.cityQuery,
      latitude: form.latitude,
      longitude: form.longitude,
      tz: form.tz,

      language: form.language,

      transitDay: form.transitDay,
      transitMonth: form.transitMonth,
      transitYear: form.transitYear,
      transitAspectMode: form.transitAspectMode,
      transitPanelExpanded: form.transitPanelExpanded,
    }),
    [form]
  );

  const autoCalcKey = useMemo(
    () =>
      [
        form.day,
        form.month,
        form.year,
        form.hour,
        form.minute,
        form.timeRef,
        form.latitude,
        form.longitude,
        form.tz,
        form.language,
        form.transitDay,
        form.transitMonth,
        form.transitYear,
        form.transitAspectMode,
      ].join("|"),
    [form]
  );

  const submittedAutoCalcKey = useMemo(() => {
    if (!submittedForm) return "";

    return [
      submittedForm.day,
      submittedForm.month,
      submittedForm.year,
      submittedForm.hour,
      submittedForm.minute,
      submittedForm.timeRef,
      submittedForm.latitude,
      submittedForm.longitude,
      submittedForm.tz,
      submittedForm.language,
      submittedForm.transitDay,
      submittedForm.transitMonth,
      submittedForm.transitYear,
      submittedForm.transitAspectMode,
    ].join("|");
  }, [submittedForm]);

  const loadTab = async (
    tab: TabKey,
    currentForm: AstroFormState,
    force = false
  ) => {
    if (!force && cache[tab]) return;

    // Un chargement natal reste valable si seule la date de transit change.
    const revision = tabDataRevisionRef.current;
    const transitRevision = transitDataRevisionRef.current;
    if (!sameNatalInputs(submittedFormRef.current, currentForm)) return;
    if (tab === "transits" && !sameTransitInputs(submittedFormRef.current, currentForm)) return;

    const themeReq = buildThemeRequestPayload(currentForm);

    if (tab === "interpretation") {
      const html = await getInterpretationHtml(themeReq);
      if (revision !== tabDataRevisionRef.current) return;
      setCache((prev) => ({ ...prev, interpretation: html }));
      return;
    }

if (tab === "transits") {
  const transitReq = buildTransitsRequestPayload(currentForm);

  const result = await getTransitsInteractive(transitReq);
  if (revision !== tabDataRevisionRef.current ||
      transitRevision !== transitDataRevisionRef.current) return;
  setCache((prev) => ({ ...prev, transits: result.transits_svg }));
  setTransitsPayload(result.transit as ChartPayload);

  return;
}

if (tab === "ecliptic") {
  const layout = localEclipticForForm(currentForm) ?? await getEclipticLayout(themeReq);
  if (revision !== tabDataRevisionRef.current) return;

  setEclipticLayout(layout);

  setCache((prev) => ({
    ...prev,
    ecliptic: prev.ecliptic || "__ECLIPTIC_LAYOUT_READY__",
  }));

  return;
}

    // Les positions autorisées sont déjà disponibles : calcul et SVG locaux.
    // Si la comparaison avec Python échoue, retour automatique à l'API.
    const localSvg = tab === "aspects" ? localAspectsForForm(currentForm)
      : tab === "domitude" ? localDomitudeForForm(currentForm)
      : tab === "ret" ? localRetForForm(currentForm) : null;
    const svg = localSvg ?? await getSvgForTab(
      tab as Exclude<TabKey, "interpretation" | "transits">,
      themeReq
    );

    if (revision !== tabDataRevisionRef.current) return;
    setCache((prev) => ({ ...prev, [tab]: svg }));
  };

  const preloadTabs = async (currentForm: AstroFormState, currentTab: TabKey) => {
  const tabsToPreload: TabKey[] = [
    "domitude",
    "ret",
    "aspects",
    "interpretation",
  ].filter((tab) => tab !== currentTab) as TabKey[];

  await Promise.allSettled(
    tabsToPreload.map((tab) => loadTab(tab, currentForm, true))
  );
};

const handleCalculate = async () => {
  const seq = computeSeqRef.current + 1;
  computeSeqRef.current = seq;
  pendingAutoComputeFormRef.current = null;
  if (autoCalcTimerRef.current !== null) {
    window.clearTimeout(autoCalcTimerRef.current);
    autoCalcTimerRef.current = null;
  }

  setError(null);
  setLoading(true);
  setShowPremiumLoader(true);

  try {
    const themeReq = buildThemeRequestPayload(form);
    const natalUnchanged = sameNatalInputs(submittedFormRef.current, form);

    // Calculer dans l'onglet Transits ne doit pas reconstruire le thème natal
    // lorsque ses paramètres sont identiques.
    if (activeTab === "transits" && natalUnchanged) {
      const result = await getTransitsInteractive(buildTransitsRequestPayload(form));
      if (seq !== computeSeqRef.current) return;
      transitDataRevisionRef.current += 1;
      setTransitsPayload(result.transit as ChartPayload);
      setCache((prev) => ({ ...prev, transits: result.transits_svg }));
      setSelectedPlanet(null);
      setSelectedOrigin("transits");
      commitSubmittedForm(form);
      return;
    }

    const fullData = await getThemeFull(themeReq);

    if (seq !== computeSeqRef.current) return;

    const keepTransits = sameNatalInputs(submittedFormRef.current, form) &&
      sameTransitInputs(submittedFormRef.current, form);
    if (!keepTransits) {
      transitDataRevisionRef.current += 1;
      setTransitsPayload(null);
    }
    tabDataRevisionRef.current += 1;
    commitThemePayload(fullData.data as ChartPayload, form);
    setEclipticLayout(tryLocalEclipticLayout(fullData.data, form.language) ?? fullData.ecliptic_layout);
    setCache((prev) => ({
      ...(keepTransits && prev.transits ? { transits: prev.transits } : {}),
      ecliptic: "__ECLIPTIC_LAYOUT_READY__",
      domitude: tryLocalDomitudeSvg(fullData.data, form.language) ?? fullData.domitude_svg,
      ret: tryLocalRetSvg(fullData.data, form.language) ?? fullData.ret_svg,
      aspects: tryLocalAspectsSvg(fullData.data, form.language) ?? fullData.aspects_svg,
      interpretation: fullData.interpretation_html,
    }));
    setSelectedPlanet(null);
    setSelectedOrigin(activeTab === "transits" ? "transits" : "natal");
    commitSubmittedForm(form);

    if (activeTab === "transits") {
      await loadTab("transits", form, true);
    }

    if (seq !== computeSeqRef.current) return;
  } catch (err) {
    if (seq === computeSeqRef.current) {
      setError(err instanceof Error ? err.message : "Erreur inconnue");
    }
  } finally {
    if (seq === computeSeqRef.current) {
      stopVisualUpdatingSoon();

      await waitForNextPaint();
      if (seq === computeSeqRef.current) {
        setLoading(false);
        setShowPremiumLoader(false);
      }
    }
  }
};

  const didAutoCalculateOnMountRef = useRef(false);

  useEffect(() => {
    if (didAutoCalculateOnMountRef.current) return;

    if (trialMode) return;

    didAutoCalculateOnMountRef.current = true;
    immediateAutoCalcRef.current = true;

    window.setTimeout(() => {
      handleCalculate();
    }, 0);
  }, [handleCalculate, trialMode]);

  const runQueuedAutoCompute = useCallback(
    async (requestedForm: PageFormState) => {
      pendingAutoComputeFormRef.current = requestedForm;

      if (autoComputeRunningRef.current) {
        return;
      }

      autoComputeRunningRef.current = true;

      try {
        while (pendingAutoComputeFormRef.current) {
          const nextSubmitted = pendingAutoComputeFormRef.current;
          pendingAutoComputeFormRef.current = null;

          const seq = computeSeqRef.current + 1;
          computeSeqRef.current = seq;

          setError(null);
          setLoading(true);
          setShowPremiumLoader(false);
          setIsVisualUpdating(true);
          // Garder les données précédentes jusqu'à une réponse cohérente.
          try {
            const themeReq = buildThemeRequestPayload(nextSubmitted);
            const natalUnchanged = sameNatalInputs(submittedFormRef.current, nextSubmitted);

            if (natalUnchanged && activeTab !== "transits") {
              // Une date de transit modifiée n'affecte aucun onglet natal.
              if (!sameTransitInputs(submittedFormRef.current, nextSubmitted)) {
                transitDataRevisionRef.current += 1;
                setTransitsPayload(null);
                setCache(withoutTransits);
              }
              commitSubmittedForm(nextSubmitted);
            } else if (activeTab === "transits") {
              const result = await getTransitsInteractive(buildTransitsRequestPayload(nextSubmitted));
              if (seq !== computeSeqRef.current) continue;

              transitDataRevisionRef.current += 1;
              if (natalUnchanged) {
                // Ne modifier ni le thème natal, ni ses SVG, ni son layout.
                setCache((prev) => ({ ...prev, transits: result.transits_svg }));
              } else {
                tabDataRevisionRef.current += 1;
                commitThemePayload(result.data as ChartPayload, nextSubmitted);
                setEclipticLayout(null);
                setCache({ transits: result.transits_svg });
              }
              setTransitsPayload(result.transit as ChartPayload);
              commitSubmittedForm(nextSubmitted);
              if (spinPreviewActiveRef.current) {
                setSelectedOrigin("transits");
              }
            } else if (activeTab === "ecliptic") {
              // 4C3 : la réponse /theme suffit pour reconstruire le layout.
              // Si l'empreinte Python diffère, demander le layout historique.
              const themeJson = await getThemeJson(themeReq);
              if (seq !== computeSeqRef.current) continue;
              const natalData = ((themeJson as any)?.data ?? themeJson) as ChartPayload;
              const layout = tryLocalEclipticLayout(natalData, nextSubmitted.language)
                ?? await getEclipticLayout(themeReq);
              if (seq !== computeSeqRef.current) continue;

              tabDataRevisionRef.current += 1;
              transitDataRevisionRef.current += 1;
              commitThemePayload(natalData, nextSubmitted);
              setEclipticLayout(layout);
              setTransitsPayload(null);
              setCache({ ecliptic: "__ECLIPTIC_LAYOUT_READY__" });
              commitSubmittedForm(nextSubmitted);
            } else {
              // Domitude, RET, Aspects et Interprétation : publier ensemble le thème et le dessin.
              const themeJson = await getThemeJson(themeReq);
              if (seq !== computeSeqRef.current) continue;
              const natalData = ((themeJson as any)?.data ?? themeJson) as ChartPayload;
              const localSvg = activeTab === "aspects"
                ? tryLocalAspectsSvg(natalData, nextSubmitted.language)
                : activeTab === "domitude"
                  ? tryLocalDomitudeSvg(natalData, nextSubmitted.language)
                  : activeTab === "ret"
                    ? tryLocalRetSvg(natalData, nextSubmitted.language)
                    : null;
              const content = activeTab === "interpretation"
                ? await getInterpretationHtml(themeReq)
                : localSvg ?? await getSvgForTab(activeTab, themeReq);
              if (seq !== computeSeqRef.current) continue;

              tabDataRevisionRef.current += 1;
              transitDataRevisionRef.current += 1;
              commitThemePayload(natalData, nextSubmitted);
              setEclipticLayout(null);
              setTransitsPayload(null);
              setCache({ [activeTab]: content });
              commitSubmittedForm(nextSubmitted);
            }
          } catch (err) {
            if (seq === computeSeqRef.current) {
              setError(err instanceof Error ? err.message : "Erreur inconnue");
            }
          } finally {
            if (seq === computeSeqRef.current) {
              stopVisualUpdatingSoon();
              setLoading(false);
            }
          }
        }
      } finally {
        autoComputeRunningRef.current = false;
      }
    },
    [activeTab, loadTab, stopVisualUpdatingSoon]
  );

useEffect(() => {
  if (!submittedForm) return;

  const alreadyReady =
    activeTab === "ecliptic" ? !!eclipticLayout : !!cache[activeTab];

  if (alreadyReady) {
    return;
  }

  let cancelled = false;

  (async () => {
    try {
      setLoading(true);
      await loadTab(activeTab, submittedForm, false);
    } catch (err) {
      if (!cancelled) {
        setError(err instanceof Error ? err.message : "Erreur inconnue");
      }
    } finally {
      if (!cancelled) {
        setLoading(false);
      }
    }
  })();

  return () => {
    cancelled = true;
  };
}, [activeTab, submittedForm, cache, eclipticLayout]);

  useEffect(() => {
    if (!submittedForm) return;
    if (autoCalcKey === submittedAutoCalcKey) return;

    if (autoCalcTimerRef.current !== null) {
      window.clearTimeout(autoCalcTimerRef.current);
    }

const isTransitDateChange =
  submittedForm &&
  (
    form.transitDay !== submittedForm.transitDay ||
    form.transitMonth !== submittedForm.transitMonth ||
    form.transitYear !== submittedForm.transitYear
  );

const isTransitModeChange =
  activeTab === "transits" &&
  submittedForm.transitAspectMode !== form.transitAspectMode;

const delay = isTransitModeChange
  ? 0
  : spinPreviewActiveRef.current
    ? 90
    : isTransitDateChange
      ? 800
      : immediateAutoCalcRef.current
        ? 0
        : 600;

    immediateAutoCalcRef.current = false;

    autoCalcTimerRef.current = window.setTimeout(() => {
      runQueuedAutoCompute({ ...form });
    }, delay);

    return () => {
      if (autoCalcTimerRef.current !== null) {
        window.clearTimeout(autoCalcTimerRef.current);
        autoCalcTimerRef.current = null;
      }
    };
  }, [
    activeTab,
    autoCalcKey,
    submittedAutoCalcKey,
    submittedForm,
    form,
    runQueuedAutoCompute,
  ]);

  useEffect(() => {
    setSelectedOrigin(activeTab === "transits" ? "transits" : "natal");
    setSelectedPlanet(null);
  }, [activeTab]);

  // TN/TT passe maintenant par la même file de recalcul que les dates.
  // Ne pas effacer prématurément le dessin ni modifier submittedForm :
  // il doit toujours correspondre aux données effectivement affichées.
  useEffect(() => {
    if (activeTab !== "transits") return;
    setSelectedPlanet(null);
    setSelectedOrigin("transits");
  }, [activeTab, form.transitAspectMode]);


const handleReset = () => {
  if (trialMode) return;
  
  if (autoCalcTimerRef.current !== null) {
    window.clearTimeout(autoCalcTimerRef.current);
    autoCalcTimerRef.current = null;
  }

  const resetForm = {
    ...withUiDefaults(createDefaultFormState()),
    language: form.language,
  };

  computeSeqRef.current += 1;
  tabDataRevisionRef.current += 1;
  transitDataRevisionRef.current += 1;
  pendingAutoComputeFormRef.current = null;
  setForm(resetForm);
  commitSubmittedForm(null);
  localThemeSnapshotRef.current = null;
  setThemePayload(null);
  setEclipticLayout(null);
  setTransitsPayload(null);
  setCache({});
  setError(null);
  setCoordsLocked(false);
  setCitySuggestions([]);
  setShowCitySuggestions(false);
  setSelectedPlanet(null);
  setSelectedOrigin("natal");
  setActiveTab("ecliptic");
  setIdentMode("ID");
  setDnSource("");
  setDnSelectedActive(false);
  setDnSuggestions([]);
  setShowDnSuggestions(false);
  setCoordsDisplayMode("DEC");

  immediateAutoCalcRef.current = true;
  runQueuedAutoCompute(resetForm);
};

  const buildExportJsonPayload = useMemo(() => {
    if (activeTab === "transits") {
      return {
        active_tab: "transits",
        theme_payload: themePayload,
        transit_payload: transitsPayload,
        transit_aspect_mode: form.transitAspectMode,
        transit_date: {
          day: form.transitDay,
          month: form.transitMonth,
          year: form.transitYear,
        },
     };
    }

    return {
      active_tab: activeTab,
      theme_payload: themePayload,
    };
  }, [
    activeTab,
    themePayload,
    transitsPayload,
    form.transitAspectMode,
    form.transitDay,
    form.transitMonth,
    form.transitYear,
  ]);

  const ensureInterpretationExportAssets = useCallback(async () => {
    if (!submittedForm) {
      throw new Error(
        language === "en"
          ? "No chart available for export."
          : "Aucun thème disponible pour l’export."
      );
    }

    const themeReq = buildThemeRequestPayload(submittedForm);
    const revision = tabDataRevisionRef.current;

    const interpretationPromise = cache.interpretation
      ? Promise.resolve(cache.interpretation)
      : getInterpretationHtml(themeReq);

    const eclipticPromise =
      cache.ecliptic && cache.ecliptic !== "__ECLIPTIC_LAYOUT_READY__"
        ? Promise.resolve(cache.ecliptic)
        : getSvgForTab("ecliptic", themeReq);

    const retPromise = cache.ret
      ? Promise.resolve(cache.ret)
      : (() => {
          const svg = localRetForForm(submittedForm);
          return svg ? Promise.resolve(svg) : getSvgForTab("ret", themeReq);
        })();

    const aspectsPromise = cache.aspects
      ? Promise.resolve(cache.aspects)
      : (() => {
          const svg = localAspectsForForm(submittedForm);
          return svg ? Promise.resolve(svg) : getSvgForTab("aspects", themeReq);
        })();

    const [interpretation, ecliptic, ret, aspects] = await Promise.all([
      interpretationPromise,
      eclipticPromise,
      retPromise,
      aspectsPromise,
    ]);

    if (revision === tabDataRevisionRef.current) {
      setCache((prev) => ({
        ...prev,
        interpretation,
        ecliptic,
        ret,
        aspects,
      }));
    }

    return {
      interpretation,
      ecliptic,
      ret,
      aspects,
    };
  }, [cache, language, submittedForm]);

  const runInterpretationExport = async () => {
    if (activeTab !== "interpretation") {
      setExportDialogOpen(false);
      return;
    }

    try {
      setExportBusy(true);

      const { interpretation, ecliptic, ret, aspects } =
        await ensureInterpretationExportAssets();

      if (exportKind === "txt") {
        const txt = htmlToPlainText(interpretation);
        downloadTextFile(
          "astromap-interpretation.txt",
          txt,
          "text/plain;charset=utf-8"
        );
        setExportDialogOpen(false);
        return;
      }

      if (exportKind === "json") {
        const jsonPayload = {
          active_tab: "interpretation",
          language,
          submitted_form: submittedForm,
          theme_payload: themePayload,
          interpretation_html: interpretation,
          interpretation_text: htmlToPlainText(interpretation),
        };

        downloadTextFile(
          "astromap-interpretation.json",
          JSON.stringify(jsonPayload, null, 2),
          "application/json;charset=utf-8"
        );
        setExportDialogOpen(false);
        return;
      }

      const [eclipticSvg, retSvg, aspectsSvg] = await Promise.all([
        inlineSvgImages(cropSvgViewBox(stripSvgChartTitle(ecliptic))),
        inlineSvgImages(cropSvgViewBox(stripSvgChartTitle(ret))),
        inlineSvgImages(cropSvgViewBox(stripSvgChartTitle(aspects))),
      ]);

      const documentTitle =
        form.name?.trim() ||
        submittedForm?.name?.trim() ||
        (language === "en" ? "Astrological chart" : "Thème astrologique");

      const dateLine = `${submittedForm?.day}/${submittedForm?.month}/${submittedForm?.year} – ${submittedForm?.hour}:${submittedForm?.minute} (${submittedForm?.timeRef}, ${submittedForm?.tz})`;
      const coordsLine = `${submittedForm?.latitude}, ${submittedForm?.longitude}`;

      const printableHtml = buildInterpretationLivrableHtml({
        language,
        documentTitle,
        personName: "",
        dateLine,
        coordsLine,
        interpretationHtml: interpretation,
        eclipticSvg,
        retSvg,
        aspectsSvg,
      });

      openPrintDocument(printableHtml);
      setExportDialogOpen(false);
    } catch (err) {
      setExportDialogOpen(false);
      setError(err instanceof Error ? err.message : "Erreur d’export.");
    } finally {
      setExportBusy(false);
    }
  };

  const handleExport = () => {
    if (trialMode) {
      setError(
        language === "en"
          ? "Trial mode: export is reserved for the full version."
          : "Mode essai : l’export est réservé à la version complète."
      );
      return;
    }

    if (activeTab === "interpretation") {
      if (!submittedForm) return;
      setExportKind("pdf");
      setExportDialogOpen(true);
      return;
    }

    const current = cache[activeTab];
    if (!current) return;

    setExportKind("pdf");
    setExportDialogOpen(true);
  };

  const runGraphicExport = async () => {
let current = cache[activeTab];

if (
  activeTab === "ecliptic" &&
  current === "__ECLIPTIC_LAYOUT_READY__" &&
  submittedForm
) {
  const themeReq = buildThemeRequestPayload(submittedForm);
  const revision = tabDataRevisionRef.current;
  current = await getSvgForTab("ecliptic", themeReq);

  if (revision === tabDataRevisionRef.current) {
    setCache((prev) => ({
      ...prev,
      ecliptic: current,
    }));
  }
}

const exportCurrent = current ? stripSvgChartTitle(current) : "";
const exportCurrentSvg = current ? addSvgFooter(stripSvgChartTitle(current)) : "";

if (!current || activeTab === "interpretation") {
  setExportDialogOpen(false);
  return;
}

    try {
      setExportBusy(true);

      if (exportKind === "svg") {
        downloadTextFile(
          `astromap-${activeTab}.svg`,
          exportCurrentSvg,
          "image/svg+xml;charset=utf-8"
        );
        setExportDialogOpen(false);
        return;
      }

      if (exportKind === "json") {
        downloadTextFile(
          `astromap-${activeTab}.json`,
          JSON.stringify(buildExportJsonPayload, null, 2),
          "application/json;charset=utf-8"
        );
        setExportDialogOpen(false);
        return;
      }

      const svgMarkup = await inlineSvgImages(exportCurrent);

      const documentTitle =
        form.name?.trim() ||
        submittedForm?.name?.trim() ||
        (language === "en" ? "Astrological chart" : "Thème astrologique");

      const dateLine = `${submittedForm?.day}/${submittedForm?.month}/${submittedForm?.year} – ${submittedForm?.hour}:${submittedForm?.minute} (${submittedForm?.timeRef}, ${submittedForm?.tz})`;
      const coordsLine = `${submittedForm?.latitude}, ${submittedForm?.longitude}`;

      const pageTitleMap: Record<string, string> = {
        ecliptic: language === "en" ? "Ecliptic chart" : "Thème écliptique",
        domitude: "Domitude",
        ret: "RET / HP",
        transits: language === "en" ? "Transits" : "Transits",
        aspects: language === "en" ? "Planetary aspects" : "Aspects planétaires",
      };

      const printableHtml = buildGraphicLivrableHtml({
        language,
        documentTitle,
        personName: "",
        dateLine,
        coordsLine,
        pageTitle: pageTitleMap[activeTab] ?? activeTab,
        svgMarkup,
      });

      openPrintDocument(printableHtml);
      setExportDialogOpen(false);
    } catch (err) {
      setExportDialogOpen(false);
      setError(err instanceof Error ? err.message : "Erreur d’export.");
    } finally {
      setExportBusy(false);
    }
  };


  const handleSpinStart = useCallback(() => {
    spinPreviewActiveRef.current = true;
    spinPreviewBaseFormRef.current = form;
  }, [form]);

  const handleSpinEnd = useCallback(() => {
    spinPreviewActiveRef.current = false;
    spinPreviewBaseFormRef.current = null;
    immediateAutoCalcRef.current = true;
    handleCalculate();
  }, [handleCalculate]);


  const currentContent = useMemo(() => {
    const cachedSvg = cache[activeTab] || "";
    const raw = activeTab === "domitude"
      ? renderDomitudeSignLabels(renderDomitudeHouseLabels(cachedSvg))
      : activeTab === "ret" || activeTab === "transits"
        ? renderFastPlanetVariants(cachedSvg, activeTab)
        : cachedSvg;
    const owner = currentThemeOwnerTitle.trim();

    if (!owner) return raw;

    const suffix = ` — ${owner}`;

    return raw
      .replace("Thème écliptique", `Thème écliptique${suffix}`)
      .replace("Ecliptic chart", `Ecliptic chart${suffix}`)
      .replace("Thème de domitude", `Thème de domitude${suffix}`)
      .replace("Domitude chart", `Domitude chart${suffix}`)
      .replace("Thème de transit", `Thème de transit${suffix}`)
      .replace("Transit chart", `Transit chart${suffix}`)
      .replace("Aspects planétaires", `Aspects planétaires${suffix}`)
      .replace("Planetary aspects", `Planetary aspects${suffix}`)
      .replace("RET et Hiérarchie Planétaire", `RET et Hiérarchie Planétaire${suffix}`)
      .replace("RET and Planetary Hierarchy", `RET and Planetary Hierarchy${suffix}`)
      .replace("Lecture du thème astrologique", `Lecture du thème astrologique${suffix}`)
      .replace("Astrological chart reading", `Astrological chart reading${suffix}`);
  }, [cache, activeTab, currentThemeOwnerTitle]);


  useLayoutEffect(() => {
    const host = svgHostRef.current;

    if (!host || activeTab === "interpretation") {
      previousPlanetPositionsRef.current = new Map();
      return;
    }

    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    if (prefersReducedMotion) {
      previousPlanetPositionsRef.current = readSvgPlanetPositions(host);
      return;
    }

    const previous = previousPlanetPositionsRef.current;
    const current = readSvgPlanetPositions(host);

    if (previousAnimationTabRef.current !== activeTab) {
      previousAnimationTabRef.current = activeTab;
      previousPlanetPositionsRef.current = current;
      return;
    }

    if (previous.size === 0) {
      previousPlanetPositionsRef.current = current;
      return;
    }

    host.querySelectorAll<SVGGElement>("g.planet[data-planet]").forEach((group) => {
      const name = group.getAttribute("data-planet");
      if (!name) return;

      const from = previous.get(name);
      const to = current.get(name);

      if (!from || !to) return;

      const dx = from.x - to.x;
      const dy = from.y - to.y;

      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;

      const distance = Math.hypot(dx, dy);

      if (distance > 420) return;

      const duration = Math.min(220, Math.max(80, 80 + distance * 0.18));

      const connectors = Array.from(
        host.querySelectorAll<SVGElement>(".planet-connector")
      ).filter((connector) => connector.getAttribute("data-planet") === name);

      const animatedElements: SVGElement[] = [group, ...connectors];

      animatedElements.forEach((element) => {
        element.getAnimations().forEach((animation) => animation.cancel());

        element.animate(
          [
            { transform: `translate(${dx}px, ${dy}px)` },
            { transform: "translate(0px, 0px)" },
          ],
          {
            duration,
            easing: "cubic-bezier(0.16, 1, 0.3, 1)",
            fill: "none",
          }
        );
      });
    });

    previousPlanetPositionsRef.current = current;
  }, [currentContent, activeTab]);

  const detailsPayload =
    selectedOrigin === "transits" ? transitsPayload : themePayload;

  const availablePlanets = useMemo(
    () => getPlanetNames(detailsPayload),
    [detailsPayload]
  );

  const detailState = useMemo(
    () =>
      buildPlanetDetails(
        detailsPayload,
        selectedPlanet,
        language,
        selectedOrigin
      ),
    [detailsPayload, selectedPlanet, language, selectedOrigin]
  );

  const allPlanetNames = useMemo(() => {
    const out = new Map<string, string>();

    for (const payload of [themePayload, transitsPayload]) {
      for (const p of payload?.planets || []) {
        const raw = String(p?.name || "").trim();
        if (raw) out.set(raw.toLowerCase(), raw);
      }
    }

    return Array.from(out.values());
  }, [themePayload, transitsPayload]);

  const planetMatchers = useMemo(
    () => buildPlanetMatchers(allPlanetNames),
    [allPlanetNames]
  );


  useEffect(() => {
    let cancelled = false;

    loadDnDatabase()
      .then((rows) => {
        if (!cancelled) setDnRecords(rows);
      })
      .catch(() => {
        if (!cancelled) setDnRecords([]);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!trialMode || trialEinsteinLoadedRef.current) return;

    trialEinsteinLoadedRef.current = true;

    const trialForm: PageFormState = {
      ...withUiDefaults(createDefaultFormState()),
      name: "Albert Einstein",
      day: "14",
      month: "03",
      year: "1879",
      hour: "11",
      minute: "30",
      timeRef: "HO",
      cityQuery: "Ulm, Allemagne",
      latitude: "48.3984",
      longitude: "9.9916",
      tz: "Europe/Berlin",
      language: getInitialLanguage(),
    };

    setIdentMode("WORLD");
    setCurrentThemeOwnerTitle("Albert Einstein");
    setDnSource(language === "en" ? "Trial chart" : "Thème d’essai");
    setDnSelectedActive(true);
    setCoordsLocked(true);
    setForm(trialForm);

    immediateAutoCalcRef.current = true;
    runQueuedAutoCompute(trialForm);
  }, [trialMode, language, runQueuedAutoCompute]);

  useEffect(() => {
    const host = svgHostRef.current;
    if (!host || !currentContent) return;

    const clickableNodes: HTMLElement[] = [];
    const allNodes = Array.from(
      host.querySelectorAll("g.planet[data-planet], g.natal_planet[data-planet], g.transit_planet[data-planet], g.domitude_planet[data-planet]")
    );

    for (const node of allNodes) {
      const match = findPlanetFromSvgTarget(node, planetMatchers, activeTab);
      if (!match) continue;

      const el = node as HTMLElement;
      el.style.cursor = "pointer";
      el.setAttribute("data-clickable-planet", "1");
      clickableNodes.push(el);
    }

    const onClick = (event: Event) => {
const target = event.target as Element | null;

const planetNode = target?.closest(
  "g.planet[data-planet], g.natal_planet[data-planet], g.transit_planet[data-planet], g.domitude_planet[data-planet]"
) as Element | null;

const match = findPlanetFromSvgTarget(planetNode, planetMatchers, activeTab);

      if (match) {
        setSelectedPlanet(match.planet);
        setSelectedOrigin(match.origin);
        return;
      }

      if (activeTab === "transits") {
        const fallbackPlanet = findTransitPlanetByPackedFallback({
          host,
          event: event as MouseEvent,
          themePayload,
          transitsPayload,
        });

        if (fallbackPlanet) {
          setSelectedPlanet(fallbackPlanet);
          setSelectedOrigin("transits");
        }
      }
    };

    host.addEventListener("click", onClick);

    return () => {
      host.removeEventListener("click", onClick);
      clickableNodes.forEach((el) => {
        el.style.cursor = "";
        el.removeAttribute("data-clickable-planet");
      });
    };
  }, [currentContent, planetMatchers, activeTab, themePayload, transitsPayload]);

  const showDetails =
    !!submittedForm &&
    (activeTab === "ecliptic" ||
      activeTab === "domitude" ||
      activeTab === "transits");

  const applyTkInterpretationStyles = (html: string) => {
    if (!html) return html;

    const replacement = `<style>
          html, body {
            margin: 0;
            padding: 0;
            background: #fff;
            color: #000;
            font-family: Helvetica, Arial, sans-serif;
            height: 100%;
            min-height: 100%;
          }

          body {
            overflow-y: auto;
          }

.wrap {
  max-width: none;
  margin: 0 auto;
  padding: 8mm 48mm 12mm 48mm;
  box-sizing: border-box;
  min-height: 100%;
}

@media (max-width: 768px) {
  .wrap {
    padding: 18px 18px 28px 18px;
  }

  .page-title {
    font-size: 24px;
    line-height: 1.15;
    margin-bottom: 28px;
  }

  .p {
    font-size: 16px;
    line-height: 1.45;
    text-align: left;
  }
}

          .page-title {
            font-size: 18pt;
            font-weight: 700;
            color: #1f4fa3;
            text-align: center;
            margin: 0 0 56px 0;
          }

          .section {
            font-size: 14pt;
            font-weight: 700;
            color: #1f3a5f;
            margin: 34px 0 18px 0;
          }

          .bold {
            font-size: 11pt;
            font-weight: 700;
            color: #2b4c7e;
            margin: 0 0 10px 0;
          }

          .bold-soft {
            font-size: 10pt;
            font-weight: 700;
            color: #333;
            margin: 0 0 10px 0;
          }

          .bold-nogap {
            font-size: 11pt;
            font-weight: 700;
            color: #2b4c7e;
            margin: 0 0 5px 0;
          }

          .p {
            font-size: 10pt;
            line-height: 14pt;
            margin: 0 0 14pt 0;
            text-align: justify;
            white-space: pre-line;
            color: #000;
          }
          </style>`;

    return html.replace(/<style>[\s\S]*?<\/style>/i, replacement);
  };

  const interpretationDoc = useMemo(() => {
    const raw =
      activeTab === "interpretation" && currentContent
        ? applyTkInterpretationStyles(currentContent)
        : currentContent;

    const owner = currentThemeOwnerTitle.trim();
    if (!owner) return raw;

    const suffix = ` — ${owner}`;

    return raw
      .replace(
        /(<div class="page-title">)Lecture du thème astrologique(<\/div>)/i,
        `$1Lecture du thème astrologique${suffix}$2`
      )
      .replace(
        /(<div class="page-title">)Astrological Chart Reading(<\/div>)/i,
        `$1Astrological Chart Reading${suffix}$2`
      );
  }, [activeTab, currentContent, currentThemeOwnerTitle]);

  return (
    <div className="astromap-app">
      <div className="astromap-sidebar-shell">
        <AstroSidebar
          form={sidebarForm}
          activeTab={activeTab}
          identMode={identMode}
          dnSource={dnSource}
          coordsLocked={coordsLocked}
          coordsDisplayMode={coordsDisplayMode}
          locked={trialMode}
          trialMode={trialMode}
          showDnSuggestions={showDnSuggestions}
          dnSuggestions={dnSuggestions}
          showCitySuggestions={showCitySuggestions}
          onCloseCitySuggestions={() => setShowCitySuggestions(false)}
          citySuggestions={citySuggestions}
          cityHint={isEn ? "Assisted entry" : "Saisie assistée"}
          onFormChange={patchForm}
          onToggleIdentMode={handleToggleIdentMode}

          onToggleTimeRef={() => {
            const leaveDn = identMode === "WORLD";

            if (leaveDn) {
              leaveDnMode();
            }

            setForm((prev) => {
              const next = toggleDisplayedTimeRef(prev);
              return leaveDn ? { ...next, name: "" } : next;
            });
          }}

          onToggleCoordsDisplay={() => {
            const leaveDn = identMode === "WORLD";

            if (leaveDn) {
              leaveDnMode();
            }

            const nextMode: CoordsDisplayMode =
              coordsDisplayMode === "DEC" ? "DMS" : "DEC";

            setForm((prev) => {
              const next = convertCoordsDisplay(prev, nextMode);
              return leaveDn ? { ...next, name: "" } : next;
            });

            setCoordsDisplayMode(nextMode);
          }}

          onToggleTransitPanel={() =>
            patchForm({
              transitPanelExpanded: !sidebarForm.transitPanelExpanded,
            })
          }
          onShiftNatalDate={(part, step) => {
            if (!spinPreviewActiveRef.current) {
              immediateAutoCalcRef.current = true;
            }
            const leaveDn = identMode === "WORLD";

            if (leaveDn) {
              leaveDnMode();
            }

            setForm((prev) => {
              const next = shiftDatePart(prev, part, step);
              return leaveDn ? { ...next, name: "" } : next;
            });
          }}
          onShiftNatalTime={(part, step) => {
            if (!spinPreviewActiveRef.current) {
              immediateAutoCalcRef.current = true;
            }
            const leaveDn = identMode === "WORLD";

            if (leaveDn) {
              leaveDnMode();
            }

            setForm((prev) => {
              const next = shiftTimePart(prev, part, step);
              return leaveDn ? { ...next, name: "" } : next;
            });
          }}
onShiftTransitDate={(part, step) => {
  if (!spinPreviewActiveRef.current) {
    immediateAutoCalcRef.current = true;
  }
  setForm((prev) => shiftDatePart(prev, part, step));
}}
          onCompute={handleCalculate}
          onReset={handleReset}
          onExport={handleExport}
          onSelectDnSuggestion={handleSelectDnSuggestion}
onSelectCitySuggestion={(item) => {
  citySelectionRef.current = true;

  const city = item as CitySuggestion;

  setForm((prev) => ({
    ...prev,
    cityQuery: city.name,
    latitude: String(city.lat),
    longitude: String(city.lon),
    tz: city.tz,
  }));

  setCoordsLocked(true);
  setCitySuggestions([]);
  setShowCitySuggestions(false);
}}
        />
      </div>

        <main
          className="astromap-main"
          style={
            activeTab === "interpretation"
              ? {
                  display: "flex",
                  flexDirection: "column",
                  height: "100vh",
                  minHeight: 0,
                }
              : undefined
          }
        >
        <div className="astromap-tabs">
          {TABS.map((tab) => (
            <Tooltip
              key={tab.key}
              tipKey={`tab_${tab.key}` as const}
              lang={form.language}
              variant="tab"
            >
              <button
                type="button"
                className={`astromap-tab ${
                  activeTab === tab.key ? "astromap-tab--active" : ""
                }`}
                onClick={() => setActiveTab(tab.key)}
              >
                {isEn ? tab.en : tab.fr}
              </button>
            </Tooltip>
          ))}

          <button
            type="button"
            className="astromap-tab"
            style={{ marginLeft: "auto" }}
            onClick={async () => {
              try {
                await fetch("https://geoastro.org/api/auth/logout", {
                  method: "POST",
                  credentials: "include",
                });
              } finally {
                window.localStorage.removeItem("geoastro_astromap_access");
                window.location.href = "https://geoastro.org/";
              }
            }}
          >
            {isEn ? "Log out" : "Déconnexion"}
          </button>
        </div>

        <div
          className="astromap-stage"
          style={
            activeTab === "interpretation"
              ? {
                  flex: 1,
                  minHeight: 0,
                }
              : undefined
          }
        >
        <div
          className="astromap-canvas-host"
          style={
            activeTab === "interpretation"
              ? {
                  height: "100%",
                  minHeight: 0,
                }
              : undefined
          }
        >
        <div
          className="gm-main-grid"
          style={
            activeTab === "interpretation"
              ? {
                  height: "100%",
                  minHeight: 0,
                }
              : undefined
          }
        >
        <div
          className="gm-result-wrap"
          style={
            activeTab === "interpretation"
              ? {
                  display: "flex",
                  flexDirection: "column",
                  height: "100%",
                  minHeight: 0,
                }
              : undefined
          }
        >
          {showDetails && (
            <DetailsPanel
              language={language}
              selectedPlanet={selectedPlanet}
              details={detailState}
            />
          )}

          {error && (
            <div style={{ padding: 16, color: "#b91c1c" }}>{error}</div>
          )}

          {!submittedForm && !error && !loading && (
            <div style={{ padding: 16, color: "#6b7280" }}>
              {isEn
                ? "Fill the sidebar and click Compute."
                : "Renseignez la sidebar puis cliquez sur Calculer."}
            </div>
          )}

          {showPremiumLoader && <AstroMapLoader isEn={isEn} />}

          {!!submittedForm &&
            !error &&
            activeTab !== "interpretation" &&
(activeTab === "ecliptic" ? !!eclipticLayout : !!currentContent) &&
((activeTab === "ecliptic" && eclipticLayout) ? (
              <div
                ref={svgHostRef}
className={`gm-svg-panel gm-svg-panel--${activeTab} astromap-chart-fade-in ${
  isVisualUpdating ? "gm-svg-panel--updating" : ""
}`}
              >
                <EclipticChart
                  layout={eclipticLayout}
                  ownerName={currentThemeOwnerTitle}
                />
              </div>
            ) : (
              <div
                ref={svgHostRef}
className={`gm-svg-panel gm-svg-panel--${activeTab} astromap-chart-fade-in ${
  isVisualUpdating ? "gm-svg-panel--updating" : ""
}`}
                dangerouslySetInnerHTML={{ __html: currentContent }}
              />
            ))}

          {!!submittedForm &&
            !error &&
            activeTab === "interpretation" &&
            !!currentContent && (
              <iframe
                title="interpretation"
                className="gm-interpretation-frame"
                srcDoc={interpretationDoc}
                style={{
                  width: "100%",
                  height: "100%",
                  flex: 1,
                  minHeight: 0,
                  display: "block",
                  border: "none",
                  background: "#ffffff",
                }}
              />
            )}

          {!submittedForm &&
            !error &&
            activeTab === "interpretation" &&
            !currentContent && (
              <iframe
                title="interpretation"
                className="gm-interpretation-frame"
                srcDoc={interpretationDoc}
                style={{
                  width: "100%",
                  height: "100%",
                  flex: 1,
                  minHeight: 0,
                  display: "block",
                  border: "none",
                  background: "#ffffff",
                }}
              />
            )}

          <div className="astromap-nav-arrows">
            <Tooltip
              tipKey="nav_prev"
              lang={form.language}
            >
              <button
                type="button"
                className="astromap-nav-arrow astromap-nav-arrow--left"
                onClick={goPrevTab}
                aria-label={isEn ? "Previous tab" : "Onglet précédent"}
              >
                ❮
              </button>
            </Tooltip>

            <Tooltip
              tipKey="nav_next"
              lang={form.language}
            >
              <button
                type="button"
                className="astromap-nav-arrow astromap-nav-arrow--right"
                onClick={goNextTab}
                aria-label={isEn ? "Next tab" : "Onglet suivant"}
              >
                ❯
              </button>
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  </div>
        <div
          style={{
            height: 22,
            textAlign: "center",
            fontSize: 12,
            color: "#6b7280",
            lineHeight: "22px",
            background: "var(--astromap-ui-bg)",
            borderTop: "1px solid #c9c9c9",
          }}
        >
          © 2025 GéoAstro – AstroMap v1.0
        </div>  
      </main>

{exportDialogOpen ? (
  <div
    onClick={() => {
      if (!exportBusy) setExportDialogOpen(false);
    }}
    style={{
      position: "fixed",
      inset: 0,
      background: "rgba(0,0,0,0.18)",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      zIndex: 1000,
    }}
  >
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        width: 320,
        background: "#f8f8f5",
        border: "1px solid #bfc3c7",
        boxShadow: "0 8px 24px rgba(0,0,0,0.18)",
        padding: 14,
        fontSize: 14,
      }}
    >
      <div style={{ marginBottom: 12, fontWeight: 600 }}>
        {language === "en" ? "Export" : "Exporter"}
      </div>

      <div style={{ marginBottom: 10 }}>
        {language === "en"
          ? "What do you want to export?"
          : "Que voulez-vous exporter ?"}
      </div>

      {activeTab === "interpretation" ? (
        <>
          <label style={{ display: "block", marginBottom: 8 }}>
            <input
              type="radio"
              name="astromap-export-kind"
              checked={exportKind === "pdf"}
              onChange={() => setExportKind("pdf")}
            />{" "}
            {language === "en" ? "PDF document" : "Document PDF"}
          </label>

          <label style={{ display: "block", marginBottom: 8 }}>
            <input
              type="radio"
              name="astromap-export-kind"
              checked={exportKind === "txt"}
              onChange={() => setExportKind("txt")}
            />{" "}
            {language === "en" ? "Text (TXT)" : "Texte (TXT)"}
          </label>

          <label style={{ display: "block", marginBottom: 8 }}>
            <input
              type="radio"
              name="astromap-export-kind"
              checked={exportKind === "json"}
              onChange={() => setExportKind("json")}
            />{" "}
            {language === "en" ? "JSON data" : "Données JSON"}
          </label>
        </>
      ) : (
        <>
          <label style={{ display: "block", marginBottom: 8 }}>
            <input
              type="radio"
              name="astromap-export-kind"
              checked={exportKind === "pdf"}
              onChange={() => setExportKind("pdf")}
            />{" "}
            {language === "en" ? "PDF document" : "Document PDF"}
          </label>

          <label style={{ display: "block", marginBottom: 8 }}>
            <input
              type="radio"
              name="astromap-export-kind"
              checked={exportKind === "svg"}
              onChange={() => setExportKind("svg")}
            />{" "}
            {language === "en" ? "SVG image" : "Image SVG"}
          </label>

          <label style={{ display: "block", marginBottom: 8 }}>
            <input
              type="radio"
              name="astromap-export-kind"
              checked={exportKind === "json"}
              onChange={() => setExportKind("json")}
            />{" "}
            {language === "en" ? "JSON data" : "Données JSON"}
          </label>
        </>
      )}

      <div
        style={{
          display: "flex",
          justifyContent: "flex-end",
          gap: 8,
          marginTop: 14,
        }}
      >
        <button
          type="button"
          onClick={() => setExportDialogOpen(false)}
          disabled={exportBusy}
        >
          {language === "en" ? "Cancel" : "Annuler"}
        </button>

        <button
          type="button"
          onClick={
            activeTab === "interpretation"
              ? runInterpretationExport
              : runGraphicExport
          }
          disabled={exportBusy}
        >
          {exportBusy
            ? language === "en"
              ? "Preparing…"
              : "Préparation…"
            : language === "en"
            ? "Export"
            : "Exporter"}
        </button>
      </div>
    </div>
  </div>
) : null}
  </div>
);
}
