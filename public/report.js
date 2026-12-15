// Report flow and screen: ingest (URL or CSV) -> margin -> AI review in batches -> top problems.
// The phone orchestrates small API calls and redraws after each one ("partial results as they arrive").
// Two views of the same data: simple (default, no jargon) and pro (full table, everything editable).
import { shopifyCsvToRaw } from "./csv.js";
import { createMargin, MARKETS } from "./margin.js";
import { createAnalysis } from "./analysis.js";
import { detailOf, more, todoFor, warnCard } from "./ui.js";
import { createChat } from "./chat.js";

const CURRENCIES = ["USD", "EUR", "GBP", "TRY", "CAD", "AUD"];
const BUCKETS = ["general", "electronics", "apparel", "footwear", "home_goods", "toys", "beauty", "jewelry"];
const VIEW_KEY = "src_view";
const MARKETS_KEY = "src_markets";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * `preset` (sample report): a finished report from static data. No API, store or AI call is made:
 * the input card is not drawn and every control that would recalculate is disabled.
 */
export function mountReport({ api, t, getLang, onRender, refreshHealth, preset = null }) {
  const root = document.getElementById("workspace");
  const fmt = (k, vars) => Object.entries(vars).reduce((s, [a, b]) => s.split(`{${a}}`).join(b), t(k));
  let state = null; // { steps, catalog, info, currency, currencySource, error, failedPages, busy, ticket, buckets }
  let view = localStorage.getItem(VIEW_KEY) === "pro" ? "pro" : "simple";
  let markets = preset ? [...preset.markets] : (() => {
    try { const m = JSON.parse(localStorage.getItem(MARKETS_KEY)); return Array.isArray(m) && m.length ? MARKETS.filter((x) => m.includes(x)) : [...MARKETS]; } catch { return [...MARKETS]; }
  })();
  let showBest = false;

  const margin = createMargin({ api, t, esc, onChange: () => draw() });
  const ai = createAnalysis({ api, t, esc, onChange: () => draw() });

  /** Products with the bucket the margin engine should use: user choice > AI > general. */
  function priced() {
    return (state?.catalog?.products || []).map((p) => ({ ...p, bucket: state.buckets[p.id] ?? ai.result(p.id)?.bucket ?? "general" }));
  }
  const recompute = () => (state?.catalog?.products?.length && !state.busy ? margin.compute(priced(), state.currency, markets) : Promise.resolve());
  const summaryBody = () => ({ ticket: state.ticket, lang: getLang(), ...margin.bodyFor(priced(), state.currency, markets), analysis: ai.counts(state.catalog.products) });

  // Panel "analyze" holds the input (or, in the sample, the sample note); #out holds the report tabs.
  root.innerHTML = `
    <div class="tabpanel" id="panel-analyze" role="tabpanel" aria-labelledby="tab-analyze">
      ${preset ? "" : `
      <section class="card no-print" id="inputCard">
        <p class="tagline" data-i18n="tagline"></p>
        <form id="urlForm">
          <label for="url" class="sr-only" data-i18n="url_label"></label>
          <input id="url" class="big" type="text" inputmode="url" enterkeyhint="go" autocapitalize="off" autocomplete="url" spellcheck="false" required>
          <button type="submit" class="primary big" id="go" data-i18n="analyze" data-i18n-aria="analyze"></button>
        </form>
        <a class="button secondary" href="/sample.html" data-i18n="sample_link" data-i18n-aria="sample_link"></a>
        <details id="advanced">
          <summary data-i18n="advanced"></summary>
          <details id="csvBox" class="sub">
            <summary data-i18n="csv_label"></summary>
            <p class="muted" data-i18n="or_csv"></p>
            <label for="csvFile" class="sr-only" data-i18n="csv_label"></label>
            <input id="csvFile" type="file" accept=".csv,text/csv">
            <label for="csvCur" data-i18n="csv_currency"></label>
            <select id="csvCur">${CURRENCIES.map((c) => `<option>${c}</option>`).join("")}</select>
            <button type="button" class="primary" id="csvGo" data-i18n="csv_upload" data-i18n-aria="csv_upload"></button>
          </details>
          <fieldset class="markets"><legend data-i18n="markets_label"></legend>
            ${MARKETS.map((m) => `<label class="chk"><input type="checkbox" name="mk" value="${m}" ${markets.includes(m) ? "checked" : ""}> <span data-i18n="market_${m}"></span></label>`).join("")}
          </fieldset>
          <label for="homeMarkup"><span data-i18n="a_markup"></span>: <strong id="homeMarkupVal"></strong></label>
          <input id="homeMarkup" type="range" min="1.5" max="5" step="0.1" value="2.5">
          <p class="muted" data-i18n="home_markup_help"></p>
          <p id="status" class="muted"></p>
          <button id="logout" type="button" class="secondary" data-i18n="logout" data-i18n-aria="logout"></button>
        </details>
      </section>`}
      <div id="runOut" aria-live="polite"></div>
      ${preset ? `<a class="button secondary" href="/" data-i18n="sample_back" data-i18n-aria="sample_back"></a>` : ""}
      <p class="muted disclaimer" data-i18n="footer"></p>
    </div>
    <div id="out"></div>`;

  const $ = (id) => document.getElementById(id);

  function setBusy(b) {
    state.busy = b;
    for (const id of ["go", "csvGo"]) if ($(id)) $(id).disabled = b || ai.st.running;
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

  function fresh(extra) {
    state = { steps: [], catalog: null, info: null, currency: null, currencySource: null, error: null, failedPages: 0, busy: true, ticket: null, buckets: {}, excluded: [], excludedCount: 0, ...extra };
    margin.reset(); ai.reset(); showBest = false; autoSwitched = false; closeSheet(false); chat.reset();
    setTab("analyze");
    if ($("advanced")) { $("advanced").open = false; $("csvBox").open = false; }
    const hm = Number($("homeMarkup")?.value);
    if (Number.isFinite(hm) && hm !== 2.5) margin.state.overrides.markup = hm;
    setBusy(true);
  }

  /** Gift cards and digital goods: listed apart, never sent to the margin engine or the AI. */
  function splitExcluded() {
    const c = state.catalog;
    const ex = c.products.filter((p) => p.kind && p.kind !== "physical");
    c.products = c.products.filter((p) => !p.kind || p.kind === "physical");
    state.excluded = [...(c.excluded || []), ...ex];
    state.excludedCount = (c.excludedCount || 0) + ex.length;
  }

  /** After the products are known: margin first (fast), then the AI review and the summary. */
  async function analyse() {
    splitExcluded();
    if (!state.catalog.products.length) { state.error = t("only_excluded"); setBusy(false); draw(); refreshHealth(); return; }
    setBusy(false); draw(); refreshHealth();
    if (!state.currency) return; // the user picks a currency first; the AI step starts from the currency change
    await recompute();
    await runAi();
  }

  async function runAi() {
    const ps = state.catalog.products;
    if (!ps.length || !state.ticket || ai.st.running) return;
    for (const id of ["go", "csvGo"]) $(id).disabled = true;
    step("ai", "run", `0/${Math.ceil(ps.length / 5)}`);
    await ai.run(ps, state.ticket, getLang(), async () => {
      step("ai", "run", `${ai.st.done}/${ai.st.total}`);
      await recompute(); // new buckets change the duty
    });
    const got = Object.keys(ai.st.byId).length;
    step("ai", got === ps.length ? "done" : "fail", `${got}/${ps.length}${ai.st.error ? ` · ${ai.errLine(ai.st.error)}` : ""}`);
    const code = ai.st.error?.code;
    if (!["llm_not_configured", "llm_daily_limit", "llm_auth", "limit_ip", "limit_global", "ticket_invalid"].includes(code) && margin.state.result) {
      step("summary", "run");
      await ai.summarize(summaryBody());
      step("summary", ai.st.summary ? "done" : "fail", ai.st.summaryError ? `${ai.errLine(ai.st.summaryError)} · ${t("rule_based_shown")}` : "");
    }
    for (const id of ["go", "csvGo"]) $(id).disabled = false;
    refreshHealth();
  }

  async function runUrl(url) {
    fresh();
    step("catalog", "run");
    const r = await api("/api/ingest", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
    if (!r.ok) {
      step("catalog", "fail");
      state.error = errorText(r.data?.error); state.errorRaw = r.data?.error;
      setBusy(false); draw(); refreshHealth(); return;
    }
    const { ticket, catalog } = r.data;
    Object.assign(state, { ticket, catalog, currency: catalog.currency, currencySource: catalog.currencySource });
    step("catalog", catalog.route === "none" ? "fail" : "done");

    const jobs = [loadInfo(ticket)];
    if (catalog.pendingUrls.length) jobs.push(loadPages(ticket, catalog.pendingUrls));
    await Promise.all(jobs);
    if (!state.currency && state.info?.currency) { state.currency = state.info.currency; state.currencySource = "page"; }
    for (const p of state.catalog.products) p.currency ??= state.currency;
    if (state.catalog.route === "none") { setBusy(false); draw(); refreshHealth(); return; }
    await analyse();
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
    fresh({ currency, currencySource: "user" });
    step("csv", "run");
    const parsed = shopifyCsvToRaw(await file.text());
    if (parsed.error) { step("csv", "fail"); state.error = errorText(parsed.error); state.errorRaw = parsed.error; setBusy(false); draw(); return; }
    const r = await api("/api/ingest/csv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ products: parsed.products.slice(0, 400), currency }) });
    if (!r.ok) { step("csv", "fail"); state.error = errorText(r.data?.error); state.errorRaw = r.data?.error; setBusy(false); draw(); refreshHealth(); return; }
    Object.assign(state, { catalog: r.data.catalog, ticket: r.data.ticket });
    step("csv", "done");
    await analyse();
  }

  if (!preset) $("urlForm").addEventListener("submit", (e) => { e.preventDefault(); if (!state?.busy && !ai.st.running) runUrl($("url").value.trim()); });
  if (!preset) {
    const hm = $("homeMarkup"), hv = $("homeMarkupVal");
    const show = () => { hv.textContent = `${new Intl.NumberFormat(getLang() === "tr" ? "tr-TR" : "en-US", { maximumFractionDigits: 1 }).format(Number(hm.value))}×`; };
    hm.oninput = show; onRender(show);
  }
  if (!preset) $("csvGo").onclick = () => { const f = $("csvFile").files[0]; if (f && !state?.busy && !ai.st.running) runCsv(f, $("csvCur").value); };
  root.querySelectorAll('input[name="mk"]').forEach((el) => {
    el.onchange = () => {
      const picked = [...root.querySelectorAll('input[name="mk"]:checked')].map((x) => x.value);
      if (!picked.length) { el.checked = true; return; } // at least one market
      markets = MARKETS.filter((m) => picked.includes(m));
      localStorage.setItem(MARKETS_KEY, JSON.stringify(markets));
      recompute();
    };
  });

  // ---------- rendering ----------
  const money = (v, cur) => (v == null ? t("no_price") : cur ? new Intl.NumberFormat(getLang() === "tr" ? "tr-TR" : "en-US", { style: "currency", currency: cur }).format(v) : v.toFixed(2));
  const bucketOf = (id) => state.buckets[id] ?? ai.result(id)?.bucket ?? "general";
  const ui = { t, esc };
  const main = () => document.getElementById("main");

  // App-style navigation: one tab visible at a time, the bottom bar switches, each tab keeps its scroll.
  const SVG = (d) => `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${d}</svg>`;
  const NAV = [
    ["analyze", SVG('<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>')],
    ["summary", SVG('<path d="M4 20V11M10 20V5M16 20v-6M21 20H3"/>')],
    ["products", SVG('<path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>')],
    ["risks", SVG('<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5v.01"/>')],
    ["assumptions", SVG('<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>')],
  ];
  let tab = preset ? "summary" : "analyze";
  let autoSwitched = false;
  let printing = false;
  const scrollByTab = {};

  function setTab(k, focusPanel = false) {
    const m = main();
    if (m) scrollByTab[tab] = m.scrollTop;
    tab = k;
    draw();
    if (m) m.scrollTop = scrollByTab[k] || 0;
    if (focusPanel) document.getElementById(`tab-${k}`)?.focus();
  }

  function chromeHtml() {
    const bar = document.getElementById("tabbar");
    if (bar) {
      bar.setAttribute("aria-label", t("nav_label"));
      bar.innerHTML = `<div class="tabbar-in" role="tablist">${NAV.map(([k, icon]) => `<button type="button" role="tab" id="tab-${k}" class="navtab ${tab === k ? "on" : ""}" data-tab="${k}"
        aria-controls="panel-${k}" aria-selected="${tab === k}" tabindex="${tab === k ? 0 : -1}" aria-label="${esc(t(`tab_${k}`))}">${icon}<span class="nl">${t(`nav_${k}`)}</span></button>`).join("")}</div>`;
    }
    const slot = document.getElementById("viewSlot");
    if (slot) slot.innerHTML = `<div class="seg2" role="group" aria-label="${esc(t("view_label"))}">
      <button type="button" class="seg ${view === "simple" ? "on" : ""}" data-view="simple" aria-pressed="${view === "simple"}" aria-label="${esc(t("view_simple"))}">${t("view_simple")}</button>
      <button type="button" class="seg ${view === "pro" ? "on" : ""}" data-view="pro" aria-pressed="${view === "pro"}" aria-label="${esc(t("view_pro"))}">${t("view_pro")}</button></div>`;
  }

  function stepsHtml() {
    const done = !state.busy && !ai.st.running && !ai.st.summaryRunning && state.steps.every((s) => s.status !== "run");
    const list = `<ul class="steps">${state.steps.map((s) => `<li class="${s.status}">${esc(t(`step_${s.key}`))}${s.extra ? ` <span class="muted">${esc(s.extra)}</span>` : ""}</li>`).join("")}</ul>`;
    return done && !state.error && state.catalog?.route !== "none"
      ? `<details class="card no-print steps-done"><summary>${t("steps_done")}</summary>${list}</details>`
      : `<section class="card">${list}</section>`;
  }

  const banner = () => `<section class="card banner" role="note"><strong>⚠ ${t("estimate_banner_title")}</strong>${more({ t }, `<p>${t("estimate_banner")}</p>`)}</section>`;

  /** Listing risk from the share of AI-checked products with risky claims. */
  function riskHtml() {
    const c = ai.counts(state.catalog.products);
    if (ai.st.running && !c.analysed) return `<span aria-hidden="true">⏳</span> <span>${t("report_preparing")}</span>`;
    if (!c.analysed) return "–";
    const level = c.withClaims / c.analysed >= 0.3 ? "high" : c.withClaims > 0 ? "medium" : "low";
    const mark = { high: ["red", "!!"], medium: ["yellow", "!"], low: ["green", "✓"] }[level];
    return `<span class="dot ${mark[0]}" aria-hidden="true">${mark[1]}</span> <strong class="risk ${level}">${t(`risk_${level}`)}</strong> <span class="muted">(${c.withClaims}/${c.analysed})</span>`;
  }

  /** Summary tab head: one big margin number (weakest market), product counts per light, listing risk. */
  function heroHtml() {
    const res = margin.state.result;
    const worst = [...res.summary].sort((a, b) => a.medianMargin - b.medianMargin)[0];
    const ps = state.catalog.products;
    const n = { green: 0, yellow: 0, red: 0 };
    for (const p of ps) { const l = margin.worstLight(p.id); if (l) n[l]++; }
    return `<section class="card hero">
      ${worst ? `<p class="muted">${t("v_margin")} · ${esc(fmt("hero_worst", { market: t(`market_${worst.market}`) }))}</p>
      <p class="bignum ${worst.light}">${margin.pct(worst.medianMargin)}</p>
      <p class="herolight">${margin.DOT[worst.light]} <strong>${t(`light_${worst.light}`)}</strong> <span class="badge est">${t("estimate")}</span></p>` : ""}
      <p class="muted">${esc(fmt("hero_counts", { n: ps.length }))}</p>
      <ul class="counts">${["green", "yellow", "red"].map((l) => `<li class="pill ${l}">${margin.DOT[l]} <strong>${n[l]}</strong> ${t(`light_${l}`)}</li>`).join("")}</ul>
      <p class="riskline">${t("strip_risk")}: ${riskHtml()}</p>
    </section>`;
  }

  function storeCard() {
    const c = state.catalog, i = state.info;
    const warns = [...(c.warnings || []), ...(i?.warnings || [])].filter((w) => t(`warn_${w}`) !== `warn_${w}`);
    const curHint = state.currencySource === "user" ? t("currency_hint_user") : t("currency_hint_guess");
    const pol = (p) => (p ? (p.found ? `✔ ${t("found")}${p.source === "home_link" ? ` <span class="muted">(${t("policy_via_link")})</span>` : ""}` : `✖ ${t("missing")}`) : "–");
    return `<details class="card acc" ${state.currency ? "" : "open"}>
      <summary><h2>${i?.storeName ? esc(i.storeName) : t("store_title")}</h2></summary>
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
    </details>`;
  }

  function bucketBadge(id) {
    const r = ai.result(id);
    const src = state.buckets[id] ? t("bucket_by_you") : r ? `${t("bucket_by_ai")}, ${t("confidence")} ${t(`conf_${r.bucketConfidence}`)}` : t("bucket_default");
    return `<span class="badge">${esc(t(`bucket_${bucketOf(id)}`))}</span> <span class="muted">(${esc(src)})</span>`;
  }

  /** Products sorted by their weakest market (or best first). */
  function sortedProducts() {
    const w = (p) => margin.worstMargin(p.id);
    const ps = [...state.catalog.products].sort((a, b) => (w(a) ?? Infinity) - (w(b) ?? Infinity));
    if (showBest) { const priced = ps.filter((p) => w(p) != null).reverse(); return [...priced, ...ps.filter((p) => w(p) == null)]; }
    return ps;
  }

  /** Everything about one product (bottom sheet and print). */
  function productBody(p) {
    const r = ai.result(p.id);
    return `<p>${money(p.price, state.currency)}${p.priceMax && p.priceMax !== p.price ? ` – ${money(p.priceMax, state.currency)}` : ""}${p.compareAtPrice ? ` <s class="muted">${money(p.compareAtPrice, state.currency)}</s>` : ""} · ${bucketBadge(p.id)}</p>
      <div class="meta">${p.productType ? `<span class="badge">${esc(p.productType)}</span>` : ""}<span class="badge">${p.imagesCount} ${t("images")}</span><span class="badge">${p.variantsCount} ${t("variants")}</span><span class="badge">${t("gtin")} ${p.gtin ? "✔" : "✖"}</span></div>
      <p class="muted">${p.descriptionLength ? esc(fmt("desc_chars", { n: p.descriptionLength })) : t("no_desc")}</p>
      ${r?.claims.length ? `<p class="warn">⚠ ${esc(fmt("claims_n", { n: r.claims.length }))}</p>` : ""}
      ${state.currency ? margin.productLines(p.id, state.currency) : ""}
      ${r ? `<h3>${t("risks_title")} <span class="badge">${t("ai_badge")}</span></h3>${r.claims.length ? ai.claimsList(r) : `<p class="muted">${t("no_claims")}</p>`}${ai.gpsrLine(r)}${r.gpsr.missing.length ? `<p class="muted">${t("gpsr_missing")}: ${esc(r.gpsr.missing.join(", "))}</p>` : ""}` : ""}`;
  }

  /** One compact row per product (name, margin, light); tapping opens the bottom sheet. */
  function productRows() {
    const ps = sortedProducts();
    return `<section class="card rows">
      <div class="rowshead">
        <h2>${t("products")}</h2>
        <div class="toolbar no-print" role="group" aria-label="${esc(t("sort_label"))}"><button type="button" class="seg ${showBest ? "" : "on"}" data-best="0" aria-pressed="${!showBest}" aria-label="${esc(t("worst_tab"))}">${t("worst_tab")}</button><button type="button" class="seg ${showBest ? "on" : ""}" data-best="1" aria-pressed="${showBest}" aria-label="${esc(t("best_tab"))}">${t("best_tab")}</button></div>
      </div>
      <ul class="plainlist">${ps.map((p) => {
        const light = margin.worstLight(p.id);
        const wm = margin.worstMargin(p.id);
        const m = wm == null ? "–" : margin.pct(wm);
        const lbl = light ? t(`light_${light}`) : t("no_price");
        return `<li><button type="button" class="prow" data-sheet="${esc(p.id)}" aria-haspopup="dialog" aria-label="${esc(`${p.title}: ${m}, ${lbl}`)}">
          <span class="pname">${esc(p.title)}</span>
          <span class="pm ${light || ""}">${m}</span>
          <span class="lbadge">${light ? margin.DOT[light] : "–"}</span>
        </button></li>`;
      }).join("")}</ul>
      <div class="rowsfoot">${more({ t }, `<p>${t("rows_help")}</p><p>${t("gpsr_disclaimer")}</p>`)}</div>
      ${printing ? `<div class="print-only">${ps.map((p) => `<h3>${esc(p.title)}</h3>${productBody(p)}`).join("")}</div>` : ""}
    </section>`;
  }

  /** Pro view: one table with every product; scrolls sideways, product name column stays put. */
  function proTable() {
    const ps = sortedProducts();
    const shownMarkets = margin.state.result?.markets || markets;
    return `<section class="card"><h2>${t("table_title")} <span class="badge est">${t("estimate")}</span></h2>
      <div class="scroll"><table class="atable ptable">
        <thead><tr><th class="pt">${t("col_product")}</th><th>${t("price")}</th><th>${t("col_bucket")}</th>
          ${shownMarkets.map((m) => `<th>${t(`market_${m}`)} ${t("m_margin")}</th><th>${t(`market_${m}`)} ${t("m_cac")}</th>`).join("")}
          <th>${t("col_claims")}</th><th>${t("col_eu_rp")}</th></tr></thead>
        <tbody>${ps.map((p) => {
          const r = ai.result(p.id);
          return `<tr><th class="pt">${esc(p.title)}</th><td>${money(p.price, state.currency)}</td>
            <td><select class="bsel" data-id="${esc(p.id)}" aria-label="${esc(t("col_bucket"))}">${BUCKETS.map((b) => `<option value="${b}" ${b === bucketOf(p.id) ? "selected" : ""}>${esc(t(`bucket_${b}`))}</option>`).join("")}</select>
              <div class="muted">${state.buckets[p.id] ? t("bucket_by_you") : r ? `${t("bucket_by_ai")} · ${t(`conf_${r.bucketConfidence}`)}` : t("bucket_default")}</div></td>
            ${margin.cells(p.id, shownMarkets, state.currency)}
            <td>${r ? r.claims.length : "–"}</td><td>${r ? (r.gpsr.euResponsiblePerson === "present" ? "✔" : "✖") : "–"}</td></tr>`;
        }).join("")}</tbody>
      </table></div>
      ${more({ t }, `<p>${t("table_help")}</p>`)}
    </section>`;
  }

  /** Gift cards and digital products: listed, with no shipping, duty or margin. */
  function excludedCard() {
    if (!state.excludedCount) return "";
    const more = state.excludedCount - state.excluded.length;
    return `<details class="card acc"><summary><h2>${esc(fmt("excluded_title", { n: state.excludedCount }))}</h2></summary>
      <p class="muted">${t("excluded_help")}</p>
      <ul class="plain">${state.excluded.map((p) => `<li>${esc(p.title)} <span class="badge">${esc(t(`kind_${p.kind}`))}</span>${p.price != null ? ` <span class="muted">${money(p.price, state.currency)}</span>` : ""}</li>`).join("")}</ul>
      ${more > 0 ? `<p class="muted">${esc(fmt("excluded_more", { n: more }))}</p>` : ""}
    </details>`;
  }

  /** Plain product list while the report is still loading (no margins yet). */
  function plainProducts() {
    return `<section class="card rows"><h2>${t("products")}</h2>${state.catalog.products.map((p) => `
      <div class="prow plain"><span class="pname">${esc(p.title)}</span><span class="pm">${money(p.price, state.currency)}</span></div>`).join("")}</section>`;
  }

  /** Rule-based top problems from the engine numbers and AI counts (used when the AI summary is missing). */
  function fallbackProblems() {
    const res = margin.state.result;
    const out = [];
    for (const s of res?.summary || []) {
      if (s.light === "green") continue;
      out.push({
        severity: s.light === "red" ? "high" : "medium",
        title: fmt(s.light === "red" ? "fp_red_title" : "fp_yellow_title", { market: t(`market_${s.market}`) }),
        text: fmt("fp_margin_text", { margin: margin.pct(s.medianMargin), markup: `${res.assumptions.markup}×` }),
      });
    }
    const c = ai.counts(state.catalog.products);
    if (c.withClaims) out.push({ severity: "medium", title: t("fp_claims_title"), text: fmt("fp_claims_text", { n: c.withClaims, total: c.analysed }) });
    if (c.missingEuResponsiblePerson && markets.includes("EU")) out.push({ severity: "medium", title: t("fp_gpsr_title"), text: fmt("fp_gpsr_text", { n: c.missingEuResponsiblePerson, total: c.analysed }) });
    if (!out.length) out.push({ severity: "low", title: t("fp_none_title"), text: t("fp_none_text") });
    return out.slice(0, 3);
  }

  function failCard() {
    const attempts = state.catalog?.attempts || [];
    const lines = attempts.map((a) => `${a.route === "products_json" ? "/products.json" : "sitemap"}: ${t(`reason_${a.code}`)}${a.status ? ` (HTTP ${a.status})` : ""}`);
    if (state.error) {
      return warnCard(ui, state.error, state.errorRaw ? todoFor(t, state.errorRaw) : t("todo_retry"), [detailOf(state.errorRaw), ...lines].filter(Boolean).join("\n"));
    }
    return warnCard(ui, t("fail_title"), t("fail_hint"), lines.join("\n"));
  }

  const ready = () => Boolean(state && !state.error && state.catalog?.products.length && !state.busy && state.currency && margin.state.result);

  /** Analyze tab, below the input: progress, errors, and what is needed before the report can show. */
  function analyzeHtml() {
    if (preset) return `<section class="card banner sample" role="note"><strong>${t("sample_title")}</strong>${more({ t }, `<p>${t("sample_note")}</p>`)}</section>`;
    if (!state) return "";
    const c = state.catalog;
    let h = stepsHtml();
    if (state.error || (c && c.route === "none" && !state.busy)) return h + failCard();
    if (ready()) return h + `<button type="button" class="primary" data-go="summary" aria-label="${esc(t("see_report"))}">${t("see_report")}</button>`;
    if (c && c.products.length) {
      h += (margin.state.error ? warnCard(ui, t("margin_failed"), t("todo_retry"), margin.state.error) : "")
        + (margin.state.loading ? `<section class="card"><p class="muted">⏳ ${t("margin_loading")}</p></section>` : "")
        + storeCard() + plainProducts();
    }
    return h;
  }

  /** Report tabs before a report exists. */
  function emptyHtml() {
    const busy = state && (state.busy || margin.state.loading || ai.st.running);
    return `<section class="card empty"><p>${busy ? `<span aria-hidden="true">⏳</span> ${t("report_preparing")}` : t("report_empty")}</p>
      <button type="button" class="secondary" data-go="analyze" aria-label="${esc(t("go_analyze"))}">${t("go_analyze")}</button></section>`;
  }

  const panel = (k, html) => `<div class="tabpanel" id="panel-${k}" role="tabpanel" aria-labelledby="tab-${k}" ${tab === k || printing ? "" : "hidden"}><h2 class="print-only">${t(`tab_${k}`)}</h2>${html}</div>`;

  function reportHtml() {
    const pro = view === "pro";
    if (!ready()) return ["summary", "products", "risks", "assumptions"].map((k) => panel(k, emptyHtml())).join("");
    const c = state.catalog;
    const stale = !preset && Boolean(ai.st.summary) && JSON.stringify(summaryBody()) !== ai.st.summaryKey;
    return panel("summary", heroHtml() + ai.failureCard() + banner() + margin.verdictHtml(state.currency, true)
        + ai.problemsHtml(fallbackProblems(), stale, !ai.st.running && !ai.st.summaryRunning, true) + storeCard()
        + `<button type="button" class="secondary no-print" id="print" aria-label="${esc(t("print"))}">${t("print")}</button>`)
      + panel("products", (pro ? proTable() : "") + productRows() + excludedCard())
      + panel("risks", ai.failureCard() + ai.risksCard(c.products, pro))
      + panel("assumptions", margin.assumptionsHtml(state.currency, pro));
  }

  function draw() {
    if (!preset && ready() && !autoSwitched) { autoSwitched = true; scrollByTab[tab] = main()?.scrollTop || 0; tab = "summary"; if (main()) main().scrollTop = 0; }
    chromeHtml();
    $("panel-analyze").hidden = tab !== "analyze" && !printing;
    $("runOut").innerHTML = analyzeHtml();
    $("out").innerHTML = reportHtml();
    if (preset) {
      // Read-only: nothing may trigger a calculation or a call.
      document.querySelectorAll("#out input, #out select, #sumRefresh").forEach((el) => { el.disabled = true; });
    }
    bind();
    renderSheet();
    chat.setVisible(chatAllowed());
    chat.render();
    if (!preset && state && (state.error || state.catalog?.route === "none")) { $("advanced").open = true; $("csvBox").open = true; }
  }

  // ---------- bottom sheet (product details) ----------
  const sheet = document.createElement("div");
  sheet.id = "sheet"; sheet.className = "sheet"; sheet.hidden = true;
  sheet.innerHTML = `<div class="sheet-backdrop" data-close></div>
    <section class="sheet-panel" role="dialog" aria-modal="true" aria-labelledby="sheetTitle">
      <div class="sheet-grab" aria-hidden="true"></div>
      <div class="sheet-head"><h2 id="sheetTitle"></h2><button type="button" class="close" data-close>✕</button></div>
      <div class="sheet-body" id="sheetBody" tabindex="-1"></div>
    </section>`;
  document.body.appendChild(sheet);
  let sheetId = null;
  const outside = () => [document.querySelector("header"), main(), document.getElementById("tabbar")].filter(Boolean);

  // Report chat (floating button, bottom right). Context = this report only; risky-claim quotes are store text.
  const chatClaims = () => state.catalog.products.flatMap((p) => (ai.result(p.id)?.claims || []).map((c) => ({ product: p.title, category: c.category, quote: c.quote }))).slice(0, 8);
  const chat = createChat({
    api, t, esc, getLang, preset, outside,
    body: () => ({ ...summaryBody(), claims: chatClaims() }),
    onAnswer: () => refreshHealth(),
  });
  const chatAllowed = () => ready() && tab !== "analyze" && !sheetId && !printing;

  function renderSheet() {
    const p = sheetId && state?.catalog?.products.find((x) => x.id === sheetId);
    if (!p) { if (!sheet.hidden) closeSheet(false); return; }
    const body = sheet.querySelector(".sheet-body");
    const top = body.scrollTop;
    sheet.querySelector("#sheetTitle").textContent = p.title;
    sheet.querySelector(".close").setAttribute("aria-label", t("close"));
    body.innerHTML = productBody(p);
    body.scrollTop = top;
  }
  function openSheet(id) {
    sheetId = id;
    chat.setVisible(false);
    sheet.hidden = false;
    outside().forEach((el) => (el.inert = true));
    renderSheet();
    requestAnimationFrame(() => sheet.classList.add("open"));
    sheet.querySelector(".close").focus();
  }
  function closeSheet(restoreFocus = true) {
    const id = sheetId;
    sheetId = null;
    sheet.classList.remove("open");
    sheet.hidden = true;
    outside().forEach((el) => (el.inert = false));
    chat.setVisible(chatAllowed());
    if (restoreFocus && id) document.querySelector(`[data-sheet="${CSS.escape(id)}"]`)?.focus();
  }
  sheet.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) closeSheet(); });
  sheet.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); closeSheet(); return; }
    if (e.key !== "Tab") return;
    const f = [...sheet.querySelectorAll('button, a[href], summary, select, input, [tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });

  function bind() {
    const cur = $("cur");
    if (cur) cur.onchange = async () => {
      const first = !state.currency;
      state.currency = cur.value || null; state.currencySource = "user";
      draw();
      await recompute();
      if (first && state.currency && !Object.keys(ai.st.byId).length) runAi();
    };
    margin.bind(recompute);
    document.querySelectorAll("[data-view]").forEach((b) => (b.onclick = () => { view = b.dataset.view; localStorage.setItem(VIEW_KEY, view); draw(); }));
    document.querySelectorAll("[data-best]").forEach((b) => (b.onclick = () => { showBest = b.dataset.best === "1"; draw(); }));
    document.querySelectorAll("[data-tab], [data-go]").forEach((b) => (b.onclick = () => setTab(b.dataset.tab || b.dataset.go, Boolean(b.dataset.go))));
    document.querySelectorAll("[data-sheet]").forEach((b) => (b.onclick = () => openSheet(b.dataset.sheet)));
    document.querySelectorAll("select.bsel").forEach((s) => (s.onchange = () => { state.buckets[s.dataset.id] = s.value; recompute(); }));
    const pr = $("print");
    if (pr) pr.onclick = () => window.print();
    const sr = $("sumRefresh");
    if (sr) sr.onclick = async () => { sr.disabled = true; await ai.summarize(summaryBody()); refreshHealth(); };
  }

  // Arrow keys move between bottom tabs (WAI-ARIA tabs pattern).
  document.getElementById("tabbar")?.addEventListener("keydown", (e) => {
    const i = NAV.findIndex(([k]) => k === tab);
    const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? NAV.length - 1 : null;
    if (j == null) return;
    e.preventDefault();
    setTab(NAV[(j + NAV.length) % NAV.length][0], true);
  });

  // Print: every tab, every product detail, every fold open; restore afterwards.
  window.addEventListener("beforeprint", () => {
    printing = true; draw();
    document.querySelectorAll("#workspace details").forEach((d) => (d.open = true));
  });
  window.addEventListener("afterprint", () => { printing = false; draw(); });

  if (preset) {
    state = {
      steps: [], catalog: structuredClone(preset.catalog), info: preset.info, currency: preset.currency, currencySource: "user",
      error: null, failedPages: 0, busy: false, ticket: null, buckets: {}, excluded: preset.catalog.excluded, excludedCount: preset.catalog.excludedCount,
    };
    for (const r of preset.analysis) ai.st.byId[r.id] = r;
    ai.st.provider = "sample";
    margin.state.result = preset.margin;
    margin.state.key = JSON.stringify(margin.bodyFor(priced(), state.currency, markets));
  }
  onRender(() => {
    if (preset) ai.st.summary = preset.summary[getLang()] || preset.summary.en;
    else $("url").placeholder = t("url_placeholder");
    draw();
  });
  return { getState: () => state };
}
