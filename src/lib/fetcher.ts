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
}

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

  async get(url: string, opts: { maxBytes?: number; accept?: string } = {}): Promise<FetchResult> {
    let current = url;
    const maxBytes = opts.maxBytes ?? this.maxBytes;
    for (let hop = 0; hop <= 5; hop++) {
      if (this.requestsMade >= this.maxRequests) throw new BudgetExhausted(`request budget ${this.maxRequests} used`);
      let u: URL;
      try {
        u = checkUrl(current);
      } catch (e) {
        return { url: current, status: 0, contentType: "", text: "", truncated: false, error: (e as UrlBlocked).message };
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
        return { url: current, status: 0, contentType: "", text: "", truncated: false, error: `network: ${(e as Error).message}` };
      }
      const loc = resp.headers.get("location");
      if (resp.status >= 300 && resp.status < 400 && loc) {
        await resp.body?.cancel();
        current = new URL(loc, current).toString();
        continue;
      }
      const { text, truncated } = await readCapped(resp, maxBytes);
      return { url: current, status: resp.status, contentType: resp.headers.get("content-type") ?? "", text, truncated };
    }
    return { url: current, status: 0, contentType: "", text: "", truncated: false, error: "too many redirects" };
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
