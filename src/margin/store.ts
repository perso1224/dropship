/** Store-level views built from per-product results: market verdicts, best/worst, markup sensitivity. */
import { computeMargin, trafficLight } from "./engine";
import type { Assumptions, Light, Market, MarginInput, MarginResult, MarketRules } from "./types";

export interface ProductMargins {
  id: string;
  title: string;
  bucket: MarginInput["bucket"];
  byMarket: Partial<Record<Market, MarginResult>>;
}

export interface MarketSummary {
  market: Market;
  products: number;
  /** Median margin after assumed CAC across products. */
  medianMargin: number | null;
  /** Median break-even CAC (cents). */
  medianBreakEvenCac: number;
  light: Light;
  counts: Record<Light, number>;
  /** Products whose margin is below EXTREME_MARGIN (assumptions may not fit them). */
  extreme: number;
  estimate: true;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function computeStore(
  products: MarginInput[],
  markets: Market[],
  rules: Record<Market, MarketRules>,
  a: Assumptions,
): { products: ProductMargins[]; markets: MarketSummary[] } {
  const rows = products.map((p) => ({
    id: p.id,
    title: p.title,
    bucket: p.bucket,
    byMarket: Object.fromEntries(markets.map((m) => [m, computeMargin(p, m, rules[m], a)])) as ProductMargins["byMarket"],
  }));
  const summaries = markets.map((m): MarketSummary => {
    const rs = rows.map((r) => r.byMarket[m]!);
    const margins = rs.map((r) => r.marginAfterCac).filter((x): x is number => x !== null);
    const med = median(margins);
    const counts = { green: 0, yellow: 0, red: 0 } as Record<Light, number>;
    for (const r of rs) counts[r.light]++;
    return {
      market: m,
      products: rs.length,
      medianMargin: med,
      medianBreakEvenCac: Math.round(median(rs.map((r) => r.breakEvenCac)) ?? 0),
      light: trafficLight(med, a.greenAbove, a.redBelow),
      counts,
      extreme: rs.filter((r) => r.notes.includes("assumptions_may_not_fit")).length,
      estimate: true,
    };
  });
  return { products: rows, markets: summaries };
}

/** Products ordered by margin in one market: worst first. */
export function rankByMargin(rows: ProductMargins[], market: Market): ProductMargins[] {
  const v = (r: ProductMargins) => r.byMarket[market]?.marginAfterCac ?? -Infinity;
  return [...rows].sort((a, b) => v(a) - v(b) || a.title.localeCompare(b.title));
}

/** "If your real markup is X": median margin per market for each markup. */
export function markupSensitivity(
  products: MarginInput[],
  markets: Market[],
  rules: Record<Market, MarketRules>,
  a: Assumptions,
  markups: number[],
): { markup: number; byMarket: Record<string, number | null> }[] {
  return markups.map((markup) => {
    const s = computeStore(products, markets, rules, { ...a, markup });
    return { markup, byMarket: Object.fromEntries(s.markets.map((x) => [x.market, x.medianMargin])) };
  });
}
