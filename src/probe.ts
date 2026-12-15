/**
 * Ingestion probe: which data routes work on a public store, and why the others fail?
 * It runs the REAL ingestion code (ingestCatalog -> fallback -> ingestProductPages), so the
 * "route" field shows what a report would actually use for this store.
 * One store per invocation; at most PROBE_BUDGET requests (redirect hops included).
 */
import { Fetcher, BudgetExhausted, isOk } from "./lib/fetcher";
import { NOT_TRIED, failCheck, okCheck, type Check } from "./lib/reasons";
import { normaliseStoreUrl } from "./lib/urlguard";
import { findProductUrls, ingestCatalog, ingestProductPages } from "./ingest/catalog";
import { fetchPolicy } from "./ingest/storeinfo";

export const PROBE_BUDGET = 16;

/**
 * Public stores used only by the probe (never saved as fixtures).
 * The small/independent group is a list of likely Shopify stores that has NOT been verified
 * from the development environment; the probe itself shows "not Shopify" if one is wrong.
 */
export const SAMPLE_STORE_GROUPS: Record<string, string[]> = {
  "Large brands": [
    "allbirds.com", "gymshark.com", "colourpop.com", "bombas.com", "brooklinen.com", "ruggable.com",
    "deathwishcoffee.com", "chubbiesshorts.com", "fashionnova.com", "kyliecosmetics.com", "tentree.com",
    "puravidabracelets.com",
  ],
  "Small / independent (unverified)": [
    "beardbrand.com", "tattly.com", "ugmonk.com", "studioneat.com", "baronfig.com", "brightland.co",
    "nomadgoods.com", "hiutdenim.co.uk",
  ],
};

export const SAMPLE_STORES = Object.values(SAMPLE_STORE_GROUPS).flat();

export interface PolicyCheck extends Check {
  /** "standard" = /policies/…, "home_link" = found through a home-page link. */
  source?: "standard" | "home_link" | null;
  url?: string;
  /** Outcome of the standard URL when a home-page link was used. */
  standard?: Check | null;
}

export interface ProbeResult {
  store: string;
  /** Origin after redirects (e.g. https://www.example.com). */
  finalBase: string;
  shopify: boolean | null;
  /** What a report would use: products.json, sitemap + JSON-LD, or nothing (CSV needed). */
  route: "products_json" | "jsonld" | "none";
  productsJson: Check & { count: number | null };
  sitemap: Check & { productUrls: number };
  jsonLd: Check;
  shipping: PolicyCheck;
  refund: PolicyCheck;
  requests: number;
  ms: number;
  error?: string;
}

export async function probeStore(store: string, f = new Fetcher({ maxRequests: PROBE_BUDGET })): Promise<ProbeResult> {
  const t0 = Date.now();
  const base = normaliseStoreUrl(store);
  const res: ProbeResult = {
    store: base, finalBase: base, shopify: null, route: "none",
    productsJson: { ...NOT_TRIED, count: null }, sitemap: { ...NOT_TRIED, productUrls: 0 },
    jsonLd: NOT_TRIED, shipping: NOT_TRIED, refund: NOT_TRIED, requests: 0, ms: 0,
  };
  try {
    // 1) The real catalog step: products.json, falling back to the sitemap.
    const cat = await ingestCatalog(base, f);
    res.finalBase = cat.base;
    res.shopify = cat.shopify;
    const pj = cat.attempts.find((a) => a.route === "products_json");
    if (pj) res.productsJson = { ok: pj.ok, code: pj.code, status: pj.status, detail: pj.detail, count: pj.ok ? cat.totalFound : null };
    if (cat.warnings.includes("request_budget")) res.error = "request budget used up during catalog step";

    // 2) Sitemap: from the fallback attempt, or checked separately when products.json worked.
    const smAttempt = cat.attempts.find((a) => a.route === "sitemap");
    if (smAttempt) {
      res.sitemap = { ok: smAttempt.ok, code: smAttempt.code, status: smAttempt.status, detail: smAttempt.detail, productUrls: cat.route === "jsonld" ? cat.totalFound : 0 };
    } else if (cat.route === "products_json") {
      const sm = await findProductUrls(cat.base, f);
      res.sitemap = { ...sm.check, productUrls: sm.urls.length };
    }

    // 3) JSON-LD on a product page: route 1 already read one; route 2 reads the first pending page.
    if (cat.route === "products_json") {
      res.jsonLd = cat.jsonLdCheck;
      res.route = "products_json";
    } else if (cat.route === "jsonld" && cat.pendingUrls[0]) {
      const pages = await ingestProductPages(cat.base, cat.pendingUrls.slice(0, 1), f);
      const failed = pages.failed[0];
      res.jsonLd = pages.products.length ? okCheck(200, "Product found") : failCheck(failed?.code ?? "no_jsonld", 0, failed?.reason ?? "");
      res.route = pages.products.length ? "jsonld" : "none";
    }

    // 4) Policies.
    // The home page is fetched only if a standard policy URL fails (footer-link fallback), and only once.
    let home: Promise<string | null> | null = null;
    const getHome = () => (home ??= f.get(cat.base, { maxBytes: 1_200_000 }).then((r) => (isOk(r) ? r.text : null)));
    for (const key of ["shipping", "refund"] as const) {
      const pol = await fetchPolicy(cat.base, key, f, getHome);
      res[key] = { ...pol.check, source: pol.source, url: pol.url, standard: pol.standardCheck ?? null };
    }
    if (res.shopify === false && !res.productsJson.ok) res.productsJson = { ...res.productsJson, code: "not_shopify", detail: `${res.productsJson.detail}; no Shopify markers in any response`.replace(/^; /, "") };
  } catch (e) {
    if (e instanceof BudgetExhausted) {
      res.error = e.message;
      for (const k of ["jsonLd", "shipping", "refund"] as const) if (res[k].code === "not_tried") res[k] = failCheck("budget", 0, e.message);
    } else res.error = `unexpected: ${(e as Error).message}`;
  }
  res.requests = f.requestsMade;
  res.ms = Date.now() - t0;
  return res;
}
