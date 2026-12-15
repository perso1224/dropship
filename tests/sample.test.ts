/**
 * Builds public/demo/sample.json, the data of the static sample report (/sample.html), from a
 * MADE-UP store. Numbers come from the real margin engine (via POST /api/margin with the fallback
 * exchange rates); the AI parts are written by hand but pass the same validation as real LLM
 * answers (quotes must appear in the text, summary uses fact placeholders only).
 * The test fails when the committed file no longer matches the engine or the rules.
 * Regenerate with:  UPDATE_SAMPLE=1 npx vitest run tests/sample.test.ts
 */
import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { margin, marginContext } from "../src/api/margin";
import { fallbackFx } from "../src/lib/fx";
import { checkBatch, type LlmProductInput, type ProductAnalysis } from "../src/llm/analyze";
import { buildFacts, checkSummary, type AnalysisCounts } from "../src/llm/summary";
import { checkChat, productFacts } from "../src/llm/chat";
import type { Product } from "../src/ingest/product";

const FILE = new URL("../public/demo/sample.json", import.meta.url);
const BASE = "https://velnora.example";
const CURRENCY = "EUR";
const MARKETS = ["US", "EU", "UK"] as const;

type Seed = [id: string, title: string, price: number, type: string, description: string, images: number, gtin: string | null];
const SEEDS: Seed[] = [
  ["glow-serum", "Velnora Glow Serum 30 ml", 24.9, "Skincare", "Clinically proven to erase wrinkles in 7 days. Cures acne overnight. With niacinamide and hyaluronic acid.", 4, null],
  ["cloud-night-lamp", "Cloud LED Night Lamp", 34.9, "Lighting", "Works with every smart home system. Soft warm light, USB-C charging, 8 hours per charge.", 5, null],
  ["linen-throw", "Stonewashed Linen Throw 130 x 170 cm", 59, "Home textiles", "100% linen, machine wash at 40 °C. Manufacturer: Velnora Textiles Ltd, 1 Example Street, Example City. Keep away from open flame.", 6, "0000000000017"],
  ["stacking-cups", "Rainbow Stacking Cups (8 pcs)", 14.9, "Toys", "Bright stacking cups for little hands. Stack, nest and pour in the bath.", 3, null],
  ["posture-strap", "Posture Support Strap", 19.9, "Wellness", "Fixes your posture instantly. Doctor recommended. Adjustable for all sizes.", 4, null],
  ["silver-hoops", "Sterling Silver Hoop Earrings", 29, "Jewelry", "925 sterling silver, 20 mm hoops. Hypoallergenic.", 5, null],
  ["seamless-leggings", "Seamless Yoga Leggings", 39, "Activewear", "High waist, four-way stretch. Squat-proof guaranteed for life.", 6, null],
  ["phone-grip", "Magnetic Phone Grip", 6.9, "Phone accessories", "Officially compatible with MagSafe. Folds flat.", 2, null],
];

const product = ([id, title, price, type, description, images, gtin]: Seed): Product => ({
  id, title, description, descriptionLength: description.length, price, priceMax: price, compareAtPrice: null, currency: CURRENCY,
  tags: [], productType: type, vendor: "Velnora", imagesCount: images, variantsCount: 1, options: [], gtin, sku: null,
  url: `${BASE}/products/${id}`, source: "products_json", kind: "physical",
});

const gpsr = (o: Record<string, unknown> = {}) => ({
  manufacturer: "missing", manufacturer_address: "missing", eu_responsible_person: "missing", safety_warnings: "missing",
  age_warning: "not_relevant", missing: ["Manufacturer name and address", "EU responsible person"], ...o,
});
const claim = (quote: string, category: string, why: string, safer: string) => ({ quote, category, why, safer });

/** Hand-written AI answer (English why/safer for both languages: the page shows them as written). */
const AI_ANSWER = {
  products: [
    { id: "glow-serum", customs_bucket: "beauty", bucket_confidence: "high", gpsr: gpsr({ safety_warnings: "unclear" }), claims: [
      claim("erase wrinkles in 7 days", "instant_result", "Promises a fast cosmetic result the listing cannot prove.", "Helps skin look smoother with regular use."),
      claim("Cures acne overnight", "medical_health", "A medical claim; cosmetics may not claim to cure a condition.", "Helps keep skin feeling clean and balanced."),
    ] },
    { id: "cloud-night-lamp", customs_bucket: "electronics", bucket_confidence: "high", gpsr: gpsr(), claims: [
      claim("Works with every smart home system", "unsupported_compatibility", "Compatibility with every system cannot be supported.", "Works with Bluetooth; see the list of tested apps."),
    ] },
    { id: "linen-throw", customs_bucket: "home_goods", bucket_confidence: "high", claims: [],
      gpsr: gpsr({ manufacturer: "present", manufacturer_address: "present", safety_warnings: "present", missing: ["EU responsible person"] }) },
    { id: "stacking-cups", customs_bucket: "toys", bucket_confidence: "high", claims: [],
      gpsr: gpsr({ age_warning: "missing", missing: ["Age warning", "Manufacturer name and address", "EU responsible person"] }) },
    { id: "posture-strap", customs_bucket: "general", bucket_confidence: "medium", gpsr: gpsr(), claims: [
      claim("Fixes your posture instantly", "instant_result", "Instant body results are rejected by most ad platforms.", "Designed to remind you to sit and stand upright."),
      claim("Doctor recommended", "medical_health", "A health endorsement that needs proof.", "Adjustable support strap for daily wear."),
    ] },
    { id: "silver-hoops", customs_bucket: "jewelry", bucket_confidence: "high", claims: [], gpsr: gpsr() },
    { id: "seamless-leggings", customs_bucket: "apparel", bucket_confidence: "high", gpsr: gpsr(), claims: [
      claim("Squat-proof guaranteed for life", "absolute_guarantee", "A lifetime guarantee the seller may not be able to honour.", "Made from opaque, four-way stretch fabric."),
    ] },
    { id: "phone-grip", customs_bucket: "electronics", bucket_confidence: "medium", gpsr: gpsr(), claims: [
      claim("Officially compatible with MagSafe", "trademark", "Uses another company's trademark and implies official approval.", "Magnetic grip for phones with a magnetic back or ring."),
    ] },
  ],
};

const SUMMARY = {
  tr: [
    { severity: "high", title: "{eu_market}: {eu_light}", text: "Reklam sonrası tahmini medyan marj {eu_margin}. Müşteri başına en fazla {eu_breakeven_cac} reklam maliyetine dayanabiliyorsun, varsayım ise {eu_assumed_cac}. Bu tahmin {markup} markup varsayımına dayanır: önce gerçek maliyetini gir, sonra fiyatı veya pazarı gözden geçir.", facts: ["eu_margin", "eu_breakeven_cac", "eu_assumed_cac", "markup"] },
    { severity: "medium", title: "Reklamda reddedilebilecek iddialar", text: "{claims_products} üründe toplam {claims_total} riskli ifade var; en sık görülen tür: {claims_top_kind}. Önerilen daha güvenli ifadeleri kullan.", facts: ["claims_products", "claims_total", "claims_top_kind"] },
    { severity: "medium", title: "AB ürün güvenliği bilgisi eksik", text: "{missing_eu_rp} ürünün metninde AB sorumlu kişi bilgisi görünmüyor. AB'ye satıyorsan bu bilgiyi ilanlara ekle.", facts: ["missing_eu_rp"] },
  ],
  en: [
    { severity: "high", title: "{eu_market}: {eu_light}", text: "Estimated median margin after ads is {eu_margin}. You can afford at most {eu_breakeven_cac} of ad cost per customer, while the assumption is {eu_assumed_cac}. This rests on the assumed {markup} markup: enter your real cost first, then review the price or the market.", facts: ["eu_margin", "eu_breakeven_cac", "eu_assumed_cac", "markup"] },
    { severity: "medium", title: "Claims ads may reject", text: "{claims_products} products use {claims_total} risky phrases; the most common kind is {claims_top_kind}. Use the safer wording suggested.", facts: ["claims_products", "claims_total", "claims_top_kind"] },
    { severity: "medium", title: "EU product-safety info missing", text: "{missing_eu_rp} product texts show no EU responsible person. If you sell to the EU, add it to the listings.", facts: ["missing_eu_rp"] },
  ],
};

/** Ready answers for the sample chat (the sample makes no API call). Same validation as real chat answers. */
const CHAT = {
  tr: {
    why_red: "{eu_market} pazarı {eu_light}: reklam sonrası tahmini medyan marj {eu_margin}. Müşteri başına reklama en fazla {eu_breakeven_cac} ayırabilirsin, varsayım ise {eu_assumed_cac}. En zayıf ürün {p1_name}: {p1_market} pazarında {p1_margin}. Bu rakamlar {markup} markup varsayımına dayanan tahminlerdir.",
    raise_margin: "Marj tahmini {markup} markup varsayımına dayanır; önce Varsayımlar sekmesinde gerçek maliyetini gir. {eu_market} pazarında kargo net gelirin yaklaşık {eu_shipping_share} kadarı, gümrük {eu_duty_share}. Fiyatı yükseltmek, kargoyu ucuzlatmak ya da müşteri başı reklam maliyetini {eu_breakeven_cac} altına indirmek marjı artırır.",
    risk_meaning: "{claims_products} üründe reklam platformlarının reddedebileceği {claims_total} ifade bulundu; en sık tür: {claims_top_kind}. Ayrıca {missing_eu_rp} ürünün metninde AB sorumlu kişi bilgisi yok. Riskler sekmesindeki daha güvenli ifadeleri kullan; bu bir kontrol listesidir, hukuki tavsiye değildir.",
  },
  en: {
    why_red: "The {eu_market} market is {eu_light}: the estimated median margin after ads is {eu_margin}. You can spend at most {eu_breakeven_cac} on ads per customer, while the assumption is {eu_assumed_cac}. The weakest product is {p1_name}: {p1_margin} in the {p1_market} market. These are estimates based on the assumed {markup} markup.",
    raise_margin: "The margin estimate rests on the assumed {markup} markup; first enter your real cost in the Inputs tab. In the {eu_market} market, shipping is about {eu_shipping_share} of net revenue and duty {eu_duty_share}. A higher price, cheaper shipping or an ad cost per customer below {eu_breakeven_cac} raises the margin.",
    risk_meaning: "{claims_products} products use {claims_total} phrases that ad platforms may reject; the most common kind is {claims_top_kind}. Also, {missing_eu_rp} product texts show no EU responsible person. Use the safer wording in the Risks tab; this is a checklist, not legal advice.",
  },
};

async function buildSample() {
  const products = SEEDS.map(product);
  const inputs: LlmProductInput[] = products.map((p) => ({ id: p.id, title: p.title, description: p.description, productType: p.productType, vendor: p.vendor, tags: p.tags }));
  const analysis: ProductAnalysis[] = [];
  for (let i = 0; i < inputs.length; i += 5) {
    const batch = inputs.slice(i, i + 5);
    const raw = { products: AI_ANSWER.products.filter((x) => batch.some((b) => b.id === x.id)) };
    const r = checkBatch(raw, batch);
    if (!("value" in r)) throw new Error(`sample AI answer invalid: ${r.errors.join("; ")}`);
    analysis.push(...r.value);
  }
  const bucket = (id: string) => analysis.find((a) => a.id === id)!.bucket;
  // Same body the phone sends (public/margin.js bodyFor with default overrides).
  const body = {
    currency: CURRENCY, markets: [...MARKETS],
    products: products.map((p) => ({ id: p.id, title: p.title, price: p.price, bucket: bucket(p.id) })),
    assumptions: { markets: {}, enabledFees: null },
  };
  const fx = fallbackFx();
  const res = await margin(new Request("https://x.dev/api/margin", { method: "POST", body: JSON.stringify(body) }), {}, { fx });
  const marginResult = await res.json();

  const counts: AnalysisCounts = {
    analysed: analysis.length,
    withClaims: analysis.filter((a) => a.claims.length).length,
    claimsTotal: analysis.reduce((s, a) => s + a.claims.length, 0),
    byCategory: analysis.flatMap((a) => a.claims).reduce((m, c) => ({ ...m, [c.category]: ((m as Record<string, number>)[c.category] ?? 0) + 1 }), {}),
    missingEuResponsiblePerson: analysis.filter((a) => a.gpsr.euResponsiblePerson !== "present").length,
    missingManufacturer: analysis.filter((a) => a.gpsr.manufacturer !== "present").length,
  };
  const ctx = await marginContext(body as never, {}, { fx });
  if (ctx instanceof Response) throw new Error("margin context failed");
  const summary: Record<string, unknown> = {};
  const chat: Record<string, unknown> = {};
  for (const lang of ["tr", "en"] as const) {
    const facts = buildFacts(ctx.store, ctx.a, counts, lang);
    const r = checkSummary({ problems: SUMMARY[lang] }, facts);
    if (!("value" in r)) throw new Error(`sample summary invalid (${lang}): ${r.errors.join("; ")}`);
    summary[lang] = r.value;
    const pf = productFacts(ctx.store, lang);
    const all = [...facts, ...pf.facts];
    const answers: Record<string, string> = {};
    for (const [k, text] of Object.entries(CHAT[lang])) {
      const c = checkChat({ kind: "report", answer: text, facts: [] }, all, pf.names, lang);
      if (!("value" in c)) throw new Error(`sample chat answer invalid (${lang}.${k}): ${c.errors.join("; ")}`);
      answers[k] = c.value.answer;
    }
    chat[lang] = answers;
  }

  const gift: Product = { ...product(["gift-card", "Velnora Gift Card", 25, "Gift Card", "", 1, null]), description: "", descriptionLength: 0, kind: "gift_card" };
  return {
    note: "GENERATED by tests/sample.test.ts from a made-up store. Do not edit by hand.",
    currency: CURRENCY,
    markets: [...MARKETS],
    catalog: {
      route: "products_json", base: BASE, shopify: true, products, totalFound: 42, excluded: [gift], excludedCount: 1,
      currency: CURRENCY, currencySource: "jsonld", jsonLdSample: { found: true }, pendingUrls: [], attempts: [], jsonLdCheck: null, warnings: [],
    },
    info: {
      reachable: true, storeName: "Velnora Home & Glow",
      shipping: { found: true, source: "standard" }, refund: { found: true, source: "standard" },
      deliveryDays: { min: 7, max: 14, quote: "Delivery in 7-14 business days" },
      returnWindowDays: { days: 14, quote: "14-day returns" }, warnings: [],
    },
    analysis,
    margin: marginResult,
    summary,
    chat,
  };
}

describe("sample report data", () => {
  it("public/demo/sample.json matches the engine, the rules and the validators", async () => {
    const built = await buildSample();
    // The hand-written summary calls the EU result red: keep that true.
    expect((built.margin as any).summary.find((s: any) => s.market === "EU").light).toBe("red");
    expect(JSON.stringify(built)).not.toMatch(/gymshark|shopify\.com\/|myshopify/i);
    const text = `${JSON.stringify(built, null, 1)}\n`;
    if (process.env.UPDATE_SAMPLE) writeFileSync(FILE, text);
    const saved = JSON.parse(readFileSync(FILE, "utf8"));
    expect(saved, "sample.json is stale: run UPDATE_SAMPLE=1 npx vitest run tests/sample.test.ts").toEqual(JSON.parse(text));
  });
});
