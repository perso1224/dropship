/**
 * Catalog ingestion from a store URL.
 * Route 1: /products.json (up to 2 pages of 50) + one product page for currency and a JSON-LD sample.
 * Route 2: sitemap -> product sitemap -> product pages with JSON-LD. Product pages are fetched in
 *          small chunks by separate calls (`ingestProductPages`) to stay inside free-plan limits.
 */
import { Fetcher, isOk, BudgetExhausted, type FetchResult } from "../lib/fetcher";
import { findLdProduct, sitemapLocs } from "../lib/html";
import { fromJsonLd, fromProductsJson, selectProducts, type Product } from "./product";

export const MAX_PRODUCTS = 15;
export const PAGES_PER_CALL = 5;

export interface JsonLdSample {
  url: string;
  found: boolean;
  hasOffer: boolean;
  hasGtin: boolean;
  hasBrand: boolean;
}

export interface Attempt {
  route: "products_json" | "sitemap";
  ok: boolean;
  detail: string;
}

export interface CatalogResult {
  route: "products_json" | "jsonld" | "none";
  products: Product[];
  totalFound: number;
  currency: string | null;
  currencySource: "jsonld" | "page" | null;
  jsonLdSample: JsonLdSample | null;
  /** Product page URLs still to fetch (route 2), in chunks via ingestProductPages. */
  pendingUrls: string[];
  attempts: Attempt[];
  warnings: string[];
}

function describe(r: FetchResult): string {
  if (r.error) return r.error;
  if (r.status === 401 || r.status === 403 || r.status === 430) return `blocked (HTTP ${r.status})`;
  if (r.status === 429) return "rate limited (HTTP 429)";
  if (r.status === 404) return "not found (HTTP 404)";
  return `HTTP ${r.status}`;
}

/** Currency hints in a Shopify page (HTML). */
export function currencyFromHtml(html: string): string | null {
  const m =
    html.match(/Shopify\.currency\s*=\s*\{\s*"active"\s*:\s*"([A-Z]{3})"/) ??
    html.match(/<meta[^>]+property=["']og:price:currency["'][^>]+content=["']([A-Z]{3})["']/i) ??
    html.match(/"priceCurrency"\s*:\s*"([A-Z]{3})"/);
  return m ? m[1]!.toUpperCase() : null;
}

export function jsonLdSampleOf(url: string, html: string): JsonLdSample {
  const ld = findLdProduct(html);
  if (!ld) return { url, found: false, hasOffer: false, hasGtin: false, hasBrand: false };
  const p = fromJsonLd(ld, url);
  return { url, found: true, hasOffer: p.price !== null, hasGtin: p.gtin !== null, hasBrand: p.vendor !== null };
}

/** Spread `k` picks evenly across a list (variety without prices). */
export function spread<T>(xs: T[], k: number): T[] {
  if (xs.length <= k) return xs;
  return Array.from({ length: k }, (_, i) => xs[Math.floor((i * xs.length) / k)]!);
}

export async function ingestCatalog(base: string, f: Fetcher): Promise<CatalogResult> {
  const res: CatalogResult = {
    route: "none", products: [], totalFound: 0, currency: null, currencySource: null,
    jsonLdSample: null, pendingUrls: [], attempts: [], warnings: [],
  };
  try {
    // Route 1: products.json
    const raw: Record<string, unknown>[] = [];
    for (let page = 1; page <= 2; page++) {
      const r = await f.get(`${base}/products.json?limit=50&page=${page}`, { accept: "application/json", maxBytes: 1_500_000 });
      if (!isOk(r)) {
        if (page === 1) res.attempts.push({ route: "products_json", ok: false, detail: describe(r) });
        break;
      }
      let items: unknown;
      try {
        items = (JSON.parse(r.text) as { products?: unknown }).products;
      } catch {
        if (page === 1) {
          res.attempts.push({ route: "products_json", ok: false, detail: r.truncated ? "response too large" : r.contentType.includes("html") ? "HTML instead of JSON (bot protection?)" : "invalid JSON" });
        }
        break;
      }
      if (!Array.isArray(items)) break;
      raw.push(...(items as Record<string, unknown>[]));
      if (items.length < 50) break;
    }
    if (raw.length) {
      const all = raw.map((p) => fromProductsJson(p, base));
      res.attempts.push({ route: "products_json", ok: true, detail: `${all.length} products` });
      res.route = "products_json";
      res.totalFound = all.length;
      res.products = selectProducts(all, MAX_PRODUCTS);
      if (raw.length >= 100) res.warnings.push("catalog_sampled");
      // One product page: currency + JSON-LD sample for the readiness score.
      const sampleUrl = res.products.find((p) => p.url)?.url;
      if (sampleUrl) {
        const page = await f.get(sampleUrl, { maxBytes: 1_200_000 });
        if (isOk(page)) {
          res.jsonLdSample = jsonLdSampleOf(sampleUrl, page.text);
          const ld = findLdProduct(page.text);
          const ldCur = ld ? fromJsonLd(ld, sampleUrl).currency : null;
          res.currency = ldCur ?? currencyFromHtml(page.text);
          res.currencySource = ldCur ? "jsonld" : res.currency ? "page" : null;
        }
      }
      if (!res.currency) res.warnings.push("currency_unknown");
      for (const p of res.products) p.currency = res.currency;
      return res;
    }

    // Route 2: sitemap + JSON-LD
    const sm = await f.get(`${base}/sitemap.xml`, { maxBytes: 500_000 });
    const prodSm = isOk(sm) ? sitemapLocs(sm.text).filter((u) => /sitemap_products|product/i.test(u)) : [];
    let urls: string[] = [];
    for (const u of prodSm.slice(0, 2)) {
      const r = await f.get(u, { maxBytes: 1_500_000 });
      if (isOk(r)) urls.push(...sitemapLocs(r.text).filter((x) => x.includes("/products/")));
    }
    urls = [...new Set(urls)].filter((u) => sameHost(u, base));
    if (!urls.length) {
      res.attempts.push({ route: "sitemap", ok: false, detail: isOk(sm) ? "no product URLs in sitemap" : describe(sm) });
      res.warnings.push("no_catalog");
      return res;
    }
    res.attempts.push({ route: "sitemap", ok: true, detail: `${urls.length} product URLs` });
    res.route = "jsonld";
    res.totalFound = urls.length;
    res.pendingUrls = spread(urls, MAX_PRODUCTS);
    return res;
  } catch (e) {
    if (e instanceof BudgetExhausted) {
      res.warnings.push("request_budget");
      return res;
    }
    throw e;
  }
}

export function sameHost(url: string, base: string): boolean {
  try {
    const a = new URL(url).hostname.replace(/^www\./, "");
    const b = new URL(base).hostname.replace(/^www\./, "");
    return a === b;
  } catch {
    return false;
  }
}

export interface PagesResult {
  products: Product[];
  failed: { url: string; reason: string }[];
  currency: string | null;
  jsonLdSample: JsonLdSample | null;
}

/** Route 2, step 2: fetch up to PAGES_PER_CALL product pages and read their JSON-LD. */
export async function ingestProductPages(base: string, urls: string[], f: Fetcher): Promise<PagesResult> {
  const out: PagesResult = { products: [], failed: [], currency: null, jsonLdSample: null };
  for (const url of urls.slice(0, PAGES_PER_CALL)) {
    if (!sameHost(url, base) || !url.includes("/products/")) {
      out.failed.push({ url, reason: "not a product URL of this store" });
      continue;
    }
    const r = await f.get(url, { maxBytes: 1_200_000 });
    if (!isOk(r)) {
      out.failed.push({ url, reason: describe(r) });
      continue;
    }
    out.jsonLdSample ??= jsonLdSampleOf(url, r.text);
    const ld = findLdProduct(r.text);
    if (!ld) {
      out.failed.push({ url, reason: "no JSON-LD Product on page" });
      continue;
    }
    const p = fromJsonLd(ld, url);
    p.currency ??= currencyFromHtml(r.text);
    out.currency ??= p.currency;
    out.products.push(p);
  }
  return out;
}
