/**
 * Short-lived cache for validated LLM answers, in the Workers Cache API (no KV writes, no store
 * data kept longer than 24 h, per data centre). The key is a SHA-256 of the task, prompt version,
 * models and the exact input, so a changed product text or model never gets an old answer.
 * Note: Cloudflare may not keep Cache API entries on *.workers.dev hosts; then every lookup is a
 * miss and the app simply calls the LLM again (shown as cached: false).
 */
export const CACHE_TTL_S = 24 * 3600;

export async function cacheKey(parts: unknown): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  // Cache API keys must be URLs; this host is never requested.
  return `https://llm-cache.invalid/${hex}`;
}

const store = (): Cache | null => (typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default ?? null : null);

export async function cacheGet<T>(key: string): Promise<T | null> {
  try {
    const res = await store()?.match(key);
    return res ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export async function cachePut(key: string, value: unknown): Promise<void> {
  try {
    await store()?.put(key, new Response(JSON.stringify(value), {
      headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${CACHE_TTL_S}` },
    }));
  } catch {
    /* caching is best effort */
  }
}
