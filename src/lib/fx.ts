/**
 * Daily exchange rates (units per 1 USD) from a free public API, cached once a day.
 *
 * Order: in-memory copy (same isolate) -> KV copy younger than cache_hours -> live providers in
 * order -> config/defaults.json fallback. Every failure is swallowed: the margin report must
 * never break because a rate API is down. Rates are sanity-checked against the fallback
 * (0.5x - 2x) so a broken answer cannot silently wreck the numbers.
 */
import { DEFAULTS } from "../margin/rules";

export interface FxKV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

export interface FxInfo {
  rates: Record<string, number>;
  /** "live" = fetched from a provider (now or from cache), "fallback" = config defaults. */
  kind: "live" | "fallback";
  /** Provider host, or "config/defaults.json". */
  source: string;
  /** ISO time the live rates were fetched. */
  fetchedAt: string | null;
}

const KV_KEY = "fx:usd:v1";
const TIMEOUT_MS = 4000;
const MAX_BYTES = 200_000;

/** After every provider failed, wait this long before trying again (each margin call would otherwise wait). */
const RETRY_AFTER_FAIL_MS = 10 * 60_000;

let memo: FxInfo | null = null;
let failedAt = 0;

/** Test hook. */
export function resetFxMemo() {
  memo = null;
  failedAt = 0;
}

export function fallbackFx(): FxInfo {
  return { rates: { ...DEFAULTS.fx_per_usd }, kind: "fallback", source: "config/defaults.json", fetchedAt: null };
}

/** Pull the currencies we know out of a provider answer; null when anything looks wrong. */
export function parseRates(body: unknown, fallback: Record<string, number> = DEFAULTS.fx_per_usd): Record<string, number> | null {
  const b = body as { rates?: Record<string, unknown>; base?: unknown; base_code?: unknown; result?: unknown };
  if (!b || typeof b !== "object" || !b.rates || typeof b.rates !== "object") return null;
  const base = b.base_code ?? b.base;
  if (base !== "USD") return null;
  if (b.result !== undefined && b.result !== "success") return null;
  const out: Record<string, number> = { USD: 1 };
  for (const [ccy, ref] of Object.entries(fallback)) {
    if (ccy === "USD") continue;
    const v = b.rates[ccy];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
    if (v < ref * 0.5 || v > ref * 2) return null;
    out[ccy] = v;
  }
  return out;
}

const fresh = (x: FxInfo, now: number, hours: number) =>
  x.kind === "live" && x.fetchedAt !== null && now - Date.parse(x.fetchedAt) < hours * 3600_000;

async function fetchJson(url: string, fetchFn: typeof fetch): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchFn(url, {
      signal: ctrl.signal,
      headers: { Accept: "application/json", "User-Agent": "StorePotentialCheck/0.1 (exchange rates, once a day)" },
    });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > MAX_BYTES) return null;
    return JSON.parse(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function getFx(opts: { kv?: FxKV; fetchFn?: typeof fetch; now?: number } = {}): Promise<FxInfo> {
  const now = opts.now ?? Date.now();
  const hours = DEFAULTS.fx_live.cache_hours;
  if (memo && fresh(memo, now, hours)) return memo;

  if (opts.kv) {
    try {
      const raw = await opts.kv.get(KV_KEY);
      if (raw) {
        const x = JSON.parse(raw) as FxInfo;
        const rates = parseRates({ base: "USD", rates: x.rates });
        if (rates && fresh(x, now, hours)) return (memo = { ...x, rates });
      }
    } catch {
      /* fall through to a live fetch */
    }
  }

  if (now - failedAt < RETRY_AFTER_FAIL_MS) return fallbackFx();
  const fetchFn = opts.fetchFn ?? fetch;
  for (const url of DEFAULTS.fx_live.providers) {
    const rates = parseRates(await fetchJson(url, fetchFn));
    if (!rates) continue;
    const info: FxInfo = { rates, kind: "live", source: new URL(url).host, fetchedAt: new Date(now).toISOString() };
    memo = info;
    if (opts.kv) {
      try {
        await opts.kv.put(KV_KEY, JSON.stringify(info), { expirationTtl: hours * 3600 * 2 });
      } catch {
        /* a KV write limit must not break the report */
      }
    }
    return info;
  }
  failedAt = now;
  return fallbackFx();
}
