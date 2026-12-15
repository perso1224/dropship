import { apiError, json } from "../lib/http";
import { readJson } from "../lib/body";
import { requireTicket } from "../lib/ticketcheck";
import { Fetcher } from "../lib/fetcher";
import { fetchStoreInfo } from "../ingest/storeinfo";
import type { Env } from "../lib/env";

/** POST /api/store-info {ticket} — home page + shipping/refund policies of the ticket's store. */
export async function storeInfo(request: Request, env: Env): Promise<Response> {
  const body = (await readJson(request, 4096)) as { ticket?: unknown } | null;
  if (!body) return apiError("bad_request", "ticket missing", 400);
  const t = await requireTicket(body.ticket, env);
  if (t instanceof Response) return t;
  if (t.s === "csv") return apiError("bad_request", "no store URL for CSV reports", 400);
  return json({ ok: true, info: await fetchStoreInfo(t.s, new Fetcher({ maxRequests: 6 })) });
}
