import { apiError, json } from "../../../src/lib/http";
import { useUnits } from "../../../src/lib/usage";
import { probeStore } from "../../../src/probe";
import { UrlBlocked } from "../../../src/lib/urlguard";
import type { Env } from "../../../src/lib/env";

/** GET /api/probe/check?store=example.com — probes one store (1 usage unit). */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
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
};
