// Shopify product CSV parsing in the browser (keeps big files away from the server CPU limit).
// Plain ES module, no dependencies. Tested in tests/csv.test.ts.

/** RFC 4180 CSV parser: quoted fields, escaped quotes, newlines inside quotes, CRLF, BOM. */
export function parseCsv(text) {
  const rows = [];
  let row = [], field = "", i = 0, q = false;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { q = true; i++; continue; }
    if (c === ",") { row.push(field); field = ""; i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
    field += c; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

const BODY_MAX = 12000;

/**
 * Group Shopify export rows by Handle into raw products for POST /api/ingest/csv.
 * Returns { products, error } — error is a code for i18n when the file is not a Shopify export.
 */
export function shopifyCsvToRaw(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { products: [], error: "csv_empty" };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = (name) => head.indexOf(name.toLowerCase());
  const H = col("Handle");
  const P = col("Variant Price");
  if (H < 0 || P < 0) return { products: [], error: "csv_not_shopify" };
  const C = {
    title: col("Title"), body: col("Body (HTML)"), vendor: col("Vendor"), type: col("Type"),
    category: col("Product Category"), tags: col("Tags"), status: col("Status"),
    sku: col("Variant SKU"), cmp: col("Variant Compare At Price"), barcode: col("Variant Barcode"),
    img: col("Image Src"), vimg: col("Variant Image"), ship: col("Variant Requires Shipping"), giftCard: col("Gift Card"),
    on: [1, 2, 3].map((k) => col(`Option${k} Name`)), ov: [1, 2, 3].map((k) => col(`Option${k} Value`)),
  };
  const get = (r, idx) => (idx >= 0 && idx < r.length ? r[idx].trim() : "");
  const byHandle = new Map();
  for (const r of rows.slice(1)) {
    const handle = get(r, H);
    if (!handle) continue;
    let p = byHandle.get(handle);
    if (!p) {
      p = { handle, title: "", bodyHtml: "", vendor: "", type: "", category: "", tags: "", status: "", giftCard: "",
        options: [], variants: [], _imgs: new Set() };
      byHandle.set(handle, p);
    }
    for (const k of ["title", "vendor", "type", "category", "tags", "status", "giftCard"]) if (!p[k]) p[k] = get(r, C[k]);
    if (!p.bodyHtml) p.bodyHtml = get(r, C.body).slice(0, BODY_MAX);
    C.on.forEach((ni, k) => {
      const name = get(r, ni);
      if (name && !p.options[k]) p.options[k] = { name, values: [] };
      const v = get(r, C.ov[k]);
      if (v && p.options[k] && !p.options[k].values.includes(v)) p.options[k].values.push(v);
    });
    const price = get(r, P);
    if (price) p.variants.push({ price, compareAt: get(r, C.cmp), sku: get(r, C.sku), barcode: get(r, C.barcode), requiresShipping: get(r, C.ship) });
    for (const ic of [C.img, C.vimg]) { const src = get(r, ic); if (src) p._imgs.add(src); }
  }
  const products = [...byHandle.values()].map(({ _imgs, ...p }) => ({ ...p, options: p.options.filter(Boolean), images: _imgs.size }));
  return { products, error: products.length ? null : "csv_empty" };
}
