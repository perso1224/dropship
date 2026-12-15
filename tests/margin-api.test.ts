import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/worker";
import { resetFxMemo } from "../src/lib/fx";
import { fakeFetch } from "./helpers";
import { applyOverrides } from "../src/api/margin";
import { defaultAssumptions } from "../src/margin/rules";
import type { Env } from "../src/lib/env";

const CODE = "test-code-123";
const post = (body: unknown) =>
  worker.fetch(new Request("https://x.dev/api/margin", { method: "POST", headers: { "X-Access-Code": CODE }, body: JSON.stringify(body) }), { ACCESS_CODE: CODE } as Env);

const products = [
  { id: "serum", title: "Glow Serum", price: 29.9, bucket: "beauty" },
  { id: "lamp", title: "Desk Lamp", price: 59 },
  { id: "noprice", title: "No price", price: null },
];

const LIVE = { result: "success", base_code: "USD", rates: { USD: 1, EUR: 0.9, GBP: 0.78, TRY: 49.2, CAD: 1.4, AUD: 1.5 } };

beforeEach(() => {
  resetFxMemo();
  vi.stubGlobal("fetch", fakeFetch({ "https://open.er-api.com/v6/latest/USD": JSON.stringify(LIVE) }).impl);
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /api/margin", () => {
  it("computes every market with defaults, in currency units, labelled as estimates", async () => {
    const r = await post({ currency: "EUR", products });
    const j = await r.json() as any;
    expect(r.status).toBe(200);
    expect(j.estimate).toBe(true);
    expect(j.skipped).toEqual(["noprice"]);
    expect(j.products).toHaveLength(2);
    expect(j.products[0].byMarket.EU.grossPrice).toBe(29.9);
    expect(j.products[1].bucket).toBe("general");
    expect(j.summary.map((s: any) => s.market)).toEqual(["US", "EU", "UK"]);
    expect(j.assumptions.markup).toBe(2.5);
    expect(j.rules.EU.confidence).toBe("low");
    expect(j.rules.EU.sources.length).toBeGreaterThan(0);
    expect(j.sensitivity.map((s: any) => s.markup)).toEqual([1.5, 2, 2.5, 3, 4]);
    expect(j.worstFirst.EU).toHaveLength(2);
  });

  it("applies the markup slider and per-market overrides", async () => {
    const base = await (await post({ currency: "EUR", products, markets: ["EU"] })).json() as any;
    const more = await (await post({ currency: "EUR", products, markets: ["EU"], assumptions: { markup: 4, markets: { EU: { cac: 5 } } } })).json() as any;
    expect(more.assumptions.markets.EU.cac).toBe(5);
    expect(more.products[0].byMarket.EU.profitAfterCac).toBeGreaterThan(base.products[0].byMarket.EU.profitAfterCac);
    expect(Object.keys(more.rules)).toEqual(["EU"]);
  });

  it("switches the EU VAT country", async () => {
    const j = await (await post({ currency: "EUR", products, markets: ["EU"], assumptions: { euVatCountry: "SE" } })).json() as any;
    expect(j.rules.EU.vatRate).toBe(0.25);
    expect(j.assumptions.euVatCountry).toBe("SE");
  });

  it("explains missing currency and missing exchange rates", async () => {
    expect((await post({ products })).status).toBe(400);
    const r = await post({ currency: "JPY", products });
    expect(((await r.json()) as any).error.code).toBe("fx_missing");
    const ok = await post({ currency: "JPY", products, assumptions: { fxPerUsd: { JPY: 150 } } });
    expect(ok.status).toBe(200);
  });

  it("uses the live daily rates and says so", async () => {
    const j = await (await post({ currency: "TRY", products })).json() as any;
    expect(j.assumptions.fxPerUsd.TRY).toBe(49.2);
    expect(j.assumptions.fx).toMatchObject({ kind: "live", source: "open.er-api.com", overridden: false });
  });

  it("falls back to the config rates when no provider answers", async () => {
    vi.stubGlobal("fetch", fakeFetch({}).impl);
    const j = await (await post({ currency: "TRY", products })).json() as any;
    expect(j.assumptions.fxPerUsd.TRY).toBe(48);
    expect(j.assumptions.fx.kind).toBe("fallback");
  });

  it("the EU parcel fee is off by default and costs EUR 2 per parcel when switched on", async () => {
    const one = [{ id: "a", title: "A", price: 29.9 }];
    const off = await (await post({ currency: "EUR", products: one, markets: ["EU"] })).json() as any;
    expect(off.assumptions.enabledFees).toEqual([]);
    expect(off.products[0].byMarket.EU.otherFees).toBe(0);
    expect(off.rules.EU.optionalFees[0]).toMatchObject({ id: "eu_parcel_handling_fee", amount: 2, defaultEnabled: false });
    expect(off.rules.EU.optionalFees[0].status).toMatch(/NOT verified/);
    const on = await (await post({ currency: "EUR", products: one, markets: ["EU"], assumptions: { enabledFees: ["eu_parcel_handling_fee"] } })).json() as any;
    expect(on.products[0].byMarket.EU.otherFees).toBe(2);
    expect(on.products[0].byMarket.EU.profitBeforeAds).toBeCloseTo(off.products[0].byMarket.EU.profitBeforeAds - 2, 6);
    expect(on.products[0].byMarket.EU.notes).toContain("fee_eu_parcel_handling_fee");
  });

  it("reports the UK low-value end date", async () => {
    const j = await (await post({ currency: "GBP", products, markets: ["UK"] })).json() as any;
    expect(j.rules.UK.lowValueRuleEndsBy).toBe("2028-10");
  });

  it("ignores out-of-range overrides", () => {
    const a = defaultAssumptions("USD");
    const o = applyOverrides(a, { markup: 0.5, refundRate: 3, markets: { US: { shipping: -1, dutyPayer: "nobody" } } });
    expect(o.markup).toBe(a.markup);
    expect(o.refundRate).toBe(a.refundRate);
    expect(o.markets.US).toEqual(a.markets.US);
  });
});
