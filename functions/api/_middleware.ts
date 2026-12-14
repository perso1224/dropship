import { checkAccess } from "../../src/lib/access";
import { apiError } from "../../src/lib/http";
import type { Env } from "../../src/lib/env";

/** Paths served without the access code (they return no data, only a page that asks for the code). */
const PUBLIC_GET = new Set(["/api/probe", "/api/probe/"]);

export const onRequest: PagesFunction<Env> = async (ctx) => {
  const url = new URL(ctx.request.url);
  if (ctx.request.method === "GET" && PUBLIC_GET.has(url.pathname)) return ctx.next();

  const access = await checkAccess(ctx.request, ctx.env.ACCESS_CODE);
  if (access === "not_configured") {
    return apiError("access_not_configured", "ACCESS_CODE secret (min 8 chars) is not set in Cloudflare.", 503);
  }
  if (access !== "ok") {
    // Slow down guessing without spending KV writes.
    if (access === "wrong") await new Promise((r) => setTimeout(r, 800));
    return apiError("access_denied", "Missing or wrong access code.", 401);
  }
  try {
    return await ctx.next();
  } catch (e) {
    return apiError("internal", `Unexpected error: ${(e as Error).message}`, 500);
  }
};
