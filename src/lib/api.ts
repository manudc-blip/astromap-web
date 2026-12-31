import { tryLocalTransitsSvg } from "./localTransits";
import type {
  CitySearchItem,
  ThemeRequestPayload,
  ThemeResponsePayload,
  TransitsRequestPayload,
  TabKey,
} from "../types/astromap";

export type EclipticLayoutPayload = {
  ok: boolean;
  width: number;
  height: number;
  viewBox: string;
  asset_base_url: string;
  language: string;
  transform: {
    center_dx: number;
    center_dy: number;
  };
  planets: Array<Record<string, any>>;
  signs: Array<Record<string, any>>;
  houses: Array<Record<string, any>>;
  axes: Record<string, any>;
  aspect_lines_svg: string[];
};

export type ThemeFullPayload = {
  data: ThemeResponsePayload["data"];
  ecliptic_layout: EclipticLayoutPayload;
  domitude_svg: string;
  ret_svg: string;
  aspects_svg: string;
  interpretation_html: string;
};

export type ThemeInteractivePayload = Pick<ThemeFullPayload, "data" | "ecliptic_layout">;
export type ThemeDomitudeInteractivePayload = Pick<ThemeFullPayload, "data" | "domitude_svg">;

export type TransitsInteractivePayload = {
  data: ThemeResponsePayload["data"];
  transit: Record<string, unknown>;
  transits_svg: string;
};

const API_BASE = (import.meta.env.VITE_ASTROMAP_API_BASE || "http://localhost:8000").replace(/\/+$/, "");

// Les glyphes statiques sont des copies exactes des originaux de l’API.
// Dossier versionné : ne pas modifier ses fichiers sans changer de version.
const REMOTE_GLYPH_ROOT = "https://astromap-api-production.up.railway.app/glyphes";
const LOCAL_GLYPH_DIRECTORY = "/glyphes-v1";
const LOCAL_GLYPH_FILES = new Set<string>([
  "Aspects/Carré.svg",
  "Aspects/Conjonction.svg",
  "Aspects/Opposition.svg",
  "Aspects/Sextile.svg",
  "Aspects/Trigone.svg",
  "Axes/AS.svg",
  "Axes/DS.svg",
  "Axes/FC.svg",
  "Axes/IC.svg",
  "Axes/MC.svg",
  "Maisons/Maison 1.svg",
  "Maisons/Maison 10.svg",
  "Maisons/Maison 11.svg",
  "Maisons/Maison 12.svg",
  "Maisons/Maison 2.svg",
  "Maisons/Maison 3.svg",
  "Maisons/Maison 4.svg",
  "Maisons/Maison 5.svg",
  "Maisons/Maison 6.svg",
  "Maisons/Maison 7.svg",
  "Maisons/Maison 8.svg",
  "Maisons/Maison 9.svg",
  "Planetes/Jupiter.svg",
  "Planetes/Jupiter_blanc.svg",
  "Planetes/Jupiter_noir.svg",
  "Planetes/Jupiter_transit.svg",
  "Planetes/Lune.svg",
  "Planetes/Lune_blanc.svg",
  "Planetes/Lune_noir.svg",
  "Planetes/Lune_transit.svg",
  "Planetes/Mars.svg",
  "Planetes/Mars_blanc.svg",
  "Planetes/Mars_noir.svg",
  "Planetes/Mars_transit.svg",
  "Planetes/Mercure.svg",
  "Planetes/Mercure_blanc.svg",
  "Planetes/Mercure_noir.svg",
  "Planetes/Mercure_transit.svg",
  "Planetes/Neptune.svg",
  "Planetes/Neptune_blanc.svg",
  "Planetes/Neptune_noir.svg",
  "Planetes/Neptune_transit.svg",
  "Planetes/Pluton.svg",
  "Planetes/Pluton_blanc.svg",
  "Planetes/Pluton_noir.svg",
  "Planetes/Pluton_transit.svg",
  "Planetes/Saturne.svg",
  "Planetes/Saturne_blanc.svg",
  "Planetes/Saturne_noir.svg",
  "Planetes/Saturne_transit.svg",
  "Planetes/Soleil.svg",
  "Planetes/Soleil_blanc.svg",
  "Planetes/Soleil_noir.svg",
  "Planetes/Soleil_transit.svg",
  "Planetes/Uranus.svg",
  "Planetes/Uranus_blanc.svg",
  "Planetes/Uranus_noir.svg",
  "Planetes/Uranus_transit.svg",
  "Planetes/Venus.svg",
  "Planetes/Venus_blanc.svg",
  "Planetes/Venus_noir.svg",
  "Planetes/Venus_transit.svg",
  "Signes/Balance.svg",
  "Signes/Bélier.svg",
  "Signes/Cancer.svg",
  "Signes/Capricorne.svg",
  "Signes/Gémeaux.svg",
  "Signes/Lion.svg",
  "Signes/Poissons.svg",
  "Signes/Sagittaire.svg",
  "Signes/Scorpion.svg",
  "Signes/Taureau.svg",
  "Signes/Verseau.svg",
  "Signes/Vierge.svg",
  "Signes_domitude/Balance.svg",
  "Signes_domitude/Bélier.svg",
  "Signes_domitude/Cancer.svg",
  "Signes_domitude/Capricorne.svg",
  "Signes_domitude/Gémeaux.svg",
  "Signes_domitude/Lion.svg",
  "Signes_domitude/Poissons.svg",
  "Signes_domitude/Sagittaire.svg",
  "Signes_domitude/Scorpion.svg",
  "Signes_domitude/Taureau.svg",
  "Signes_domitude/Verseau.svg",
  "Signes_domitude/Vierge.svg",
]);

function localGlyphRoot(): string | null {
  return typeof window === "undefined"
    ? null
    : `${window.location.origin}${LOCAL_GLYPH_DIRECTORY}`;
}

function localizeGlyphHref(href: string): string {
  const localRoot = localGlyphRoot();
  if (!localRoot) return href;

  const remoteRoot = [REMOTE_GLYPH_ROOT, `${API_BASE}/glyphes`].find(
    (root) => href.startsWith(`${root}/`)
  );
  if (!remoteRoot) return href;

  try {
    const file = decodeURIComponent(href.slice(remoteRoot.length + 1));
    // Les glyphes inconnus conservent leur URL d’origine.
    if (!LOCAL_GLYPH_FILES.has(file)) return href;
    return `${localRoot}/${file.split("/").map(encodeURIComponent).join("/")}`;
  } catch {
    return href;
  }
}

function localizeSvgGlyphs(svg: string): string {
  // Limiter la substitution aux attributs href des images SVG.
  return svg.replace(
    /(<image\b[^>]*?\s(?:xlink:)?href\s*=\s*)(["'])([^"']+)\2/gi,
    (_match, prefix: string, quote: string, href: string) =>
      `${prefix}${quote}${localizeGlyphHref(href)}${quote}`
  );
}

function localizeLayoutGlyphs(layout: EclipticLayoutPayload): EclipticLayoutPayload {
  if (!layout?.ok) return layout;
  const localize = (item: Record<string, any>) =>
    typeof item.href === "string"
      ? { ...item, href: localizeGlyphHref(item.href) }
      : item;

  return {
    ...layout,
    asset_base_url: localGlyphRoot() ?? layout.asset_base_url,
    planets: layout.planets.map(localize),
    signs: layout.signs.map(localize),
    axes: Object.fromEntries(
      Object.entries(layout.axes).map(([name, axis]) => [name, localize(axis)])
    ),
  };
}

const apiMemoryCache = new Map<string, Promise<string>>();

function isCacheableApiCall(path: string, init?: RequestInit) {
  const method = (init?.method || "GET").toUpperCase();

  if (method !== "POST") return false;

  return [
    "/theme",
    "/theme/full",
    "/theme/interactive",
    "/theme/domitude-interactive",
    "/theme/svg",
    "/theme/ecliptic-layout",
    "/theme/domitude-svg",
    "/ret/svg",
    "/transits",
    "/transits/svg",
    "/transits/interactive",
    "/aspects/svg",
    "/interpretation/html",
  ].includes(path);
}

function buildApiCacheKey(path: string, init?: RequestInit) {
  const method = (init?.method || "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init.body : "";

  const headers = new Headers({
    ...getAccessHeaders(),
    ...(init?.headers || {}),
  });

  const mode = headers.has("Authorization")
    ? "full"
    : headers.has("X-GeoAstro-Trial")
      ? `trial:${headers.get("X-GeoAstro-Trial")}`
      : "public";

  return `${method}|${path}|${mode}|${body}`;
}

export function clearAstroMapApiCache() {
  apiMemoryCache.clear();
}

function storeAccessTokenFromUrl() {
  if (typeof window === "undefined") return;

  const params = new URLSearchParams(window.location.search);
  const token = params.get("access_token");

  if (!token) {
    return;
  }

  localStorage.setItem("geoastro_astromap_access_token", token);

  params.delete("access_token");

  const cleanQuery = params.toString();
  const cleanUrl =
    window.location.pathname +
    (cleanQuery ? `?${cleanQuery}` : "") +
    window.location.hash;

  window.history.replaceState({}, document.title, cleanUrl);
}

storeAccessTokenFromUrl();

function getAccessHeaders() {
  if (typeof window === "undefined") return {};

  const params = new URLSearchParams(window.location.search);

  const access = params.get("access")?.toLowerCase();
  const trial = params.get("trial")?.toLowerCase();

  // PRIORITÉ ABSOLUE au mode full URL
  // Sinon un vieux JWT expiré en localStorage écrase le mode full.
  if (access === "full") {
    window.localStorage.setItem("geoastro_astromap_access", "full");
    window.localStorage.removeItem("geoastro_astromap_access_token");

    const fullKey = import.meta.env.VITE_GEOASTRO_FULL_ACCESS_KEY;

    if (fullKey) {
      return {
        "X-GeoAstro-Mode": "full",
        "X-GeoAstro-Access-Key": fullKey,
      };
    }

    return {};
  }

  // Mode essai
  if (trial === "einstein") {
    window.localStorage.removeItem("geoastro_astromap_access");
    window.localStorage.removeItem("geoastro_astromap_access_token");

    return {
      "X-GeoAstro-Mode": "trial",
      "X-GeoAstro-Trial": "einstein",
    };
  }

  // Token abonnement uniquement hors ?access=full
  const accessToken = params.get("access_token");

  if (accessToken) {
    window.localStorage.setItem("geoastro_astromap_access_token", accessToken);

    return {
      Authorization: `Bearer ${accessToken}`,
    };
  }

  const storedToken = window.localStorage.getItem("geoastro_astromap_access_token");

  if (storedToken) {
    return {
      Authorization: `Bearer ${storedToken}`,
    };
  }

  return {};
}

function extractApiErrorMessage(text: string, fallback: string) {
  try {
    const data = JSON.parse(text);

    if (typeof data?.detail === "string") {
      return data.detail;
    }

    if (typeof data?.message === "string") {
      return data.message;
    }

    if (typeof data?.error === "string") {
      return data.error;
    }
  } catch {
    // Réponse non JSON
  }

  return text || fallback;
}

async function apiText(path: string, init?: RequestInit): Promise<string> {
  const cacheable = isCacheableApiCall(path, init);
  const cacheKey = cacheable ? buildApiCacheKey(path, init) : "";

  if (cacheable && apiMemoryCache.has(cacheKey)) {
    return apiMemoryCache.get(cacheKey)!;
  }

const accessHeaders = getAccessHeaders();

const requestPromise = fetch(`${API_BASE}${path}`, {
  ...init,
  headers: {
    "Content-Type": "application/json",
    ...accessHeaders,
    ...(init?.headers || {}),
  },
})
    .then(async (res) => {
      const text = await res.text();

      if (!res.ok) {
        throw new Error(
          extractApiErrorMessage(text, `HTTP ${res.status}`)
        );
      }

      return text;
    })
    .catch((err) => {
      if (cacheable) {
        apiMemoryCache.delete(cacheKey);
      }
      throw err;
    });

  if (cacheable) {
    apiMemoryCache.set(cacheKey, requestPromise);
  }

  return requestPromise;
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const text = await apiText(path, init);
  return JSON.parse(text) as T;
}

export async function searchCities(q: string, lang: "fr" | "en"): Promise<CitySearchItem[]> {
  const params = new URLSearchParams({
    q,
    lang,
    max_results: "10",
  });

  return apiJson<CitySearchItem[]>(`/cities/search?${params.toString()}`);
}

export async function getThemeJson(payload: ThemeRequestPayload) {
  return apiJson<ThemeResponsePayload>("/theme", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getThemeInteractive(payload: ThemeRequestPayload) {
  const result = await apiJson<ThemeInteractivePayload>("/theme/interactive", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return { ...result, ecliptic_layout: localizeLayoutGlyphs(result.ecliptic_layout) };
}

export async function getThemeDomitudeInteractive(payload: ThemeRequestPayload) {
  const result = await apiJson<ThemeDomitudeInteractivePayload>("/theme/domitude-interactive", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return { ...result, domitude_svg: localizeSvgGlyphs(result.domitude_svg) };
}


export async function getThemeFull(payload: ThemeRequestPayload) {
  const result = await apiJson<ThemeFullPayload>("/theme/full", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return {
    ...result,
    ecliptic_layout: localizeLayoutGlyphs(result.ecliptic_layout),
    domitude_svg: localizeSvgGlyphs(result.domitude_svg),
    ret_svg: localizeSvgGlyphs(result.ret_svg),
    aspects_svg: localizeSvgGlyphs(result.aspects_svg),
  };
}

export async function getEclipticLayout(payload: ThemeRequestPayload) {
  const layout = await apiJson<EclipticLayoutPayload>("/theme/ecliptic-layout", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return localizeLayoutGlyphs(layout);
}

type TransitsLocalPayload = Omit<TransitsInteractivePayload, "transits_svg"> & {
  transits_svg?: string;
  transit_local_reference?: unknown;
  render_natal?: Record<string, unknown>;
};

export async function getTransitsInteractive(payload: TransitsRequestPayload): Promise<TransitsInteractivePayload> {
  // 4C4 : le serveur envoie les mêmes données astronomiques, sans le SVG
  // si le client demande le nouveau contrat. Ancien serveur compatible.
  const result = await apiJson<TransitsLocalPayload>("/transits/interactive", {
    method: "POST",
    body: JSON.stringify({ ...payload, local_render: true }),
  });
  if (typeof result.transits_svg === "string") {
    return { data: result.data, transit: result.transit, transits_svg: localizeSvgGlyphs(result.transits_svg) };
  }
  const lang = String(payload.settings.language || "fr").toLowerCase().startsWith("en") ? "en" : "fr";
  const mode = payload.aspect_mode === "TT" ? "TT" : "TN";
  const local = tryLocalTransitsSvg(result.data, result.transit, result.transit_local_reference, lang, mode, result.render_natal);
  if (local) return { data: result.data, transit: result.transit, transits_svg: local };

  // Toute divergence de géométrie, d'aspect ou de données utilise
  // le contrat original. Le serveur réutilise ses caches de calcul.
  const fallback = await apiJson<TransitsInteractivePayload>("/transits/interactive", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return { ...fallback, transits_svg: localizeSvgGlyphs(fallback.transits_svg) };
}

export async function getTransitsJson(payload: TransitsRequestPayload) {
  return apiJson<ThemeResponsePayload>("/transits", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getSvgForTab(tab: Exclude<TabKey, "interpretation" | "transits">, payload: ThemeRequestPayload) {
  const pathByTab: Record<Exclude<TabKey, "interpretation" | "transits">, string> = {
    ecliptic: "/theme/svg",
    domitude: "/theme/domitude-svg",
    ret: "/ret/svg",
    aspects: "/aspects/svg",
  };

  const svg = await apiText(pathByTab[tab], {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return localizeSvgGlyphs(svg);
}

export async function getInterpretationHtml(payload: ThemeRequestPayload) {
  return apiText("/interpretation/html", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getTransitsSvg(payload: TransitsRequestPayload) {
  const svg = await apiText("/transits/svg", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return localizeSvgGlyphs(svg);
}
