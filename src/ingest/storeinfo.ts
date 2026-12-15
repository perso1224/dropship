/**
 * Store-level information: home page, shipping policy, refund policy.
 * Used later for the readiness score and stated delivery times. Text is untrusted data.
 */
import { Fetcher, isOk, BudgetExhausted } from "../lib/fetcher";
import { extractJsonLd, ldHasType, policyText, htmlToText } from "../lib/html";
import { currencyFromHtml } from "./catalog";
import { classify, failCheck, NOT_TRIED, type Check } from "../lib/reasons";

export const POLICY_TEXT_MAX = 3000;

export interface PolicyInfo {
  found: boolean;
  url: string;
  status: number;
  /** Why it was (not) found; code "ok" when found. */
  check: Check;
  /** Plain text, truncated. */
  text: string;
  textLength: number;
}

export interface DayRange {
  min: number;
  max: number;
  /** The phrase it was read from (≤ 80 chars). */
  quote: string;
}

export interface StoreInfo {
  base: string;
  reachable: boolean;
  isShopify: boolean;
  storeName: string | null;
  currency: string | null;
  homeJsonLdTypes: string[];
  shipping: PolicyInfo;
  refund: PolicyInfo;
  /** Delivery time stated in the shipping policy, if a clear "X-Y days" phrase exists. */
  deliveryDays: DayRange | null;
  /** Return window stated in the refund policy, if found. */
  returnWindowDays: { days: number; quote: string } | null;
  warnings: string[];
}

const DAYS_WORD = "(?:business |working |calendar )?(?:days?|iş günü|gün)";

/** "Delivery takes 7-12 business days" -> {min: 7, max: 12}. Picks the first plausible range. */
export function extractDeliveryDays(text: string): DayRange | null {
  const re = new RegExp(`(\\d{1,2})\\s*(?:-|–|to|ile|ila)\\s*(\\d{1,2})\\s*${DAYS_WORD}`, "gi");
  for (const m of text.matchAll(re)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a >= 1 && b >= a && b <= 90) return { min: a, max: b, quote: snippet(text, m.index!, m[0].length) };
  }
  const single = new RegExp(`(?:within|in|up to)\\s+(\\d{1,2})\\s*${DAYS_WORD}`, "i").exec(text);
  if (single) {
    const n = Number(single[1]);
    if (n >= 1 && n <= 90) return { min: n, max: n, quote: snippet(text, single.index, single[0].length) };
  }
  return null;
}

/** "30-day return policy" / "within 14 days of delivery" -> 30 / 14. */
export function extractReturnWindow(text: string): { days: number; quote: string } | null {
  const re = /(\d{1,3})[- ]?(?:day|days|gün)\b[^.]{0,40}?(?:return|refund|exchange|iade)|(?:return|refund|exchange|iade)[^.]{0,60}?(?:within|in|içinde)?\s*(\d{1,3})\s*(?:days?|gün)/gi;
  for (const m of text.matchAll(re)) {
    const n = Number(m[1] ?? m[2]);
    if (n >= 1 && n <= 365) return { days: n, quote: snippet(text, m.index!, m[0].length) };
  }
  return null;
}

function snippet(text: string, start: number, len: number): string {
  return text.slice(Math.max(0, start - 15), start + len + 15).replace(/\s+/g, " ").trim().slice(0, 80);
}

function emptyPolicy(url: string): PolicyInfo {
  return { found: false, url, status: 0, check: NOT_TRIED, text: "", textLength: 0 };
}

export const POLICY_PATHS = { shipping: "/policies/shipping-policy", refund: "/policies/refund-policy" } as const;
const MIN_POLICY_CHARS = 80;

/** Fetch one Shopify policy page and read its text. One request (redirects aside). */
export async function fetchPolicy(base: string, key: keyof typeof POLICY_PATHS, f: Fetcher): Promise<PolicyInfo> {
  const p = emptyPolicy(`${base}${POLICY_PATHS[key]}`);
  const r = await f.get(p.url, { maxBytes: 600_000 });
  p.status = r.status;
  p.check = classify(r);
  if (p.check.ok) {
    const t = policyText(r.text);
    p.found = t.length > MIN_POLICY_CHARS;
    p.text = t.slice(0, POLICY_TEXT_MAX);
    p.textLength = t.length;
    if (!p.found) p.check = failCheck("too_short", r.status, `only ${t.length} characters of text`);
  }
  return p;
}

export async function fetchStoreInfo(base: string, f: Fetcher): Promise<StoreInfo> {
  const info: StoreInfo = {
    base, reachable: false, isShopify: false, storeName: null, currency: null, homeJsonLdTypes: [],
    shipping: emptyPolicy(`${base}/policies/shipping-policy`),
    refund: emptyPolicy(`${base}/policies/refund-policy`),
    deliveryDays: null, returnWindowDays: null, warnings: [],
  };
  try {
    const home = await f.get(base, { maxBytes: 1_200_000 });
    if (home.status) info.base = new URL(home.url).origin; // follow www/https redirects
    if (isOk(home)) {
      info.reachable = true;
      info.isShopify = home.shopify || /shopify-section/i.test(home.text);
      info.currency = currencyFromHtml(home.text);
      const lds = extractJsonLd(home.text);
      info.homeJsonLdTypes = [...new Set(lds.flatMap((o) => [o["@type"]].flat().map(String)))].slice(0, 10);
      const org = lds.find((o) => ldHasType(o, "Organization") || ldHasType(o, "WebSite"));
      const title = home.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
      info.storeName = (org && typeof org.name === "string" ? org.name : null) ?? (title ? htmlToText(title).slice(0, 80) : null);
    } else {
      info.warnings.push(home.error ? "home_unreachable" : `home_http_${home.status}`);
    }
    if (!info.isShopify && info.reachable) info.warnings.push("not_shopify");

    for (const key of ["shipping", "refund"] as const) info[key] = await fetchPolicy(info.base, key, f);
    info.deliveryDays = info.shipping.found ? extractDeliveryDays(info.shipping.text) : null;
    info.returnWindowDays = info.refund.found ? extractReturnWindow(info.refund.text) : null;
    if (!info.shipping.found) info.warnings.push("no_shipping_policy");
    if (!info.refund.found) info.warnings.push("no_refund_policy");
  } catch (e) {
    if (!(e instanceof BudgetExhausted)) throw e;
    info.warnings.push("request_budget");
  }
  return info;
}
