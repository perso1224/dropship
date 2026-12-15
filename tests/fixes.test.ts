import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import worker, { ROUTES } from "../src/worker";
import { consume } from "../src/lib/limits";
import { Fetcher, retryWait } from "../src/lib/fetcher";
import { findPolicyLinks, fetchStoreInfo } from "../src/ingest/storeinfo";
import { probeStore, PROBE_BUDGET } from "../src/probe";
import type { Env } from "../src/lib/env";
import { MemKV, fakeFetch } from "./helpers";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const CODE = "test-code-123";
const cfg = { perIpPerDay: 40, globalPerDay: 200 };

/** KV that refuses writes like KV does for >1 write/second to the same key. */
class BusyKV extends MemKV {
  constructor(private failures: number) { super(); }
  override async put(k: string, v: string) {
    if (this.failures > 0) { this.failures--; throw new Error("KV PUT failed: 429 Too Many Requests"); }
    return super.put(k, v);
  }
}

describe("KV write errors no longer break requests", () => {
  it("retries a refused write once and succeeds", async () => {
    const kv = new BusyKV(1);
    const st = await consume(kv, "1.1.1.1", cfg, 1, new Date(), 0);
    expect(st).toMatchObject({ allowed: true, usedIp: 1 });
    expect(st.storageError).toBeUndefined();
    expect(kv.writes).toBe(2);
  });

  it("reports (does not throw) when KV keeps refusing", async () => {
    const st = await consume(new BusyKV(99), "1.1.1.1", cfg, 1, new Date(), 0);
    expect(st.allowed).toBe(true);
    expect(st.storageError).toMatch(/429 Too Many Requests/);
  });

  it("reports a failed read", async () => {
    const kv = { get: async () => { throw new Error("KV GET failed: 500"); }, put: async () => {} };
    const st = await consume(kv, "1.1.1.1", cfg);
    expect(st).toMatchObject({ allowed: true });
    expect(st.storageError).toMatch(/KV read failed/);
  });
});

describe("errors show the real cause", () => {
  it("unexpected exceptions return name and message, not a generic text", async () => {
    ROUTES["GET /api/__throw"] = () => { throw new TypeError("boom happened"); };
    try {
      const r = await worker.fetch(new Request("https://x.dev/api/__throw", { headers: { "X-Access-Code": CODE } }), { ACCESS_CODE: CODE } as Env);
      const body = await r.json() as { error: { code: string; message: string } };
      expect(r.status).toBe(500);
      expect(body.error).toMatchObject({ code: "internal", message: "TypeError: boom happened" });
    } finally {
      delete ROUTES["GET /api/__throw"];
    }
  });
});

describe("probe pays once per run", () => {
  const env = (kv: MemKV) => ({ ACCESS_CODE: CODE, USAGE_KV: kv as unknown as KVNamespace }) as Env;
  const req = (path: string, init: RequestInit = {}) => new Request(`https://x.dev${path}`, { ...init, headers: { "X-Access-Code": CODE, "CF-Connecting-IP": "9.9.9.9", ...(init.headers as Record<string, string>) } });

  it("start consumes all units with one write pair; checks need its ticket and write nothing", async () => {
    const kv = new MemKV();
    const start = await worker.fetch(req("/api/probe/start", { method: "POST", body: JSON.stringify({ count: 20 }) }), env(kv));
    const sj = await start.json() as { ok: boolean; ticket: string; usage: { usedIp: number } };
    expect(sj).toMatchObject({ ok: true, usage: { usedIp: 20 } });
    expect(kv.writes).toBe(2);

    const noTicket = await worker.fetch(req("/api/probe/check?store=10.0.0.1"), env(kv));
    expect(noTicket.status).toBe(403);
    const withTicket = await worker.fetch(req(`/api/probe/check?store=10.0.0.1&ticket=${encodeURIComponent(sj.ticket)}`), env(kv));
    expect(withTicket.status).toBe(400); // url_blocked: ticket accepted, private address refused
    expect(kv.writes).toBe(2);
  });

  it("rejects a run larger than the remaining daily units", async () => {
    const kv = new MemKV();
    const r = await worker.fetch(req("/api/probe/start", { method: "POST", body: JSON.stringify({ count: 30 }) }), { ...env(kv), LIMIT_PER_IP_PER_DAY: "25" });
    expect(r.status).toBe(429);
    expect(kv.writes).toBe(0);
  });
});

describe("HTTP 429: wait once and retry", () => {
  it("succeeds on the retry", async () => {
    let n = 0;
    const impl = (async () => (++n === 1 ? new Response("slow down", { status: 429, headers: { "retry-after": "0" } }) : new Response("ok"))) as typeof fetch;
    const f = new Fetcher({ fetchImpl: impl, delayMs: 0, retry429Ms: 0 });
    const r = await f.get("https://s.example.com/x");
    expect(r.status).toBe(200);
    expect(f.retries).toBe(1);
    expect(f.requestsMade).toBe(2);
  });

  it("retries only once", async () => {
    const { impl, calls } = fakeFetch({ "https://s.example.com/x": { status: 429 } });
    const f = new Fetcher({ fetchImpl: impl, delayMs: 0, retry429Ms: 0 });
    expect((await f.get("https://s.example.com/x")).status).toBe(429);
    expect(calls).toHaveLength(2);
  });

  it("reads Retry-After and caps the wait", () => {
    expect(retryWait(null, 1500, 3000)).toBe(1500);
    expect(retryWait("2", 1500, 3000)).toBe(2000);
    expect(retryWait("120", 1500, 3000)).toBe(3000);
    expect(retryWait("Wed, 21 Oct 2015 07:28:05 GMT", 1500, 3000, Date.parse("Wed, 21 Oct 2015 07:28:04 GMT"))).toBe(1000);
    expect(retryWait("soon", 1500, 3000)).toBe(1500);
  });
});

describe("policy fallback through home-page links", () => {
  const BASE = "https://shop.example.com";
  const home = `<html><body><nav><a href="/collections/returns-sale">Returns sale</a></nav>
    <footer><ul><li><a href="/pages/delivery-info">Delivery</a></li><li><a href="/pages/returns-and-exchanges">Returns &amp; exchanges</a></li>
    <li><a href="https://other.example.org/shipping">Partner shipping</a></li><li><a href="/pages/about">About</a></li></ul></footer></body></html>`;
  const policyPage = (txt: string) => `<html><body><main><h1>Info</h1><p>${txt}</p></main></body></html>`;
  const longShip = "Orders ship within 2 business days. Delivery to Europe takes 5-8 business days with tracking for every parcel.";
  const longRet = "You can return any unused item within 30 days of delivery for a full refund. Contact us to receive a return label.";

  it("finds footer links, same site only, skipping collection pages", () => {
    expect(findPolicyLinks(home, BASE, "shipping")).toEqual([`${BASE}/pages/delivery-info`]);
    expect(findPolicyLinks(home, BASE, "refund")).toEqual([`${BASE}/pages/returns-and-exchanges`]);
  });

  it("store info uses the footer link when /policies/ is missing", async () => {
    const { impl } = fakeFetch({
      [`${BASE}/`]: home,
      [`${BASE}/pages/delivery-info`]: policyPage(longShip),
      [`${BASE}/pages/returns-and-exchanges`]: policyPage(longRet),
    });
    const info = await fetchStoreInfo(BASE, new Fetcher({ fetchImpl: impl, delayMs: 0 }));
    expect(info.shipping).toMatchObject({ found: true, source: "home_link", url: `${BASE}/pages/delivery-info` });
    expect(info.shipping.standardCheck?.code).toBe("not_found");
    expect(info.refund).toMatchObject({ found: true, source: "home_link" });
    expect(info.deliveryDays).toMatchObject({ min: 5, max: 8 });
    expect(info.returnWindowDays?.days).toBe(30);
    expect(info.warnings).not.toContain("no_shipping_policy");
  });

  it("keeps the standard policy when it works (no extra requests)", async () => {
    const { impl, calls } = fakeFetch({
      [`${BASE}/`]: home,
      [`${BASE}/policies/shipping-policy`]: fx("shipping-policy.html"),
      [`${BASE}/policies/refund-policy`]: fx("refund-policy.html"),
    });
    const info = await fetchStoreInfo(BASE, new Fetcher({ fetchImpl: impl, delayMs: 0 }));
    expect(info.shipping.source).toBe("standard");
    expect(calls).toHaveLength(3);
  });

  it("probe fetches the home page once, only when needed", async () => {
    const { impl, calls } = fakeFetch({
      [`${BASE}/products.json?limit=50&page=1`]: { body: fx("products.json"), headers: { "content-type": "application/json", "x-shopid": "1" } },
      [`${BASE}/`]: home,
      [`${BASE}/pages/delivery-info`]: policyPage(longShip),
      [`${BASE}/pages/returns-and-exchanges`]: "<html><main>Soon.</main></html>",
    });
    const r = await probeStore(BASE, new Fetcher({ fetchImpl: impl, delayMs: 0, retry429Ms: 0, maxRequests: PROBE_BUDGET }));
    expect(r.shipping).toMatchObject({ ok: true, source: "home_link" });
    expect(r.refund).toMatchObject({ ok: false, code: "not_found" }); // link found but empty -> keep the standard reason
    expect(calls.filter((c) => c === `${BASE}/`)).toHaveLength(1);
  });
});
