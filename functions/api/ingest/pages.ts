import { apiError, json } from "../../../src/lib/http";
import { readJson } from "../../../src/lib/body";
import { requireTicket } from "../../../src/lib/ticketcheck";
import { Fetcher } from "../../../src/lib/fetcher";
import { ingestProductPages, PAGES_PER_CALL } from "../../../src/ingest/catalog";
import type { Env } from "../../../src/lib/env";

/** POST /api/ingest/pages {ticket, urls[≤5]} — route 2: read JSON-LD from product pages of the ticket's store. */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = (await readJson(request, 16_384)) as { ticket?: unknown; urls?: unknown } | null;
  if (!body || !Array.isArray(body.urls)) return apiError("bad_request", "urls missing", 400);
  const t = await requireTicket(body.ticket, env);
  if (t instanceof Response) return t;
  const urls = body.urls.filter((u): u is string => typeof u === "string").slice(0, PAGES_PER_CALL);
  const res = await ingestProductPages(t.s, urls, new Fetcher({ maxRequests: PAGES_PER_CALL + 3 }));
  return json({ ok: true, ...res });
};
