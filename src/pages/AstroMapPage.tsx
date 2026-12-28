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
  getThemeInteractive,
  getThemeFull,
  getTransitsJson,
  getSvgForTab,
  getInterpretationHtml,
  getTransitsSvg,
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
  const [activeTab, setActiveTab] = useState<TabKey>("ecliptic");
  const [cache, setCache] = useState<CacheState>({});
  const [themePayload, setThemePayload] = useState<ChartPayload | null>(null);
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
  const autoComputeRunningRef = useRef(false);
  const pendingAutoComputeFormRef = useRef<AstroFormState | null>(null);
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

    // Ignorer un chargement d’onglet devenu obsolète après un nouveau thème.
    const revision = tabDataRevisionRef.current;

    const themeReq = buildThemeRequestPayload(currentForm);

    if (tab === "interpretation") {
      const html = await getInterpretationHtml(themeReq);
      if (revision !== tabDataRevisionRef.current) return;
      setCache((prev) => ({ ...prev, interpretation: html }));
      return;
    }

if (tab === "transits") {
  const transitReq = buildTransitsRequestPayload(currentForm);

  const [svg, json] = await Promise.all([
    getTransitsSvg(transitReq),
    getTransitsJson(transitReq),
  ]);
  if (revision !== tabDataRevisionRef.current) return;

  const root = (json as any)?.data ?? (json as any);
  const transitPart = root?.transit ?? root;

  setCache((prev) => ({ ...prev, transits: svg }));
  setTransitsPayload(transitPart as ChartPayload);

  return;
}

if (tab === "ecliptic") {
  const layout = await getEclipticLayout(themeReq);
  if (revision !== tabDataRevisionRef.current) return;

  setEclipticLayout(layout);

  setCache((prev) => ({
    ...prev,
    ecliptic: prev.ecliptic || "__ECLIPTIC_LAYOUT_READY__",
  }));

  return;
}

    const svg = await getSvgForTab(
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

  setError(null);
  setLoading(true);
  setShowPremiumLoader(true);

  try {
    const themeReq = buildThemeRequestPayload(form);
    const fullData = await getThemeFull(themeReq);

    if (seq !== computeSeqRef.current) return;

    tabDataRevisionRef.current += 1;
    setThemePayload(fullData.data as ChartPayload);
    setTransitsPayload(null);
    setEclipticLayout(fullData.ecliptic_layout);
    setCache({
      ecliptic: "__ECLIPTIC_LAYOUT_READY__",
      domitude: fullData.domitude_svg,
      ret: fullData.ret_svg,
      aspects: fullData.aspects_svg,
      interpretation: fullData.interpretation_html,
    });
    setSelectedPlanet(null);
    setSelectedOrigin(activeTab === "transits" ? "transits" : "natal");
    setSubmittedForm(form);

    if (activeTab === "transits") {
      await loadTab("transits", form, true);
    }

    if (seq !== computeSeqRef.current) return;
  } catch (err) {
    setError(err instanceof Error ? err.message : "Erreur inconnue");
  } finally {
    if (seq === computeSeqRef.current) {
      stopVisualUpdatingSoon();

      await waitForNextPaint();
      setLoading(false);
      setShowPremiumLoader(false);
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
    async (requestedForm: AstroFormState) => {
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
          setIsVisualUpdating(true);
          // Sur l’écliptique, garder le thème précédent jusqu’à réception
          // des nouvelles données ET de leur géométrie.
          if (activeTab !== "ecliptic") {
            setCache((prev) => {
              const next: CacheState = {};
              if (activeTab === "transits" && prev.transits) {
                next.transits = prev.transits;
              }
              return next;
            });
            setEclipticLayout(null);
            if (activeTab !== "transits") {
              setTransitsPayload(null);
            }
          }

          try {
            const themeReq = buildThemeRequestPayload(nextSubmitted);

            if (activeTab === "ecliptic") {
              const result = await getThemeInteractive(themeReq);
              if (seq !== computeSeqRef.current) return;

              // Un résultat cohérent pour les détails, le dessin et la date.
              // Les autres onglets seront rechargés pour ce nouveau thème.
              tabDataRevisionRef.current += 1;
              setThemePayload(result.data as ChartPayload);
              setEclipticLayout(result.ecliptic_layout);
              setTransitsPayload(null);
              setCache({ ecliptic: "__ECLIPTIC_LAYOUT_READY__" });
              setSubmittedForm(nextSubmitted);
            } else {
              const themeJson = await getThemeJson(themeReq);
              const root = (themeJson as any)?.data ?? themeJson;
              if (seq !== computeSeqRef.current) return;
              setThemePayload(root as ChartPayload);

              if (spinPreviewActiveRef.current && activeTab === "transits") {
                await loadTab("transits", nextSubmitted, true);
                if (seq !== computeSeqRef.current) return;
                setSubmittedForm(nextSubmitted);
                setSelectedOrigin("transits");
              } else {
                await loadTab(activeTab, nextSubmitted, true);
                if (seq !== computeSeqRef.current) return;
                setSubmittedForm(nextSubmitted);
              }
            }
          } catch (err) {
            setError(err instanceof Error ? err.message : "Erreur inconnue");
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

const delay = spinPreviewActiveRef.current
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

  useEffect(() => {
    if (activeTab !== "transits") return;
    if (!submittedForm) return;
    if (submittedForm.transitAspectMode === form.transitAspectMode) return;

    setError(null);
    setSelectedPlanet(null);
    setSelectedOrigin("transits");
    setTransitsPayload(null);

    setCache((prev) => {
      const next = { ...prev };
      delete next.transits;
      return next;
    });

    setSubmittedForm((prev) =>
      prev ? { ...prev, transitAspectMode: form.transitAspectMode } : prev
    );
  }, [activeTab, form.transitAspectMode, submittedForm]);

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

  setForm(resetForm);
  setSubmittedForm(null);
  setThemePayload(null);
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

    const interpretationPromise = cache.interpretation
      ? Promise.resolve(cache.interpretation)
      : getInterpretationHtml(themeReq);

    const eclipticPromise =
      cache.ecliptic && cache.ecliptic !== "__ECLIPTIC_LAYOUT_READY__"
        ? Promise.resolve(cache.ecliptic)
        : getSvgForTab("ecliptic", themeReq);

    const retPromise = cache.ret
      ? Promise.resolve(cache.ret)
      : getSvgForTab("ret", themeReq);

    const aspectsPromise = cache.aspects
      ? Promise.resolve(cache.aspects)
      : getSvgForTab("aspects", themeReq);

    const [interpretation, ecliptic, ret, aspects] = await Promise.all([
      interpretationPromise,
      eclipticPromise,
      retPromise,
      aspectsPromise,
    ]);

    setCache((prev) => ({
      ...prev,
      interpretation,
      ecliptic,
      ret,
      aspects,
    }));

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
  current = await getSvgForTab("ecliptic", themeReq);

  setCache((prev) => ({
    ...prev,
    ecliptic: current,
  }));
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
      ? renderDomitudeHouseLabels(cachedSvg)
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
