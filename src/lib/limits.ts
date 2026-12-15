/**
 * Daily usage limits in Workers KV.
 *
 * Only expensive actions consume units (starting a report, one probe check). Health checks,
 * page loads and wrong access codes do NOT write to KV, so the free-plan KV write budget is
 * spent only by real use: each unit costs 2 writes (per-IP counter + global counter).
 *
 * KV is eventually consistent and read-modify-write is not atomic, so limits are approximate
 * (a few extra calls can slip through when requests are concurrent). Good enough for a demo.
 * Raw IPs are never stored: the key holds SHA-256(ip + day).
 */
export interface LimitConfig {
  perIpPerDay: number;
  globalPerDay: number;
}

export const DEFAULT_LIMITS: LimitConfig = { perIpPerDay: 40, globalPerDay: 200 };

export function limitConfig(env: { LIMIT_PER_IP_PER_DAY?: string; LIMIT_GLOBAL_PER_DAY?: string }): LimitConfig {
  const n = (v: string | undefined, d: number) => {
    const x = Number.parseInt(v ?? "", 10);
    return Number.isFinite(x) && x > 0 ? x : d;
  };
  return {
    perIpPerDay: n(env.LIMIT_PER_IP_PER_DAY, DEFAULT_LIMITS.perIpPerDay),
    globalPerDay: n(env.LIMIT_GLOBAL_PER_DAY, DEFAULT_LIMITS.globalPerDay),
  };
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

async function hashIp(ip: string, day: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ip}|${day}`));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface LimitStatus {
  enabled: boolean;
  allowed: boolean;
  usedIp: number;
  usedGlobal: number;
  limits: LimitConfig;
  reason?: "ip" | "global";
  /**
   * Set when KV could not be read or written (e.g. more than one write per second to the same key,
   * or the daily write quota is used up). The request is then allowed (fail open on counting only;
   * the access code is still required) and the problem is reported to the UI.
   */
  storageError?: string;
}

/** Minimal KV surface used here (KVNamespace satisfies it). */
export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

const TTL_S = 2 * 24 * 3600;

async function keys(ip: string, day: string) {
  return { ipKey: `u:${day}:ip:${await hashIp(ip, day)}`, globalKey: `u:${day}:all` };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** KV errors are reported, not thrown: a busy counter must not break a report. */
export const KV_RETRY_MS = 1100;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

/** Read current usage without consuming (no writes). */
export async function peek(kv: KV | undefined, ip: string, cfg: LimitConfig, now = new Date()): Promise<LimitStatus> {
  if (!kv) return { enabled: false, allowed: true, usedIp: 0, usedGlobal: 0, limits: cfg };
  const { ipKey, globalKey } = await keys(ip, utcDay(now));
  let a: string | null, b: string | null;
  try {
    [a, b] = await Promise.all([kv.get(ipKey), kv.get(globalKey)]);
  } catch (e) {
    return { enabled: true, allowed: true, usedIp: 0, usedGlobal: 0, limits: cfg, storageError: `KV read failed: ${errText(e)}` };
  }
  const usedIp = Number(a ?? 0);
  const usedGlobal = Number(b ?? 0);
  const reason = usedIp >= cfg.perIpPerDay ? "ip" : usedGlobal >= cfg.globalPerDay ? "global" : undefined;
  return { enabled: true, allowed: !reason, usedIp, usedGlobal, limits: cfg, reason };
}

async function putWithRetry(kv: KV, key: string, value: string, retryMs: number): Promise<string | undefined> {
  try {
    await kv.put(key, value, { expirationTtl: TTL_S });
    return undefined;
  } catch (first) {
    // KV allows about one write per second to the same key; wait once and retry.
    await sleep(retryMs);
    try {
      await kv.put(key, value, { expirationTtl: TTL_S });
      return undefined;
    } catch (e) {
      return `KV write failed: ${errText(e)} (first try: ${errText(first)})`;
    }
  }
}

/** Consume `units` if within limits. Writes only when allowed. Never throws on KV errors. */
export async function consume(
  kv: KV | undefined,
  ip: string,
  cfg: LimitConfig,
  units = 1,
  now = new Date(),
  retryMs = KV_RETRY_MS,
): Promise<LimitStatus> {
  const st = await peek(kv, ip, cfg, now);
  if (!kv || !st.allowed || st.storageError) return st;
  if (st.usedIp + units > cfg.perIpPerDay) return { ...st, allowed: false, reason: "ip" };
  if (st.usedGlobal + units > cfg.globalPerDay) return { ...st, allowed: false, reason: "global" };
  const { ipKey, globalKey } = await keys(ip, utcDay(now));
  const errors = (await Promise.all([
    putWithRetry(kv, ipKey, String(st.usedIp + units), retryMs),
    putWithRetry(kv, globalKey, String(st.usedGlobal + units), retryMs),
  ])).filter(Boolean);
  const out: LimitStatus = { ...st, usedIp: st.usedIp + units, usedGlobal: st.usedGlobal + units };
  if (errors.length) {
    console.error("usage counter", errors.join(" | "));
    out.storageError = errors.join(" | ");
  }
  return out;
}

/** Daily LLM call counter (one global key). Shown in the UI; also a hard daily cap on LLM calls. */
export const DEFAULT_LLM_PER_DAY = 100;

export function llmLimit(env: { LIMIT_LLM_PER_DAY?: string }): number {
  const x = Number.parseInt(env.LIMIT_LLM_PER_DAY ?? "", 10);
  return Number.isFinite(x) && x > 0 ? x : DEFAULT_LLM_PER_DAY;
}

const llmKey = (now: Date) => `llm:${utcDay(now)}`;

export async function llmUsed(kv: KV | undefined, now = new Date()): Promise<number | null> {
  if (!kv) return null;
  try {
    return Number((await kv.get(llmKey(now))) ?? 0);
  } catch {
    return null;
  }
}

/** Report chat: questions per device per day. The key holds SHA-256(device id + day), never the id. */
const chatKey = async (device: string, now: Date) => `chat:${utcDay(now)}:${await hashIp(`dev:${device}`, utcDay(now))}`;

export async function chatUsed(kv: KV | undefined, device: string, now = new Date()): Promise<number | null> {
  if (!kv) return null;
  try {
    return Number((await kv.get(await chatKey(device, now))) ?? 0);
  } catch {
    return null;
  }
}

/** Count one question. Never throws; returns the new total or null. */
export async function addChatQuestion(kv: KV | undefined, device: string, now = new Date(), retryMs = KV_RETRY_MS): Promise<number | null> {
  if (!kv) return null;
  const used = (await chatUsed(kv, device, now)) ?? 0;
  const err = await putWithRetry(kv, await chatKey(device, now), String(used + 1), retryMs);
  if (err) console.error("chat counter", err);
  return used + 1;
}

/** Add `calls` to today's LLM counter. Never throws; returns the new total or null. */
export async function addLlmCalls(kv: KV | undefined, calls: number, now = new Date(), retryMs = KV_RETRY_MS): Promise<number | null> {
  if (!kv || calls <= 0) return null;
  const used = (await llmUsed(kv, now)) ?? 0;
  const err = await putWithRetry(kv, llmKey(now), String(used + calls), retryMs);
  if (err) console.error("llm counter", err);
  return used + calls;
}
