import { describe, expect, it } from "vitest";
import worker, { ROUTES } from "../src/worker";
import type { Env } from "../src/lib/env";
import { MemKV } from "./helpers";

const CODE = "test-code-123";
const assets = { fetch: async () => new Response("static file", { status: 200 }) } as unknown as Fetcher;
const env = (extra: Partial<Env> = {}): Env => ({ ACCESS_CODE: CODE, ASSETS: assets, USAGE_KV: new MemKV() as unknown as KVNamespace, ...extra });
const call = (path: string, init: RequestInit = {}, e = env()) => worker.fetch(new Request(`https://dropship.example.workers.dev${path}`, init), e);
const withCode = (init: RequestInit = {}): RequestInit => ({ ...init, headers: { ...(init.headers as Record<string, string>), "X-Access-Code": CODE } });

describe("worker routing", () => {
  it("serves non-API paths from static assets", async () => {
    const r = await call("/");
    expect(await r.text()).toBe("static file");
  });

  it("fails closed when ACCESS_CODE is not set", async () => {
    const r = await call("/api/health", withCode(), env({ ACCESS_CODE: undefined }));
    expect(r.status).toBe(503);
    expect((await r.json() as { error: { code: string } }).error.code).toBe("access_not_configured");
  });

  it("requires the access code on every API route", async () => {
    for (const key of Object.keys(ROUTES)) {
      const [method, path] = key.split(" ");
      const r = await call(path!, { method, headers: { "X-Access-Code": "" } });
      expect(r.status, key).toBe(401);
    }
  });

  it("answers health with the right code and never exposes secrets", async () => {
    const r = await call("/api/health", withCode(), env({ LLM_API_KEY: "sk-secret-value", LLM_BASE_URL: "https://x", LLM_MODEL: "m" }));
    const text = await r.text();
    expect(r.status).toBe(200);
    expect(text).not.toContain("sk-secret-value");
    expect(JSON.parse(text)).toMatchObject({ ok: true, llmPrimaryConfigured: true, limitsEnabled: true });
  });

  it("serves the probe page without the code (no data in it)", async () => {
    const r = await call("/api/probe/");
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("Ingestion probe");
  });

  it("returns 404 and 405 for unknown routes and methods", async () => {
    expect((await call("/api/nope", withCode())).status).toBe(404);
    expect((await call("/api/ingest", withCode())).status).toBe(405);
  });

  it("rejects private addresses before using a usage unit", async () => {
    const kv = new MemKV();
    const r = await call("/api/ingest", withCode({ method: "POST", body: JSON.stringify({ url: "http://10.0.0.1" }) }), env({ USAGE_KV: kv as unknown as KVNamespace }));
    expect(r.status).toBe(400);
    expect(kv.writes).toBe(0);
  });

  it("rejects follow-up calls without a valid ticket", async () => {
    const r = await call("/api/store-info", withCode({ method: "POST", body: JSON.stringify({ ticket: "forged.x" }) }));
    expect(r.status).toBe(403);
  });
});
