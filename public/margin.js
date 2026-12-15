// Phase 2 report blocks: assumptions box, market verdicts, per-product margin lines.
// All arithmetic happens on the server (POST /api/margin); this file only renders and sends overrides.

import { more } from "./ui.js";

const MARKETS = ["US", "EU", "UK"];
// Traffic-light marks: colour plus a distinct symbol (never colour alone).
const DOT = {
  green: '<span class="dot green" aria-hidden="true">✓</span>',
  yellow: '<span class="dot yellow" aria-hidden="true">!</span>',
  red: '<span class="dot red" aria-hidden="true">✕</span>',
};

export function createMargin({ api, t, esc, onChange }) {
  const st = { overrides: { markets: {}, enabledFees: null }, result: null, loading: false, error: null, key: "" };

  const loc = () => (document.documentElement.lang === "tr" ? "tr-TR" : "en-US");
  const pct = (x) => (x == null ? "–" : new Intl.NumberFormat(loc(), { style: "percent", maximumFractionDigits: 0 }).format(x));
  const x1 = (v) => `${new Intl.NumberFormat(loc(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(v)}×`;
  const money = (v, cur) => (v == null ? "–" : new Intl.NumberFormat(loc(), { style: "currency", currency: cur, maximumFractionDigits: 2 }).format(v));

  /** Body of the last margin request (also sent to the LLM summary, so both use the same numbers). */
  function bodyFor(products, currency, markets) {
    return {
      currency,
      markets,
      products: products.map((p) => ({ id: p.id, title: p.title, price: p.price, bucket: p.bucket })),
      assumptions: st.overrides,
    };
  }

  async function compute(products, currency, markets = MARKETS) {
    if (!currency || !products?.length) { st.result = null; return; }
    const body = bodyFor(products, currency, markets);
    const key = JSON.stringify(body);
    if (key === st.key && st.result) return;
    st.loading = true; st.error = null; onChange();
    const r = await api("/api/margin", { method: "POST", headers: { "Content-Type": "application/json" }, body: key });
    st.loading = false;
    if (r.ok) { st.result = r.data; st.key = key; } else { st.error = r.data?.error?.message || r.data?.error?.code || "error"; st.result = null; }
    onChange();
  }

  function assumptionsHtml(currency, pro = false) {
    const r = st.result;
    if (!r) return st.loading ? `<section class="card"><p class="muted">${t("margin_loading")}</p></section>`
      : st.error ? `<section class="card"><p class="error">${esc(st.error)}</p></section>` : "";
    const a = r.assumptions;
    const unverified = Object.values(r.rules).some((x) => !x.verified);
    const marketRows = r.markets.map((m) => {
      const x = a.markets[m];
      return `<tr><th>${t(`market_${m}`)}</th>
        <td><input class="num" inputmode="decimal" type="number" step="0.5" min="0" data-m="${m}" data-f="shipping" value="${x.shipping.toFixed(2)}" aria-label="${t("a_shipping")} ${m}"></td>
        <td><input class="num" inputmode="decimal" type="number" step="1" min="0" data-m="${m}" data-f="cac" value="${x.cac.toFixed(2)}" aria-label="${t("a_cac")} ${m}"></td>
        <td>${x.pricesIncludeVat ? t("yes") : t("no")}</td><td>${t(`payer_${x.dutyPayer}`)}</td></tr>`;
    }).join("");
    const sens = r.sensitivity.find((s) => Math.abs(s.markup - a.markup) < 1e-9);
    return `<section class="card assumptions">
      <h2>${t("assumptions_title")}</h2>
      <p>${t("assumptions_short")}</p>
      <label for="markup">${t("a_markup")}: <strong id="markupVal">${x1(a.markup)}</strong></label>
      <input id="markup" type="range" min="1.5" max="5" step="0.1" value="${a.markup}">
      ${sens ? `<p class="sens">${esc(t("a_if_markup").replace("{x}×", x1(a.markup)))} ${r.markets.map((m) => `${t(`market_${m}`)} <strong>${pct(sens.byMarket[m])}</strong>`).join(" · ")} <span class="badge est">${t("estimate")}</span></p>` : ""}
      ${more({ t }, `<p>${t("assumptions_intro")}</p><p>${t("a_markup_help")}</p>`)}
      <details>
        <summary>${t("assumptions_all")}</summary>
        <div class="scroll"><table class="atable">
          <tr><th></th><th>${t("a_shipping")} (${esc(currency)})</th><th>${t("a_cac")} (${esc(currency)})</th><th>${t("a_vat_incl")}</th><th>${t("a_duty_payer")}</th></tr>
          ${marketRows}
        </table></div>
        <ul class="plain">
          <li>${t("a_refund")}: ${pct(a.refundRate)}</li>
          <li>${t("a_payment")}: ${new Intl.NumberFormat(loc(), { style: "percent", maximumFractionDigits: 1 }).format(a.paymentFeePct)} + ${money(a.paymentFeeFixed, currency)}</li>
          <li>${t("a_items")}: ${a.itemsPerOrder}</li>
          <li>${t("a_bucket")}</li>
          <li>${t("a_fx")}: ${Object.entries(a.fxPerUsd).filter(([k]) => k !== "USD").map(([k, v]) => `1 USD = ${new Intl.NumberFormat(loc(), { maximumFractionDigits: 4 }).format(v)} ${k}`).join(", ")}.
            <span class="muted">${a.fx?.kind === "live" ? esc(t("fx_live").replace("{source}", a.fx.source).replace("{date}", new Date(a.fx.fetchedAt).toLocaleString(loc(), { dateStyle: "medium", timeStyle: "short" }))) : esc(t("fx_fallback") + " " + a.fxNote)}</span></li>
          ${r.markets.includes("EU") ? `<li>${t("a_eu_vat")}: ${a.euVatCountry} (${pct(r.rules.EU.vatRate)})</li>` : ""}
        </ul>
        ${feesHtml(r)}
        <h3>${t("rules_title")}</h3>
        ${r.markets.map((m) => rulesHtml(r.rules[m])).join("")}
      </details>
      ${unverified ? `<p class="warn">⚠ ${t("rules_unverified_short")}</p>${more({ t }, `<p>${t("rules_unverified")}</p>`)}` : ""}
    </section>`;
  }

  function feesHtml(r) {
    const fees = r.markets.flatMap((m) => r.rules[m].optionalFees || []);
    if (!fees.length) return "";
    const on = r.assumptions.enabledFees || [];
    return `<h3>${t("fees_title")}</h3>${fees.map((f) => `
      <label class="fee"><input type="checkbox" data-fee="${esc(f.id)}" ${on.includes(f.id) ? "checked" : ""}>
        ${esc(t(`fee_${f.id}`).replace("{amount}", money(f.amount, f.currency)))}
        <span class="badge low">${t("fee_unverified")}</span>
        ${f.from ? `<span class="muted small">(${esc(t("fee_from").replace("{from}", f.from))})</span>` : ""}</label>
      <p class="muted small">${esc(f.note)}</p>`).join("")}`;
  }

  function rulesHtml(x) {
    const rule = x.lowValueRule === "flat_item_duty" ? t("rule_flat").replace("{amount}", `${x.flatItemDuty} ${x.currency}`).replace("{threshold}", `${x.lowValueThreshold} ${x.currency}`)
      : x.lowValueRule === "duty_free" ? t("rule_free").replace("{threshold}", `${x.lowValueThreshold} ${x.currency}`)
      : t("rule_none");
    return `<div class="rule"><strong>${t(`market_${x.market}`)}</strong> — ${esc(rule)} ${t("rule_vat")}: ${pct(x.vatRate)}${x.vatCountry ? ` (${x.vatCountry})` : ""}.
      <span class="badge low">${t("confidence")}: ${t(`conf_${x.confidence}`)}</span> <span class="muted">${t("checked_on")} ${esc(x.checkedOn)}</span>
      ${x.lowValueRuleEndsBy ? `<p class="warn small">⚠ ${esc(t("rule_ends_by").replace("{date}", x.lowValueRuleEndsBy))}</p>` : ""}
      <ul class="plain small">${x.sources.map((s) => `<li><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.publisher)}</a>: ${esc(s.what)}</li>`).join("")}</ul></div>`;
  }

  /** Mark plus a screen-reader label for a traffic light. */
  const dot = (l) => `${DOT[l]}<span class="sr-only">${t(`light_${l}`)}</span>`;

  function verdictHtml(currency, folded = false) {
    const r = st.result;
    if (!r) return "";
    const head = `<h2>${t("verdict_title")} <span class="badge est">${t("estimate")}</span></h2>`;
    return `${folded ? `<details class="card acc"><summary>${head}</summary>` : `<section class="card">${head}`}
      <div class="verdicts">${r.summary.map((s) => `
        <div class="verdict ${s.light}">
          <div class="vh">${DOT[s.light]} <strong>${t(`market_${s.market}`)}</strong> · ${t(`light_${s.light}`)}<span class="vcount">${dot("green")} ${s.counts.green} · ${dot("yellow")} ${s.counts.yellow} · ${dot("red")} ${s.counts.red}</span></div>
          <div class="vnums"><span>${t("v_margin")}: <strong>${pct(s.medianMargin)}</strong></span><span>${t("v_cac")}: <strong>${money(s.medianBreakEvenCac, currency)}</strong></span></div>
          ${s.extreme ? `<div class="warn">⚠ ${esc(t("extreme_n_short").replace("{n}", s.extreme))}</div>` : ""}
        </div>`).join("")}</div>
      ${more({ t }, `<p>${t("verdict_help")}</p>${r.summary.some((s) => s.extreme) ? `<p>${t("extreme_note")}</p>` : ""}`)}
      ${r.skipped.length ? `<p class="warn">${esc(t("skipped_no_price").replace("{n}", r.skipped.length))}</p>` : ""}
    ${folded ? "</details>" : "</section>"}`;
  }

  function productLines(id, currency) {
    const p = st.result?.products.find((x) => x.id === id);
    if (!p) return "";
    return `<div class="mlines">${Object.entries(p.byMarket).map(([m, x]) => `
      <div class="mline"><span>${dot(x.light)} ${t(`market_${m}`)}</span>
      <span>${t("m_margin")} <strong>${pct(x.marginAfterCac)}</strong> · ${t("m_cac")} <strong>${money(x.breakEvenCac, currency)}</strong></span></div>`).join("")}
      ${extremeNote(p)}
      <h3>${t("m_breakdown")} <span class="badge est">${t("estimate")}</span></h3>${breakdown(p, currency)}</div>`;
  }

  const isExtreme = (p) => Object.values(p?.byMarket || {}).some((x) => x.notes?.includes("assumptions_may_not_fit"));
  const extremeNote = (p) => (isExtreme(p) ? `<div class="warn">⚠ ${t("extreme_short")}</div>${more({ t }, `<p>${t("extreme_note")}</p>`)}` : "");

  function breakdown(p, currency) {
    const rows = ["grossPrice", "vat", "netRevenue", "productCost", "shipping", "duty", "paymentFee", "otherFees", "refundAllowance", "profitBeforeAds", "cac", "profitAfterCac"];
    const ms = Object.keys(p.byMarket);
    return `<div class="scroll"><table class="atable"><tr><th></th>${ms.map((m) => `<th>${m}</th>`).join("")}</tr>
      ${rows.map((k) => `<tr><th>${t(`b_${k}`)}</th>${ms.map((m) => `<td>${money(p.byMarket[m][k], currency)}</td>`).join("")}</tr>`).join("")}
      <tr><th>${t("b_duty_mode")}</th>${ms.map((m) => `<td>${t(`duty_${p.byMarket[m].dutyMode}`)}</td>`).join("")}</tr>
    </table></div><p class="muted small">${t("estimate_all")}</p>`;
  }

  /** Attach listeners after the report HTML was drawn. `recompute()` re-sends with new overrides. */
  function bind(recompute) {
    const slider = document.getElementById("markup");
    if (slider) {
      slider.oninput = () => { document.getElementById("markupVal").textContent = x1(Number(slider.value)); };
      slider.onchange = () => { st.overrides.markup = Number(slider.value); recompute(); };
    }
    document.querySelectorAll("input[data-fee]").forEach((el) => {
      el.onchange = () => {
        const cur = new Set(st.overrides.enabledFees ?? st.result?.assumptions.enabledFees ?? []);
        if (el.checked) cur.add(el.dataset.fee); else cur.delete(el.dataset.fee);
        st.overrides.enabledFees = [...cur];
        recompute();
      };
    });
    document.querySelectorAll("input.num[data-m]").forEach((el) => {
      el.onchange = () => {
        const v = Number(el.value);
        if (!Number.isFinite(v) || v < 0) return;
        const m = el.dataset.m;
        st.overrides.markets[m] = { ...(st.overrides.markets[m] || {}), [el.dataset.f]: v };
        recompute();
      };
    });
  }

  function reset() { st.overrides = { markets: {}, enabledFees: null }; st.result = null; st.key = ""; st.error = null; }

  /** Compact per-market cells for the pro table. */
  function cells(id, markets, currency) {
    const p = st.result?.products.find((x) => x.id === id);
    return markets.map((m) => {
      const x = p?.byMarket[m];
      return x ? `<td class="c-${x.light}">${dot(x.light)} ${pct(x.marginAfterCac)}${x.notes?.includes("assumptions_may_not_fit") ? ` <span title="${esc(t("extreme_note"))}">⚠</span>` : ""}</td><td>${money(x.breakEvenCac, currency)}</td>` : "<td>–</td><td>–</td>";
    }).join("");
  }

  /** Worst margin of a product across the shown markets (for sorting); null when unknown. */
  function worstMargin(id) {
    const p = st.result?.products.find((x) => x.id === id);
    if (!p) return null;
    const ms = Object.values(p.byMarket).map((x) => x.marginAfterCac).filter((x) => x != null);
    return ms.length ? Math.min(...ms) : null;
  }

  /** Worst traffic light of a product across the shown markets (red > yellow > green). */
  function worstLight(id) {
    const p = st.result?.products.find((x) => x.id === id);
    if (!p) return null;
    const ls = Object.values(p.byMarket).map((x) => x.light);
    return ls.includes("red") ? "red" : ls.includes("yellow") ? "yellow" : ls.length ? "green" : null;
  }

  function lights(id) {
    const p = st.result?.products.find((x) => x.id === id);
    return p ? Object.entries(p.byMarket).map(([m, x]) => `<span class="lt">${dot(x.light)} ${t(`market_${m}`)} ${pct(x.marginAfterCac)}</span>`).join("") + extremeNote(p) : "";
  }

  return { compute, bodyFor, assumptionsHtml, verdictHtml, productLines, cells, worstMargin, worstLight, lights, bind, reset, state: st, pct, money, DOT, dot };
}

export { MARKETS };
