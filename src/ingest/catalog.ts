/**
 * Catalog ingestion from a store URL.
 * Route 1: /products.json (up to 2 pages of 50) + one product page for currency and a JSON-LD sample.
 * Route 2 (fallback when route 1 fails): sitemap -> product sitemap -> product pages with JSON-LD.
 *          Product pages are fetched in small chunks by separate calls (`ingestProductPages`).
 * Every attempt records a reason code (see lib/reasons.ts) so failures can be explained.
 */
import { Fetcher, isOk, BudgetExhausted } from "../lib/fetcher";
import { findLdProduct, sitemapLocs } from "../lib/html";
import { classify, classifyJson, failCheck, okCheck, NOT_TRIED, type Check } from "../lib/reasons";
import { fromJsonLd, fromProductsJson, selectProducts, splitPhysical, type Product } from "./product";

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
  /** Reason code for the UI (i18n key `reason_<code>`). */
  code: Check["code"];
  status: number;
  detail: string;
}

export interface CatalogResult {
  route: "products_json" | "jsonld" | "none";
  /** Store origin after redirects (e.g. https://www.example.com). */
  base: string;
  /** true/false when a response told us, null when nothing answered. */
  shopify: boolean | null;
  products: Product[];
  totalFound: number;
  /** Gift cards and digital products found in the catalog: listed, not analysed. */
  excluded: Product[];
  excludedCount: number;
  currency: string | null;
  currencySource: "jsonld" | "page" | null;
  jsonLdSample: JsonLdSample | null;
  /** Product page URLs still to fetch (route 2), in chunks via ingestProductPages. */
  pendingUrls: string[];
  attempts: Attempt[];
  /** Result of reading JSON-LD from the sample product page (route 1). */
  jsonLdCheck: Check;
  warnings: string[];
}

const attempt = (route: Attempt["route"], c: Check, detail = c.detail): Attempt => ({ route, ok: c.ok, code: c.code, status: c.status, detail });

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

export function sameHost(url: string, base: string): boolean {
  try {
    const a = new URL(url).hostname.replace(/^www\./, "");
    const b = new URL(base).hostname.replace(/^www\./, "");
    return a === b;
  } catch {
    return false;
  }
}

const originOf = (url: string) => new URL(url).origin;

export interface SitemapResult {
  check: Check;
  urls: string[];
  shopify: boolean | null;
}

/** sitemap.xml -> product sitemap(s) -> product URLs of this store. Up to 3 requests. */
export async function findProductUrls(base: string, f: Fetcher): Promise<SitemapResult> {
  const sm = await f.get(`${base}/sitemap.xml`, { maxBytes: 500_000 });
  const c = classify(sm);
  if (!c.ok) return { check: c, urls: [], shopify: sm.status ? sm.shopify : null };
  const prodSm = sitemapLocs(sm.text).filter((u) => /sitemap_products|product/i.test(u) && /\.xml/i.test(u));
  if (!prodSm.length) {
    // Some sites list product URLs directly in sitemap.xml.
    const direct = sitemapLocs(sm.text).filter((x) => x.includes("/products/") && sameHost(x, base));
    if (direct.length) return { check: okCheck(sm.status, `${direct.length} product URLs`), urls: direct, shopify: sm.shopify };
    return { check: failCheck("no_product_sitemap", sm.status, "sitemap has no product sitemap"), urls: [], shopify: sm.shopify };
  }
  let urls: string[] = [];
  let last: Check = c;
  for (const u of prodSm.slice(0, 2)) {
    const r = await f.get(u, { maxBytes: 1_500_000 });
    last = classify(r);
    if (last.ok) urls.push(...sitemapLocs(r.text).filter((x) => x.includes("/products/")));
  }
  urls = [...new Set(urls)].filter((u) => sameHost(u, base));
  if (!urls.length) {
    return { check: last.ok ? failCheck("no_product_urls", last.status, "product sitemap is empty") : last, urls: [], shopify: sm.shopify };
  }
  return { check: okCheck(sm.status, `${urls.length} product URLs`), urls, shopify: sm.shopify };
}

export async function ingestCatalog(inputBase: string, f: Fetcher): Promise<CatalogResult> {
  const res: CatalogResult = {
    route: "none", base: inputBase, shopify: null, products: [], totalFound: 0, excluded: [], excludedCount: 0, currency: null, currencySource: null,
    jsonLdSample: null, pendingUrls: [], attempts: [], jsonLdCheck: NOT_TRIED, warnings: [],
  };
  const seen = (shopify: boolean, status: number) => {
    if (status) res.shopify = (res.shopify ?? false) || shopify;
  };
  try {
    // Route 1: products.json
    const raw: Record<string, unknown>[] = [];
    let pjCheck: Check = NOT_TRIED;
    for (let page = 1; page <= 2; page++) {
      const r = await f.get(`${res.base}/products.json?limit=50&page=${page}`, { accept: "application/json", maxBytes: 1_500_000 });
      if (page === 1) {
        seen(r.shopify, r.status);
        if (r.status) res.base = originOf(r.url); // follow www/https redirects for every later request
      }
      const c = classifyJson(r);
      if (page === 1) pjCheck = c;
      if (!c.ok) break;
      const items = (JSON.parse(r.text) as { products?: unknown }).products;
      if (!Array.isArray(items)) {
        if (page === 1) pjCheck = failCheck("not_json", r.status, "JSON without a products list");
        break;
      }
      raw.push(...(items as Record<string, unknown>[]));
      if (items.length < 50) break;
    }
    if (pjCheck.ok && raw.length === 0) pjCheck = failCheck("no_product_urls", pjCheck.status, "products.json is empty");

    if (raw.length) {
      const all = raw.map((p) => fromProductsJson(p, res.base));
      res.attempts.push(attempt("products_json", pjCheck, `${all.length} products`));
      res.route = "products_json";
      res.shopify = true;
      res.totalFound = all.length;
      const { physical, excluded } = splitPhysical(all);
      res.products = selectProducts(physical, MAX_PRODUCTS);
      res.excluded = excluded.slice(0, 30).map((p) => ({ ...p, description: "" }));
      res.excludedCount = excluded.length;
      if (raw.length >= 100) res.warnings.push("catalog_sampled");
      // One product page: currency + JSON-LD sample for the readiness score.
      const sampleUrl = res.products.find((p) => p.url)?.url;
      if (sampleUrl) {
        const page = await f.get(sampleUrl, { maxBytes: 1_200_000 });
        const c = classify(page);
        if (c.ok) {
          res.jsonLdSample = jsonLdSampleOf(sampleUrl, page.text);
          res.jsonLdCheck = res.jsonLdSample.found ? c : failCheck("no_jsonld", page.status, "no JSON-LD Product on the page");
          const ld = findLdProduct(page.text);
          const ldCur = ld ? fromJsonLd(ld, sampleUrl).currency : null;
          res.currency = ldCur ?? currencyFromHtml(page.text);
          res.currencySource = ldCur ? "jsonld" : res.currency ? "page" : null;
        } else res.jsonLdCheck = c;
      }
      if (!res.currency) res.warnings.push("currency_unknown");
      for (const p of res.products) p.currency = res.currency;
      return res;
    }
    res.attempts.push(attempt("products_json", pjCheck));

    // Route 2: sitemap + JSON-LD
    const sm = await findProductUrls(res.base, f);
    if (sm.shopify !== null) seen(sm.shopify, 1);
    res.attempts.push(attempt("sitemap", sm.check));
    if (!sm.urls.length) {
      res.warnings.push("no_catalog");
      if (res.shopify === false) res.warnings.push("not_shopify");
      return res;
    }
    res.route = "jsonld";
    res.totalFound = sm.urls.length;
    res.pendingUrls = spread(sm.urls, MAX_PRODUCTS);
    return res;
  } catch (e) {
    if (e instanceof BudgetExhausted) {
      res.warnings.push("request_budget");
      return res;
    }
    throw e;
  }
}

export interface PagesResult {
  products: Product[];
  failed: { url: string; code: Check["code"]; reason: string }[];
  currency: string | null;
  jsonLdSample: JsonLdSample | null;
}

/** Route 2, step 2: fetch up to PAGES_PER_CALL product pages and read their JSON-LD. */
export async function ingestProductPages(base: string, urls: string[], f: Fetcher): Promise<PagesResult> {
  const out: PagesResult = { products: [], failed: [], currency: null, jsonLdSample: null };
  for (const url of urls.slice(0, PAGES_PER_CALL)) {
    if (!sameHost(url, base) || !url.includes("/products/")) {
      out.failed.push({ url, code: "url_blocked", reason: "not a product URL of this store" });
      continue;
    }
    let r;
    try {
      r = await f.get(url, { maxBytes: 1_200_000 });
    } catch (e) {
      if (!(e instanceof BudgetExhausted)) throw e;
      out.failed.push({ url, code: "budget", reason: e.message });
      continue;
    }
    const c = classify(r);
    if (!isOk(r)) {
      out.failed.push({ url, code: c.code, reason: c.detail });
      continue;
    }
    out.jsonLdSample ??= jsonLdSampleOf(url, r.text);
    const ld = findLdProduct(r.text);
    if (!ld) {
      out.failed.push({ url, code: "no_jsonld", reason: "no JSON-LD Product on page" });
      continue;
    }
    const p = fromJsonLd(ld, url);
    p.currency ??= currencyFromHtml(r.text);
    out.currency ??= p.currency;
    out.products.push(p);
  }
  return out;
}
