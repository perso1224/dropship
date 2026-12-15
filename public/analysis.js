// Phase 4: LLM results in the report — customs buckets, risky claims, GPSR checklist, top problems.
// The browser only orchestrates calls and renders; validation happens on the server.

const BATCH = 5;
const SEV_ICON = { high: "🔴", medium: "🟡", low: "🔵" };

export function createAnalysis({ api, t, esc, onChange }) {
  const st = {
    byId: {}, done: 0, total: 0, running: false, error: null, notices: [], provider: null, model: null, cachedBatches: 0,
    summary: null, summaryKey: "", summaryError: null, summaryRunning: false, llmToday: null,
  };
  const fmt = (k, vars) => Object.entries(vars).reduce((s, [a, b]) => s.split(`{${a}}`).join(b), t(k));

  function reset() {
    Object.assign(st, { byId: {}, done: 0, total: 0, running: false, error: null, notices: [], provider: null, model: null, cachedBatches: 0, summary: null, summaryKey: "", summaryError: null, summaryRunning: false });
  }

  /** Analyse products in batches of 5, one after another; `onBatch` runs after each batch (partial results). */
  async function run(products, ticket, lang, onBatch) {
    const list = products.map((p) => ({ id: p.id, title: p.title, description: p.description || "", productType: p.productType, vendor: p.vendor, tags: p.tags || [] }));
    st.total = Math.ceil(list.length / BATCH); st.done = 0; st.running = true; st.error = null;
    onChange();
    for (let i = 0; i < list.length; i += BATCH) {
      const r = await api("/api/llm/analyze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket, lang, products: list.slice(i, i + BATCH) }) });
      if (!r.ok) {
        st.error = r.data?.error || { code: "generic" };
        // A missing provider or a spent limit will fail every batch the same way: stop early.
        if (["llm_not_configured", "llm_daily_limit", "limit_ip", "limit_global", "ticket_invalid"].includes(st.error.code)) break;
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
    const r = await api("/api/llm/summary", { method: "POST", headers: { "Content-Type": "application/json" }, body: key });
    st.summaryRunning = false;
    if (r.ok) { st.summary = r.data.problems; st.summaryKey = key; if (r.data.llmToday) st.llmToday = r.data.llmToday; }
    else st.summaryError = r.data?.error || { code: "generic" };
    onChange();
  }

  // ---------- rendering ----------
  const PRES = { present: "✔", missing: "✖", unclear: "?" };

  function errLine(e) {
    const k = `reason_${e.code}`;
    return t(k) !== k ? t(k) : `${t("ai_failed")} (${e.code})`;
  }

  function statusLine() {
    if (st.running) return `<p class="muted">⏳ ${esc(fmt("ai_running", { done: st.done, total: st.total }))}</p>`;
    const out = [];
    if (st.error) out.push(`<p class="warn">⚠ ${esc(errLine(st.error))} ${esc(t("ai_partial"))}</p>`);
    if (st.notices.includes("fallback")) out.push(`<p class="muted small">ℹ ${esc(t("ai_fallback_used"))}</p>`);
    return out.join("");
  }

  /** Top problems: the LLM summary when we have it, otherwise rule-based lines from the engine numbers. */
  function problemsHtml(fallback, stale, canRefresh) {
    let body;
    if (st.summaryRunning) body = `<p class="muted">⏳ ${t("ai_summary_running")}</p>`;
    else if (st.summary) {
      body = `<ol class="problems">${st.summary.map((p) => `<li><strong>${SEV_ICON[p.severity] || ""} ${esc(p.title)}</strong><br>${esc(p.text)}</li>`).join("")}</ol>
        <p class="muted small">${t("ai_summary_note")}</p>`;
      if (stale) body += `<p class="warn small">${t("ai_summary_stale")}</p>${canRefresh ? `<button type="button" class="ghost" id="sumRefresh">${t("ai_summary_refresh")}</button>` : ""}`;
    } else {
      body = `<ol class="problems">${fallback.map((p) => `<li><strong>${SEV_ICON[p.severity]} ${esc(p.title)}</strong><br>${esc(p.text)}</li>`).join("")}</ol>
        <p class="muted small">${st.summaryError ? `${esc(errLine(st.summaryError))} ` : ""}${t("problems_rule_based")}</p>`;
    }
    return `<section class="card"><h2>${t("problems_title")}</h2>${body}</section>`;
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
      return st.error ? `<section class="card"><h2>${t("risks_title")}</h2>${statusLine()}</section>` : "";
    }
    const c = counts(products);
    const flagged = rs.filter((x) => x.r.claims.length).sort((a, b) => b.r.claims.length - a.r.claims.length);
    const shown = pro ? flagged : flagged.slice(0, 5);
    return `<section class="card"><h2>${t("risks_title")} <span class="badge">${t("ai_badge")}</span></h2>
      ${statusLine()}
      <p>${esc(fmt("risks_claims", { n: c.withClaims, total: c.analysed, claims: c.claimsTotal }))}</p>
      <p>${esc(fmt("risks_gpsr", { n: c.missingEuResponsiblePerson, total: c.analysed }))}</p>
      ${shown.map(({ p, r }) => `<div class="product"><div class="t">${esc(p.title)}</div>${claimsList(r, pro ? 5 : 2)}</div>`).join("")}
      ${!pro && flagged.length > shown.length ? `<p class="muted small">${esc(fmt("risks_more", { n: flagged.length - shown.length }))}</p>` : ""}
      <p class="muted small">${t("gpsr_disclaimer")}</p>
    </section>`;
  }

  return { st, reset, run, counts, summarize, statusLine, problemsHtml, risksCard, claimsList, gpsrLine, result: (id) => st.byId[id] };
}
