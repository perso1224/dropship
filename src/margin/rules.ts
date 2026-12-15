/**
 * Loads and validates config/rules/{us,eu,uk}.json and config/defaults.json.
 * A missing or malformed field throws (and fails the tests); nothing is silently defaulted.
 */
import us from "../../config/rules/us.json";
import eu from "../../config/rules/eu.json";
import uk from "../../config/rules/uk.json";
import defaultsJson from "../../config/defaults.json";
import { BUCKETS, MARKETS, type Assumptions, type Market, type MarketRules } from "./types";
import { convert, toCents } from "./money";

export class RulesInvalid extends Error {}

const isRate = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 1.5;
const CONF = ["high", "medium", "low"];

export function validateRules(raw: unknown, market: Market): MarketRules {
  const r = raw as Record<string, unknown>;
  const bad = (msg: string): never => {
    throw new RulesInvalid(`${market} rules: ${msg}`);
  };
  if (!r || typeof r !== "object") bad("not an object");
  if (r.market !== market) bad(`market must be "${market}"`);
  if (typeof r.currency !== "string" || !/^[A-Z]{3}$/.test(r.currency)) bad("currency must be a 3-letter code");
  if (typeof r.checked_on !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(r.checked_on)) bad("checked_on must be YYYY-MM-DD");
  if (!CONF.includes(r.confidence as string)) bad("confidence must be high|medium|low");
  if (typeof r.verified_from_official_source !== "boolean") bad("verified_from_official_source must be boolean");
  if (!isRate(r.vat_rate)) bad("vat_rate must be a rate between 0 and 1.5");
  if (typeof r.low_value_threshold !== "number" || r.low_value_threshold < 0) bad("low_value_threshold must be >= 0");
  if (!["flat_item_duty", "duty_free", "none"].includes(r.low_value_rule as string)) bad("low_value_rule invalid");
  if (typeof r.flat_item_duty !== "number" || r.flat_item_duty < 0) bad("flat_item_duty must be >= 0");
  const d = r.duty_by_bucket as Record<string, unknown>;
  if (!d || typeof d !== "object") bad("duty_by_bucket missing");
  for (const b of BUCKETS) if (!isRate(d[b])) bad(`duty_by_bucket.${b} missing or invalid`);
  const fc = r.field_confidence as Record<string, unknown>;
  for (const k of ["vat_rate", "low_value_threshold", "flat_item_duty", "duty_by_bucket"]) {
    if (!fc || !CONF.includes(fc[k] as string)) bad(`field_confidence.${k} missing`);
  }
  if (!Array.isArray(r.source) || r.source.length === 0) bad("source must list at least one reference");
  for (const s of r.source as Record<string, unknown>[]) {
    if (typeof s.url !== "string" || !s.url.startsWith("https://") || typeof s.what !== "string") bad("each source needs what + https url");
  }
  if (!Array.isArray(r.notes)) bad("notes must be an array");
  // CLAUDE.md: a number not verified from an official source must be marked low confidence.
  if (r.verified_from_official_source === false) {
    if (r.confidence !== "low") bad("confidence must be low while verified_from_official_source is false");
    for (const [k, v] of Object.entries(fc)) if (v !== "low") bad(`field_confidence.${k} must be low while unverified`);
  }
  if (r.low_value_rule_ends_by !== undefined && (typeof r.low_value_rule_ends_by !== "string" || !/^\d{4}-\d{2}(-\d{2})?$/.test(r.low_value_rule_ends_by))) {
    bad("low_value_rule_ends_by must be YYYY-MM or YYYY-MM-DD");
  }
  if (r.optional_fees !== undefined) {
    if (!Array.isArray(r.optional_fees)) bad("optional_fees must be an array");
    const ids = new Set<string>();
    for (const f of r.optional_fees as Record<string, unknown>[]) {
      if (typeof f.id !== "string" || !/^[a-z0-9_]{1,40}$/.test(f.id) || ids.has(f.id)) bad("optional_fees: id must be unique snake_case");
      ids.add(f.id as string);
      if (typeof f.amount !== "number" || !(f.amount >= 0) || f.amount > 1000) bad(`optional_fees.${f.id}: amount invalid`);
      if (typeof f.currency !== "string" || !/^[A-Z]{3}$/.test(f.currency)) bad(`optional_fees.${f.id}: currency invalid`);
      if (f.per !== "parcel") bad(`optional_fees.${f.id}: per must be "parcel"`);
      if (f.applies_to !== "low_value" && f.applies_to !== "all") bad(`optional_fees.${f.id}: applies_to invalid`);
      if (typeof f.default_enabled !== "boolean") bad(`optional_fees.${f.id}: default_enabled must be boolean`);
      if (typeof f.status !== "string" || typeof f.note !== "string") bad(`optional_fees.${f.id}: status and note required`);
    }
    if (!fc || !CONF.includes(fc.optional_fees as string)) bad("field_confidence.optional_fees missing");
  }
  if (r.vat_country !== undefined) {
    const by = r.vat_rates_by_country as Record<string, number> | undefined;
    if (!by || by[r.vat_country as string] !== r.vat_rate) bad("vat_rate must equal vat_rates_by_country[vat_country]");
  }
  return r as unknown as MarketRules;
}

export const RULES: Record<Market, MarketRules> = {
  US: validateRules(us, "US"),
  EU: validateRules(eu, "EU"),
  UK: validateRules(uk, "UK"),
};

/** Same rules with the EU VAT rate of another member state. */
export function withVatCountry(rules: MarketRules, country: string): MarketRules {
  const rate = rules.vat_rates_by_country?.[country];
  if (rate === undefined) throw new RulesInvalid(`${rules.market}: no VAT rate for ${country}`);
  return { ...rules, vat_country: country, vat_rate: rate };
}

export const DEFAULTS = defaultsJson;

/** Fee ids that are on by default in the given rules. */
export function defaultEnabledFees(rules: Record<Market, MarketRules>): string[] {
  return MARKETS.flatMap((m) => (rules[m].optional_fees ?? []).filter((f) => f.default_enabled).map((f) => f.id));
}

/** Defaults converted into store-currency cents. Throws FxMissing for an unknown currency. */
export function defaultAssumptions(storeCurrency: string, fxPerUsd: Record<string, number> = DEFAULTS.fx_per_usd): Assumptions {
  const usd = (x: number) => toCents(convert(x, "USD", storeCurrency, fxPerUsd));
  const markets = {} as Assumptions["markets"];
  for (const m of MARKETS) {
    const d = DEFAULTS.markets[m];
    markets[m] = {
      shipping: usd(d.shipping_usd),
      cac: usd(d.cac_usd),
      pricesIncludeVat: d.prices_include_vat,
      dutyPayer: d.duty_payer as "seller" | "customer",
    };
  }
  return {
    storeCurrency,
    markup: DEFAULTS.markup,
    refundRate: DEFAULTS.refund_rate,
    paymentFeePct: DEFAULTS.payment_fee_pct,
    paymentFeeFixed: usd(DEFAULTS.payment_fee_fixed_usd),
    itemsPerOrder: DEFAULTS.items_per_order,
    markets,
    fxPerUsd: { ...fxPerUsd },
    greenAbove: DEFAULTS.traffic_light.green_above,
    redBelow: DEFAULTS.traffic_light.red_below,
    enabledFees: [],
  };
}
