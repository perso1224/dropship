/**
 * One place that turns a fetch outcome into a reason code the UI can translate.
 * Used by ingestion (attempts) and by the probe.
 */
import type { FetchResult } from "./fetcher";

export type ReasonCode =
  | "ok"
  | "not_tried"
  | "blocked"          // 401/403/430: the store refuses automated requests
  | "bot_challenge"    // bot-protection page (captcha, "Just a moment")
  | "rate_limited"     // 429
  | "not_found"        // 404/410
  | "server_error"     // 5xx
  | "http_error"       // any other non-2xx
  | "dns"              // host does not resolve (Cloudflare 530 / lookup error)
  | "timeout"
  | "network"
  | "url_blocked"      // our own safety rules refused the URL
  | "too_many_redirects"
  | "not_json"         // 200 but not JSON (often a bot wall or a non-Shopify site)
  | "too_large"
  | "no_product_sitemap"
  | "no_product_urls"
  | "no_jsonld"
  | "too_short"        // page exists but has almost no text
  | "not_shopify"
  | "budget";          // stopped to stay inside the per-call request cap

export interface Check {
  ok: boolean;
  code: ReasonCode;
  /** HTTP status, 0 when no response. */
  status: number;
  /** Short human-readable detail (English), e.g. "HTTP 403". */
  detail: string;
}

export const NOT_TRIED: Check = { ok: false, code: "not_tried", status: 0, detail: "" };

export const okCheck = (status: number, detail = ""): Check => ({ ok: true, code: "ok", status, detail });
export const failCheck = (code: ReasonCode, status = 0, detail = ""): Check => ({ ok: false, code, status, detail });

/** Classify a response that was expected to be a 2xx page. Returns code "ok" for 2xx. */
export function classify(r: FetchResult): Check {
  if (r.errorKind) {
    if (r.errorKind === "network" && /lookup|ENOTFOUND|getaddrinfo|name not resolved|DNS/i.test(r.error ?? "")) {
      return failCheck("dns", 0, "domain does not resolve");
    }
    return failCheck(r.errorKind, 0, r.error ?? r.errorKind);
  }
  const s = r.status;
  if (s >= 200 && s < 300) return okCheck(s);
  if (r.challenge) return failCheck("bot_challenge", s, `HTTP ${s}, bot protection page`);
  if (s === 401 || s === 403 || s === 430) return failCheck("blocked", s, `HTTP ${s}`);
  if (s === 429) return failCheck("rate_limited", s, "HTTP 429");
  if (s === 404 || s === 410) return failCheck("not_found", s, `HTTP ${s}`);
  if (s === 530 || s === 1016) return failCheck("dns", s, `HTTP ${s}, origin not resolved`);
  if (s >= 500) return failCheck("server_error", s, `HTTP ${s}`);
  return failCheck("http_error", s, `HTTP ${s}`);
}

/** Classify a response that must contain JSON (products.json). */
export function classifyJson(r: FetchResult): Check {
  const c = classify(r);
  if (!c.ok) return c;
  if (r.truncated) return failCheck("too_large", r.status, "response larger than the cap");
  try {
    JSON.parse(r.text);
    return c;
  } catch {
    if (r.challenge) return failCheck("bot_challenge", r.status, "bot protection page instead of JSON");
    return failCheck("not_json", r.status, r.contentType.includes("html") ? "HTML page instead of JSON" : "invalid JSON");
  }
}
