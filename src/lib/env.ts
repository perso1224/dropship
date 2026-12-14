/** Bindings and secrets configured in the Cloudflare Pages dashboard. */
export interface Env {
  /** Secret. Shared access code typed once on the phone. Required: without it every API call is refused. */
  ACCESS_CODE?: string;
  /** KV namespace for daily usage counters. Optional: without it limits are off (shown in /api/health). */
  USAGE_KV?: KVNamespace;
  /** Plain vars (optional), defaults in limits.ts. */
  LIMIT_PER_IP_PER_DAY?: string;
  LIMIT_GLOBAL_PER_DAY?: string;
  /** LLM provider secrets (OpenAI-compatible chat completions). Used from Phase 3. */
  LLM_BASE_URL?: string;
  LLM_API_KEY?: string;
  LLM_MODEL?: string;
  LLM_FALLBACK_BASE_URL?: string;
  LLM_FALLBACK_API_KEY?: string;
  LLM_FALLBACK_MODEL?: string;
  /** "1" = serve cached synthetic reports only. */
  DEMO_MODE?: string;
}
