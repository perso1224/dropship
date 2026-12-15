/**
 * Store-level "top 3 problems" in plain language.
 *
 * The LLM never sees a number it has to compute and never writes one: the server builds a list of
 * facts from the margin engine and the analysis counts (already formatted), the model picks the
 * problems and refers to facts with {fact_id} placeholders, and the server fills in the values.
 * An answer that contains digits or unknown fact ids is rejected (and repaired once).
 */
import type { Assumptions } from "../margin/types";
import type { MarketSummary, ProductMargins } from "../margin/store";
import { validate, type Schema } from "./schema";
import { CLAIM_CATEGORIES, type ClaimCategory } from "./analyze";
import type { ChatMessage } from "./client";

export const SUMMARY_PROMPT_VERSION = "summary-v1";

export interface AnalysisCounts {
  analysed: number;
  withClaims: number;
  claimsTotal: number;
  byCategory: Partial<Record<ClaimCategory, number>>;
  missingEuResponsiblePerson: number;
  missingManufacturer: number;
}

export interface Fact {
  id: string;
  /** English meaning, for the model. */
  meaning: string;
  /** Formatted value in the report language, inserted by the server. */
  value: string;
}

export interface Problem {
  severity: "high" | "medium" | "low";
  title: string;
  text: string;
  facts: string[];
}

const L = {
  tr: { green: "yeşil", yellow: "sarı", red: "kırmızı", market: { US: "ABD", EU: "AB", UK: "Birleşik Krallık" }, cat: { medical_health: "sağlık/tıbbi iddia", instant_result: "anında sonuç vaadi", before_after: "önce/sonra vaadi", unsupported_compatibility: "desteklenmeyen uyumluluk", absolute_guarantee: "mutlak garanti", trademark: "marka kullanımı" } },
  en: { green: "green", yellow: "yellow", red: "red", market: { US: "US", EU: "EU", UK: "UK" }, cat: { medical_health: "medical/health claim", instant_result: "instant-result promise", before_after: "before/after promise", unsupported_compatibility: "unsupported compatibility", absolute_guarantee: "absolute guarantee", trademark: "trademark use" } },
} as const;

export function readCounts(raw: unknown): AnalysisCounts | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1000 ? v : 0);
  const by: AnalysisCounts["byCategory"] = {};
  const bc = (r.byCategory ?? {}) as Record<string, unknown>;
  for (const c of CLAIM_CATEGORIES) if (n(bc[c])) by[c] = n(bc[c]);
  return {
    analysed: n(r.analysed), withClaims: n(r.withClaims), claimsTotal: n(r.claimsTotal), byCategory: by,
    missingEuResponsiblePerson: n(r.missingEuResponsiblePerson), missingManufacturer: n(r.missingManufacturer),
  };
}

export function buildFacts(
  store: { products: ProductMargins[]; markets: MarketSummary[] },
  a: Assumptions,
  counts: AnalysisCounts | null,
  lang: "tr" | "en",
): Fact[] {
  const loc = lang === "tr" ? "tr-TR" : "en-US";
  const pct = (x: number | null) => (x === null ? "–" : new Intl.NumberFormat(loc, { style: "percent", maximumFractionDigits: 0 }).format(x));
  const money = (cents: number) => new Intl.NumberFormat(loc, { style: "currency", currency: a.storeCurrency, maximumFractionDigits: 2 }).format(cents / 100);
  const t = L[lang];
  const facts: Fact[] = [
    { id: "products", meaning: "number of products checked", value: String(store.products.length) },
    { id: "markup", meaning: "ASSUMED markup (selling price / product cost); real cost is not public", value: `${new Intl.NumberFormat(loc, { maximumFractionDigits: 1 }).format(a.markup)}×` },
  ];
  for (const s of store.markets) {
    const m = s.market.toLowerCase();
    const rs = store.products.map((p) => p.byMarket[s.market]!).filter(Boolean);
    const share = (k: "duty" | "shipping" | "vat") => {
      const xs = rs.filter((r) => r.netRevenue > 0).map((r) => r[k] / (k === "vat" ? r.grossPrice : r.netRevenue)).sort((x, y) => x - y);
      return xs.length ? xs[Math.floor(xs.length / 2)]! : null;
    };
    facts.push(
      { id: `${m}_market`, meaning: `name of market ${s.market}`, value: t.market[s.market] },
      { id: `${m}_light`, meaning: `${s.market} verdict (green > 15% margin after ad cost, red < 0%)`, value: t[s.light] },
      { id: `${m}_margin`, meaning: `${s.market} median margin after the assumed ad cost per customer`, value: pct(s.medianMargin) },
      { id: `${m}_breakeven_cac`, meaning: `${s.market} median maximum ad cost per customer before losing money`, value: money(s.medianBreakEvenCac) },
      { id: `${m}_assumed_cac`, meaning: `${s.market} ASSUMED ad cost per customer`, value: money(a.markets[s.market].cac) },
      { id: `${m}_red_products`, meaning: `${s.market} products losing money after ad cost`, value: String(s.counts.red) },
      { id: `${m}_duty_share`, meaning: `${s.market} median customs duty as share of net revenue`, value: pct(share("duty")) },
      { id: `${m}_shipping_share`, meaning: `${s.market} median shipping cost as share of net revenue`, value: pct(share("shipping")) },
    );
  }
  if (counts && counts.analysed > 0) {
    const top = Object.entries(counts.byCategory).sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0))[0];
    facts.push(
      { id: "analysed", meaning: "products whose texts were checked for risky claims and EU product-safety info", value: String(counts.analysed) },
      { id: "claims_products", meaning: "products with at least one risky ad claim", value: String(counts.withClaims) },
      { id: "claims_total", meaning: "risky ad claims found", value: String(counts.claimsTotal) },
      { id: "missing_eu_rp", meaning: "products whose text shows no EU responsible person (EU GPSR)", value: String(counts.missingEuResponsiblePerson) },
      { id: "missing_manufacturer", meaning: "products whose text shows no manufacturer name", value: String(counts.missingManufacturer) },
    );
    if (top) facts.push({ id: "claims_top_kind", meaning: "most common kind of risky claim", value: t.cat[top[0] as ClaimCategory] });
  }
  return facts;
}

export const SUMMARY_SCHEMA: Schema = {
  type: "object",
  additionalProperties: false,
  required: ["problems"],
  properties: {
    problems: {
      type: "array",
      minItems: 1,
      maxItems: 3,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "title", "text", "facts"],
        properties: {
          severity: { type: "string", enum: ["high", "medium", "low"] },
          title: { type: "string", minLength: 3, maxLength: 80 },
          text: { type: "string", minLength: 10, maxLength: 360 },
          facts: { type: "array", minItems: 1, maxItems: 6, items: { type: "string", maxLength: 40 } },
        },
      },
    },
  },
};

export function summaryMessages(facts: Fact[], lang: "tr" | "en"): ChatMessage[] {
  const language = lang === "tr" ? "Turkish (simple, friendly, no jargon)" : "plain English (simple, no jargon)";
  const system = [
    "You explain a store check to a beginner dropshipper. All numbers were computed by a program; you only explain them.",
    "Pick the 3 most important problems (fewer if there are not 3 real problems), most serious first.",
    "STRICT RULES:",
    "- Never write digits or numbers yourself. To mention a value, write its placeholder exactly, like {eu_margin} or {us_market}. Only use ids from the fact list.",
    "- Do not add facts that are not in the list. Say that profit numbers are estimates based on the assumed markup when you mention them.",
    "- Give one concrete next step per problem.",
    `- Language: ${language}.`,
    "- 'facts' lists the ids the problem is based on.",
    "Answer with ONE JSON object only, no markdown, matching this JSON Schema:",
    JSON.stringify(SUMMARY_SCHEMA),
  ].join("\n");
  const list = facts.map((f) => `${f.id}: ${f.meaning} = ${f.value}`).join("\n");
  return [{ role: "system", content: system }, { role: "user", content: `Facts:\n${list}\n\nReturn the JSON object.` }];
}

const PLACEHOLDER = /\{([a-z0-9_]+)\}/g;

export function checkSummary(raw: unknown, facts: Fact[]): { value: Problem[] } | { errors: string[] } {
  const errors = validate(raw, SUMMARY_SCHEMA);
  if (errors.length) return { errors };
  const known = new Map(facts.map((f) => [f.id, f.value]));
  const problems = (raw as { problems: Problem[] }).problems;
  problems.forEach((p, i) => {
    for (const field of ["title", "text"] as const) {
      const withoutPlaceholders = p[field].replace(PLACEHOLDER, "");
      if (/\d/.test(withoutPlaceholders)) errors.push(`problems[${i}].${field}: contains digits; use {fact_id} placeholders instead`);
      for (const m of p[field].matchAll(PLACEHOLDER)) if (!known.has(m[1]!)) errors.push(`problems[${i}].${field}: unknown placeholder {${m[1]}}`);
    }
    for (const id of p.facts) if (!known.has(id)) errors.push(`problems[${i}].facts: unknown id ${id}`);
  });
  if (errors.length) return { errors };
  const fill = (s: string) => s.replace(PLACEHOLDER, (_, id: string) => known.get(id)!);
  return { value: problems.map((p) => ({ severity: p.severity, title: fill(p.title), text: fill(p.text), facts: p.facts })) };
}
