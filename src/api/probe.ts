import { apiError, json } from "../lib/http";
import { readJson } from "../lib/body";
import { useUnits } from "../lib/usage";
import { probeStore } from "../probe";
import { UrlBlocked } from "../lib/urlguard";
import { signTicket, verifyTicket, TICKET_TTL_S } from "../lib/ticket";
import type { Env } from "../lib/env";

export { probePage } from "./probepage";

export const PROBE_MAX_STORES = 30;

/**
 * POST /api/probe/start {count} — consumes `count` usage units ONCE for a whole probe run and
 * returns a ticket for the per-store checks. One KV write pair per run instead of one per store
 * (parallel per-store writes to the same KV key were refused by KV's one-write-per-second limit).
 */
export async function probeStart(request: Request, env: Env): Promise<Response> {
  const body = (await readJson(request, 1024)) as { count?: unknown } | null;
  const count = typeof body?.count === "number" ? Math.floor(body.count) : 0;
  if (count < 1 || count > PROBE_MAX_STORES) return apiError("bad_request", `count must be 1-${PROBE_MAX_STORES}`, 400);
  const st = await useUnits(request, env, count);
  if (st instanceof Response) return st;
  const ticket = await signTicket({ s: `probe:${count}`, exp: Math.floor(Date.now() / 1000) + TICKET_TTL_S }, env.ACCESS_CODE!);
  return json({ ok: true, ticket, usage: { usedIp: st.usedIp, limits: st.limits, storageError: st.storageError ?? null } });
}

/** GET /api/probe/check?store=example.com&ticket=… — probes one store (paid for by /api/probe/start). */
export async function probeCheck(request: Request, env: Env): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const store = params.get("store") ?? "";
  if (!store) return apiError("bad_request", "store parameter missing", 400);
  const t = await verifyTicket(params.get("ticket") ?? "", env.ACCESS_CODE!);
  if (!t || !t.s.startsWith("probe:")) return apiError("ticket_invalid", "Probe session missing or expired. Run the probe again.", 403);
  try {
    return json({ ok: true, result: await probeStore(store) });
  } catch (e) {
    if (e instanceof UrlBlocked) return apiError("url_blocked", e.message, 400);
    throw e;
  }
}
