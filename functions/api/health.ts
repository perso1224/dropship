import { json } from "../../src/lib/http";
import { usageNow } from "../../src/lib/usage";
import type { Env } from "../../src/lib/env";

/** Requires the access code (middleware). Used by the UI to verify the code. Reads KV, never writes. */
export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const usage = await usageNow(request, env);
  return json({
    ok: true,
    demoMode: env.DEMO_MODE === "1",
    llmPrimaryConfigured: Boolean(env.LLM_BASE_URL && env.LLM_API_KEY && env.LLM_MODEL),
    llmFallbackConfigured: Boolean(env.LLM_FALLBACK_BASE_URL && env.LLM_FALLBACK_API_KEY && env.LLM_FALLBACK_MODEL),
    limitsEnabled: usage.enabled,
    usage: { usedIp: usage.usedIp, usedGlobal: usage.usedGlobal, limits: usage.limits },
  });
};
