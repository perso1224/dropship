/**
 * URL safety rules for fetching store pages.
 * Workers cannot resolve DNS before fetch, so we block: non-http(s) schemes, credentials,
 * non-standard ports, internal hostnames and private/reserved IP literals. Each redirect hop
 * is re-checked by the fetcher.
 */
export class UrlBlocked extends Error {}

const INTERNAL_SUFFIXES = [".local", ".internal", ".localhost", ".lan", ".home", ".corp", ".intranet"];

function ipv4Private(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p as [number, number, number, number];
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "" || !h.includes(".") && !h.includes(":")) return true;
  if (INTERNAL_SUFFIXES.some((s) => h.endsWith(s))) return true;
  if (/^[\d.]+$/.test(h)) return ipv4Private(h);
  if (h.includes(":")) {
    // IPv6 literal: allow only global unicast (2000::/3) that is not an IPv4-mapped private address.
    const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return ipv4Private(mapped[1]!);
    return !/^[23][0-9a-f]{0,3}:/.test(h);
  }
  return false;
}

export function checkUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new UrlBlocked("invalid URL");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new UrlBlocked(`scheme not allowed: ${u.protocol}`);
  if (u.username || u.password) throw new UrlBlocked("credentials in URL not allowed");
  if (u.port && u.port !== "443" && u.port !== "80") throw new UrlBlocked(`port not allowed: ${u.port}`);
  if (isBlockedHost(u.hostname)) throw new UrlBlocked(`host not allowed: ${u.hostname}`);
  return u;
}

/** "shop.example.com/collections/x" -> "https://shop.example.com" */
export function normaliseStoreUrl(raw: string): string {
  const s = raw.trim();
  if (!s) throw new UrlBlocked("empty URL");
  const u = checkUrl(s.includes("://") ? s : `https://${s}`);
  return `${u.protocol}//${u.host}`;
}
