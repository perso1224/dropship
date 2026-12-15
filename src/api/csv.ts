import { apiError, json } from "../lib/http";
import { readJson } from "../lib/body";
import { useUnits } from "../lib/usage";
import { signTicket, TICKET_TTL_S } from "../lib/ticket";
import { ingestCsv, validateCsvPayload } from "../ingest/csv";
import type { Env } from "../lib/env";

/** POST /api/ingest/csv {products, currency} — products grouped by the browser from a Shopify CSV (1 usage unit). */
export async function ingestCsvRoute(request: Request, env: Env): Promise<Response> {
  const body = (await readJson(request, 3_000_000)) as { products?: unknown; currency?: unknown } | null;
  if (!body) return apiError("bad_request", "invalid or too large body (max 3 MB)", 400);
  const raws = validateCsvPayload(body);
  if (typeof raws === "string") return apiError("csv_invalid", raws, 400);
  const currency = typeof body.currency === "string" && /^[A-Z]{3}$/.test(body.currency) ? body.currency : null;
  const st = await useUnits(request, env, 1);
  if (st instanceof Response) return st;
  const { products, totalFound, excluded, excludedCount } = ingestCsv(raws, currency);
  const ticket = await signTicket({ s: "csv", exp: Math.floor(Date.now() / 1000) + TICKET_TTL_S }, env.ACCESS_CODE!);
  return json({
    ok: true, base: null, ticket,
    catalog: { route: "csv", base: null, shopify: null, products, totalFound, excluded, excludedCount, currency, currencySource: currency ? "user" : null, jsonLdSample: null, pendingUrls: [], attempts: [], jsonLdCheck: null, warnings: currency ? [] : ["currency_unknown"] },
    usage: { usedIp: st.usedIp, limits: st.limits },
  });
}
