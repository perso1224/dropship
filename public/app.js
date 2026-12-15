// Store Potential Check — phone-first single page. Plain ES module, no build step.
import { mountReport } from "./report.js";

const $ = (id) => document.getElementById(id);
const CODE_KEY = "src_code";
const LANG_KEY = "src_lang";

let STR = {};
let lang = localStorage.getItem(LANG_KEY) || "tr";
export const t = (k) => (STR[lang] && STR[lang][k]) || (STR.en && STR.en[k]) || k;
export const getLang = () => lang;

/** fetch wrapper that adds the access code and returns {ok, status, data}. */
export async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}), "X-Access-Code": localStorage.getItem(CODE_KEY) || "" };
  let r;
  try {
    r = await fetch(path, { ...opts, headers });
  } catch {
    return { ok: false, status: 0, data: { error: { code: "network" } } };
  }
  let data = {};
  const raw = await r.text();
  try { data = JSON.parse(raw); } catch {
    // Not our JSON (e.g. a Cloudflare error page such as "exceeded CPU" 1102): keep the real cause.
    const title = (raw.match(/<title>([^<]*)<\/title>/i) || [])[1] || raw.slice(0, 120);
    data = { ok: false, error: { code: `http_${r.status}`, message: `HTTP ${r.status}: ${title.trim()}` } };
  }
  if (r.status === 401) showLogin(t("code_wrong"));
  return { ok: r.ok && data.ok !== false, status: r.status, data };
}

const renderers = [];
export function onRender(fn) { renderers.push(fn); }

function render() {
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n)));
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => el.setAttribute("aria-label", t(el.dataset.i18nAria)));
  document.querySelectorAll("button.lang").forEach((b) => { b.classList.toggle("on", b.dataset.lang === lang); b.setAttribute("aria-pressed", String(b.dataset.lang === lang)); });
  document.title = t("app_title");
  renderStatus();
  renderers.forEach((fn) => fn());
}

let health = null;
function renderStatus() {
  if (!health || !$("status")) return;
  const parts = [`${t("status_llm")}: ${health.llmPrimaryConfigured ? t("configured") : t("not_configured")}${health.llmFallbackConfigured ? ` (+${t("fallback")})` : ""}`];
  if (health.llmToday && health.llmToday.used != null) parts.push(`${t("llm_today")}: ${health.llmToday.used}/${health.llmToday.limit}`);
  if (health.limitsEnabled) {
    const u = health.usage;
    parts.push(`${t("limits")}: ${u.usedIp}/${u.limits.perIpPerDay}`);
  } else parts.push(t("limits_off"));
  if (health.demoMode) parts.push(t("demo_mode"));
  const el = $("status");
  if (el) el.textContent = parts.join(" · ");
}

export async function refreshHealth() {
  const r = await api("/api/health");
  if (r.ok) { health = r.data; renderStatus(); }
  return r;
}

/** Login screen: no tab bar and no view switch. */
function setLocked(locked) {
  $("app").hidden = locked;
  $("login").hidden = !locked;
  $("tabbar").hidden = locked;
  $("viewSlot").hidden = locked;
}

function showLogin(msg = "") {
  setLocked(true);
  $("loginMsg").textContent = msg;
}

async function tryEnter() {
  const r = await refreshHealth();
  if (r.ok) { setLocked(false); return; }
  const code = r.data?.error?.code;
  showLogin(code === "access_not_configured" ? t("code_not_configured")
    : code === "network" ? t("network_error")
    : localStorage.getItem(CODE_KEY) ? t("code_wrong") : "");
}

$("loginForm").addEventListener("submit", (e) => {
  e.preventDefault();
  localStorage.setItem(CODE_KEY, $("code").value.trim());
  tryEnter();
});
document.addEventListener("click", (e) => {
  if (e.target.closest?.("#logout")) { localStorage.removeItem(CODE_KEY); showLogin(); }
});
document.querySelectorAll("button.lang").forEach((b) => (b.onclick = () => { lang = b.dataset.lang; localStorage.setItem(LANG_KEY, lang); render(); }));

STR = await (await fetch("/i18n.json")).json();
mountReport({ api, t, getLang, onRender, refreshHealth });
render();
if (localStorage.getItem(CODE_KEY)) tryEnter(); else showLogin();
