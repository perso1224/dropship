/**
 * Ingestion probe: which data routes work on a public store?
 * One store per invocation (max 6 subrequests) so the free-plan subrequest cap is never hit.
 */
import { Fetcher, isOk, BudgetExhausted } from "./lib/fetcher";
import { findLdProduct, sitemapLocs } from "./lib/html";
import { normaliseStoreUrl } from "./lib/urlguard";

/** Public stores used only by the probe. Never saved as fixtures. */
export const SAMPLE_STORES = [
  "allbirds.com",
  "gymshark.com",
  "colourpop.com",
  "bombas.com",
  "brooklinen.com",
  "ruggable.com",
  "deathwishcoffee.com",
  "chubbiesshorts.com",
  "fashionnova.com",
  "kyliecosmetics.com",
  "tentree.com",
  "puravidabracelets.com",
];

export interface ProbeResult {
  store: string;
  productsJson: { status: number; count: number | null; note?: string };
  sitemap: { status: number; productSitemap: boolean; productUrls: number };
  jsonLdProduct: boolean | null;
  shippingPolicy: number;
  refundPolicy: number;
  requests: number;
  ms: number;
  error?: string;
}

export async function probeStore(store: string, fetcher = new Fetcher({ maxRequests: 8 })): Promise<ProbeResult> {
  const t0 = Date.now();
  const base = normaliseStoreUrl(store);
  const res: ProbeResult = {
    store: base,
    productsJson: { status: 0, count: null },
    sitemap: { status: 0, productSitemap: false, productUrls: 0 },
    jsonLdProduct: null,
    shippingPolicy: 0,
    refundPolicy: 0,
    requests: 0,
    ms: 0,
  };
  try {
    const pj = await fetcher.get(`${base}/products.json?limit=5`, { maxBytes: 400_000, accept: "application/json" });
    res.productsJson.status = pj.status;
    if (pj.error) res.productsJson.note = pj.error;
    if (isOk(pj)) {
      try {
        const data = JSON.parse(pj.text) as { products?: unknown[] };
        res.productsJson.count = Array.isArray(data.products) ? data.products.length : null;
      } catch {
        res.productsJson.note = pj.contentType.includes("html") ? "HTML instead of JSON (bot wall?)" : "invalid JSON";
      }
    }

    const sm = await fetcher.get(`${base}/sitemap.xml`, { maxBytes: 300_000 });
    res.sitemap.status = sm.status;
    const prodSm = sitemapLocs(sm.text).find((u) => u.includes("sitemap_products"));
    let productUrls: string[] = [];
    if (prodSm) {
      res.sitemap.productSitemap = true;
      const ps = await fetcher.get(prodSm, { maxBytes: 1_000_000 });
      productUrls = sitemapLocs(ps.text).filter((u) => u.includes("/products/"));
      res.sitemap.productUrls = productUrls.length;
    }
    if (productUrls[0]) {
      const page = await fetcher.get(productUrls[0], { maxBytes: 1_500_000 });
      res.jsonLdProduct = isOk(page) ? findLdProduct(page.text) !== null : null;
    }
    res.shippingPolicy = (await fetcher.get(`${base}/policies/shipping-policy`, { maxBytes: 200_000 })).status;
    res.refundPolicy = (await fetcher.get(`${base}/policies/refund-policy`, { maxBytes: 200_000 })).status;
  } catch (e) {
    res.error = e instanceof BudgetExhausted ? e.message : `unexpected: ${(e as Error).message}`;
  }
  res.requests = fetcher.requestsMade;
  res.ms = Date.now() - t0;
  return res;
}
