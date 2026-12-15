// Report flow and screen: ingest (URL or CSV) -> margin -> AI review in batches -> top problems.
// The phone orchestrates small API calls and redraws after each one ("partial results as they arrive").
// Two views of the same data: simple (default, no jargon) and pro (full table, everything editable).
import { shopifyCsvToRaw } from "./csv.js";
import { createMargin, MARKETS } from "./margin.js";
import { createAnalysis } from "./analysis.js";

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

  root.innerHTML = preset ? `<section id="out" aria-live="polite"></section>` : `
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
      <fieldset class="markets"><legend data-i18n="markets_label"></legend>
        ${MARKETS.map((m) => `<label class="chk"><input type="checkbox" name="mk" value="${m}" ${markets.includes(m) ? "checked" : ""}> <span data-i18n="market_${m}"></span></label>`).join("")}
      </fieldset>
    </section>
    <section id="out" aria-live="polite"></section>`;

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
    margin.reset(); ai.reset(); showBest = false;
    setBusy(true);
    // On a phone the input card fills the screen: jump to the progress list.
    requestAnimationFrame(() => $("out").scrollIntoView({ behavior: "smooth", block: "start" }));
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
      state.error = errorText(r.data?.error);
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
    if (parsed.error) { step("csv", "fail"); state.error = errorText(parsed.error); setBusy(false); draw(); return; }
    const r = await api("/api/ingest/csv", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ products: parsed.products.slice(0, 400), currency }) });
    if (!r.ok) { step("csv", "fail"); state.error = errorText(r.data?.error); setBusy(false); draw(); refreshHealth(); return; }
    Object.assign(state, { catalog: r.data.catalog, ticket: r.data.ticket });
    step("csv", "done");
    await analyse();
  }

  if (!preset) $("urlForm").addEventListener("submit", (e) => { e.preventDefault(); if (!state?.busy && !ai.st.running) runUrl($("url").value.trim()); });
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

  function stepsHtml() {
    const done = !state.busy && !ai.st.running && !ai.st.summaryRunning && state.steps.every((s) => s.status !== "run");
    const list = `<ul class="steps">${state.steps.map((s) => `<li class="${s.status}">${esc(t(`step_${s.key}`))}${s.extra ? ` <span class="muted">${esc(s.extra)}</span>` : ""}</li>`).join("")}</ul>`;
    return done && !state.error && state.catalog?.route !== "none"
      ? `<details class="card no-print"><summary>${t("steps_done")}</summary>${list}</details>`
      : `<section class="card">${list}</section>`;
  }

  function toolbar() {
    return `<div class="toolbar no-print" role="group" aria-label="${esc(t("view_label"))}">
      <button type="button" class="seg ${view === "simple" ? "on" : ""}" data-view="simple" aria-pressed="${view === "simple"}">${t("view_simple")}</button>
      <button type="button" class="seg ${view === "pro" ? "on" : ""}" data-view="pro" aria-pressed="${view === "pro"}">${t("view_pro")}</button>
      <button type="button" class="ghost" id="print">🖨 ${t("print")}</button>
    </div>`;
  }

  const banner = () => `<section class="card banner" role="note"><strong>⚠ ${t("estimate_banner_title")}</strong> ${t("estimate_banner")}</section>`;

  function storeCard() {
    const c = state.catalog, i = state.info;
    const warns = [...(c.warnings || []), ...(i?.warnings || [])].filter((w) => t(`warn_${w}`) !== `warn_${w}`);
    const curHint = state.currencySource === "user" ? t("currency_hint_user") : t("currency_hint_guess");
    const pol = (p) => (p ? (p.found ? `✔ ${t("found")}${p.source === "home_link" ? ` <span class="muted">(${t("policy_via_link")})</span>` : ""}` : `✖ ${t("missing")}`) : "–");
    return `<section class="card">
      <h2>${i?.storeName ? esc(i.storeName) : t("store_title")}</h2>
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

  function bucketBadge(id) {
    const r = ai.result(id);
    const src = state.buckets[id] ? t("bucket_by_you") : r ? `${t("bucket_by_ai")}, ${t("confidence")} ${t(`conf_${r.bucketConfidence}`)}` : t("bucket_default");
    return `<span class="badge">${esc(t(`bucket_${bucketOf(id)}`))}</span> <span class="muted small">(${esc(src)})</span>`;
  }

  /** Simple view: worst (or best) 5 products, one card each. */
  function simpleProducts() {
    const ps = state.catalog.products.filter((p) => margin.worstMargin(p.id) != null);
    const sorted = [...ps].sort((a, b) => margin.worstMargin(a.id) - margin.worstMargin(b.id));
    const shown = (showBest ? sorted.reverse() : sorted).slice(0, 5);
    return `<section class="card"><h2>${t(showBest ? "best_title" : "worst_title")}</h2>
      <div class="toolbar no-print"><button type="button" class="seg ${showBest ? "" : "on"}" data-best="0">${t("worst_tab")}</button><button type="button" class="seg ${showBest ? "on" : ""}" data-best="1">${t("best_tab")}</button></div>
      ${shown.map((p) => {
        const r = ai.result(p.id);
        return `<div class="product">
          <div class="t">${esc(p.title)}</div>
          <div>${money(p.price, state.currency)} · ${bucketBadge(p.id)}</div>
          <div class="lights">${margin.lights(p.id)}</div>
          ${r?.claims.length ? `<div class="warn small">⚠ ${esc(fmt("claims_n", { n: r.claims.length }))}</div>${ai.claimsList(r, 1)}` : ""}
        </div>`;
      }).join("")}
      <p class="muted small">${esc(fmt("simple_more", { n: state.catalog.products.length }))}</p>
    </section>`;
  }

  /** Pro view: one scrollable table with every product, bucket editable. */
  function proTable() {
    const ps = [...state.catalog.products].sort((a, b) => (margin.worstMargin(a.id) ?? 9) - (margin.worstMargin(b.id) ?? 9));
    const shownMarkets = margin.state.result?.markets || markets;
    return `<section class="card"><h2>${t("table_title")} <span class="badge est">${t("estimate")}</span></h2>
      <div class="scroll"><table class="atable ptable">
        <tr><th>${t("col_product")}</th><th>${t("price")}</th><th>${t("col_bucket")}</th>
          ${shownMarkets.map((m) => `<th>${t(`market_${m}`)} ${t("m_margin")}</th><th>${t(`market_${m}`)} ${t("m_cac")}</th>`).join("")}
          <th>${t("col_claims")}</th><th>${t("col_eu_rp")}</th></tr>
        ${ps.map((p) => {
          const r = ai.result(p.id);
          return `<tr><th class="pt">${esc(p.title)}</th><td>${money(p.price, state.currency)}</td>
            <td><select class="bsel" data-id="${esc(p.id)}" aria-label="${esc(t("col_bucket"))}">${BUCKETS.map((b) => `<option value="${b}" ${b === bucketOf(p.id) ? "selected" : ""}>${esc(t(`bucket_${b}`))}</option>`).join("")}</select>
              <div class="muted small">${state.buckets[p.id] ? t("bucket_by_you") : r ? `${t("bucket_by_ai")} · ${t(`conf_${r.bucketConfidence}`)}` : t("bucket_default")}</div></td>
            ${margin.cells(p.id, shownMarkets, state.currency)}
            <td>${r ? r.claims.length : "–"}</td><td>${r ? (r.gpsr.euResponsiblePerson === "present" ? "✔" : "✖") : "–"}</td></tr>`;
        }).join("")}
      </table></div>
      <p class="muted small">${t("table_help")}</p>
    </section>`;
  }

  /** Pro view: full product cards with margin breakdown, claims and GPSR checklist. */
  function proProducts() {
    return `<section class="card"><h2>${t("products")}</h2>${state.catalog.products.map((p) => {
      const r = ai.result(p.id);
      return `<div class="product">
        <div class="t">${esc(p.title)}</div>
        <div>${money(p.price, state.currency)}${p.priceMax && p.priceMax !== p.price ? ` – ${money(p.priceMax, state.currency)}` : ""}${p.compareAtPrice ? ` <s class="muted">${money(p.compareAtPrice, state.currency)}</s>` : ""} · ${bucketBadge(p.id)}</div>
        <div class="meta">${p.productType ? `<span class="badge">${esc(p.productType)}</span>` : ""}<span class="badge">${p.imagesCount} ${t("images")}</span><span class="badge">${p.variantsCount} ${t("variants")}</span><span class="badge">${t("gtin")} ${p.gtin ? "✔" : "✖"}</span></div>
        <div class="meta">${p.descriptionLength ? esc(fmt("desc_chars", { n: p.descriptionLength })) : t("no_desc")}</div>
        ${state.currency ? margin.productLines(p.id, state.currency) : ""}
        ${r ? `${ai.claimsList(r)}${ai.gpsrLine(r)}${r.gpsr.missing.length ? `<div class="muted small">${t("gpsr_missing")}: ${esc(r.gpsr.missing.join(", "))}</div>` : ""}` : ""}
      </div>`;
    }).join("")}<p class="muted small">${t("gpsr_disclaimer")}</p></section>`;
  }

  /** Gift cards and digital products: listed, with no shipping, duty or margin. */
  function excludedCard() {
    if (!state.excludedCount) return "";
    const more = state.excludedCount - state.excluded.length;
    return `<section class="card"><h2>${esc(fmt("excluded_title", { n: state.excludedCount }))}</h2>
      <p class="muted">${t("excluded_help")}</p>
      <ul class="plain">${state.excluded.map((p) => `<li>${esc(p.title)} <span class="badge">${esc(t(`kind_${p.kind}`))}</span>${p.price != null ? ` <span class="muted">${money(p.price, state.currency)}</span>` : ""}</li>`).join("")}</ul>
      ${more > 0 ? `<p class="muted small">${esc(fmt("excluded_more", { n: more }))}</p>` : ""}
    </section>`;
  }

  /** Plain product list while the report is still loading (no margins yet). */
  function plainProducts() {
    return `<section class="card"><h2>${t("products")}</h2>${state.catalog.products.map((p) => `
      <div class="product"><div class="t">${esc(p.title)}</div><div>${money(p.price, state.currency)}</div></div>`).join("")}</section>`;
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
    return `<section class="card"><p class="error">${esc(state.error || t("fail_title"))}</p>
      ${state.error ? "" : `<p>${t("fail_hint")}</p>`}
      ${attempts.length ? `<details><summary>${t("attempts")}</summary><ul>${attempts.map((a) => `<li>${esc(a.route === "products_json" ? "/products.json" : "sitemap")}: ${esc(t(`reason_${a.code}`))}${a.status ? ` (HTTP ${a.status})` : ""}</li>`).join("")}</ul></details>` : ""}
    </section>`;
  }

  function draw() {
    const out = $("out");
    if (!state) { out.innerHTML = ""; return; }
    let h = preset ? `<section class="card banner sample" role="note"><strong>${t("sample_title")}</strong> ${t("sample_note")}</section>` : stepsHtml();
    const c = state.catalog;
    const pro = view === "pro";
    if (state.error || (c && c.route === "none" && !state.busy)) h += failCard();
    else if (c && c.products.length) {
      if (!state.busy && state.currency && margin.state.result) {
        const stale = !preset && Boolean(ai.st.summary) && JSON.stringify(summaryBody()) !== ai.st.summaryKey;
        h += toolbar() + banner()
          + margin.assumptionsHtml(state.currency, pro)
          + margin.verdictHtml(state.currency)
          + ai.problemsHtml(fallbackProblems(), stale, !ai.st.running && !ai.st.summaryRunning)
          + ai.risksCard(c.products, pro)
          + (pro ? proTable() + proProducts() : simpleProducts())
          + excludedCard()
          + storeCard();
      } else h += (margin.state.error ? `<section class="card"><p class="error">${esc(margin.state.error)}</p></section>` : "") + (margin.state.loading ? `<section class="card"><p class="muted">⏳ ${t("margin_loading")}</p></section>` : "") + storeCard() + plainProducts();
    }
    out.innerHTML = h;
    if (preset) {
      // Read-only: nothing may trigger a calculation or a call.
      out.querySelectorAll("input, select, #sumRefresh").forEach((el) => { el.disabled = true; });
      bind();
      return;
    }
    bind();
    if (state.error || c?.route === "none") document.getElementById("csvBox").open = true;
  }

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
    document.querySelectorAll("select.bsel").forEach((s) => (s.onchange = () => { state.buckets[s.dataset.id] = s.value; recompute(); }));
    const pr = $("print");
    if (pr) pr.onclick = () => window.print();
    const sr = $("sumRefresh");
    if (sr) sr.onclick = async () => { sr.disabled = true; await ai.summarize(summaryBody()); refreshHealth(); };
  }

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
