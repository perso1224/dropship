/** Margin engine types. All money values are integer minor units (cents) of the store currency. */

export type Market = "US" | "EU" | "UK";
export const MARKETS: Market[] = ["US", "EU", "UK"];

export type Bucket = "general" | "electronics" | "apparel" | "footwear" | "home_goods" | "toys" | "beauty" | "jewelry";
export const BUCKETS: Bucket[] = ["general", "electronics", "apparel", "footwear", "home_goods", "toys", "beauty", "jewelry"];

export type Confidence = "high" | "medium" | "low";
export type Cents = number;

export interface SourceRef {
  what: string;
  publisher: string;
  url: string;
  status: string;
}

/** An extra per-parcel charge that is not (yet) certain. Off unless the user switches it on. */
export interface OptionalFee {
  id: string;
  amount: number;
  /** Currency of `amount`. */
  currency: string;
  per: "parcel";
  /** "low_value": only parcels at or below the market's low-value threshold. */
  applies_to: "low_value" | "all";
  /** YYYY-MM or YYYY-MM-DD the fee would start. Informational. */
  from?: string;
  default_enabled: boolean;
  status: string;
  note: string;
}

/** config/rules/{us,eu,uk}.json */
export interface MarketRules {
  market: Market;
  /** Currency of the thresholds and the flat duty. */
  currency: string;
  checked_on: string;
  confidence: Confidence;
  verified_from_official_source: boolean;
  vat_rate: number;
  vat_country?: string;
  vat_rates_by_country?: Record<string, number>;
  /** Goods value (excl. VAT) at or below which `low_value_rule` applies. 0 = no threshold. */
  low_value_threshold: number;
  low_value_rule: "flat_item_duty" | "duty_free" | "none";
  /** Per item (tariff line) in a parcel, in `currency`, when low_value_rule = flat_item_duty. */
  flat_item_duty: number;
  /** Ad valorem duty rate per bucket, applied above the threshold (or always when rule = none). */
  duty_by_bucket: Record<Bucket, number>;
  field_confidence: Record<string, Confidence>;
  source: SourceRef[];
  notes: string[];
  origin_assumed?: string;
  /** YYYY-MM by which the low-value rule is expected to end (informational). */
  low_value_rule_ends_by?: string;
  optional_fees?: OptionalFee[];
}

export type DutyPayer = "seller" | "customer";

/** Per-market assumptions, already in store-currency cents. */
export interface MarketAssumptions {
  shipping: Cents;
  cac: Cents;
  pricesIncludeVat: boolean;
  dutyPayer: DutyPayer;
}

/** Everything the engine needs besides the product and the rules, in store currency. */
export interface Assumptions {
  storeCurrency: string;
  /** Selling price / product cost. */
  markup: number;
  /** Share of net revenue lost to refunds and chargebacks. */
  refundRate: number;
  paymentFeePct: number;
  paymentFeeFixed: Cents;
  itemsPerOrder: number;
  markets: Record<Market, MarketAssumptions>;
  /** Units of each currency per 1 USD. */
  fxPerUsd: Record<string, number>;
  greenAbove: number;
  redBelow: number;
  /** Ids of rules' optional_fees the user switched on. */
  enabledFees: string[];
}

export interface MarginInput {
  id: string;
  title: string;
  /** Listed selling price in store currency, cents. */
  price: Cents;
  bucket: Bucket;
}

export type Light = "green" | "yellow" | "red";

export type DutyMode = "flat_item" | "ad_valorem" | "duty_free" | "paid_by_customer";

export interface MarginResult {
  market: Market;
  currency: string;
  /** What the customer pays for the item (VAT included where it applies). */
  grossPrice: Cents;
  vat: Cents;
  /** Gross price minus VAT: the seller's revenue. */
  netRevenue: Cents;
  productCost: Cents;
  shipping: Cents;
  duty: Cents;
  dutyMode: DutyMode;
  /** Ad valorem rate used, or null for flat / duty-free. */
  dutyRate: number | null;
  paymentFee: Cents;
  /** Enabled optional fees (e.g. a proposed per-parcel handling fee), per item. */
  otherFees: Cents;
  refundAllowance: Cents;
  profitBeforeAds: Cents;
  /** Most the seller can pay per customer for ads and still break even (0 when there is no profit). */
  breakEvenCac: Cents;
  cac: Cents;
  profitAfterCac: Cents;
  /** profitAfterCac / netRevenue; null when net revenue is 0. */
  marginAfterCac: number | null;
  light: Light;
  /** Every number here rests on assumptions (markup, shipping, CAC, rules). */
  estimate: true;
  notes: string[];
}
