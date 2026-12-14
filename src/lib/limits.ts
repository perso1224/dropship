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

/** Read current usage without consuming (no writes). */
export async function peek(kv: KV | undefined, ip: string, cfg: LimitConfig, now = new Date()): Promise<LimitStatus> {
  if (!kv) return { enabled: false, allowed: true, usedIp: 0, usedGlobal: 0, limits: cfg };
  const { ipKey, globalKey } = await keys(ip, utcDay(now));
  const [a, b] = await Promise.all([kv.get(ipKey), kv.get(globalKey)]);
  const usedIp = Number(a ?? 0);
  const usedGlobal = Number(b ?? 0);
  const reason = usedIp >= cfg.perIpPerDay ? "ip" : usedGlobal >= cfg.globalPerDay ? "global" : undefined;
  return { enabled: true, allowed: !reason, usedIp, usedGlobal, limits: cfg, reason };
}

/** Consume `units` if within limits. Writes only when allowed. */
export async function consume(
  kv: KV | undefined,
  ip: string,
  cfg: LimitConfig,
  units = 1,
  now = new Date(),
): Promise<LimitStatus> {
  const st = await peek(kv, ip, cfg, now);
  if (!kv || !st.allowed) return st;
  if (st.usedIp + units > cfg.perIpPerDay) return { ...st, allowed: false, reason: "ip" };
  if (st.usedGlobal + units > cfg.globalPerDay) return { ...st, allowed: false, reason: "global" };
  const { ipKey, globalKey } = await keys(ip, utcDay(now));
  await Promise.all([
    kv.put(ipKey, String(st.usedIp + units), { expirationTtl: TTL_S }),
    kv.put(globalKey, String(st.usedGlobal + units), { expirationTtl: TTL_S }),
  ]);
  return { ...st, usedIp: st.usedIp + units, usedGlobal: st.usedGlobal + units };
}
