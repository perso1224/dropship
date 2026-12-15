// Phase 4: LLM results in the report — customs buckets, risky claims, GPSR checklist, top problems.
// The browser only orchestrates calls and renders; validation happens on the server.

import { detailOf, more, todoFor, warnCard } from "./ui.js";

const BATCH = 5;
const PAUSE_MS = 1200;   // between batches: stay under free-tier requests-per-minute limits
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Worth one more try after a pause (the server already retried once quickly). */
const retryable = (e) => ["llm_rate_limited", "llm_timeout", "llm_network", "llm_bad_response", "llm_invalid_output", "network"].includes(e?.code)
  || (e?.code === "llm_http" && (e.httpStatus === 429 || e.httpStatus >= 500));
const STOP = ["llm_not_configured", "llm_daily_limit", "llm_auth", "limit_ip", "limit_global", "ticket_invalid"];

export function createAnalysis({ api, t, esc, onChange }) {
  const st = {
    byId: {}, done: 0, total: 0, running: false, error: null, failures: [], notices: [], provider: null, model: null, cachedBatches: 0,
    summary: null, summaryKey: "", summaryError: null, summaryRunning: false, llmToday: null,
  };
  const fmt = (k, vars) => Object.entries(vars).reduce((s, [a, b]) => s.split(`{${a}}`).join(b), t(k));

  function reset() {
    Object.assign(st, { byId: {}, done: 0, total: 0, running: false, error: null, failures: [], notices: [], provider: null, model: null, cachedBatches: 0, summary: null, summaryKey: "", summaryError: null, summaryRunning: false });
  }

  /** Analyse products in batches of 5, one after another; `onBatch` runs after each batch (partial results). */
  async function run(products, ticket, lang, onBatch) {
    const list = products.map((p) => ({ id: p.id, title: p.title, description: p.description || "", productType: p.productType, vendor: p.vendor, tags: p.tags || [] }));
    st.total = Math.ceil(list.length / BATCH); st.done = 0; st.running = true; st.error = null;
    onChange();
    const post = (batch) => api("/api/llm/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket, lang, products: batch }) });
    for (let i = 0; i < list.length; i += BATCH) {
      if (i > 0) await sleep(PAUSE_MS);
      const batch = list.slice(i, i + BATCH);
      let r = await post(batch);
      if (!r.ok && retryable(r.data?.error)) {
        // Rate limit or a busy model: wait longer, then one more try for this batch.
        st.notices.push(`retry:${st.done + 1}`);
        onChange();
        await sleep(r.data.error.code === "llm_rate_limited" || r.data.error.httpStatus === 429 ? 8000 : 4000);
        r = await post(batch);
      }
      if (!r.ok) {
        st.error = r.data?.error || { code: "generic" };
        st.failures.push({ batch: st.done + 1, ...st.error });
        // A missing provider, a refused key or a spent limit fails every batch the same way: stop early.
        if (STOP.includes(st.error.code)) { st.done = st.total; break; }
      } else {
        for (const x of r.data.results) st.byId[x.id] = x;
        st.provider = r.data.provider; st.model = r.data.model;
        if (r.data.cached) st.cachedBatches++;
        if (r.data.llmToday) st.llmToday = r.data.llmToday;
        for (const n of r.data.notices || []) if (!st.notices.includes(n)) st.notices.push(n);
        if (r.data.fellBack && !st.notices.includes("fallback")) st.notices.unshift("fallback");
      }
      st.done++;
      onChange();
      await onBatch();
    }
    st.running = false;
    onChange();
  }

  /** Counts sent to the summary (the server turns them into facts). */
  function counts(products) {
    const rs = products.map((p) => st.byId[p.id]).filter(Boolean);
    const byCategory = {};
    for (const r of rs) for (const c of r.claims) byCategory[c.category] = (byCategory[c.category] || 0) + 1;
    return {
      analysed: rs.length,
      withClaims: rs.filter((r) => r.claims.length).length,
      claimsTotal: rs.reduce((s, r) => s + r.claims.length, 0),
      byCategory,
      missingEuResponsiblePerson: rs.filter((r) => r.gpsr.euResponsiblePerson !== "present").length,
      missingManufacturer: rs.filter((r) => r.gpsr.manufacturer !== "present").length,
    };
  }

  async function summarize(body) {
    const key = JSON.stringify(body);
    st.summaryRunning = true; st.summaryError = null; onChange();
    const post = () => api("/api/llm/summary", { method: "POST", headers: { "Content-Type": "application/json" }, body: key });
    let r = await post();
    if (!r.ok && retryable(r.data?.error)) {
      await sleep(r.data.error.code === "llm_rate_limited" || r.data.error.httpStatus === 429 ? 8000 : 4000);
      r = await post();
    }
    st.summaryRunning = false;
    if (r.ok) { st.summary = r.data.problems; st.summaryKey = key; if (r.data.llmToday) st.llmToday = r.data.llmToday; }
    else st.summaryError = r.data?.error || { code: "generic" };
    onChange();
  }

  // ---------- rendering ----------
  const PRES = { present: "✔", missing: "✖", unclear: "?" };

  /** Translated reason plus the real cause: HTTP status and the provider's own message. */
  function errLine(e) {
    const k = `reason_${e.code}`;
    const base = t(k) !== k ? t(k) : `${t("ai_failed")} (${e.code})`;
    return e.httpStatus ? `${base} [HTTP ${e.httpStatus}]` : base;
  }

  function statusLine() {
    if (st.running) {
      const retrying = st.notices.some((n) => n === `retry:${st.done + 1}`);
      return `<p class="muted">⏳ ${esc(fmt("ai_running", { done: st.done, total: st.total }))}${retrying ? ` · ${esc(t("ai_retrying"))}` : ""}</p>`;
    }
    return st.notices.includes("fallback") ? `<p class="muted">ℹ ${esc(t("ai_fallback_used"))}</p>` : "";
  }

  /** Yellow card when one or more AI batches failed: one sentence, what to do, details per batch. */
  function failureCard() {
    if (st.running || !st.failures.length) return "";
    const analysed = Object.keys(st.byId).length;
    const last = st.failures[st.failures.length - 1];
    const detail = st.failures.map((f) => `${fmt("ai_batch_failed", { batch: f.batch, total: st.total })}: ${errLine(f)} — ${detailOf(f)}`).join("\n");
    return warnCard({ t, esc }, fmt("ai_failed_sentence", { n: analysed }), `${todoFor(t, last)} ${t("ai_partial")}`, detail);
  }

  /** One line per problem (icon + title); the explanation opens on tap. */
  const SEV = { high: ["red", "!!"], medium: ["yellow", "!"], low: ["blue", "i"] };
  const sevMark = (s) => (SEV[s] ? `<span class="dot ${SEV[s][0]}" aria-hidden="true">${SEV[s][1]}</span><span class="sr-only">${t(`risk_${s}`)}: </span>` : "");
  const problemList = (ps) => `<ol class="problems">${ps.map((p) => `<li><details><summary>${sevMark(p.severity)} ${esc(p.title)}</summary><p>${esc(p.text)}</p></details></li>`).join("")}</ol>`;

  /** Top problems: the LLM summary when we have it, otherwise rule-based lines from the engine numbers. */
  function problemsHtml(fallback, stale, canRefresh, folded = false) {
    let body;
    if (st.summaryRunning) body = `<p class="muted">⏳ ${t("ai_summary_running")}</p>`;
    else if (st.summary) {
      body = `${problemList(st.summary)}${more({ t }, `<p>${t("ai_summary_note")}</p>`)}`;
      if (stale) body += `<p class="warn">${t("ai_summary_stale")}</p>${canRefresh ? `<button type="button" class="secondary" id="sumRefresh" aria-label="${esc(t("ai_summary_refresh"))}">${t("ai_summary_refresh")}</button>` : ""}`;
    } else {
      body = `${problemList(fallback)}${more({ t }, `<p>${t("problems_rule_based")}</p>`)}
        ${st.summaryError ? warnCard({ t, esc }, `${t("ai_summary_failed")}: ${errLine(st.summaryError)}`, todoFor(t, st.summaryError), detailOf(st.summaryError),
          { inline: true, extra: canRefresh ? `<button type="button" class="secondary" id="sumRefresh" aria-label="${esc(t("ai_summary_retry"))}">${t("ai_summary_retry")}</button>` : "" }) : ""}`;
    }
    return folded ? `<details class="card acc"><summary><h2>${t("problems_title")}</h2></summary>${body}</details>`
      : `<section class="card"><h2>${t("problems_title")}</h2>${body}</section>`;
  }

  function claimsList(r, max = 5) {
    if (!r?.claims.length) return "";
    return `<ul class="claims">${r.claims.slice(0, max).map((c) => `<li><span class="badge low">${esc(t(`claim_${c.category}`))}</span> <q>${esc(c.quote)}</q>
      <div class="muted small">${esc(c.why)}</div><div class="small">→ ${esc(c.safer)}</div></li>`).join("")}</ul>`;
  }

  function gpsrLine(r) {
    if (!r) return "";
    const g = r.gpsr;
    const item = (k, v) => `<span class="g ${v}">${PRES[v] || "–"} ${esc(t(`gpsr_${k}`))}</span>`;
    return `<div class="gpsr">${item("manufacturer", g.manufacturer)}${item("address", g.manufacturerAddress)}${item("eu_rp", g.euResponsiblePerson)}${item("safety", g.safetyWarnings)}${g.ageWarning !== "not_relevant" ? item("age", g.ageWarning) : ""}</div>`;
  }

  /** Risk card: store-level counts, plus every flagged product (pro) or the 5 most flagged (simple). */
  function risksCard(products, pro) {
    const rs = products.map((p) => ({ p, r: st.byId[p.id] })).filter((x) => x.r);
    if (!rs.length) {
      if (st.running) return `<section class="card"><h2>${t("risks_title")}</h2>${statusLine()}</section>`;
      return `<section class="card"><h2>${t("risks_title")}</h2><p class="muted">${t(st.failures.length ? "risks_none_failed" : "risks_none")}</p></section>`;
    }
    const c = counts(products);
    const flagged = rs.filter((x) => x.r.claims.length).sort((a, b) => b.r.claims.length - a.r.claims.length);
    const shown = pro ? flagged : flagged.slice(0, 5);
    return `<section class="card"><h2>${t("risks_title")} <span class="badge">${t("ai_badge")}</span></h2>
      ${statusLine()}
      <p>${esc(fmt("risks_claims", { n: c.withClaims, total: c.analysed, claims: c.claimsTotal }))}</p>
      ${shown.map(({ p, r }) => `<details class="product"><summary><span class="pname">${esc(p.title)}</span> <span class="badge low">${r.claims.length}</span></summary>${claimsList(r, pro ? 5 : 2)}</details>`).join("")}
      ${more({ t }, `<p>${esc(fmt("risks_gpsr", { n: c.missingEuResponsiblePerson, total: c.analysed }))}</p>${!pro && flagged.length > shown.length ? `<p>${esc(fmt("risks_more", { n: flagged.length - shown.length }))}</p>` : ""}<p>${t("gpsr_disclaimer")}</p>`)}
    </section>`;
  }

  return { st, reset, run, errLine, failureCard, counts, summarize, statusLine, problemsHtml, risksCard, claimsList, gpsrLine, result: (id) => st.byId[id] };
}
