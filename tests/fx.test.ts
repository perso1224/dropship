import { beforeEach, describe, expect, it } from "vitest";
import { getFx, parseRates, resetFxMemo } from "../src/lib/fx";
import { DEFAULTS } from "../src/margin/rules";
import { MemKV, fakeFetch } from "./helpers";

const ER = "https://open.er-api.com/v6/latest/USD";
const FR = "https://api.frankfurter.dev/v1/latest?base=USD";
const rates = { EUR: 0.9, GBP: 0.78, TRY: 49.2, CAD: 1.4, AUD: 1.5 };
const er = JSON.stringify({ result: "success", base_code: "USD", rates: { USD: 1, ...rates } });
const fr = JSON.stringify({ base: "USD", date: "2026-12-15", rates: { ...rates, TRY: 48.7 } });
const NOW = Date.parse("2026-12-15T10:00:00Z");

beforeEach(() => resetFxMemo());

describe("live exchange rates", () => {
  it("fetches once, then serves from memory and KV for a day", async () => {
    const kv = new MemKV();
    const f = fakeFetch({ [ER]: er });
    const a = await getFx({ kv, fetchFn: f.impl, now: NOW });
    expect(a).toMatchObject({ kind: "live", source: "open.er-api.com" });
    expect(a.rates.TRY).toBe(49.2);
    expect(kv.writes).toBe(1);
    await getFx({ kv, fetchFn: f.impl, now: NOW + 3600_000 });
    resetFxMemo(); // new isolate: comes from KV
    const c = await getFx({ kv, fetchFn: f.impl, now: NOW + 2 * 3600_000 });
    expect(c.rates.TRY).toBe(49.2);
    expect(f.calls).toHaveLength(1);
  });

  it("refreshes after 24 hours", async () => {
    const kv = new MemKV();
    const f = fakeFetch({ [ER]: er });
    await getFx({ kv, fetchFn: f.impl, now: NOW });
    await getFx({ kv, fetchFn: f.impl, now: NOW + 25 * 3600_000 });
    expect(f.calls).toHaveLength(2);
  });

  it("tries the second provider when the first fails", async () => {
    const f = fakeFetch({ [ER]: { status: 503 }, [FR]: fr });
    const x = await getFx({ fetchFn: f.impl, now: NOW });
    expect(x).toMatchObject({ kind: "live", source: "api.frankfurter.dev" });
    expect(x.rates.TRY).toBe(48.7);
  });

  it("falls back to config defaults, and does not retry on every call", async () => {
    const f = fakeFetch({});
    const x = await getFx({ fetchFn: f.impl, now: NOW });
    expect(x).toMatchObject({ kind: "fallback", source: "config/defaults.json" });
    expect(x.rates).toEqual(DEFAULTS.fx_per_usd);
    await getFx({ fetchFn: f.impl, now: NOW + 60_000 });
    expect(f.calls).toHaveLength(2); // two providers once, no second round within 10 minutes
    await getFx({ fetchFn: f.impl, now: NOW + 11 * 60_000 });
    expect(f.calls).toHaveLength(4);
  });

  it("survives a throwing KV", async () => {
    const kv = { get: async () => { throw new Error("kv down"); }, put: async () => { throw new Error("kv down"); } };
    const x = await getFx({ kv, fetchFn: fakeFetch({ [ER]: er }).impl, now: NOW });
    expect(x.kind).toBe("live");
  });

  it("rejects answers that are malformed or far from the fallback", () => {
    expect(parseRates({ base: "EUR", rates })).toBeNull();
    expect(parseRates({ base: "USD", rates: { ...rates, TRY: 480 } })).toBeNull();
    expect(parseRates({ base: "USD", rates: { EUR: 0.9 } })).toBeNull();
    expect(parseRates({ result: "error", base_code: "USD", rates })).toBeNull();
    expect(parseRates("x")).toBeNull();
    expect(parseRates({ base: "USD", rates })).toEqual({ USD: 1, ...rates });
  });
});
