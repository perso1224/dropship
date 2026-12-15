// Sample report: a finished report of a MADE-UP store from static files (/demo/sample.json, /i18n.json).
// No API, store or AI call: the api function below refuses every request without touching the network.
import { mountReport } from "./report.js";

const LANG_KEY = "src_lang";
let lang = localStorage.getItem(LANG_KEY) || "tr";
const [STR, preset] = await Promise.all([
  fetch("/i18n.json").then((r) => r.json()),
  fetch("/demo/sample.json").then((r) => r.json()),
]);
const t = (k) => (STR[lang] && STR[lang][k]) || (STR.en && STR.en[k]) || k;
const getLang = () => lang;
const api = async () => ({ ok: false, status: 0, data: { error: { code: "sample_readonly", message: t("sample_readonly") } } });

const renderers = [];
mountReport({ api, t, getLang, onRender: (fn) => renderers.push(fn), refreshHealth: async () => ({ ok: true }), preset });

function render() {
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = t(el.dataset.i18n)));
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => el.setAttribute("aria-label", t(el.dataset.i18nAria)));
  document.querySelectorAll("button.lang").forEach((b) => { b.classList.toggle("on", b.dataset.lang === lang); b.setAttribute("aria-pressed", String(b.dataset.lang === lang)); });
  document.title = t("sample_page_title");
  renderers.forEach((fn) => fn());
}
document.querySelectorAll("button.lang").forEach((b) => (b.onclick = () => { lang = b.dataset.lang; localStorage.setItem(LANG_KEY, lang); render(); }));
render();
