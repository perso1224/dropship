// Phase 1 flow: ingest a store URL or CSV, show the store card and product list.
// The phone orchestrates small API calls and shows each step as it finishes.
import { shopifyCsvToRaw } from "./csv.js";
import { createMargin } from "./margin.js";

const CURRENCIES = ["USD", "EUR", "GBP", "TRY", "CAD", "AUD"];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function mountReport({ api, t, onRender, refreshHealth }) {
  const root = document.getElementById("workspace");
  const fmt = (k, vars) => Object.entries(vars).reduce((s, [a, b]) => s.replace(`{${a}}`, b), t(k));
  let state = null; // { steps, catalog, info, currency, currencySource, error, failedPages, busy }
  const margin = createMargin({ api, t, esc, onChange: () => draw() });
  const recompute = () => { if (state?.catalog?.products?.length && !state.busy) margin.compute(state.catalog.products, state.currency); };

  root.innerHTML = `
    <section class="card no-print" id="inputCard">
      <form id="urlForm">
        <label for="url" data-i18n="url_label"></label>
        <input id="url" type="text" inputmode="url" enterkeyhint="go" autocapitalize="off" autocomplete="url" spellcheck="false" required>
        <button type="submit" class="primary" id="go" data-i18n="analyze"></button>
      </form>
      <p class="or" data-i18n="or_csv"></p>
      <details id="csvBox">
        <summary data-i18n="csv_label"></summary>
        <input id="csvFile" type="file" accept=".csv,text/csv">
        <label for="csvCur" data-i18n="csv_currency"></label>
        <select id="csvCur">${CURRENCIES.map((c) => `<option>${c}</option>`).join("")}</select>
        <button type="button" class="primary" id="csvGo" data-i18n="csv_upload"></button>
      </details>
    </section>
    <section id="out" aria-live="polite"></section>`;

  const $ = (id) => document.getElementById(id);

  function setBusy(b) {
    state.busy = b;
    for (const id of ["go", "csvGo"]) $(id).disabled = b;
  }

  function step(key, status, extra = "") {
    const s = state.steps.find((x) => x.key === key);
    if (s) Object.assign(s, { status, extra });
    else state.steps.push({ key, status, extra });
    draw();
  }

  /** Translated message for known codes; otherwise the generic text plus the real cause. */
  function errorText(err) {
    const code = typeof err === "string" ? err : err?.code;
    const k = `err_${code}`;
    const msg = typeof err === "object" && err?.message ? ` (${err.message})` : code ? ` (${code})` : "";
    if (t(k) !== k) return code === "internal" || code?.startsWith?.("http_") ? t(k) + msg : t(k);
    return t("err_generic") + msg;
  }

  async function runUrl(url) {
    state = { steps: [], catalog: null, info: null, currency: null, currencySource: null, error: null, failedPages: 0, busy: true };
    margin.reset();
    setBusy(true);
    step("catalog", "run");
    const r = await api("/api/ingest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
    if (!r.ok) {
      step("catalog", "fail");
      state.error = errorText(r.data?.error);
      setBusy(false); draw(); refreshHealth(); return;
    }
    const { ticket, catalog } = r.data;
    state.catalog = catalog;
    state.currency = catalog.currency;
    state.currencySource = catalog.currencySource;
    step("catalog", catalog.route === "none" ? "fail" : "done");

    const jobs = [loadInfo(ticket)];
    if (catalog.pendingUrls.length) jobs.push(loadPages(ticket, catalog.pendingUrls));
    await Promise.all(jobs);
    if (!state.currency && state.info?.currency) { state.currency = state.info.currency; state.currencySource = "page"; }
    for (const p of state.catalog.products) p.currency ??= state.currency;
    setBusy(false); draw(); refreshHealth(); recompute();
  }

  async function loadInfo(ticket) {
    step("info", "run");
    const r = await api("/api/store-info", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket }) });
    if (r.ok) { state.info = r.data.info; step("info", r.data.info.reachable ? "done" : "fail"); } else step("info", "fail");
  }

  async function loadPages(ticket, urls) {
    const chunks = [];
    for (let i = 0; i < urls.length; i += 5) chunks.push(urls.slice(i, i + 5));
    let done = 0;
    step("pages", "run", `0/${urls.length}`);
    for (const chunk of chunks) {
      const r = await api("/api/ingest/pages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket, urls: chunk }) });
      done += chunk.length;
      if (r.ok) {
        state.catalog.products.push(...r.data.products);
        state.failedPages += r.data.failed.length;
        if (!state.currency && r.data.currency) { state.currency = r.data.currency; state.currencySource = "jsonld"; }
        state.catalog.jsonLdSample ??= r.data.jsonLdSample;
      } else state.failedPages += chunk.length;
      step("pages", "run", `${done}/${urls.length}`);
    }
    step("pages", state.catalog.products.length ? "done" : "fail", `${state.catalog.products.length}/${urls.length}`);
    if (!state.catalog.products.length) state.catalog.route = "none";
  }

  async function runCsv(file, currency) {
    state = { steps: [], catalog: null, info: null, currency, currencySource: "user", error: null, failedPages: 0, busy: true };
    margin.reset();
    setBusy(true);
    step("csv", "run");
    const parsed = shopifyCsvToRaw(await file.text());
    if (parsed.error) { step("csv", "fail"); state.error = errorText(parsed.error); setBusy(false); draw(); return; }
    const r = await api("/api/ingest/csv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ products: parsed.products.slice(0, 400), currency }) });
    if (!r.ok) { step("csv", "fail"); state.error = errorText(r.data?.error); setBusy(false); draw(); return; }
    state.catalog = r.data.catalog;
    step("csv", "done");
    setBusy(false); draw(); refreshHealth(); recompute();
  }

  $("urlForm").addEventListener("submit", (e) => { e.preventDefault(); if (!state?.busy) runUrl($("url").value.trim()); });
  $("csvGo").onclick = () => { const f = $("csvFile").files[0]; if (f && !state?.busy) runCsv(f, $("csvCur").value); };

  // ---------- rendering ----------
  const money = (v, cur) => (v == null ? t("no_price") : cur ? new Intl.NumberFormat(undefined, { style: "currency", currency: cur }).format(v) : v.toFixed(2));

  function stepsHtml() {
    return `<ul class="steps">${state.steps.map((s) => `<li class="${s.status}">${esc(t(`step_${s.key}`))}${s.extra ? ` <span class="muted">${esc(s.extra)}</span>` : ""}</li>`).join("")}</ul>`;
  }

  function storeCard() {
    const c = state.catalog, i = state.info;
    const warns = [...(c.warnings || []), ...(i?.warnings || [])].filter((w) => t(`warn_${w}`) !== `warn_${w}`);
    const curHint = state.currencySource === "user" ? t("currency_hint_user") : t("currency_hint_guess");
    const pol = (p) => (p ? (p.found ? `✔ ${t("found")}${p.source === "home_link" ? ` <span class="muted">(${t("policy_via_link")})</span>` : ""}` : `✖ ${t("missing")}`) : "–");
    return `<section class="card">
      ${i?.storeName ? `<h2>${esc(i.storeName)}</h2>` : ""}
      <p><strong>${t("route")}:</strong> ${esc(t(`route_${c.route}`))}</p>
      <p>${esc(fmt("products_selected", { n: c.products.length, total: c.totalFound }))}</p>
      <label for="cur">${t("currency")}</label>
      <select id="cur">${(state.currency ? [] : ['<option value=""></option>']).concat(CURRENCIES.concat(state.currency && !CURRENCIES.includes(state.currency) ? [state.currency] : []).map((x) => `<option ${x === state.currency ? "selected" : ""}>${x}</option>`)).join("")}</select>
      <p class="muted">${state.currency ? esc(curHint) : `<span class="warn">${t("currency_unknown")}</span>`}</p>
      ${i ? `
      <p><strong>${t("shipping_policy")}:</strong> ${pol(i.shipping)} · <strong>${t("refund_policy")}:</strong> ${pol(i.refund)}</p>
      <p><strong>${t("delivery_stated")}:</strong> ${i.deliveryDays ? `${i.deliveryDays.min}–${i.deliveryDays.max} ${t("days")} <span class="muted">“${esc(i.deliveryDays.quote)}”</span>` : t("not_stated")}</p>
      <p><strong>${t("return_window")}:</strong> ${i.returnWindowDays ? `${i.returnWindowDays.days} ${t("days")} <span class="muted">“${esc(i.returnWindowDays.quote)}”</span>` : t("not_stated")}</p>` : ""}
      ${c.jsonLdSample ? `<p><strong>${t("structured_data")}:</strong> ${c.jsonLdSample.found ? t("yes") : t("no")}</p>` : ""}
      ${state.failedPages ? `<p class="warn">${esc(fmt("pages_failed", { n: state.failedPages }))}</p>` : ""}
      ${warns.map((w) => `<p class="warn">${esc(t(`warn_${w}`))}</p>`).join("")}
      ${c.route !== "csv" ? `<p class="muted">${t("untrusted_note")}</p>` : ""}
    </section>`;
  }

  function productsCard() {
    const ps = state.catalog.products;
    return `<section class="card"><h2>${t("products")}</h2>${ps.map((p) => `
      <div class="product">
        <div class="t">${esc(p.title)}</div>
        <div>${money(p.price, state.currency)}${p.priceMax && p.priceMax !== p.price ? ` – ${money(p.priceMax, state.currency)}` : ""}${p.compareAtPrice ? ` <s class="muted">${money(p.compareAtPrice, state.currency)}</s>` : ""}</div>
        <div class="meta">${p.productType ? `<span class="badge">${esc(p.productType)}</span>` : ""}<span class="badge">${p.imagesCount} ${t("images")}</span><span class="badge">${p.variantsCount} ${t("variants")}</span><span class="badge">${t("gtin")} ${p.gtin ? "✔" : "✖"}</span></div>
        <div class="meta">${p.descriptionLength ? esc(fmt("desc_chars", { n: p.descriptionLength })) : t("no_desc")}</div>
        ${state.currency ? margin.productLines(p.id, state.currency) : ""}
      </div>`).join("")}</section>`;
  }

  function failCard() {
    const attempts = state.catalog?.attempts || [];
    return `<section class="card"><p class="error">${esc(state.error || t("fail_title"))}</p>
      ${state.error ? "" : `<p>${t("fail_hint")}</p>`}
      ${attempts.length ? `<details><summary>${t("attempts")}</summary><ul>${attempts.map((a) => `<li>${esc(a.route === "products_json" ? "/products.json" : "sitemap")}: ${esc(t(`reason_${a.code}`))}${a.status ? ` (HTTP ${a.status})` : ""}</li>`).join("")}</ul></details>` : ""}
    </section>`;
  }

  function draw() {
    const out = $("out");
    if (!state) { out.innerHTML = ""; return; }
    let h = `<section class="card">${stepsHtml()}</section>`;
    const c = state.catalog;
    if (state.error || (c && c.route === "none" && !state.busy)) h += failCard();
    else if (c && c.products.length) {
      if (!state.busy && state.currency) h += margin.assumptionsHtml(state.currency) + margin.verdictHtml(state.currency);
      h += storeCard() + productsCard();
    }
    out.innerHTML = h;
    const cur = document.getElementById("cur");
    if (cur) cur.onchange = () => { state.currency = cur.value || null; state.currencySource = "user"; draw(); recompute(); };
    margin.bind(recompute);
    if (state.error || c?.route === "none") document.getElementById("csvBox").open = true;
  }

  onRender(() => { $("url").placeholder = t("url_placeholder"); draw(); });
  return { getState: () => state };
}
