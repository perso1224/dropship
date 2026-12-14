import { apiError, json } from "../../src/lib/http";
import { readJson } from "../../src/lib/body";
import { requireTicket } from "../../src/lib/ticketcheck";
import { Fetcher } from "../../src/lib/fetcher";
import { fetchStoreInfo } from "../../src/ingest/storeinfo";
import type { Env } from "../../src/lib/env";

/** POST /api/store-info {ticket} — home page + shipping/refund policies of the ticket's store. */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = (await readJson(request, 4096)) as { ticket?: unknown } | null;
  if (!body) return apiError("bad_request", "ticket missing", 400);
  const t = await requireTicket(body.ticket, env);
  if (t instanceof Response) return t;
  if (t.s === "csv") return apiError("bad_request", "no store URL for CSV reports", 400);
  return json({ ok: true, info: await fetchStoreInfo(t.s, new Fetcher({ maxRequests: 6 })) });
};
