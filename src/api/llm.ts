/**
 * LLM routes (Phase 3). Each real LLM request costs 1 usage unit and is counted in the daily LLM
 * counter; a cache hit costs nothing.
 *   POST /api/llm/analyze  {ticket, lang, products[≤5]}             -> bucket, claims, GPSR per product
 *   POST /api/llm/summary  {ticket, lang, currency, products, markets?, assumptions?, analysis?}
 *                                                                    -> top 3 problems with engine numbers
 *   POST /api/llm/chat     {ticket, lang, device, question, currency, products, markets?, assumptions?, analysis?, claims?}
 *                                                                    -> short answer about this report (5 per device per day)
 *   POST /api/llm/selftest {provider: "primary"|"fallback", lang?}   -> 5 synthetic products on ONE provider, no cache
 *   GET  /api/llm/test                                               -> hidden page for the self-test (no data)
 */
import { apiError, json } from "../lib/http";
import { readJson } from "../lib/body";
import { requireTicket } from "../lib/ticketcheck";
import { useUnits } from "../lib/usage";
import { addChatQuestion, addLlmCalls, chatUsed, llmLimit, llmUsed } from "../lib/limits";
import { callJson, LlmError, providersFromEnv, type ChatMessage, type JsonCallResult, type Provider, type ProviderName } from "../llm/client";
import { batchMessages, checkBatch, productForPrompt, PROMPT_VERSION, readProducts, type LlmProductInput, type ProductAnalysis } from "../llm/analyze";
import { buildFacts, checkSummary, readCounts, summaryMessages, SUMMARY_PROMPT_VERSION } from "../llm/summary";
import { CHAT_PER_DEVICE_PER_DAY, chatMessages, checkChat, OFF_TOPIC, productFacts, readClaims, readDevice, readQuestion } from "../llm/chat";
import { cacheGet, cacheKey, cachePut } from "../llm/cache";
import { SELFTEST_CASES } from "../llm/selftest";
import { marginContext, type Body as MarginBody } from "./margin";
import type { Env } from "../lib/env";

export interface LlmDeps {
  fetchFn?: typeof fetch;
  /** Tests: disable the Cache API. */
  noCache?: boolean;
  /** Tests: no wait before the retry on 429 / 5xx. */
  retryWaitMs?: number;
}

const langOf = (v: unknown): "tr" | "en" => (v === "en" ? "en" : "tr");

function llmFailure(e: unknown): Response {
  if (e instanceof LlmError) {
    const status = e.code === "not_configured" ? 503 : e.code === "rate_limited" ? 429 : 502;
    // The phone shows the real cause: HTTP status, provider and the provider's own words.
    return apiError(`llm_${e.code}`, e.message, status, { httpStatus: e.status ?? null, calls: e.calls ?? null });
  }
  throw e;
}

/**
 * Shared path: cache -> daily cap -> usage unit -> LLM (with fallback) -> counter -> cache.
 * Returns the validated value with metadata, or an error Response.
 */
async function run<T>(
  request: Request,
  env: Env,
  providers: Provider[],
  key: string | null,
  messages: ChatMessage[],
  check: (raw: unknown) => { value: T } | { errors: string[] },
  deps: LlmDeps,
  maxTokens: number,
  /** Runs once the provider was actually called (success or failure), e.g. to count a chat question. */
  afterCall?: () => Promise<void>,
): Promise<Response | { value: T; meta: Record<string, unknown> }> {
  if (!providers.length) return apiError("llm_not_configured", "No LLM provider is configured (LLM_* secrets in Cloudflare).", 503);
  if (key && !deps.noCache) {
    const hit = await cacheGet<{ value: T; provider: ProviderName; model: string }>(key);
    if (hit) return { value: hit.value, meta: { cached: true, provider: hit.provider, model: hit.model, fellBack: false, notices: [], calls: 0 } };
  }
  const limit = llmLimit(env);
  const used = await llmUsed(env.USAGE_KV);
  if (used !== null && used >= limit) return apiError("llm_daily_limit", `Daily LLM limit (${limit}) reached.`, 429, { llmToday: { used, limit } });
  const st = await useUnits(request, env, 1);
  if (st instanceof Response) return st;

  let r: JsonCallResult<T>;
  const started = Date.now();
  try {
    r = await callJson(providers, messages, check, { fetchFn: deps.fetchFn, maxTokens, retryWaitMs: deps.retryWaitMs, maxRetryWaitMs: deps.retryWaitMs });
  } catch (e) {
    // Failed calls still used provider quota: count them.
    await addLlmCalls(env.USAGE_KV, e instanceof LlmError && e.calls ? e.calls : providers.length);
    await afterCall?.();
    return llmFailure(e);
  }
  const total = await addLlmCalls(env.USAGE_KV, r.calls);
  await afterCall?.();
  if (key && !deps.noCache) await cachePut(key, { value: r.data, provider: r.provider, model: r.model });
  return {
    value: r.data,
    meta: {
      cached: false, provider: r.provider, model: r.model, fellBack: r.fellBack, notices: r.notices, calls: r.calls,
      ms: Date.now() - started, llmToday: { used: total, limit },
    },
  };
}

export async function llmAnalyze(request: Request, env: Env, deps: LlmDeps = {}): Promise<Response> {
  const body = (await readJson(request, 60_000)) as { ticket?: unknown; lang?: unknown; products?: unknown } | null;
  if (!body) return apiError("bad_request", "invalid or too large body", 400);
  const t = await requireTicket(body.ticket, env);
  if (t instanceof Response) return t;
  const products = readProducts(body.products);
  if (typeof products === "string") return apiError("bad_request", products, 400);
  const lang = langOf(body.lang);
  const providers = providersFromEnv(env);
  const key = await cacheKey({ v: PROMPT_VERSION, lang, models: providers.map((p) => p.model), products: products.map(productForPrompt) });
  const out = await run(request, env, providers, key, batchMessages(products, lang), (raw) => checkBatch(raw, products), deps, 4000);
  if (out instanceof Response) return out;
  return json({ ok: true, estimate: false, results: out.value, ...out.meta });
}

export async function llmSummary(request: Request, env: Env, deps: LlmDeps = {}): Promise<Response> {
  const body = (await readJson(request, 200_000)) as (MarginBody & { ticket?: unknown; lang?: unknown; analysis?: unknown }) | null;
  if (!body) return apiError("bad_request", "invalid or too large body", 400);
  const t = await requireTicket(body.ticket, env);
  if (t instanceof Response) return t;
  const ctx = await marginContext(body, env, { fetchFn: deps.fetchFn });
  if (ctx instanceof Response) return ctx;
  if (!ctx.products.length) return apiError("bad_request", "no products with a price", 400);
  const lang = langOf(body.lang);
  const facts = buildFacts(ctx.store, ctx.a, readCounts(body.analysis), lang);
  const providers = providersFromEnv(env);
  const key = await cacheKey({ v: SUMMARY_PROMPT_VERSION, lang, models: providers.map((p) => p.model), facts });
  const out = await run(request, env, providers, key, summaryMessages(facts, lang), (raw) => checkSummary(raw, facts), deps, 1500);
  if (out instanceof Response) return out;
  return json({ ok: true, estimate: true, problems: out.value, facts, ...out.meta });
}

export async function llmChat(request: Request, env: Env, deps: LlmDeps = {}): Promise<Response> {
  const body = (await readJson(request, 200_000)) as (MarginBody & { ticket?: unknown; lang?: unknown; analysis?: unknown; question?: unknown; device?: unknown; claims?: unknown }) | null;
  if (!body) return apiError("bad_request", "invalid or too large body", 400);
  const t = await requireTicket(body.ticket, env);
  if (t instanceof Response) return t;
  const question = readQuestion(body.question);
  if (!question) return apiError("bad_request", "question must be 1-300 characters", 400);
  const device = readDevice(body.device);
  if (!device) return apiError("bad_request", "device id missing", 400);
  const ctx = await marginContext(body, env, { fetchFn: deps.fetchFn });
  if (ctx instanceof Response) return ctx;
  if (!ctx.products.length) return apiError("bad_request", "no products with a price", 400);
  const lang = langOf(body.lang);

  const limit = CHAT_PER_DEVICE_PER_DAY;
  const before = await chatUsed(env.USAGE_KV, device);
  if (before !== null && before >= limit) return apiError("chat_daily_limit", `Daily question limit (${limit}) reached on this device.`, 429, { chat: { used: before, limit } });

  const pf = productFacts(ctx.store, lang);
  const facts = [...buildFacts(ctx.store, ctx.a, readCounts(body.analysis), lang), ...pf.facts];
  const messages = chatMessages(facts, { names: pf.names, claims: readClaims(body.claims), question }, lang);
  let used: number | null = before;
  const out = await run(request, env, providersFromEnv(env), null, messages, (raw) => checkChat(raw, facts, pf.names), deps, 900,
    async () => { used = await addChatQuestion(env.USAGE_KV, device); });
  if (out instanceof Response) return out;
  const v = out.value;
  return json({ ok: true, estimate: true, onTopic: v.onTopic, answer: v.onTopic ? v.answer : OFF_TOPIC[lang], facts: v.facts, chat: { used, limit }, ...out.meta });
}

export async function llmSelfTest(request: Request, env: Env, deps: LlmDeps = {}): Promise<Response> {
  const body = (await readJson(request, 2048)) as { provider?: unknown; lang?: unknown } | null;
  const which = body?.provider === "fallback" ? "fallback" : body?.provider === "primary" ? "primary" : null;
  if (!which) return apiError("bad_request", 'provider must be "primary" or "fallback"', 400);
  const providers = providersFromEnv(env, which);
  if (!providers.length) return apiError("llm_not_configured", `The ${which} provider is not configured (LLM_${which === "fallback" ? "FALLBACK_" : ""}BASE_URL, _API_KEY, _MODEL).`, 503);
  const products: LlmProductInput[] = SELFTEST_CASES.map((c) => c.product);
  const out = await run(request, env, providers, null, batchMessages(products, langOf(body?.lang)), (raw) => checkBatch(raw, products), deps, 4000);
  if (out instanceof Response) return out;
  const results = out.value as ProductAnalysis[];
  return json({
    ok: true,
    valid: true,
    ...out.meta,
    cases: SELFTEST_CASES.map((c) => {
      const r = results.find((x) => x.id === c.product.id)!;
      return { id: c.product.id, title: c.product.title, expectBucket: c.expectBucket, expect: c.expect, bucketMatches: r.bucket === c.expectBucket, result: r };
    }),
  });
}
