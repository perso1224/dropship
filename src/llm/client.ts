/**
 * OpenAI-compatible chat completions client with automatic provider fallback.
 *
 * Providers come only from Cloudflare secrets (LLM_* and LLM_FALLBACK_*). Keys are sent only in
 * the Authorization header to the configured base URL, never logged and never returned: error
 * texts are cut and have the key redacted. The caller validates the answer; an invalid answer
 * is retried once on the same provider with the validation errors, then the next provider is tried.
 */
import type { Env } from "../lib/env";

export type ProviderName = "primary" | "fallback";

export interface Provider {
  name: ProviderName;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export type LlmErrorCode = "not_configured" | "timeout" | "rate_limited" | "auth" | "http" | "network" | "bad_response" | "invalid_output";

export class LlmError extends Error {
  /** Chat calls made before giving up (set by callJson). */
  calls?: number;
  constructor(public code: LlmErrorCode, message: string, public status?: number) {
    super(message);
    this.name = "LlmError";
  }
}

export function providersFromEnv(env: Env, only?: ProviderName): Provider[] {
  const all: (Provider | null)[] = [
    env.LLM_BASE_URL && env.LLM_API_KEY && env.LLM_MODEL
      ? { name: "primary", baseUrl: env.LLM_BASE_URL, apiKey: env.LLM_API_KEY, model: env.LLM_MODEL } : null,
    env.LLM_FALLBACK_BASE_URL && env.LLM_FALLBACK_API_KEY && env.LLM_FALLBACK_MODEL
      ? { name: "fallback", baseUrl: env.LLM_FALLBACK_BASE_URL, apiKey: env.LLM_FALLBACK_API_KEY, model: env.LLM_FALLBACK_MODEL } : null,
  ];
  return all.filter((p): p is Provider => p !== null && (!only || p.name === only) && p.baseUrl.startsWith("https://"));
}

export interface ChatOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxTokens?: number;
  /** Wait before the one retry on HTTP 429 / 5xx when there is no Retry-After (default 2 s). */
  retryWaitMs?: number;
  /** Longest wait honoured from Retry-After (default 5 s). */
  maxRetryWaitMs?: number;
  /** Counts HTTP requests actually sent (for the daily LLM counter). */
  stats?: { sent: number };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const RETRYABLE = (status: number) => status === 429 || status >= 500;

const redact = (s: string, p: Provider) => (p.apiKey ? s.split(p.apiKey).join("[key]") : s).slice(0, 200);

/** Strip ``` fences and text around the outermost JSON object. */
export function extractJson(content: string): unknown {
  let s = content.trim();
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1];
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new LlmError("bad_response", "answer contains no JSON object");
  try {
    return JSON.parse(s.slice(start, end + 1));
  } catch {
    throw new LlmError("bad_response", "answer is not valid JSON");
  }
}

/** One chat completion. Retries once without response_format if the provider rejects it. */
export async function chatOnce(p: Provider, messages: ChatMessage[], o: ChatOptions = {}): Promise<string> {
  const fetchFn = o.fetchFn ?? fetch;
  const url = `${p.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const send = async (jsonMode: boolean): Promise<Response> => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 25_000);
    if (o.stats) o.stats.sent++;
    try {
      return await fetchFn(url, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.apiKey}` },
        body: JSON.stringify({
          model: p.model,
          messages,
          temperature: 0,
          max_tokens: o.maxTokens ?? 4000,
          ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
        }),
      });
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw new LlmError("timeout", `${p.name}: no answer within ${(o.timeoutMs ?? 25_000) / 1000} s`);
      throw new LlmError("network", `${p.name}: ${redact(String((e as Error)?.message ?? e), p)}`);
    } finally {
      clearTimeout(timer);
    }
  };

  let jsonMode = true;
  let res = await send(jsonMode);
  if (res.status === 400) {
    const t = await res.text().catch(() => "");
    if (/response_format|json_object|json mode/i.test(t)) res = await send((jsonMode = false));
    // Gemini answers a bad or missing key with HTTP 400 instead of 401.
    else if (/api[_ ]?key|authorization header/i.test(t)) throw new LlmError("auth", `${p.name}: key refused (HTTP 400)`, 400);
    else throw new LlmError("http", `${p.name}: HTTP 400 ${redact(t, p)}`, 400);
  }
  if (RETRYABLE(res.status)) {
    // Free tiers often answer 429 (quota per minute) or 503 (model overloaded) for a moment: wait once and retry.
    const ra = Number.parseFloat(res.headers.get("Retry-After") ?? "");
    const wait = Number.isFinite(ra) && ra >= 0 ? Math.min(ra * 1000, o.maxRetryWaitMs ?? 5000) : (o.retryWaitMs ?? 2000);
    await res.body?.cancel().catch(() => {});
    await sleep(wait);
    res = await send(jsonMode);
  }
  if (res.status === 429) throw new LlmError("rate_limited", `${p.name}: rate limited (HTTP 429) ${redact(await res.text().catch(() => ""), p)}`.trim(), 429);
  if (res.status === 401 || res.status === 403) throw new LlmError("auth", `${p.name}: key refused (HTTP ${res.status})`, res.status);
  if (!res.ok) throw new LlmError("http", `${p.name}: HTTP ${res.status} ${redact(await res.text().catch(() => ""), p)}`, res.status);

  let body: { choices?: { message?: { content?: unknown }; finish_reason?: string }[] };
  try {
    body = await res.json();
  } catch {
    throw new LlmError("bad_response", `${p.name}: answer is not JSON`);
  }
  const choice = body.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new LlmError("bad_response", `${p.name}: empty answer`);
  if (choice?.finish_reason === "length") throw new LlmError("bad_response", `${p.name}: answer cut off (max tokens)`);
  return content;
}

export interface JsonCallResult<T> {
  data: T;
  provider: ProviderName;
  model: string;
  /** Chat calls made in total (including failed ones). */
  calls: number;
  /** One line per failure on the way, e.g. "primary: rate limited (HTTP 429)". */
  notices: string[];
  fellBack: boolean;
}

/**
 * Ask for JSON and validate it. `check` returns the clean value or a list of errors.
 * Per provider: 1 call + 1 repair call on invalid output. Then the next provider.
 */
export async function callJson<T>(
  providers: Provider[],
  messages: ChatMessage[],
  check: (raw: unknown) => { value: T } | { errors: string[] },
  o: ChatOptions = {},
): Promise<JsonCallResult<T>> {
  if (!providers.length) throw new LlmError("not_configured", "No LLM provider is configured (LLM_* secrets).");
  const notices: string[] = [];
  const stats = { sent: 0 };
  const opts: ChatOptions = { ...o, stats };
  let last: LlmError | null = null;
  for (const p of providers) {
    let convo = messages;
    for (let attempt = 0; attempt < 2; attempt++) {
      let content: string;
      try {
        content = await chatOnce(p, convo, opts);
      } catch (e) {
        last = e instanceof LlmError ? e : new LlmError("network", String(e));
        notices.push(last.message);
        break; // provider problem: go to the next provider
      }
      let errors: string[];
      try {
        const r = check(extractJson(content));
        if ("value" in r) return { data: r.value, provider: p.name, model: p.model, calls: stats.sent, notices, fellBack: p.name !== providers[0].name };
        errors = r.errors;
      } catch (e) {
        errors = [e instanceof Error ? e.message : String(e)];
      }
      last = new LlmError("invalid_output", `${p.name}: invalid answer (${errors.slice(0, 3).join("; ")})`);
      notices.push(last.message);
      convo = [
        ...messages,
        { role: "assistant", content: content.slice(0, 6000) },
        { role: "user", content: `Your answer did not match the schema: ${errors.slice(0, 8).join("; ")}. Reply again with ONLY the corrected JSON object.` },
      ];
    }
  }
  const err = last ?? new LlmError("bad_response", "no answer");
  err.calls = stats.sent;
  if (notices.length > 1) err.message = notices.join(" | ").slice(0, 600);
  throw err;
}
