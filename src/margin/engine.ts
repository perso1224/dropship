/**
 * Margin engine: pure functions, no I/O. All money in integer cents of the store currency.
 *
 * Per product and market:
 *   gross price      = listed price (the same price tag in every market, converted only for thresholds)
 *   VAT              = gross - gross / (1 + rate)        when prices include VAT, else 0 (customer pays on top)
 *   net revenue      = gross - VAT
 *   product cost     = gross / markup                     (markup = selling price / product cost; one cost per product)
 *   duty             = by market rule (see dutyFor), 0 when the customer pays duty (DAP)
 *   payment fee      = gross x pct + fixed                (charged on what the customer pays)
 *   other fees       = enabled optional per-parcel fees / items per order (off by default)
 *   refund allowance = net revenue x refund rate
 *   profit before ads = net revenue - cost - shipping - duty - payment fee - other fees - refund allowance
 *   break-even CAC   = max(profit before ads, 0)
 *   margin after CAC = (profit before ads - CAC) / net revenue
 *   light: green if margin > greenAbove, red if margin < redBelow, otherwise yellow
 */
import { convert, roundCents } from "./money";
import type { Assumptions, Cents, DutyMode, Light, Market, MarginInput, MarginResult, MarketRules } from "./types";

/**
 * Below this margin after CAC (−100 %: losing more than the whole net revenue per sale) the
 * default assumptions probably do not fit the product (e.g. a very cheap add-on item where
 * shipping and ad cost per order exceed its price). The result gets a note instead of being hidden.
 */
export const EXTREME_MARGIN = -1;

export function trafficLight(margin: number | null, greenAbove = 0.15, redBelow = 0): Light {
  if (margin === null) return "red";
  if (margin > greenAbove) return "green";
  if (margin < redBelow) return "red";
  return "yellow";
}

/** True when the goods value (store cents) is at or below the market's low-value threshold. */
export function isLowValue(customsValue: Cents, rules: MarketRules, a: Pick<Assumptions, "storeCurrency" | "fxPerUsd">): boolean {
  if (rules.low_value_rule === "none") return false;
  return convert(customsValue / 100, a.storeCurrency, rules.currency, a.fxPerUsd) <= rules.low_value_threshold;
}

/** Enabled optional per-parcel fees for one item, store cents. Returns the ids that applied. */
export function optionalFeesFor(
  customsValue: Cents,
  rules: MarketRules,
  a: Pick<Assumptions, "storeCurrency" | "fxPerUsd" | "itemsPerOrder" | "enabledFees">,
): { total: Cents; applied: string[] } {
  let total = 0;
  const applied: string[] = [];
  for (const f of rules.optional_fees ?? []) {
    if (!a.enabledFees.includes(f.id)) continue;
    if (f.applies_to === "low_value" && !isLowValue(customsValue, rules, a)) continue;
    const perParcel = convert(f.amount, f.currency, a.storeCurrency, a.fxPerUsd) * 100;
    total += roundCents(perParcel / Math.max(1, a.itemsPerOrder));
    applied.push(f.id);
  }
  return { total, applied };
}

/** Duty for one order line. `customsValue` = goods value excl. VAT, store cents. */
export function dutyFor(
  customsValue: Cents,
  rules: MarketRules,
  bucket: MarginInput["bucket"],
  a: Pick<Assumptions, "storeCurrency" | "fxPerUsd" | "itemsPerOrder">,
): { duty: Cents; mode: DutyMode; rate: number | null } {
  const low = isLowValue(customsValue, rules, a);
  if (low && rules.low_value_rule === "duty_free") return { duty: 0, mode: "duty_free", rate: null };
  if (low && rules.low_value_rule === "flat_item_duty") {
    // One tariff line per order line; the flat duty is shared by the items of that line.
    const perOrder = convert(rules.flat_item_duty, rules.currency, a.storeCurrency, a.fxPerUsd) * 100;
    return { duty: roundCents(perOrder / Math.max(1, a.itemsPerOrder)), mode: "flat_item", rate: null };
  }
  const rate = rules.duty_by_bucket[bucket];
  return { duty: roundCents(customsValue * rate), mode: "ad_valorem", rate };
}

export function computeMargin(p: MarginInput, market: Market, rules: MarketRules, a: Assumptions): MarginResult {
  if (!Number.isInteger(p.price) || p.price < 0) throw new RangeError("price must be non-negative integer cents");
  if (!(a.markup > 0)) throw new RangeError("markup must be > 0");
  const m = a.markets[market];
  const notes: string[] = [];

  const gross = p.price;
  const vat = m.pricesIncludeVat && rules.vat_rate > 0 ? gross - roundCents(gross / (1 + rules.vat_rate)) : 0;
  if (!m.pricesIncludeVat && rules.vat_rate > 0) notes.push("vat_added_on_top");
  const net = gross - vat;
  const productCost = roundCents(gross / a.markup);

  const d = dutyFor(net, rules, p.bucket, a);
  let duty = d.duty;
  let dutyMode = d.mode;
  if (m.dutyPayer === "customer" && duty > 0) {
    duty = 0;
    dutyMode = "paid_by_customer";
    notes.push("customer_pays_duty");
  }

  const paymentFee = roundCents(gross * a.paymentFeePct) + a.paymentFeeFixed;
  const fees = optionalFeesFor(net, rules, a);
  for (const id of fees.applied) notes.push(`fee_${id}`);
  const refundAllowance = roundCents(net * a.refundRate);
  const profitBeforeAds = net - productCost - m.shipping - duty - paymentFee - fees.total - refundAllowance;
  const profitAfterCac = profitBeforeAds - m.cac;
  const marginAfterCac = net > 0 ? profitAfterCac / net : null;
  if (marginAfterCac !== null && marginAfterCac < EXTREME_MARGIN) notes.push("assumptions_may_not_fit");

  return {
    market,
    currency: a.storeCurrency,
    grossPrice: gross,
    vat,
    netRevenue: net,
    productCost,
    shipping: m.shipping,
    duty,
    dutyMode,
    dutyRate: d.rate,
    paymentFee,
    otherFees: fees.total,
    refundAllowance,
    profitBeforeAds,
    breakEvenCac: Math.max(profitBeforeAds, 0),
    cac: m.cac,
    profitAfterCac,
    marginAfterCac,
    light: trafficLight(marginAfterCac, a.greenAbove, a.redBelow),
    estimate: true,
    notes,
  };
}
