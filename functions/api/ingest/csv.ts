import { apiError, json } from "../../../src/lib/http";
import { readJson } from "../../../src/lib/body";
import { useUnits } from "../../../src/lib/usage";
import { signTicket, TICKET_TTL_S } from "../../../src/lib/ticket";
import { ingestCsv, validateCsvPayload } from "../../../src/ingest/csv";
import type { Env } from "../../../src/lib/env";

/** POST /api/ingest/csv {products, currency} — products grouped by the browser from a Shopify CSV (1 usage unit). */
export const onRequestPost: PagesFunction<Env> = async ({ request, env }) => {
  const body = (await readJson(request, 3_000_000)) as { products?: unknown; currency?: unknown } | null;
  if (!body) return apiError("bad_request", "invalid or too large body (max 3 MB)", 400);
  const raws = validateCsvPayload(body);
  if (typeof raws === "string") return apiError("csv_invalid", raws, 400);
  const currency = typeof body.currency === "string" && /^[A-Z]{3}$/.test(body.currency) ? body.currency : null;
  const st = await useUnits(request, env, 1);
  if (st instanceof Response) return st;
  const { products, totalFound } = ingestCsv(raws, currency);
  const ticket = await signTicket({ s: "csv", exp: Math.floor(Date.now() / 1000) + TICKET_TTL_S }, env.ACCESS_CODE!);
  return json({
    ok: true, base: null, ticket,
    catalog: { route: "csv", products, totalFound, currency, currencySource: currency ? "user" : null, jsonLdSample: null, pendingUrls: [], attempts: [], warnings: currency ? [] : ["currency_unknown"] },
    usage: { usedIp: st.usedIp, limits: st.limits },
  });
};
