import { apiError, json } from "../lib/http";
import { useUnits } from "../lib/usage";
import { probeStore } from "../probe";
import { UrlBlocked } from "../lib/urlguard";
import type { Env } from "../lib/env";

export { probePage } from "./probepage";

/** GET /api/probe/check?store=example.com — probes one store (1 usage unit). */
export async function probeCheck(request: Request, env: Env): Promise<Response> {
  const store = new URL(request.url).searchParams.get("store") ?? "";
  if (!store) return apiError("bad_request", "store parameter missing", 400);
  const st = await useUnits(request, env, 1);
  if (st instanceof Response) return st;
  try {
    return json({ ok: true, result: await probeStore(store) });
  } catch (e) {
    if (e instanceof UrlBlocked) return apiError("url_blocked", e.message, 400);
    throw e;
  }
}
