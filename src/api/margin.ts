/**
 * POST /api/margin — runs the margin engine on products the phone already has.
 * No store fetch, no LLM, no usage unit (only the access code). Used for the first report and for
 * every assumption change (markup slider, CAC, shipping), so there is one implementation of the math.
 *
 * Body: { currency, products: [{id, title, price, bucket?}], markets?, assumptions?, sensitivity? }
 * Money in the body and in the answer is in currency UNITS (e.g. 29.9), converted to cents inside.
 */
import { apiError, json } from "../lib/http";
import { readJson } from "../lib/body";
import { RULES, defaultAssumptions, defaultEnabledFees, withVatCountry, DEFAULTS } from "../margin/rules";
import { getFx, type FxInfo } from "../lib/fx";
import type { Env } from "../lib/env";
import { computeStore, markupSensitivity, rankByMargin } from "../margin/store";
import { FxMissing, toCents, fromCents } from "../margin/money";
import { BUCKETS, MARKETS, type Assumptions, type Bucket, type Market, type MarginInput, type MarginResult, type MarketRules } from "../margin/types";

const MAX_PRODUCTS = 30;
const num = (v: unknown, min: number, max: number): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : undefined;

export interface Body {
  currency?: unknown;
  products?: unknown;
  markets?: unknown;
  assumptions?: Record<string, unknown>;
  sensitivity?: unknown;
}

/** Apply user overrides (units) on top of the defaults (cents). Out-of-range values are ignored. */
export function applyOverrides(a: Assumptions, o: Record<string, unknown> | undefined): Assumptions {
  if (!o || typeof o !== "object") return a;
  const out: Assumptions = { ...a, markets: { ...a.markets }, fxPerUsd: { ...a.fxPerUsd } };
  out.markup = num(o.markup, 1.01, 20) ?? out.markup;
  out.refundRate = num(o.refundRate, 0, 0.5) ?? out.refundRate;
  out.paymentFeePct = num(o.paymentFeePct, 0, 0.2) ?? out.paymentFeePct;
  const fixed = num(o.paymentFeeFixed, 0, 100);
  if (fixed !== undefined) out.paymentFeeFixed = toCents(fixed);
  out.itemsPerOrder = Math.round(num(o.itemsPerOrder, 1, 20) ?? out.itemsPerOrder);
  const fx = o.fxPerUsd as Record<string, unknown> | undefined;
  if (fx && typeof fx === "object") for (const [k, v] of Object.entries(fx)) {
    const r = num(v, 0.0001, 100000);
    if (/^[A-Z]{3}$/.test(k) && r !== undefined) out.fxPerUsd[k] = r;
  }
  if (Array.isArray(o.enabledFees)) out.enabledFees = o.enabledFees.filter((x): x is string => typeof x === "string").slice(0, 10);
  const ms = o.markets as Record<string, Record<string, unknown>> | undefined;
  if (ms && typeof ms === "object") for (const m of MARKETS) {
    const x = ms[m];
    if (!x || typeof x !== "object") continue;
    const cur = { ...out.markets[m] };
    const ship = num(x.shipping, 0, 1000);
    if (ship !== undefined) cur.shipping = toCents(ship);
    const cac = num(x.cac, 0, 10000);
    if (cac !== undefined) cur.cac = toCents(cac);
    if (typeof x.pricesIncludeVat === "boolean") cur.pricesIncludeVat = x.pricesIncludeVat;
    if (x.dutyPayer === "seller" || x.dutyPayer === "customer") cur.dutyPayer = x.dutyPayer;
    out.markets[m] = cur;
  }
  return out;
}

const moneyFields = ["grossPrice", "vat", "netRevenue", "productCost", "shipping", "duty", "paymentFee", "otherFees", "refundAllowance", "profitBeforeAds", "breakEvenCac", "cac", "profitAfterCac"] as const;

/** Cents -> units for the answer. */
function toUnits(r: MarginResult) {
  const out: Record<string, unknown> = { ...r };
  for (const k of moneyFields) out[k] = fromCents(r[k]);
  return out;
}

function rulesInfo(r: MarketRules) {
  return {
    market: r.market, currency: r.currency, checkedOn: r.checked_on, confidence: r.confidence,
    verified: r.verified_from_official_source, vatRate: r.vat_rate, vatCountry: r.vat_country ?? null,
    vatCountries: r.vat_rates_by_country ? Object.keys(r.vat_rates_by_country) : [],
    lowValueThreshold: r.low_value_threshold, lowValueRule: r.low_value_rule, flatItemDuty: r.flat_item_duty,
    dutyByBucket: r.duty_by_bucket, sources: r.source, notes: r.notes, originAssumed: r.origin_assumed ?? null,
    lowValueRuleEndsBy: r.low_value_rule_ends_by ?? null,
    optionalFees: (r.optional_fees ?? []).map((f) => ({ id: f.id, amount: f.amount, currency: f.currency, per: f.per, appliesTo: f.applies_to, from: f.from ?? null, status: f.status, note: f.note, defaultEnabled: f.default_enabled })),
  };
}

export interface MarginContext {
  currency: string;
  products: MarginInput[];
  skipped: string[];
  markets: Market[];
  a: Assumptions;
  rules: Record<Market, MarketRules>;
  fxInfo: FxInfo;
  store: ReturnType<typeof computeStore>;
}

/** Parse a margin body (currency, products, markets, assumptions) and run the engine. Shared by /api/margin and the LLM summary. */
export async function marginContext(body: Body, env: Env, deps: { fetchFn?: typeof fetch; fx?: FxInfo } = {}): Promise<MarginContext | Response> {
  const currency = typeof body.currency === "string" && /^[A-Z]{3}$/.test(body.currency) ? body.currency : null;
  if (!currency) return apiError("currency_missing", "currency (3-letter code) is required", 400);
  if (!Array.isArray(body.products)) return apiError("bad_request", "products missing", 400);

  const products: MarginInput[] = [];
  const skipped: string[] = [];
  for (const raw of body.products.slice(0, MAX_PRODUCTS) as Record<string, unknown>[]) {
    const id = typeof raw?.id === "string" ? raw.id.slice(0, 200) : "";
    const price = num(raw?.price, 0, 1_000_000);
    if (!id) continue;
    if (price === undefined) { skipped.push(id); continue; }
    const bucket = BUCKETS.includes(raw.bucket as Bucket) ? (raw.bucket as Bucket) : "general";
    products.push({ id, title: typeof raw.title === "string" ? raw.title.slice(0, 200) : id, price: toCents(price), bucket });
  }
  const markets = (Array.isArray(body.markets) ? body.markets.filter((m): m is Market => MARKETS.includes(m as Market)) : MARKETS);
  if (!markets.length) return apiError("bad_request", "no valid market", 400);

  let a: Assumptions;
  let fxInfo: FxInfo;
  try {
    fxInfo = deps.fx ?? (await getFx({ kv: env.USAGE_KV, fetchFn: deps.fetchFn }));
    // Exchange-rate overrides must apply before defaults are converted into the store currency.
    const fx: Record<string, number> = { ...fxInfo.rates };
    const fxIn = body.assumptions?.fxPerUsd as Record<string, unknown> | undefined;
    if (fxIn && typeof fxIn === "object") for (const [k, v] of Object.entries(fxIn)) {
      const r = num(v, 0.0001, 100000);
      if (/^[A-Z]{3}$/.test(k) && r !== undefined) fx[k] = r;
    }
    a = applyOverrides({ ...defaultAssumptions(currency, fx), enabledFees: defaultEnabledFees(RULES) }, body.assumptions);
  } catch (e) {
    if (e instanceof FxMissing) return apiError("fx_missing", `${e.message}; add it to the exchange rates`, 400);
    throw e;
  }
  let rules = RULES;
  const vatCountry = body.assumptions?.euVatCountry;
  if (typeof vatCountry === "string" && RULES.EU.vat_rates_by_country?.[vatCountry] !== undefined) {
    rules = { ...RULES, EU: withVatCountry(RULES.EU, vatCountry) };
  }
  return { currency, products, skipped, markets, a, rules, fxInfo, store: computeStore(products, markets, rules, a) };
}

export async function margin(request: Request, env: Env = {}, deps: { fetchFn?: typeof fetch; fx?: FxInfo } = {}): Promise<Response> {
  const body = (await readJson(request, 200_000)) as Body | null;
  if (!body) return apiError("bad_request", "invalid or too large body", 400);
  const ctx = await marginContext(body, env, deps);
  if (ctx instanceof Response) return ctx;
  const { currency, products, skipped, markets, a, rules, fxInfo, store } = ctx;
  const sens = (Array.isArray(body.sensitivity) ? body.sensitivity : [1.5, 2, 2.5, 3, 4])
    .map((x) => num(x, 1.01, 20)).filter((x): x is number => x !== undefined).slice(0, 10);

  return json({
    ok: true,
    estimate: true,
    currency,
    markets,
    skipped,
    assumptions: {
      markup: a.markup, refundRate: a.refundRate, paymentFeePct: a.paymentFeePct, paymentFeeFixed: fromCents(a.paymentFeeFixed),
      itemsPerOrder: a.itemsPerOrder, fxPerUsd: a.fxPerUsd, fxNote: DEFAULTS.fx_note,
      fx: { kind: fxInfo.kind, source: fxInfo.source, fetchedAt: fxInfo.fetchedAt, overridden: Object.keys((body.assumptions?.fxPerUsd as object) ?? {}).length > 0 },
      enabledFees: a.enabledFees, euVatCountry: rules.EU.vat_country ?? null,
      markets: Object.fromEntries(MARKETS.map((m) => [m, { ...a.markets[m], shipping: fromCents(a.markets[m].shipping), cac: fromCents(a.markets[m].cac) }])),
      greenAbove: a.greenAbove, redBelow: a.redBelow,
    },
    rules: Object.fromEntries(markets.map((m) => [m, rulesInfo(rules[m])])),
    summary: store.markets.map((s) => ({ ...s, medianBreakEvenCac: fromCents(s.medianBreakEvenCac) })),
    products: store.products.map((p) => ({ ...p, byMarket: Object.fromEntries(Object.entries(p.byMarket).map(([m, r]) => [m, toUnits(r!)])) })),
    worstFirst: Object.fromEntries(markets.map((m) => [m, rankByMargin(store.products, m).map((p) => p.id)])),
    sensitivity: markupSensitivity(products, markets, rules, a, sens),
  });
}
