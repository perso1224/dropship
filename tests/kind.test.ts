import { describe, expect, it } from "vitest";
import { classifyKind, fromProductsJson, splitPhysical } from "../src/ingest/product";
import { ingestCsv, validateCsvPayload } from "../src/ingest/csv";
import { computeMargin, EXTREME_MARGIN } from "../src/margin/engine";
import { computeStore } from "../src/margin/store";
import { RULES, defaultAssumptions } from "../src/margin/rules";
// @ts-expect-error plain JS module from the frontend
import { shopifyCsvToRaw } from "../public/csv.js";

const k = (title: string, extra: Partial<Parameters<typeof classifyKind>[0]> = {}) => classifyKind({ title, productType: null, tags: [], ...extra });

describe("non-physical products", () => {
  it("recognises gift cards and digital goods by text", () => {
    expect(k("Synthetic Store Gift Card")).toBe("gift_card");
    expect(k("E-Gift Voucher £50")).toBe("gift_card");
    expect(k("Hediye Kartı 500 TL")).toBe("gift_card");
    expect(k("Geschenkgutschein")).toBe("gift_card");
    expect(k("Workout plan", { productType: "Digital Download" })).toBe("digital");
    expect(k("Recipe E-book")).toBe("digital");
    expect(k("Gifted Hoodie")).toBe("physical");
    expect(k("Card holder wallet")).toBe("physical");
    expect(k("Training Shorts", { tags: ["gym", "card"] })).toBe("physical");
  });

  it("uses requires_shipping from products.json", () => {
    const p = (ship: boolean[]) => fromProductsJson({ handle: "x", title: "Membership", variants: ship.map((s) => ({ price: "10.00", requires_shipping: s })) }, "https://s.example");
    expect(p([false, false]).kind).toBe("digital");
    expect(p([false, true]).kind).toBe("physical");
    expect(fromProductsJson({ handle: "y", title: "Tee", variants: [{ price: "10.00" }] }, "https://s.example").kind).toBe("physical");
  });

  it("CSV: Gift Card column and Variant Requires Shipping", () => {
    const csv = [
      "Handle,Title,Variant Price,Gift Card,Variant Requires Shipping",
      "card,Store Credit,25.00,true,false",
      "pdf,Size Guide Bundle,5.00,false,false",
      "tee,Plain Tee,19.00,false,true",
    ].join("\n");
    const raw = shopifyCsvToRaw(csv);
    const v = validateCsvPayload({ products: raw.products });
    if (typeof v === "string") throw new Error(v);
    const r = ingestCsv(v, "EUR");
    expect(r.products.map((p) => p.id)).toEqual(["tee"]);
    expect(r.excluded.map((p) => [p.id, p.kind])).toEqual([["card", "gift_card"], ["pdf", "digital"]]);
    expect(r.excludedCount).toBe(2);
    expect(r.totalFound).toBe(3);
  });

  it("splits a list", () => {
    const base = fromProductsJson({ handle: "a", title: "Tee", variants: [{ price: "1" }] }, "https://s.example");
    const { physical, excluded } = splitPhysical([base, { ...base, id: "g", kind: "gift_card" }]);
    expect(physical.map((p) => p.id)).toEqual(["a"]);
    expect(excluded.map((p) => p.id)).toEqual(["g"]);
  });
});

describe("extreme margins", () => {
  const a = defaultAssumptions("EUR");
  it("flags results below −100 % as 'assumptions may not fit'", () => {
    const cheap = computeMargin({ id: "c", title: "Sticker", price: 300, bucket: "general" }, "EU", RULES.EU, a);
    expect(cheap.marginAfterCac!).toBeLessThan(EXTREME_MARGIN);
    expect(cheap.notes).toContain("assumptions_may_not_fit");
    const normal = computeMargin({ id: "n", title: "Jacket", price: 9900, bucket: "apparel" }, "EU", RULES.EU, a);
    expect(normal.notes).not.toContain("assumptions_may_not_fit");
    const s = computeStore([{ id: "c", title: "S", price: 300, bucket: "general" }, { id: "n", title: "J", price: 9900, bucket: "apparel" }], ["EU"], RULES, a);
    expect(s.markets[0]!.extreme).toBe(1);
  });
});
