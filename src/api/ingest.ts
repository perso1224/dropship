import { apiError, json } from "../lib/http";
import { readJson } from "../lib/body";
import { useUnits } from "../lib/usage";
import { normaliseStoreUrl, UrlBlocked } from "../lib/urlguard";
import { Fetcher } from "../lib/fetcher";
import { signTicket, TICKET_TTL_S } from "../lib/ticket";
import { ingestCatalog } from "../ingest/catalog";
import type { Env } from "../lib/env";

/**
 * POST /api/ingest {url} — starts a report (1 usage unit).
 * Returns the catalog (route 1) or pending product URLs (route 2) plus a ticket for follow-up calls.
 */
export async function ingestUrl(request: Request, env: Env): Promise<Response> {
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

  const catalog = await ingestCatalog(base, new Fetcher({ maxRequests: 12 }));
  // Follow-up calls go straight to the store's canonical origin (after www/https redirects).
  const ticket = await signTicket({ s: catalog.base, exp: Math.floor(Date.now() / 1000) + TICKET_TTL_S }, env.ACCESS_CODE!);
  return json({ ok: true, base: catalog.base, ticket, catalog, usage: { usedIp: st.usedIp, limits: st.limits } });
}
