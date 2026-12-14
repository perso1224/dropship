import { consume, limitConfig, peek, type LimitStatus } from "./limits";
import { apiError } from "./http";
import type { Env } from "./env";

export const clientIp = (req: Request) => req.headers.get("CF-Connecting-IP") ?? "unknown";

/** Consume units; returns a 429 Response when over the limit, otherwise the status. */
export async function useUnits(req: Request, env: Env, units = 1): Promise<Response | LimitStatus> {
  const st = await consume(env.USAGE_KV, clientIp(req), limitConfig(env), units);
  if (!st.allowed) {
    return apiError(
      st.reason === "ip" ? "limit_ip" : "limit_global",
      st.reason === "ip" ? "Daily limit for this device/network reached." : "Daily limit for the app reached.",
      429,
      { usage: st },
    );
  }
  return st;
}

export const usageNow = (req: Request, env: Env) => peek(env.USAGE_KV, clientIp(req), limitConfig(env));
