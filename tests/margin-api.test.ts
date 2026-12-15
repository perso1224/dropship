import { describe, expect, it } from "vitest";
import worker from "../src/worker";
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

  it("ignores out-of-range overrides", () => {
    const a = defaultAssumptions("USD");
    const o = applyOverrides(a, { markup: 0.5, refundRate: 3, markets: { US: { shipping: -1, dutyPayer: "nobody" } } });
    expect(o.markup).toBe(a.markup);
    expect(o.refundRate).toBe(a.refundRate);
    expect(o.markets.US).toEqual(a.markets.US);
  });
});
