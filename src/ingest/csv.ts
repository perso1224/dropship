/**
 * Shopify product CSV export -> Product.
 * The phone parses the CSV file into rows (public/csv.js, so large files never hit the
 * Function's CPU limit) and sends grouped raw products; this module validates and normalises them.
 */
import { DESCRIPTION_MAX, classifyKind, parsePrice, selectProducts, splitPhysical, type Product } from "./product";
import { htmlToText } from "../lib/html";

/** One product as sent by the browser after grouping CSV rows by Handle. */
export interface CsvRawProduct {
  handle: string;
  title?: string;
  bodyHtml?: string;
  vendor?: string;
  type?: string;
  category?: string;
  tags?: string;
  options?: { name: string; values: string[] }[];
  variants?: { price?: string; compareAt?: string; sku?: string; barcode?: string; requiresShipping?: string }[];
  images?: number;
  status?: string;
  /** CSV "Gift Card" column ("true"/"false"). */
  giftCard?: string;
}

export const CSV_MAX_PRODUCTS_IN = 400;

const s = (v: unknown, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function validateCsvPayload(body: unknown): CsvRawProduct[] | string {
  if (!body || typeof body !== "object" || !Array.isArray((body as { products?: unknown }).products)) return "products array missing";
  const arr = (body as { products: unknown[] }).products;
  if (arr.length === 0) return "no products in file";
  if (arr.length > CSV_MAX_PRODUCTS_IN) return `too many products (max ${CSV_MAX_PRODUCTS_IN})`;
  const out: CsvRawProduct[] = [];
  for (const x of arr) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    if (!s(o.handle)) continue;
    out.push({
      handle: s(o.handle, 200),
      title: s(o.title),
      bodyHtml: s(o.bodyHtml, 20_000),
      vendor: s(o.vendor),
      type: s(o.type),
      category: s(o.category),
      tags: s(o.tags, 1000),
      status: s(o.status, 20),
      giftCard: s(o.giftCard, 10),
      images: typeof o.images === "number" ? Math.max(0, Math.min(100, Math.floor(o.images))) : 0,
      options: Array.isArray(o.options)
        ? (o.options as Record<string, unknown>[]).slice(0, 3).map((op) => ({
            name: s(op?.name, 60),
            values: Array.isArray(op?.values) ? (op.values as unknown[]).slice(0, 50).map((v) => s(v, 60)).filter(Boolean) : [],
          })).filter((op) => op.name)
        : [],
      variants: Array.isArray(o.variants)
        ? (o.variants as Record<string, unknown>[]).slice(0, 100).map((v) => ({
            price: s(v?.price, 30), compareAt: s(v?.compareAt, 30), sku: s(v?.sku, 80), barcode: s(v?.barcode, 40),
            requiresShipping: s(v?.requiresShipping, 10),
          }))
        : [],
    });
  }
  return out.length ? out : "no rows with a Handle";
}

export function fromCsv(raw: CsvRawProduct, currency: string | null): Product {
  const prices = (raw.variants ?? []).map((v) => parsePrice(v.price)).filter((n): n is number => n !== null);
  const cmps = (raw.variants ?? []).map((v) => parsePrice(v.compareAt)).filter((n): n is number => n !== null);
  const price = prices.length ? Math.min(...prices) : null;
  const cmp = cmps.length ? Math.max(...cmps) : null;
  const desc = htmlToText(raw.bodyHtml ?? "");
  const first = raw.variants?.[0];
  const tags = (raw.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean).slice(0, 40);
  const productType = raw.type || raw.category || null;
  const ship = (raw.variants ?? []).map((v) => (v.requiresShipping ?? "").toLowerCase()).filter((x) => x === "true" || x === "false");
  return {
    id: raw.handle,
    title: raw.title || raw.handle,
    description: desc.slice(0, DESCRIPTION_MAX),
    descriptionLength: desc.length,
    price,
    priceMax: prices.length ? Math.max(...prices) : null,
    compareAtPrice: cmp !== null && price !== null && cmp > price ? cmp : null,
    currency,
    tags,
    productType,
    vendor: raw.vendor || null,
    imagesCount: raw.images ?? 0,
    variantsCount: raw.variants?.length ?? 0,
    options: (raw.options ?? []).filter((o) => !(o.name === "Title" && o.values.length === 1 && o.values[0] === "Default Title")),
    gtin: first?.barcode || null,
    sku: first?.sku || null,
    url: null,
    source: "csv",
    kind: classifyKind({ title: raw.title || raw.handle, productType, tags, requiresShipping: ship.length ? ship.includes("true") : null, giftCard: (raw.giftCard ?? "").toLowerCase() === "true" }),
  };
}

export function ingestCsv(raws: CsvRawProduct[], currency: string | null, max = 15) {
  const active = raws.filter((r) => !r.status || r.status.toLowerCase() !== "archived");
  const { physical, excluded } = splitPhysical(active.map((r) => fromCsv(r, currency)));
  return { totalFound: physical.length + excluded.length, products: selectProducts(physical, max), excluded: excluded.slice(0, 30).map((p) => ({ ...p, description: "" })), excludedCount: excluded.length };
}
