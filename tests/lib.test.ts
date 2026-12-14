import { describe, expect, it } from "vitest";
import { checkAccess, safeEqual } from "../src/lib/access";
import { consume, peek, limitConfig } from "../src/lib/limits";
import { checkUrl, isBlockedHost, normaliseStoreUrl, UrlBlocked } from "../src/lib/urlguard";
import { Fetcher, BudgetExhausted } from "../src/lib/fetcher";
import { htmlToText, extractJsonLd, findLdProduct, sitemapLocs, decodeEntities } from "../src/lib/html";
import { MemKV, fakeFetch } from "./helpers";

const req = (code?: string) => new Request("https://x.pages.dev/api/health", { headers: code ? { "X-Access-Code": code } : {} });

describe("access code", () => {
  it("fails closed when not configured or too short", async () => {
    expect(await checkAccess(req("whatever1"), undefined)).toBe("not_configured");
    expect(await checkAccess(req("short"), "short")).toBe("not_configured");
  });
  it("accepts the right code and rejects others", async () => {
    expect(await checkAccess(req("correct-horse"), "correct-horse")).toBe("ok");
    expect(await checkAccess(req(" correct-horse "), "correct-horse")).toBe("ok");
    expect(await checkAccess(req("wrong-horse"), "correct-horse")).toBe("wrong");
    expect(await checkAccess(req(), "correct-horse")).toBe("missing");
    expect(await safeEqual("a", "b")).toBe(false);
  });
});

describe("daily limits", () => {
  const cfg = { perIpPerDay: 3, globalPerDay: 5 };
  const day = new Date("2026-12-14T10:00:00Z");
  it("is disabled without KV", async () => {
    const st = await consume(undefined, "1.2.3.4", cfg, 1, day);
    expect(st).toMatchObject({ enabled: false, allowed: true });
  });
  it("enforces per-IP and global limits and writes only when allowed", async () => {
    const kv = new MemKV();
    for (let i = 0; i < 3; i++) expect((await consume(kv, "1.1.1.1", cfg, 1, day)).allowed).toBe(true);
    const blocked = await consume(kv, "1.1.1.1", cfg, 1, day);
    expect(blocked).toMatchObject({ allowed: false, reason: "ip" });
    expect(kv.writes).toBe(6);
    await consume(kv, "2.2.2.2", cfg, 1, day);
    await consume(kv, "2.2.2.2", cfg, 1, day);
    expect(await consume(kv, "3.3.3.3", cfg, 1, day)).toMatchObject({ allowed: false, reason: "global" });
    expect(kv.writes).toBe(10);
  });
  it("resets on a new UTC day and never stores raw IPs", async () => {
    const kv = new MemKV();
    await consume(kv, "9.9.9.9", cfg, 3, day);
    expect((await peek(kv, "9.9.9.9", cfg, new Date("2026-12-15T00:01:00Z"))).usedIp).toBe(0);
    expect([...kv.store.keys()].join()).not.toContain("9.9.9.9");
  });
  it("reads limits from env with safe defaults", () => {
    expect(limitConfig({ LIMIT_PER_IP_PER_DAY: "7", LIMIT_GLOBAL_PER_DAY: "x" })).toEqual({ perIpPerDay: 7, globalPerDay: 200 });
  });
});

describe("url guard", () => {
  it.each(["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.20.0.1", "169.254.169.254", "0.0.0.0", "100.64.1.1", "localhost", "printer.local", "intranet", "[::1]", "[fd00::1]", "[::ffff:10.0.0.1]"])(
    "blocks %s", (h) => expect(isBlockedHost(h)).toBe(true));
  it.each(["shop.example.com", "8.8.8.8", "[2606:4700::1111]"])("allows %s", (h) => expect(isBlockedHost(h)).toBe(false));
  it("blocks bad schemes, ports and credentials", () => {
    for (const u of ["file:///etc/passwd", "ftp://example.com", "https://example.com:8080/", "https://a:b@example.com/"])
      expect(() => checkUrl(u)).toThrow(UrlBlocked);
  });
  it("normalises store URLs", () => {
    expect(normaliseStoreUrl(" Shop.Example.com/collections/all ")).toBe("https://shop.example.com");
    expect(normaliseStoreUrl("http://a.example.com/")).toBe("http://a.example.com");
  });
});

describe("fetcher", () => {
  it("follows redirects but re-checks every hop", async () => {
    const { impl } = fakeFetch({
      "https://shop.example.com/a": { status: 301, headers: { location: "https://shop.example.com/b" } },
      "https://shop.example.com/b": { status: 302, headers: { location: "http://169.254.169.254/latest" } },
    });
    const f = new Fetcher({ fetchImpl: impl, delayMs: 0 });
    const r = await f.get("https://shop.example.com/a");
    expect(r.error).toMatch(/host not allowed/);
    expect(f.requestsMade).toBe(2);
  });
  it("caps bytes and request budget", async () => {
    const { impl } = fakeFetch({ "https://s.example.com/big": "x".repeat(5000) });
    const f = new Fetcher({ fetchImpl: impl, delayMs: 0, maxRequests: 1, maxBytes: 1000 });
    const r = await f.get("https://s.example.com/big");
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(1000);
    await expect(f.get("https://s.example.com/big")).rejects.toBeInstanceOf(BudgetExhausted);
  });
  it("waits between requests to the same host", async () => {
    const { impl } = fakeFetch({ "https://s.example.com/": "ok" });
    const f = new Fetcher({ fetchImpl: impl, delayMs: 120 });
    const t0 = Date.now();
    await f.get("https://s.example.com/");
    await f.get("https://s.example.com/");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(110);
  });
});

describe("html helpers", () => {
  it("converts html to text", () => {
    expect(htmlToText("<p>Soft &amp; warm</p><ul><li>100% cotton</li></ul><script>x()</script>")).toBe("Soft & warm\n\n- 100% cotton");
    expect(decodeEntities("&#39;a&#x27;&nbsp;&rsquo;")).toBe("'a' ’");
  });
  it("extracts JSON-LD including @graph and skips broken blocks", () => {
    const page = `<script type="application/ld+json">{"@graph":[{"@type":"Organization"},{"@type":["Product"],"name":"Mug"}]}</script>
      <script type="application/ld+json">{broken</script>`;
    expect(extractJsonLd(page)).toHaveLength(3);
    expect(findLdProduct(page)?.name).toBe("Mug");
  });
  it("reads sitemap locs", () => {
    expect(sitemapLocs("<url><loc> https://s.example.com/products/a?x=1&amp;y=2 </loc></url>")).toEqual(["https://s.example.com/products/a?x=1&y=2"]);
  });
});
