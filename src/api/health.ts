import { json } from "../lib/http";
import { usageNow } from "../lib/usage";
import { llmLimit, llmUsed } from "../lib/limits";
import type { Env } from "../lib/env";

/** GET /api/health — used by the UI to verify the code. Reads KV, never writes. */
export async function health(request: Request, env: Env): Promise<Response> {
  const usage = await usageNow(request, env);
  return json({
    ok: true,
    demoMode: env.DEMO_MODE === "1",
    llmPrimaryConfigured: Boolean(env.LLM_BASE_URL && env.LLM_API_KEY && env.LLM_MODEL),
    llmFallbackConfigured: Boolean(env.LLM_FALLBACK_BASE_URL && env.LLM_FALLBACK_API_KEY && env.LLM_FALLBACK_MODEL),
    llmToday: { used: await llmUsed(env.USAGE_KV), limit: llmLimit(env) },
    limitsEnabled: usage.enabled,
    usage: { usedIp: usage.usedIp, usedGlobal: usage.usedGlobal, limits: usage.limits, storageError: usage.storageError ?? null },
  });
}
