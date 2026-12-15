/**
 * Single Worker: static assets from public/ (served by Cloudflare without running this code)
 * and the /api/* routes below (wrangler.jsonc: assets.run_worker_first = ["/api/*"]).
 */
import { checkAccess } from "./lib/access";
import { apiError } from "./lib/http";
import type { Env } from "./lib/env";
import { health } from "./api/health";
import { probeCheck, probePage, probeStart } from "./api/probe";
import { ingestUrl } from "./api/ingest";
import { ingestPages } from "./api/pages";
import { ingestCsvRoute } from "./api/csv";
import { storeInfo } from "./api/storeinfo";
import { margin } from "./api/margin";
import { llmAnalyze, llmChat, llmSelfTest, llmSummary } from "./api/llm";
import { llmTestPage } from "./api/llmtestpage";

type Handler = (request: Request, env: Env) => Promise<Response> | Response;

/** "METHOD /path" -> handler. */
export const ROUTES: Record<string, Handler> = {
  "GET /api/health": health,
  "POST /api/probe/start": probeStart,
  "GET /api/probe/check": probeCheck,
  "POST /api/ingest": ingestUrl,
  "POST /api/ingest/pages": ingestPages,
  "POST /api/ingest/csv": ingestCsvRoute,
  "POST /api/store-info": storeInfo,
  "POST /api/margin": margin,
  "POST /api/llm/analyze": llmAnalyze,
  "POST /api/llm/summary": llmSummary,
  "POST /api/llm/chat": llmChat,
  "POST /api/llm/selftest": llmSelfTest,
};

/** Served without the access code: a page that contains no data and asks for the code. */
const PUBLIC_ROUTES: Record<string, Handler> = {
  "GET /api/probe": probePage,
  "GET /api/llm/test": llmTestPage,
};

export async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
  const key = `${request.method} ${path}`;

  const pub = PUBLIC_ROUTES[key];
  if (pub) return pub(request, env);

  const access = await checkAccess(request, env.ACCESS_CODE);
  if (access === "not_configured") {
    return apiError("access_not_configured", "ACCESS_CODE secret (min 8 chars) is not set in Cloudflare.", 503);
  }
  if (access !== "ok") {
    // Slow down guessing without spending KV writes.
    if (access === "wrong") await new Promise((r) => setTimeout(r, 800));
    return apiError("access_denied", "Missing or wrong access code.", 401);
  }

  const handler = ROUTES[key];
  if (!handler) {
    const known = Object.keys(ROUTES).some((k) => k.endsWith(` ${path}`));
    return known ? apiError("method_not_allowed", "Method not allowed", 405) : apiError("not_found", "Unknown API route", 404);
  }
  try {
    return await handler(request, env);
  } catch (e) {
    // Show the real cause (error messages carry no secrets) so problems can be diagnosed from the phone.
    const err = e instanceof Error ? e : new Error(String(e));
    console.error("api error", key, err.name, err.message);
    return apiError("internal", `${err.name}: ${err.message}`.slice(0, 300), 500, { route: key });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) return handleApi(request, env);
    return env.ASSETS ? env.ASSETS.fetch(request) : new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
