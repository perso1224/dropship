/**
 * Polite, capped fetcher for public store pages (runs inside a Pages Function).
 * - descriptive User-Agent, small delay between requests to the same host
 * - request budget per invocation (the free plan caps subrequests per invocation)
 * - byte cap per response, timeout per request
 * - manual redirects so every hop goes through the URL guard
 */
import { checkUrl, UrlBlocked } from "./urlguard";

export const USER_AGENT =
  "StoreRealityCheck/0.2 (margin & listing checker for store owners; reads public pages only)";

export interface FetchResult {
  url: string;
  status: number;
  contentType: string;
  text: string;
  truncated: boolean;
  error?: string;
  /** Kind of failure when no HTTP response was received. */
  errorKind?: "timeout" | "network" | "url_blocked" | "too_many_redirects";
  /** Response looked like it came from Shopify (headers or page markers). */
  shopify: boolean;
  /** Bot protection challenge detected (e.g. Cloudflare "cf-mitigated: challenge"). */
  challenge: boolean;
}

/** Shopify sets shop/shard headers on storefront responses. */
export function looksShopify(h: Headers, text = ""): boolean {
  if (h.get("x-shopid") || h.get("x-shardid") || h.get("x-sorting-hat-shopid") || h.get("x-shopify-stage")) return true;
  if (/shopify/i.test(h.get("powered-by") ?? "")) return true;
  return /cdn\.shopify\.com|Shopify\.shop\s*=/.test(text.slice(0, 200_000));
}

function looksChallenge(h: Headers, status: number, text: string): boolean {
  if ((h.get("cf-mitigated") ?? "").includes("challenge")) return true;
  if (status === 403 || status === 429 || status === 503) {
    return /captcha|challenge-platform|cf-chl|Just a moment|Attention Required|Access denied|bot protection|DataDome|PerimeterX|Incapsula/i.test(text.slice(0, 50_000));
  }
  return false;
}

const fail = (url: string, error: string, errorKind: FetchResult["errorKind"]): FetchResult => ({
  url, status: 0, contentType: "", text: "", truncated: false, error, errorKind, shopify: false, challenge: false,
});

export const isOk = (r: FetchResult) => !r.error && r.status >= 200 && r.status < 300;

export class BudgetExhausted extends Error {}

export interface FetcherOptions {
  maxRequests?: number;
  maxBytes?: number;
  delayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Fetcher {
  requestsMade = 0;
  private lastHit = new Map<string, number>();
  /**
   * Host-only redirects seen so far ("https://shop.com" -> "https://www.shop.com"). Later requests go
   * straight to the target, so a store that redirects every path does not cost two requests per page.
   */
  private origins = new Map<string, string>();
  readonly maxRequests: number;
  readonly maxBytes: number;
  private readonly delayMs: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(o: FetcherOptions = {}) {
    this.maxRequests = o.maxRequests ?? 30;
    this.maxBytes = o.maxBytes ?? 1_500_000;
    this.delayMs = o.delayMs ?? 300;
    this.timeoutMs = o.timeoutMs ?? 12_000;
    this.fetchImpl = o.fetchImpl ?? ((...a) => fetch(...a));
  }

  get remaining(): number {
    return this.maxRequests - this.requestsMade;
  }

  private async polite(host: string) {
    const last = this.lastHit.get(host);
    if (last !== undefined) {
      const wait = this.delayMs - (Date.now() - last);
      if (wait > 0) await sleep(wait);
    }
    this.lastHit.set(host, Date.now());
  }

  /** The origin requests for `url` are actually sent to after host-only redirects seen so far. */
  canonical(url: string): string {
    try {
      const u = new URL(url);
      const to = this.origins.get(u.origin);
      return to ? to + url.slice(u.origin.length) : url;
    } catch {
      return url;
    }
  }

  async get(url: string, opts: { maxBytes?: number; accept?: string } = {}): Promise<FetchResult> {
    let current = this.canonical(url);
    const maxBytes = opts.maxBytes ?? this.maxBytes;
    for (let hop = 0; hop <= 5; hop++) {
      if (this.requestsMade >= this.maxRequests) throw new BudgetExhausted(`request budget ${this.maxRequests} used`);
      let u: URL;
      try {
        u = checkUrl(current);
      } catch (e) {
        return fail(current, (e as UrlBlocked).message, "url_blocked");
      }
      await this.polite(u.host);
      this.requestsMade++;
      let resp: Response;
      try {
        resp = await this.fetchImpl(u.toString(), {
          redirect: "manual",
          headers: { "User-Agent": USER_AGENT, Accept: opts.accept ?? "*/*", "Accept-Language": "en" },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (e) {
        const err = e as Error;
        const timeout = err.name === "TimeoutError" || err.name === "AbortError" || /timed? ?out/i.test(err.message);
        return fail(current, `${timeout ? "timeout" : "network"}: ${err.message}`, timeout ? "timeout" : "network");
      }
      const loc = resp.headers.get("location");
      if (resp.status >= 300 && resp.status < 400 && loc) {
        await resp.body?.cancel();
        const next = new URL(loc, current);
        // Remember host-only redirects (same path and query) for the rest of this fetcher's life.
        if (next.origin !== u.origin && next.pathname + next.search === u.pathname + u.search) {
          this.origins.set(u.origin, next.origin);
          for (const [from, to] of this.origins) if (to === u.origin) this.origins.set(from, next.origin);
        }
        current = next.toString();
        continue;
      }
      const { text, truncated } = await readCapped(resp, maxBytes);
      return {
        url: current, status: resp.status, contentType: resp.headers.get("content-type") ?? "", text, truncated,
        shopify: looksShopify(resp.headers, text), challenge: looksChallenge(resp.headers, resp.status, text),
      };
    }
    return fail(current, "too many redirects", "too_many_redirects");
  }
}

async function readCapped(resp: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!resp.body) return { text: "", truncated: false };
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      truncated = true;
      chunks.push(value.subarray(0, value.byteLength - (size - maxBytes)));
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(Math.min(size, maxBytes));
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return { text: new TextDecoder().decode(all), truncated };
}
