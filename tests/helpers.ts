/** In-memory KV stand-in with the subset of the API we use. */
export class MemKV {
  store = new Map<string, string>();
  writes = 0;
  async get(k: string) { return this.store.get(k) ?? null; }
  async put(k: string, v: string) { this.writes++; this.store.set(k, v); }
}

type Route = string | { status?: number; body?: string; headers?: Record<string, string> };

/** Fake fetch: maps exact URLs to responses; unknown URLs return 404. Records calls. */
export function fakeFetch(routes: Record<string, Route>) {
  const calls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (r === undefined) return new Response("not found", { status: 404 });
    const o = typeof r === "string" ? { body: r } : r;
    return new Response(o.body ?? "", { status: o.status ?? 200, headers: o.headers });
  }) as typeof fetch;
  return { impl, calls };
}
