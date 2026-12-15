/** The normalised Product model and mappers from each ingestion route. */
import { htmlToText } from "../lib/html";

export type ProductSource = "products_json" | "jsonld" | "csv";

export interface ProductOption {
  name: string;
  values: string[];
}

export interface Product {
  id: string;
  title: string;
  /** Plain text, truncated to DESCRIPTION_MAX chars. */
  description: string;
  /** Length of the full plain-text description before truncation. */
  descriptionLength: number;
  /** Lowest variant price, in `currency`. */
  price: number | null;
  priceMax: number | null;
  compareAtPrice: number | null;
  currency: string | null;
  tags: string[];
  productType: string | null;
  vendor: string | null;
  imagesCount: number;
  variantsCount: number;
  options: ProductOption[];
  gtin: string | null;
  sku: string | null;
  url: string | null;
  source: ProductSource;
  /** Gift cards and digital goods get no shipping, duty or margin check. */
  kind: ProductKind;
}

export type ProductKind = "physical" | "gift_card" | "digital";

const GIFT_RE = /\b(gift[\s-]?cards?|e-?gift|gift[\s-]?vouchers?|gift[\s-]?certificates?|geschenk(?:karte|gutschein)|carte[\s-]cadeau|tarjeta[\s-]regalo|buono[\s-]regalo|cadeaukaart|cadeaubon|presentkort|lahjakortti)\b|hediye\s?(?:kart|çek)/i;
const DIGITAL_RE = /\b(digital[\s-](?:download|product|file|goods?)|downloadable|instant[\s-]download|e-?book|pdf[\s-](?:guide|download)|printable|lightroom[\s-]presets?|software[\s-]licen[cs]e|online[\s-]course)\b/i;

/**
 * Gift card / digital / physical. Shopify's per-variant requires_shipping=false (or the CSV
 * "Gift Card" column) is the strongest signal; otherwise title, type and tags are matched.
 */
export function classifyKind(p: { title: string; productType: string | null; tags: string[]; requiresShipping?: boolean | null; giftCard?: boolean | null }): ProductKind {
  const text = [p.title, p.productType ?? "", ...p.tags].join(" | ");
  if (p.giftCard || GIFT_RE.test(text)) return "gift_card";
  if (DIGITAL_RE.test(text)) return "digital";
  if (p.requiresShipping === false) return "digital";
  return "physical";
}

/** Non-physical products are kept apart from the analysis (listed, not costed). */
export function splitPhysical(products: Product[]): { physical: Product[]; excluded: Product[] } {
  return { physical: products.filter((p) => p.kind === "physical"), excluded: products.filter((p) => p.kind !== "physical") };
}

export const DESCRIPTION_MAX = 4000;

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : null);

export function parsePrice(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v !== "string") return null;
  let s = v.replace(/[^\d.,-]/g, "");
  if (!s) return null;
  // "1.234,56" -> 1234.56 ; "1,234.56" -> 1234.56 ; "12,99" -> 12.99
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma > lastDot) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number.parseFloat(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function text(html: unknown): { description: string; descriptionLength: number } {
  const t = typeof html === "string" ? htmlToText(html) : "";
  return { description: t.slice(0, DESCRIPTION_MAX), descriptionLength: t.length };
}

function tagsOf(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return arr.map((x) => String(x).trim()).filter(Boolean).slice(0, 40);
}

function realOptions(opts: ProductOption[]): ProductOption[] {
  return opts.filter((o) => !(o.name === "Title" && o.values.length === 1 && o.values[0] === "Default Title"));
}

function minMax(nums: (number | null)[]): [number | null, number | null] {
  const xs = nums.filter((n): n is number => n !== null);
  return xs.length ? [Math.min(...xs), Math.max(...xs)] : [null, null];
}

/** Shopify `/products.json` item. Currency is not in this payload; set later. */
export function fromProductsJson(p: Record<string, unknown>, baseUrl: string): Product {
  const variants = (Array.isArray(p.variants) ? p.variants : []) as Record<string, unknown>[];
  const [price, priceMax] = minMax(variants.map((v) => parsePrice(v.price)));
  const cmp = minMax(variants.map((v) => parsePrice(v.compare_at_price)))[1];
  const options = realOptions(
    ((Array.isArray(p.options) ? p.options : []) as Record<string, unknown>[]).map((o) => ({
      name: String(o.name ?? ""),
      values: (Array.isArray(o.values) ? o.values : []).map(String),
    })),
  );
  const handle = str(p.handle);
  const first = variants[0] ?? {};
  const title = str(p.title) ?? "(untitled)";
  const tags = tagsOf(p.tags);
  const productType = str(p.product_type);
  const shipFlags = variants.map((v) => v.requires_shipping).filter((x): x is boolean => typeof x === "boolean");
  return {
    id: handle ?? String(p.id ?? ""),
    title,
    ...text(p.body_html),
    price,
    priceMax,
    compareAtPrice: cmp !== null && price !== null && cmp > price ? cmp : null,
    currency: null,
    tags,
    productType,
    vendor: str(p.vendor),
    imagesCount: Array.isArray(p.images) ? p.images.length : 0,
    variantsCount: variants.length,
    options,
    gtin: str(first.barcode),
    sku: str(first.sku),
    url: handle ? `${baseUrl}/products/${handle}` : null,
    source: "products_json",
    kind: classifyKind({ title, productType, tags, requiresShipping: shipFlags.length ? shipFlags.some(Boolean) : null }),
  };
}

function ldOffers(ld: Record<string, unknown>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const push = (o: unknown) => {
    if (Array.isArray(o)) o.forEach(push);
    else if (o && typeof o === "object") {
      const r = o as Record<string, unknown>;
      if (r.offers) push(r.offers);
      out.push(r);
    }
  };
  push(ld.offers);
  if (Array.isArray(ld.hasVariant)) for (const v of ld.hasVariant) push((v as Record<string, unknown>)?.offers);
  return out;
}

function ldImagesCount(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  return v ? 1 : 0;
}

/** JSON-LD Product or ProductGroup object from a product page. */
export function fromJsonLd(ld: Record<string, unknown>, url: string): Product {
  const offers = ldOffers(ld);
  const prices = offers.flatMap((o) => [parsePrice(o.price), parsePrice(o.lowPrice), parsePrice(o.highPrice)]);
  const [price, priceMax] = minMax(prices);
  const currency = offers.map((o) => str(o.priceCurrency)).find(Boolean) ?? null;
  const brand = ld.brand && typeof ld.brand === "object" ? str((ld.brand as Record<string, unknown>).name) : str(ld.brand);
  const variants = Array.isArray(ld.hasVariant) ? ld.hasVariant : [];
  const gtin = ["gtin", "gtin13", "gtin12", "gtin14", "gtin8"].map((k) => str(ld[k])).find(Boolean)
    ?? offers.map((o) => str(o.gtin) ?? str(o.gtin13) ?? str(o.gtin12)).find(Boolean) ?? null;
  const handle = url.match(/\/products\/([^/?#]+)/)?.[1] ?? url;
  const t = text(ld.description);
  const title = str(ld.name) ?? "(untitled)";
  return {
    id: decodeURIComponent(handle),
    title,
    ...t,
    price,
    priceMax,
    compareAtPrice: null,
    currency: currency ? currency.toUpperCase() : null,
    tags: [],
    productType: str(ld.category),
    vendor: brand,
    imagesCount: ldImagesCount(ld.image),
    variantsCount: Math.max(variants.length, offers.length ? 1 : 0),
    options: [],
    gtin,
    sku: str(ld.sku) ?? offers.map((o) => str(o.sku)).find(Boolean) ?? null,
    url,
    source: "jsonld",
    kind: classifyKind({ title, productType: str(ld.category), tags: [] }),
  };
}

/**
 * Pick at most `max` products spread across the price range, preferring a new product type in
 * each price band. Deterministic. Unpriced products are used only to fill remaining slots.
 */
export function selectProducts(products: Product[], max = 15): Product[] {
  if (products.length <= max) return products;
  const priced = products.filter((p) => p.price !== null).sort((a, b) => a.price! - b.price! || a.title.localeCompare(b.title));
  const chosen: Product[] = [];
  const seenTypes = new Set<string>();
  const n = priced.length;
  const slots = Math.min(max, n);
  for (let i = 0; i < slots; i++) {
    const band = priced.slice(Math.floor((i * n) / slots), Math.floor(((i + 1) * n) / slots));
    const pick = band.find((p) => !seenTypes.has((p.productType ?? "").toLowerCase())) ?? band[Math.floor(band.length / 2)]!;
    seenTypes.add((pick.productType ?? "").toLowerCase());
    chosen.push(pick);
  }
  for (const p of products) {
    if (chosen.length >= max) break;
    if (!chosen.includes(p)) chosen.push(p);
  }
  return chosen;
}
