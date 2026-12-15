import { apiError, json } from "../lib/http";
import { readJson } from "../lib/body";
import { requireTicket } from "../lib/ticketcheck";
import { Fetcher } from "../lib/fetcher";
import { ingestProductPages, PAGES_PER_CALL } from "../ingest/catalog";
import type { Env } from "../lib/env";

/** POST /api/ingest/pages {ticket, urls[≤5]} — route 2: read JSON-LD from product pages of the ticket's store. */
export async function ingestPages(request: Request, env: Env): Promise<Response> {
  const body = (await readJson(request, 16_384)) as { ticket?: unknown; urls?: unknown } | null;
  if (!body || !Array.isArray(body.urls)) return apiError("bad_request", "urls missing", 400);
  const t = await requireTicket(body.ticket, env);
  if (t instanceof Response) return t;
  const urls = body.urls.filter((u): u is string => typeof u === "string").slice(0, PAGES_PER_CALL);
  const res = await ingestProductPages(t.s, urls, new Fetcher({ maxRequests: PAGES_PER_CALL + 3 }));
  return json({ ok: true, ...res });
}
