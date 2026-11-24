/**
 * Plumi data client.
 *
 * Plumi has no documented API. Its website serves:
 *   - /question-bank/<slug>            a page whose payload embeds the subject object
 *                                      (topics, papers, series, content hashes)
 *   - <ASSET_BASE>/bank-data/<slug>/<kind>.<hash>.json   static question data
 *   - <ASSET_BASE>/<path>.pdf          whole-paper PDFs
 * Hashes change when Plumi redeploys, so subject pages are cached briefly and
 * re-read once if a data file 404s.
 */

export const SITE_BASE = "https://tryplumi.app";
export const ASSET_BASE = "https://pub-e8a9dbab8e2a4d089f52b2a45e0d0b50.r2.dev";

const USER_AGENT = "plumi-mcp-server/1.0 (personal study tool)";
const CACHE_TTL_MS = 30 * 60 * 1000;
const MIN_GAP_MS = 250;
const TIMEOUT_MS = 30_000;

export interface Topic {
  code: string;
  ref?: string;
  title: string;
  section: string;
  slug: string;
  count: number;
}
export interface Section {
  code: string;
  title: string;
  group?: string;
}
export interface Paper {
  id: string;
  name: string;
  title: string;
}
export interface Series {
  id: string;
  label: string;
}
export interface WholePaper {
  qp?: string;
  ms?: string;
  er?: string;
}
export interface Subject {
  slug: string;
  board: string;
  level: string;
  subject: string;
  specs: string[];
  count: number;
  firstYear: number;
  lastYear: number;
  note?: string;
  sections: Section[];
  topics: Topic[];
  papers: Paper[];
  series: Series[];
  wholes: Record<string, WholePaper>;
  data: Record<string, string>;
}
export interface Part {
  id: string;
  p: string; // paper id
  s: string; // series id
  l: string; // question label
  m: number; // marks
  t: string[]; // topic codes
  x: string; // short text preview
  ms?: number;
  er?: number;
  sol?: number;
}

export class PlumiError extends Error {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super(message);
  }
}

function httpErrorMessage(status: number): string {
  switch (status) {
    case 404:
      return "Not found on Plumi. Check the subject slug with plumi_list_subjects.";
    case 429:
      return "Plumi is rate limiting this client. Wait a minute and try again.";
    default:
      return `Plumi returned HTTP ${status}. Try again shortly.`;
  }
}

const cache = new Map<string, { at: number; value: unknown }>();
let lastRequestAt = 0;
let queue: Promise<unknown> = Promise.resolve();

/** Serialises requests with a minimum gap so the server is never hammered. */
function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(async () => {
    const wait = lastRequestAt + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequestAt = Date.now();
    return fn();
  });
  queue = run.catch(() => undefined);
  return run;
}

async function fetchRaw(url: string, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let response: Response;
    try {
      response = await throttled(() =>
        fetch(url, {
          headers: { "User-Agent": USER_AGENT, Accept: "*/*" },
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS)
        })
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new PlumiError("Plumi did not respond within 30 seconds. Try again, or narrow the query.");
      }
      throw error;
    }
    if (response.ok) return response;
    if ((response.status === 429 || response.status >= 500) && attempt === 0) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    throw new PlumiError(httpErrorMessage(response.status), response.status);
  }
  throw new PlumiError("Plumi request failed.");
}

async function cached<T>(key: string, load: () => Promise<T>, fresh = false): Promise<T> {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

// ---- Subject discovery ----

export interface SubjectListing {
  slug: string;
  name: string;
}

export function slugToName(slug: string): string {
  return slug
    .split("-")
    .map((w) => (w.length <= 4 && /^(aqa|ocr|wjec|caie|ial|gcse|igcse|mei|eduqas)$/.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

export async function listSubjectSlugs(signal?: AbortSignal): Promise<SubjectListing[]> {
  return cached("sitemap", async () => {
    const xml = await (await fetchRaw(`${SITE_BASE}/sitemap.xml`, signal)).text();
    const slugs = new Set<string>();
    for (const m of xml.matchAll(/<loc>https:\/\/tryplumi\.app\/question-bank\/([a-z0-9-]+)<\/loc>/g)) slugs.add(m[1]);
    return [...slugs].sort().map((slug) => ({ slug, name: slugToName(slug) }));
  });
}

function extractSubject(html: string, slug: string): Subject {
  const text = html.replaceAll('\\"', '"').replaceAll("\\\\", "\\");
  const marker = `"subject":{"slug":"${slug}"`;
  const at = text.indexOf(marker);
  if (at < 0) throw new PlumiError(`Could not read subject data for '${slug}'. Plumi may have changed its page format.`);
  const start = text.indexOf("{", at + 9);
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return JSON.parse(text.slice(start, i + 1)) as Subject;
  }
  throw new PlumiError(`Could not parse subject data for '${slug}'.`);
}

export async function getSubject(slug: string, signal?: AbortSignal, fresh = false): Promise<Subject> {
  if (!/^[a-z0-9-]+$/.test(slug)) throw new PlumiError(`Invalid subject slug '${slug}'. Use plumi_list_subjects to find valid slugs.`);
  return cached(
    `subject:${slug}`,
    async () => {
      try {
        const html = await (await fetchRaw(`${SITE_BASE}/question-bank/${slug}`, signal)).text();
        return extractSubject(html, slug);
      } catch (error) {
        if (error instanceof PlumiError && error.status === 404) {
          throw new PlumiError(`No subject '${slug}'. Use plumi_list_subjects to find valid slugs.`, 404);
        }
        throw error;
      }
    },
    fresh
  );
}

// ---- Bank data ----

export type DataKind = "parts" | "text" | "reports";

export async function getBankData<T>(slug: string, kind: DataKind, signal?: AbortSignal): Promise<T> {
  for (const fresh of [false, true]) {
    const subject = await getSubject(slug, signal, fresh);
    const hash = subject.data[kind];
    if (!hash) throw new PlumiError(`Plumi has no '${kind}' data for '${slug}'.`);
    try {
      return await cached(`bank:${slug}:${kind}:${hash}`, async () => (await (await fetchRaw(`${ASSET_BASE}/bank-data/${slug}/${kind}.${hash}.json`, signal)).json()) as T);
    } catch (error) {
      // A 404 on the first pass usually means the hash rotated: re-read the subject page once.
      if (!(error instanceof PlumiError && error.status === 404 && !fresh)) throw error;
    }
  }
  throw new PlumiError(`Could not load '${kind}' data for '${slug}'.`);
}

export const getParts = (slug: string, signal?: AbortSignal) => getBankData<Part[]>(slug, "parts", signal);
export const getTexts = (slug: string, signal?: AbortSignal) => getBankData<Record<string, string>>(slug, "text", signal);
export const getReports = (slug: string, signal?: AbortSignal) => getBankData<Record<string, string>>(slug, "reports", signal);

export const pdfUrl = (path: string) => `${ASSET_BASE}/${path}`;
