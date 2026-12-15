import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { probeStore, PROBE_BUDGET, SAMPLE_STORES } from "../src/probe";
import { Fetcher } from "../src/lib/fetcher";
import { ingestCatalog } from "../src/ingest/catalog";
import { classify } from "../src/lib/reasons";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const SHOPIFY = { "x-shopid": "123", "powered-by": "Shopify" };

type R = { status?: number; body?: string; headers?: Record<string, string> } | (() => never);

/**
 * Synthetic store on www.shop.example.com. With `bareRedirect`, every request to the bare domain
 * is 301-redirected to www (what many real stores do). Paths not in `routes` get a Shopify 404.
 */
function store(routes: Record<string, R>, opts: { bareRedirect?: boolean; shopify?: boolean } = {}) {
  const calls: string[] = [];
  const shopifyHeaders = opts.shopify === false ? {} : SHOPIFY;
  const impl = (async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    calls.push(u.toString());
    if (opts.bareRedirect && u.hostname === "shop.example.com") {
      return new Response("", { status: 301, headers: { location: `https://www.shop.example.com${u.pathname}${u.search}`, ...shopifyHeaders } });
    }
    const r = routes[u.pathname + u.search] ?? routes[u.pathname];
    if (typeof r === "function") return r();
    if (!r) return new Response("Not found", { status: 404, headers: shopifyHeaders });
    return new Response(r.body ?? "", { status: r.status ?? 200, headers: { ...shopifyHeaders, ...r.headers } });
  }) as typeof fetch;
  return { impl, calls };
}

const healthyRoutes: Record<string, R> = {
  "/products.json?limit=50&page=1": { body: fx("products.json"), headers: { "content-type": "application/json" } },
  "/products/glow-serum": { body: fx("product-page.html") },
  "/sitemap.xml": { body: fx("sitemap.xml").replaceAll("https://shop.example.com", "https://www.shop.example.com") },
  "/sitemap_products_1.xml?from=1&to=99": { body: fx("sitemap_products.xml").replaceAll("https://shop.example.com", "https://www.shop.example.com") },
  "/policies/shipping-policy": { body: fx("shipping-policy.html") },
  "/policies/refund-policy": { body: fx("refund-policy.html") },
};

const fetcher = (impl: typeof fetch) => new Fetcher({ fetchImpl: impl, delayMs: 0, retry429Ms: 0, maxRequests: PROBE_BUDGET });

describe("request budget (regression: 'request budget 8 used')", () => {
  it("a store that redirects every path to www no longer exhausts the budget", async () => {
    const { impl, calls } = store(healthyRoutes, { bareRedirect: true });
    // Old budget of 8 used to fail exactly here, before the refund policy.
    const r = await probeStore("shop.example.com", new Fetcher({ fetchImpl: impl, delayMs: 0, maxRequests: 8 }));
    expect(r.error).toBeUndefined();
    expect(r.finalBase).toBe("https://www.shop.example.com");
    expect(r.refund).toMatchObject({ ok: true, code: "ok" });
    expect(r.shipping).toMatchObject({ ok: true, code: "ok" });
    // Only the very first request hits the bare domain.
    expect(calls.filter((c) => c.startsWith("https://shop.example.com"))).toHaveLength(1);
    expect(r.requests).toBeLessThanOrEqual(7);
  });

  it("reports budget exhaustion per check instead of a silent fail", async () => {
    const { impl } = store(healthyRoutes);
    const r = await probeStore("www.shop.example.com", new Fetcher({ fetchImpl: impl, delayMs: 0, maxRequests: 3 }));
    expect(r.error).toMatch(/budget/);
    expect([r.jsonLd.code, r.shipping.code, r.refund.code]).toContain("budget");
  });
});

describe("probe reasons", () => {
  it("healthy store: every check ok, route products.json", async () => {
    const r = await probeStore("www.shop.example.com", fetcher(store(healthyRoutes).impl));
    expect(r).toMatchObject({ route: "products_json", shopify: true });
    expect(r.productsJson).toMatchObject({ ok: true, count: 3 });
    expect(r.sitemap).toMatchObject({ ok: true, productUrls: 2 });
    expect(r.jsonLd.ok).toBe(true);
  });

  it("products.json blocked by bot protection -> sitemap + JSON-LD fallback is used", async () => {
    const { impl } = store({
      ...healthyRoutes,
      "/products.json?limit=50&page=1": { status: 403, body: "<html><title>Just a moment...</title>challenge-platform</html>", headers: { "cf-mitigated": "challenge" } },
    });
    const r = await probeStore("www.shop.example.com", fetcher(impl));
    expect(r.productsJson).toMatchObject({ ok: false, code: "bot_challenge", status: 403 });
    expect(r.sitemap).toMatchObject({ ok: true, productUrls: 2 });
    expect(r.jsonLd).toMatchObject({ ok: true });
    expect(r.route).toBe("jsonld");
  });

  it("products.json returns an HTML page with 200 -> not_json, fallback used", async () => {
    const { impl } = store({ ...healthyRoutes, "/products.json?limit=50&page=1": { body: "<html>store front</html>", headers: { "content-type": "text/html" } } });
    const r = await probeStore("www.shop.example.com", fetcher(impl));
    expect(r.productsJson.code).toBe("not_json");
    expect(r.route).toBe("jsonld");
  });

  it("fallback found pages but no JSON-LD -> route none (CSV needed), with reason", async () => {
    const { impl } = store({
      ...healthyRoutes,
      "/products.json?limit=50&page=1": { status: 404 },
      "/products/glow-serum": { body: "<html>no structured data</html>" },
      "/products/desk-lamp": { body: "<html>no structured data</html>" },
    });
    const r = await probeStore("www.shop.example.com", fetcher(impl));
    expect(r.productsJson.code).toBe("not_found");
    expect(r.jsonLd.code).toBe("no_jsonld");
    expect(r.route).toBe("none");
  });

  it("not a Shopify store: no markers anywhere", async () => {
    const { impl } = store({ "/": { body: "<html>WordPress</html>" } }, { shopify: false });
    const r = await probeStore("www.shop.example.com", fetcher(impl));
    expect(r.shopify).toBe(false);
    expect(r.productsJson.code).toBe("not_shopify");
    expect(r.sitemap.code).toBe("not_found");
    expect(r.route).toBe("none");
    expect(r.shipping.code).toBe("not_found");
  });

  it("timeouts and rate limits are named", async () => {
    const timeout = () => { const e = new Error("The operation was aborted due to timeout"); e.name = "TimeoutError"; throw e; };
    const { impl } = store({ ...healthyRoutes, "/products.json?limit=50&page=1": timeout as never, "/sitemap.xml": { status: 429 } });
    const r = await probeStore("www.shop.example.com", fetcher(impl));
    expect(r.productsJson.code).toBe("timeout");
    expect(r.sitemap).toMatchObject({ code: "rate_limited", status: 429 });
  });

  it("policy page that exists but is nearly empty -> too_short", async () => {
    const { impl } = store({ ...healthyRoutes, "/policies/refund-policy": { body: "<main><div class='shopify-policy__body'>TBD</div></main>" } });
    const r = await probeStore("www.shop.example.com", fetcher(impl));
    expect(r.refund.code).toBe("too_short");
  });

  it("classifies DNS failures", () => {
    expect(classify({ url: "x", status: 0, contentType: "", text: "", truncated: false, error: "network: failed to lookup address information", errorKind: "network", shopify: false, challenge: false }).code).toBe("dns");
    expect(classify({ url: "x", status: 530, contentType: "", text: "", truncated: false, shopify: false, challenge: false }).code).toBe("dns");
  });
});

describe("catalog fallback (used by real reports)", () => {
  it.each([
    ["403", { status: 403 }],
    ["429", { status: 429 }],
    ["empty list", { body: '{"products":[]}', headers: { "content-type": "application/json" } }],
    ["HTML 200", { body: "<html></html>" }],
  ])("products.json %s -> sitemap route with pending product pages", async (_n, pj) => {
    const { impl } = store({ ...healthyRoutes, "/products.json?limit=50&page=1": pj as R }, { bareRedirect: true });
    const r = await ingestCatalog("https://shop.example.com", new Fetcher({ fetchImpl: impl, delayMs: 0, retry429Ms: 0, maxRequests: 12 }));
    expect(r.route).toBe("jsonld");
    expect(r.base).toBe("https://www.shop.example.com");
    expect(r.pendingUrls).toEqual(["https://www.shop.example.com/products/glow-serum", "https://www.shop.example.com/products/desk-lamp"]);
  });
});

it("sample list has no duplicates and includes small stores", () => {
  expect(new Set(SAMPLE_STORES).size).toBe(SAMPLE_STORES.length);
  expect(SAMPLE_STORES.length).toBe(20);
});

it("every reason code has TR and EN text", () => {
  const src = readFileSync(new URL("../src/lib/reasons.ts", import.meta.url), "utf8");
  const codes = [...src.matchAll(/^\s*\|\s*"([a-z_]+)"/gm)].map((m) => m[1]);
  expect(codes.length).toBeGreaterThan(15);
  const i18n = JSON.parse(readFileSync(new URL("../public/i18n.json", import.meta.url), "utf8"));
  for (const c of codes) {
    expect(i18n.en[`reason_${c}`], c).toBeTruthy();
    expect(i18n.tr[`reason_${c}`], c).toBeTruthy();
  }
});
