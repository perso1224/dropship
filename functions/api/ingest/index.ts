import { apiError, json } from "../../../src/lib/http";
import { readJson } from "../../../src/lib/body";
import { useUnits } from "../../../src/lib/usage";
import { normaliseStoreUrl, UrlBlocked } from "../../../src/lib/urlguard";
import { Fetcher } from "../../../src/lib/fetcher";
import { signTicket, TICKET_TTL_S } from "../../../src/lib/ticket";
import { ingestCatalog } from "../../../src/ingest/catalog";
import type { Env } from "../../../src/lib/env";

/**
 * POST /api/ingest {url} — starts a report (1 usage unit).
 * Returns the catalog (route 1) or pending product URLs (route 2) plus a ticket for follow-up calls.
 */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = (await readJson(request, 4096)) as { url?: unknown } | null;
  if (!body || typeof body.url !== "string") return apiError("bad_request", "url missing", 400);
  let base: string;
  try {
    base = normaliseStoreUrl(body.url);
  } catch (e) {
    return apiError("url_blocked", (e as UrlBlocked).message, 400);
  }
  const st = await useUnits(request, env, 1);
  if (st instanceof Response) return st;

  const catalog = await ingestCatalog(base, new Fetcher({ maxRequests: 8 }));
  const ticket = await signTicket({ s: base, exp: Math.floor(Date.now() / 1000) + TICKET_TTL_S }, env.ACCESS_CODE!);
  return json({ ok: true, base, ticket, catalog, usage: { usedIp: st.usedIp, limits: st.limits } });
};
