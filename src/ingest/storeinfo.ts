/**
 * Store-level information: home page, shipping policy, refund policy.
 * Used later for the readiness score and stated delivery times. Text is untrusted data.
 */
import { Fetcher, isOk, BudgetExhausted } from "../lib/fetcher";
import { extractJsonLd, ldHasType, policyText, htmlToText, decodeEntities } from "../lib/html";
import { currencyFromHtml } from "./catalog";
import { classify, failCheck, NOT_TRIED, type Check } from "../lib/reasons";

export const POLICY_TEXT_MAX = 3000;

export interface PolicyInfo {
  found: boolean;
  url: string;
  status: number;
  /** Why it was (not) found; code "ok" when found. */
  check: Check;
  /** Where the text came from: the standard Shopify policy URL or a link found on the home page. */
  source: "standard" | "home_link" | null;
  /** Result of the standard URL when the home-page link was used instead. */
  standardCheck?: Check;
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
  return { found: false, url, status: 0, check: NOT_TRIED, source: null, text: "", textLength: 0 };
}

export const POLICY_PATHS = { shipping: "/policies/shipping-policy", refund: "/policies/refund-policy" } as const;
const MIN_POLICY_CHARS = 80;

const POLICY_WORDS: Record<keyof typeof POLICY_PATHS, { href: RegExp; text: RegExp }> = {
  shipping: {
    href: /shipping|delivery|versand|envio|envios|livraison|spedizion|verzending|kargo|teslimat/i,
    text: /shipping|delivery|versand|lieferung|env[ií]o|livraison|spedizion|verzending|kargo|teslimat/i,
  },
  refund: {
    href: /refund|return|exchange|retour|rueckgabe|ruckgabe|devolucion|reso|iade/i,
    text: /refund|return|exchange|retour|r[üu]ckgabe|devoluci[óo]n|reso|iade|de[ğg]i[şs]im/i,
  },
};

/**
 * Links on the home page that look like a shipping or refund policy, best first.
 * Footer links rank before other links; only links on the same site are returned.
 */
export function findPolicyLinks(html: string, base: string, key: keyof typeof POLICY_PATHS): string[] {
  const footerAt = html.search(/<footer\b/i);
  const zones = footerAt >= 0 ? [html.slice(footerAt), html.slice(0, footerAt)] : [html];
  const words = POLICY_WORDS[key];
  const found: { url: string; score: number }[] = [];
  zones.forEach((zone, zi) => {
    for (const m of zone.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      let url: URL;
      try {
        url = new URL(decodeEntities(m[1]!), base);
      } catch {
        continue;
      }
      if (!/^https?:$/.test(url.protocol) || !sameSite(url.hostname, new URL(base).hostname)) continue;
      const text = htmlToText(m[2]!).slice(0, 80);
      const hrefHit = words.href.test(url.pathname);
      const textHit = words.text.test(text);
      if (!hrefHit && !textHit) continue;
      // Skip product/collection pages and account pages that only mention the word.
      if (/\/(products|collections|account|cart|search|blogs)\b/i.test(url.pathname)) continue;
      const score = (zi === 0 && footerAt >= 0 ? 4 : 0) + (hrefHit ? 2 : 0) + (textHit ? 2 : 0) + (/\/(policies|pages)\//.test(url.pathname) ? 1 : 0);
      url.hash = "";
      found.push({ url: url.toString(), score });
    }
  });
  const seen = new Set<string>();
  return found
    .sort((a, b) => b.score - a.score)
    .map((x) => x.url)
    .filter((u) => (seen.has(u) ? false : (seen.add(u), true)));
}

function sameSite(a: string, b: string): boolean {
  return a.replace(/^www\./, "") === b.replace(/^www\./, "");
}

async function readPolicy(url: string, f: Fetcher): Promise<Pick<PolicyInfo, "status" | "check" | "text" | "textLength" | "found">> {
  const r = await f.get(url, { maxBytes: 600_000 });
  let check = classify(r);
  let text = "";
  let len = 0;
  if (check.ok) {
    const t = policyText(r.text);
    len = t.length;
    text = t.slice(0, POLICY_TEXT_MAX);
    if (len <= MIN_POLICY_CHARS) check = failCheck("too_short", r.status, `only ${len} characters of text`);
  }
  return { status: r.status, check, text, textLength: len, found: check.ok };
}

/**
 * Policy text: the standard Shopify URL first; if that is missing or empty, the best matching
 * link from the home page (usually the footer). `homeHtml` is passed in when already fetched;
 * otherwise `getHome` is called at most once, only when the fallback is needed.
 */
export async function fetchPolicy(
  base: string,
  key: keyof typeof POLICY_PATHS,
  f: Fetcher,
  getHome: () => Promise<string | null> = async () => null,
): Promise<PolicyInfo> {
  const p = emptyPolicy(`${base}${POLICY_PATHS[key]}`);
  const std = await readPolicy(p.url, f);
  Object.assign(p, std);
  if (std.found) {
    p.source = "standard";
    return p;
  }
  const home = await getHome();
  const link = home ? findPolicyLinks(home, base, key).find((u) => new URL(u).pathname !== POLICY_PATHS[key]) : undefined;
  if (!link) return p;
  const alt = await readPolicy(link, f);
  if (!alt.found) return p;
  return { ...p, ...alt, url: link, source: "home_link", standardCheck: std.check };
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

    const homeHtml = isOk(home) ? home.text : null;
    for (const key of ["shipping", "refund"] as const) info[key] = await fetchPolicy(info.base, key, f, async () => homeHtml);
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
