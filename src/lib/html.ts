/** Lightweight HTML helpers (no DOM in Workers; regex-based, CPU-cheap). */

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", trade: "™", reg: "®", copy: "©", deg: "°",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** HTML -> plain text with paragraph breaks kept. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/ul|\/ol|\/table|hr)\b[^>]*>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<\/?(td|th|img|input|button|label)\b[^>]*>/gi, " ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const LD_RE = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;

/** All JSON-LD objects on a page, flattened (arrays and @graph). Malformed blocks are skipped. */
export function extractJsonLd(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const m of html.matchAll(LD_RE)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1]!.trim());
    } catch {
      continue;
    }
    const stack: unknown[] = [data];
    while (stack.length) {
      const x = stack.pop();
      if (Array.isArray(x)) stack.push(...x);
      else if (x && typeof x === "object") {
        const o = x as Record<string, unknown>;
        if (Array.isArray(o["@graph"])) stack.push(...(o["@graph"] as unknown[]));
        out.push(o);
      }
    }
  }
  return out;
}

export function ldHasType(o: Record<string, unknown>, type: string): boolean {
  const t = o["@type"];
  return t === type || (Array.isArray(t) && t.includes(type));
}

export function findLdProduct(html: string): Record<string, unknown> | null {
  return extractJsonLd(html).find((o) => ldHasType(o, "Product") || ldHasType(o, "ProductGroup")) ?? null;
}

/** <loc> values from a sitemap XML. */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => decodeEntities(m[1]!));
}

/** Main content of a Shopify policy page, as text. */
export function policyText(html: string): string {
  const lower = html.toLowerCase();
  let start = lower.indexOf("shopify-policy__body");
  if (start >= 0) start = lower.indexOf(">", start) + 1;
  else {
    start = lower.search(/<main\b/);
    if (start >= 0) start = lower.indexOf(">", start) + 1;
  }
  if (start <= 0) return htmlToText(html.slice(0, 200_000));
  let end = lower.indexOf("</main>", start);
  if (end < 0) end = lower.search(/<footer\b/);
  if (end < start) end = start + 100_000;
  return htmlToText(html.slice(start, end));
}
