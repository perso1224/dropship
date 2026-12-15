import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { Fetcher } from "../src/lib/fetcher";
import { fromProductsJson, parsePrice, selectProducts, type Product } from "../src/ingest/product";
import { ingestCatalog, ingestProductPages, currencyFromHtml, spread } from "../src/ingest/catalog";
import { fetchStoreInfo, extractDeliveryDays, extractReturnWindow } from "../src/ingest/storeinfo";
import { ingestCsv, validateCsvPayload } from "../src/ingest/csv";
import { signTicket, verifyTicket } from "../src/lib/ticket";
// @ts-expect-error plain JS module from the frontend
import { parseCsv, shopifyCsvToRaw } from "../public/csv.js";
import { fakeFetch } from "./helpers";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const BASE = "https://shop.example.com";
const json = (body: string) => ({ body, headers: { "content-type": "application/json" } });

describe("product model", () => {
  it("parses prices in different formats", () => {
    expect(parsePrice("29.90")).toBe(29.9);
    expect(parsePrice("1.234,56 €")).toBe(1234.56);
    expect(parsePrice("$1,234.56")).toBe(1234.56);
    expect(parsePrice("12,99")).toBe(12.99);
    expect(parsePrice("")).toBeNull();
    expect(parsePrice(null)).toBeNull();
  });

  it("maps a products.json item", () => {
    const [serum, lamp, coat] = (JSON.parse(fx("products.json")).products as Record<string, unknown>[]).map((p) => fromProductsJson(p, BASE));
    expect(serum).toMatchObject({
      id: "glow-serum", title: "Glow Serum 30ml", price: 29.9, compareAtPrice: 49.9, productType: "Skincare",
      tags: ["serum", "vitamin c"], imagesCount: 2, variantsCount: 1, options: [], sku: "GS-30",
      url: "https://shop.example.com/products/glow-serum", source: "products_json", currency: null,
    });
    expect(serum!.description).toContain("Erases wrinkles overnight!");
    expect(lamp).toMatchObject({ price: 59, priceMax: 64, tags: ["lighting", "desk"], options: [{ name: "Color", values: ["Black", "White"] }] });
    expect(coat).toMatchObject({ descriptionLength: 0, imagesCount: 0 });
  });

  it("selects at most N products spread over price and types", () => {
    const mk = (i: number, type: string): Product => ({
      id: `p${i}`, title: `P${i}`, description: "", descriptionLength: 0, price: i, priceMax: i, compareAtPrice: null,
      currency: "USD", tags: [], productType: type, vendor: null, imagesCount: 1, variantsCount: 1, options: [], gtin: null,
      sku: null, url: null, source: "products_json", kind: "physical",
    });
    const all = Array.from({ length: 100 }, (_, i) => mk(i + 1, i % 3 === 0 ? "A" : i % 3 === 1 ? "B" : "C"));
    const sel = selectProducts(all, 15);
    expect(sel).toHaveLength(15);
    expect(new Set(sel.map((p) => p.id)).size).toBe(15);
    const prices = sel.map((p) => p.price!);
    expect(Math.min(...prices)).toBeLessThanOrEqual(7);
    expect(Math.max(...prices)).toBeGreaterThanOrEqual(93);
    expect(new Set(sel.map((p) => p.productType)).size).toBe(3);
    expect(selectProducts(all.slice(0, 4), 15)).toHaveLength(4);
  });

  it("spreads picks evenly", () => {
    expect(spread([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5)).toEqual([1, 3, 5, 7, 9]);
  });
});

describe("catalog ingestion", () => {
  it("route 1: products.json + one product page for currency and JSON-LD sample", async () => {
    const { impl, calls } = fakeFetch({
      [`${BASE}/products.json?limit=50&page=1`]: json(fx("products.json")),
      [`${BASE}/products/glow-serum`]: fx("product-page.html"),
    });
    const r = await ingestCatalog(BASE, new Fetcher({ fetchImpl: impl, delayMs: 0 }));
    expect(r.route).toBe("products_json");
    expect(r.products).toHaveLength(3);
    expect(r.currency).toBe("EUR");
    expect(r.currencySource).toBe("jsonld");
    expect(r.products.every((p) => p.currency === "EUR")).toBe(true);
    expect(r.jsonLdSample).toMatchObject({ found: true, hasOffer: true, hasGtin: true, hasBrand: true });
    expect(calls).toHaveLength(2);
  });

  it("route 2: falls back to sitemap when products.json is blocked", async () => {
    const { impl } = fakeFetch({
      [`${BASE}/products.json?limit=50&page=1`]: { status: 403, body: "<html>blocked</html>" },
      [`${BASE}/sitemap.xml`]: fx("sitemap.xml"),
      [`${BASE}/sitemap_products_1.xml?from=1&to=99`]: fx("sitemap_products.xml"),
    });
    const r = await ingestCatalog(BASE, new Fetcher({ fetchImpl: impl, delayMs: 0 }));
    expect(r.route).toBe("jsonld");
    expect(r.attempts[0]).toMatchObject({ route: "products_json", ok: false, code: "blocked", status: 403 });
    expect(r.attempts[1]).toMatchObject({ route: "sitemap", ok: true });
    expect(r.pendingUrls).toEqual([`${BASE}/products/glow-serum`, `${BASE}/products/desk-lamp`]);
  });

  it("route 2 pages: reads JSON-LD, rejects foreign URLs, reports pages without JSON-LD", async () => {
    const { impl, calls } = fakeFetch({
      [`${BASE}/products/glow-serum`]: fx("product-page.html"),
      [`${BASE}/products/desk-lamp`]: "<html><body>no structured data</body></html>",
    });
    const r = await ingestProductPages(BASE, [`${BASE}/products/glow-serum`, `${BASE}/products/desk-lamp`, "https://evil.example.org/products/x"], new Fetcher({ fetchImpl: impl, delayMs: 0 }));
    expect(r.products).toHaveLength(1);
    expect(r.products[0]).toMatchObject({ title: "Glow Serum 30ml", price: 29.9, currency: "EUR", gtin: "4006381333931", vendor: "Lumo Labs", imagesCount: 2, source: "jsonld" });
    expect(r.failed.map((x) => x.code)).toEqual(["no_jsonld", "url_blocked"]);
    expect(calls).not.toContain("https://evil.example.org/products/x");
  });

  it("reports a clear failure when nothing works", async () => {
    const { impl } = fakeFetch({});
    const r = await ingestCatalog(BASE, new Fetcher({ fetchImpl: impl, delayMs: 0 }));
    expect(r.route).toBe("none");
    expect(r.warnings).toContain("no_catalog");
  });

  it("finds currency hints in HTML", () => {
    expect(currencyFromHtml('<meta property="og:price:currency" content="GBP">')).toBe("GBP");
    expect(currencyFromHtml("nothing")).toBeNull();
  });
});

describe("store info", () => {
  it("reads home page, policies, delivery days and return window", async () => {
    const { impl } = fakeFetch({
      [`${BASE}/`]: fx("home.html"),
      [`${BASE}/policies/shipping-policy`]: fx("shipping-policy.html"),
      [`${BASE}/policies/refund-policy`]: fx("refund-policy.html"),
    });
    const info = await fetchStoreInfo(BASE, new Fetcher({ fetchImpl: impl, delayMs: 0 }));
    expect(info).toMatchObject({ reachable: true, isShopify: true, storeName: "Lumo Labs", currency: "EUR" });
    expect(info.homeJsonLdTypes).toEqual(["Organization", "WebSite"]);
    expect(info.shipping.found).toBe(true);
    expect(info.shipping.text).not.toContain("Footer links");
    expect(info.shipping.text).not.toContain("Menu");
    expect(info.deliveryDays).toMatchObject({ min: 1, max: 3 });
    expect(info.returnWindowDays?.days).toBe(30);
    expect(info.warnings).toEqual([]);
  });

  it("warns when policies are missing", async () => {
    const { impl } = fakeFetch({ [`${BASE}/`]: "<html>plain site</html>" });
    const info = await fetchStoreInfo(BASE, new Fetcher({ fetchImpl: impl, delayMs: 0 }));
    expect(info.warnings).toEqual(["not_shopify", "no_shipping_policy", "no_refund_policy"]);
  });

  it("extracts delivery ranges in EN and TR", () => {
    expect(extractDeliveryDays("Delivery takes 7 to 14 days.")).toMatchObject({ min: 7, max: 14 });
    expect(extractDeliveryDays("Teslimat 3-5 iş günü sürer.")).toMatchObject({ min: 3, max: 5 });
    expect(extractDeliveryDays("Arrives within 10 business days")).toMatchObject({ min: 10, max: 10 });
    expect(extractDeliveryDays("Fast shipping!")).toBeNull();
    expect(extractReturnWindow("You can request a refund within 14 days of delivery.")?.days).toBe(14);
    expect(extractReturnWindow("No info")).toBeNull();
  });
});

describe("CSV", () => {
  it("parses quoted fields with commas, quotes and newlines", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi""\nthere"\n')).toEqual([["a", "b"], ["x, y", 'say "hi"\nthere']]);
  });

  it("groups a Shopify export by handle", () => {
    const { products, error } = shopifyCsvToRaw(fx("shopify-export.csv"));
    expect(error).toBeNull();
    expect(products).toHaveLength(3);
    const belt = products[0];
    expect(belt).toMatchObject({ handle: "posture-belt", title: "Posture Corrector Belt", type: "Health", images: 3, options: [{ name: "Size", values: ["S", "M"] }] });
    expect(belt.variants).toHaveLength(2);
    expect(belt.bodyHtml).toContain('"clinically proven"');
  });

  it("rejects a non-Shopify CSV", () => {
    expect(shopifyCsvToRaw("name,price\nx,1").error).toBe("csv_not_shopify");
  });

  it("validates and normalises CSV products, skipping archived ones", () => {
    const raw = validateCsvPayload(shopifyCsvToRaw(fx("shopify-export.csv")));
    expect(Array.isArray(raw)).toBe(true);
    const { products, totalFound } = ingestCsv(raw as never, "USD");
    expect(totalFound).toBe(2);
    expect(products[0]).toMatchObject({ id: "posture-belt", price: 24.99, compareAtPrice: 39.99, imagesCount: 3, variantsCount: 2, currency: "USD", tags: ["posture", "belt"], source: "csv" });
    expect(products[1]).toMatchObject({ id: "led-strip", gtin: "5901234123457", options: [] });
    expect(validateCsvPayload({ products: [] })).toBe("no products in file");
    expect(validateCsvPayload(null)).toBe("products array missing");
  });
});

describe("tickets", () => {
  it("round-trips, rejects tampering, wrong secret and expiry", async () => {
    const exp = Math.floor(Date.now() / 1000) + 60;
    const t = await signTicket({ s: BASE, exp }, "secret-code-1");
    expect(await verifyTicket(t, "secret-code-1")).toEqual({ s: BASE, exp });
    expect(await verifyTicket(t, "other-code-22")).toBeNull();
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ s: "https://evil.example.org", exp })).toString("base64url");
    expect(await verifyTicket(`${forged}.${sig}`, "secret-code-1")).toBeNull();
    expect(await verifyTicket(`${body}.${sig}`, "secret-code-1", (exp + 1) * 1000)).toBeNull();
    expect(await verifyTicket("garbage", "secret-code-1")).toBeNull();
  });
});
