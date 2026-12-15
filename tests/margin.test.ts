import { describe, expect, it } from "vitest";
import { computeMargin, dutyFor, trafficLight } from "../src/margin/engine";
import { computeStore, markupSensitivity, median, rankByMargin } from "../src/margin/store";
import { RULES, DEFAULTS, defaultAssumptions, validateRules, withVatCountry, RulesInvalid } from "../src/margin/rules";
import { convert, roundCents, FxMissing } from "../src/margin/money";
import { BUCKETS, type Assumptions, type MarketRules, type MarginInput } from "../src/margin/types";

/** Synthetic rules for golden cases, so editing config/rules/*.json never breaks the arithmetic tests. */
const rules = {
  EU: { ...RULES.EU, currency: "EUR", vat_rate: 0.19, vat_country: undefined, low_value_threshold: 150, low_value_rule: "flat_item_duty", flat_item_duty: 3, duty_by_bucket: { ...RULES.EU.duty_by_bucket, general: 0.04, apparel: 0.12 } },
  UK: { ...RULES.UK, currency: "GBP", vat_rate: 0.2, low_value_threshold: 135, low_value_rule: "duty_free", flat_item_duty: 0, duty_by_bucket: { ...RULES.UK.duty_by_bucket, general: 0.04 } },
  US: { ...RULES.US, currency: "USD", vat_rate: 0, low_value_threshold: 0, low_value_rule: "none", flat_item_duty: 0, duty_by_bucket: { ...RULES.US.duty_by_bucket, general: 0.3, apparel: 0.45 } },
} as Record<"EU" | "UK" | "US", MarketRules>;

const FX = { USD: 1, EUR: 0.86, GBP: 0.75 };

function assumptions(storeCurrency: string, over: Partial<Assumptions> = {}): Assumptions {
  const fixed = storeCurrency === "USD" ? 30 : storeCurrency === "EUR" ? 26 : 25;
  return {
    storeCurrency, markup: 2.5, refundRate: 0.05, paymentFeePct: 0.029, paymentFeeFixed: fixed, itemsPerOrder: 1,
    markets: {
      US: { shipping: 600, cac: 1000, pricesIncludeVat: false, dutyPayer: "seller" },
      EU: { shipping: 600, cac: 1500, pricesIncludeVat: true, dutyPayer: "seller" },
      UK: { shipping: 500, cac: 1500, pricesIncludeVat: true, dutyPayer: "seller" },
    },
    fxPerUsd: FX, greenAbove: 0.15, redBelow: 0, enabledFees: [], ...over,
  };
}

const item = (price: number, bucket: MarginInput["bucket"] = "general"): MarginInput => ({ id: "p", title: "P", price, bucket });

describe("golden cases (hand-calculated)", () => {
  it("EU, EUR 29.90, VAT-inclusive, flat EUR 3 duty", () => {
    const r = computeMargin(item(2990), "EU", rules.EU, assumptions("EUR"));
    // 2990/1.19 = 2512.61 -> 2513 net, VAT 477; cost 2990/2.5 = 1196; fee 86.71 -> 87 + 26; refund 125.65 -> 126
    expect(r).toMatchObject({
      grossPrice: 2990, vat: 477, netRevenue: 2513, productCost: 1196, shipping: 600, duty: 300, dutyMode: "flat_item",
      paymentFee: 113, refundAllowance: 126, profitBeforeAds: 178, breakEvenCac: 178, cac: 1500, profitAfterCac: -1322,
      light: "red", estimate: true,
    });
    expect(r.marginAfterCac).toBeCloseTo(-1322 / 2513, 10);
  });

  it("US, USD 49, no VAT, apparel duty 45% on the price", () => {
    const r = computeMargin(item(4900, "apparel"), "US", rules.US, assumptions("USD", { markup: 3 }));
    // cost 1633.33 -> 1633; duty 2205; fee 142.1 -> 142 + 30; refund 245
    expect(r).toMatchObject({ vat: 0, netRevenue: 4900, productCost: 1633, duty: 2205, dutyMode: "ad_valorem", dutyRate: 0.45, paymentFee: 172, refundAllowance: 245, profitBeforeAds: 45, profitAfterCac: -955, light: "red" });
  });

  it("UK, GBP 120 (under GBP 135): no duty, 20% VAT", () => {
    const r = computeMargin(item(12000), "UK", rules.UK, assumptions("GBP"));
    expect(r).toMatchObject({ vat: 2000, netRevenue: 10000, productCost: 4800, duty: 0, dutyMode: "duty_free", paymentFee: 373, refundAllowance: 500, profitBeforeAds: 3827, profitAfterCac: 2327, light: "green" });
  });

  it("UK above the threshold pays ad valorem duty on the net value", () => {
    const r = computeMargin(item(20000), "UK", rules.UK, assumptions("GBP"));
    expect(r).toMatchObject({ vat: 3333, netRevenue: 16667, duty: 667, dutyMode: "ad_valorem" });
  });

  it("EU above EUR 150 pays the bucket rate", () => {
    const r = computeMargin(item(24000, "apparel"), "EU", rules.EU, assumptions("EUR"));
    expect(r).toMatchObject({ netRevenue: 20168, duty: 2420, dutyMode: "ad_valorem", dutyRate: 0.12 });
  });

  it("EU threshold is inclusive: net exactly EUR 150 is still low value", () => {
    expect(computeMargin(item(17850), "EU", rules.EU, assumptions("EUR"))).toMatchObject({ netRevenue: 15000, dutyMode: "flat_item" });
    expect(computeMargin(item(17851), "EU", rules.EU, assumptions("EUR"))).toMatchObject({ netRevenue: 15001, dutyMode: "ad_valorem" });
  });

  it("converts the flat duty and the threshold into the store currency", () => {
    const a = assumptions("USD");
    // EUR 3 at 0.86 EUR/USD = USD 3.488 -> 349 cents
    expect(dutyFor(1000, rules.EU, "general", a)).toEqual({ duty: 349, mode: "flat_item", rate: null });
    // USD 170 VAT-inclusive -> net USD 142.86 = EUR 122.86 -> still under EUR 150
    expect(computeMargin(item(17000), "EU", rules.EU, a).dutyMode).toBe("flat_item");
    // net USD 180 = EUR 154.8 -> above
    expect(dutyFor(18000, rules.EU, "general", a).mode).toBe("ad_valorem");
  });

  it("shares the flat duty over items per order", () => {
    expect(dutyFor(1000, rules.EU, "general", assumptions("EUR", { itemsPerOrder: 2 })).duty).toBe(150);
  });

  it("DAP: customer pays duty, seller cost is 0 and it is noted", () => {
    const a = assumptions("USD");
    a.markets.US = { ...a.markets.US, dutyPayer: "customer" };
    const r = computeMargin(item(4900, "apparel"), "US", rules.US, a);
    expect(r).toMatchObject({ duty: 0, dutyMode: "paid_by_customer" });
    expect(r.notes).toContain("customer_pays_duty");
  });

  it("prices without VAT in a VAT market: VAT is added on top, revenue not reduced", () => {
    const a = assumptions("EUR");
    a.markets.EU = { ...a.markets.EU, pricesIncludeVat: false };
    const r = computeMargin(item(2990), "EU", rules.EU, a);
    expect(r).toMatchObject({ vat: 0, netRevenue: 2990 });
    expect(r.notes).toContain("vat_added_on_top");
  });

  it("zero price gives a red light and null margin, not a crash", () => {
    const r = computeMargin(item(0), "US", rules.US, assumptions("USD"));
    expect(r.marginAfterCac).toBeNull();
    expect(r.light).toBe("red");
    expect(r.breakEvenCac).toBe(0);
  });

  it("rejects invalid inputs", () => {
    expect(() => computeMargin(item(19.99 as number), "US", rules.US, assumptions("USD"))).toThrow(RangeError);
    expect(() => computeMargin(item(100), "US", rules.US, assumptions("USD", { markup: 0 }))).toThrow(RangeError);
  });
});

describe("optional fees", () => {
  const eu = { ...rules.EU, optional_fees: [{ id: "eu_parcel_handling_fee", amount: 2, currency: "EUR", per: "parcel", applies_to: "low_value", default_enabled: false, status: "proposed; NOT verified", note: "n" }] } as MarketRules;

  it("cost nothing unless enabled", () => {
    const r = computeMargin(item(2990), "EU", eu, assumptions("EUR"));
    expect(r.otherFees).toBe(0);
    expect(r.profitBeforeAds).toBe(178);
  });

  it("apply per parcel, shared over items, only to low-value parcels", () => {
    const on = assumptions("EUR", { enabledFees: ["eu_parcel_handling_fee"] });
    const r = computeMargin(item(2990), "EU", eu, on);
    expect(r).toMatchObject({ otherFees: 200, profitBeforeAds: -22 });
    expect(r.notes).toContain("fee_eu_parcel_handling_fee");
    expect(computeMargin(item(2990), "EU", eu, { ...on, itemsPerOrder: 4 }).otherFees).toBe(50);
    expect(computeMargin(item(20000), "EU", eu, on).otherFees).toBe(0);
    // EUR 2 in a USD store at 0.86 EUR/USD = USD 2.33
    expect(computeMargin(item(2990), "EU", eu, assumptions("USD", { enabledFees: ["eu_parcel_handling_fee"] })).otherFees).toBe(233);
  });

  it("are validated", () => {
    const bad = (f: object) => () => validateRules({ ...RULES.EU, optional_fees: [{ ...RULES.EU.optional_fees![0], ...f }] }, "EU");
    expect(bad({ per: "item" })).toThrow(RulesInvalid);
    expect(bad({ amount: -1 })).toThrow(RulesInvalid);
    expect(bad({ default_enabled: "no" })).toThrow(RulesInvalid);
    expect(() => validateRules({ ...RULES.UK, low_value_rule_ends_by: "Oct 2028" }, "UK")).toThrow(RulesInvalid);
  });
});

describe("traffic light boundaries", () => {
  it.each([
    [0.1501, "green"], [0.15, "yellow"], [0.05, "yellow"], [0, "yellow"], [-0.0001, "red"], [null, "red"],
  ] as const)("%s -> %s", (m, light) => expect(trafficLight(m)).toBe(light));
});

describe("properties", () => {
  const prices = [500, 1999, 2990, 4900, 9900, 17850, 25000];
  const markets = ["US", "EU", "UK"] as const;
  it("break-even CAC equals profit before ads when positive", () => {
    for (const p of prices) for (const m of markets) {
      const r = computeMargin(item(p), m, rules[m], assumptions("EUR"));
      expect(r.breakEvenCac).toBe(Math.max(0, r.profitBeforeAds));
      expect(r.profitAfterCac).toBe(r.profitBeforeAds - r.cac);
      expect(r.netRevenue + r.vat).toBe(r.grossPrice);
    }
  });
  it("a higher markup never lowers profit", () => {
    for (const p of prices) for (const m of markets) {
      let prev = -Infinity;
      for (const markup of [1.2, 1.5, 2, 2.5, 3, 4, 5]) {
        const profit = computeMargin(item(p), m, rules[m], assumptions("EUR", { markup })).profitBeforeAds;
        expect(profit).toBeGreaterThanOrEqual(prev);
        prev = profit;
      }
    }
  });
  it("a higher CAC never raises the margin", () => {
    for (const p of prices) for (const m of markets) {
      let prev = Infinity;
      for (const cac of [0, 500, 1000, 2000, 4000]) {
        const a = assumptions("EUR");
        a.markets[m] = { ...a.markets[m], cac };
        const margin = computeMargin(item(p), m, rules[m], a).marginAfterCac!;
        expect(margin).toBeLessThanOrEqual(prev);
        prev = margin;
      }
    }
  });
});

describe("store level", () => {
  const products: MarginInput[] = [
    { id: "a", title: "Cheap", price: 1500, bucket: "general" },
    { id: "b", title: "Mid", price: 4900, bucket: "apparel" },
    { id: "c", title: "Premium", price: 12000, bucket: "general" },
  ];
  it("summarises each market by the median margin", () => {
    const s = computeStore(products, ["EU", "US"], rules, assumptions("EUR"));
    expect(s.products).toHaveLength(3);
    const eu = s.markets.find((m) => m.market === "EU")!;
    const margins = s.products.map((p) => p.byMarket.EU!.marginAfterCac!);
    expect(eu.medianMargin).toBeCloseTo(median(margins)!, 12);
    expect(eu.counts.green + eu.counts.yellow + eu.counts.red).toBe(3);
    expect(eu.estimate).toBe(true);
    expect(rankByMargin(s.products, "EU")[0]!.id).toBe("a");
  });
  it("markup sensitivity rises with markup", () => {
    const rows = markupSensitivity(products, ["EU"], rules, assumptions("EUR"), [1.5, 2.5, 4]);
    expect(rows.map((r) => r.markup)).toEqual([1.5, 2.5, 4]);
    expect(rows[0]!.byMarket.EU!).toBeLessThan(rows[2]!.byMarket.EU!);
  });
  it("median", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("rules files and defaults", () => {
  it("all three rules files are valid, sourced and labelled", () => {
    for (const m of ["US", "EU", "UK"] as const) {
      const r = RULES[m];
      expect(r.source.length).toBeGreaterThan(0);
      for (const b of BUCKETS) expect(r.duty_by_bucket[b]).toBeGreaterThanOrEqual(0);
      expect(r.checked_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
  it("rejects missing fields and unverified values marked above low", () => {
    const { vat_rate: _v, ...noVat } = RULES.UK;
    expect(() => validateRules(noVat, "UK")).toThrow(RulesInvalid);
    expect(() => validateRules({ ...RULES.UK, confidence: "high" }, "UK")).toThrow(/must be low/);
    expect(() => validateRules({ ...RULES.UK, duty_by_bucket: { general: 0.1 } }, "UK")).toThrow(/duty_by_bucket\.electronics/);
    expect(() => validateRules({ ...RULES.UK, market: "US" }, "UK")).toThrow(RulesInvalid);
    expect(() => validateRules({ ...RULES.EU, vat_rate: 0.25 }, "EU")).toThrow(/vat_rates_by_country/);
  });
  it("switches EU VAT country", () => {
    expect(withVatCountry(RULES.EU, "SE").vat_rate).toBe(0.25);
    expect(() => withVatCountry(RULES.EU, "XX")).toThrow(RulesInvalid);
  });
  it("converts default assumptions into the store currency", () => {
    const a = defaultAssumptions("EUR");
    expect(a.markets.EU.shipping).toBe(roundCents(DEFAULTS.markets.EU.shipping_usd * 0.86 * 100));
    expect(a.paymentFeeFixed).toBe(26);
    expect(a.markup).toBe(2.5);
    expect(() => defaultAssumptions("XYZ")).toThrow(FxMissing);
    expect(convert(10, "EUR", "EUR", {})).toBe(10);
  });
});
