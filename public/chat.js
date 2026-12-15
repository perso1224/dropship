// Report chat: floating button + small bottom panel. Questions about the open report only.
// The server recomputes the report and fills every number from the margin engine; the model writes none.
// Sample report: ready answers from /demo/sample.json, never an API call.
import { detailOf, todoFor } from "./ui.js";

const DEVICE_KEY = "src_device";
const PRESETS = [["why_red", "chat_q_why_red"], ["raise_margin", "chat_q_raise"], ["risk_meaning", "chat_q_risk"]];
const ICON_CHAT = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1.1-4.6A8 8 0 1 1 21 12z"/><path d="M8.5 10.5h7M8.5 13.5h4"/></svg>';
const ICON_SEND = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 12h15M13 6l6 6-6 6"/></svg>';

/** Random id kept on this phone; the server stores only its daily hash. */
function deviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id || !/^[A-Za-z0-9-]{8,64}$/.test(id)) {
    id = crypto.randomUUID ? crypto.randomUUID() : [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

/**
 * `body()` returns the report context (ticket, currency, products, assumptions, counts, claims).
 * `outside()` lists the elements made inert while the panel is open.
 */
export function createChat({ api, t, esc, getLang, preset = null, body, outside, onAnswer = () => {} }) {
  const fmt = (k, vars) => Object.entries(vars).reduce((s, [a, b]) => s.split(`{${a}}`).join(b), t(k));

  const fab = document.createElement("button");
  fab.type = "button"; fab.id = "chatFab"; fab.className = "fab no-print"; fab.hidden = true;
  fab.setAttribute("aria-haspopup", "dialog");
  fab.innerHTML = ICON_CHAT;
  document.body.appendChild(fab);

  const dlg = document.createElement("div");
  dlg.id = "chat"; dlg.className = "sheet chat no-print"; dlg.hidden = true;
  dlg.innerHTML = `<div class="sheet-backdrop" data-close></div>
    <section class="sheet-panel chat-panel" role="dialog" aria-modal="true" aria-labelledby="chatTitle">
      <div class="sheet-grab" aria-hidden="true"></div>
      <div class="sheet-head"><h2 id="chatTitle"></h2><button type="button" class="close" data-close>✕</button></div>
      <div class="chat-log" id="chatLog" role="log" aria-live="polite" tabindex="-1"></div>
      <div class="chat-presets" role="group">${PRESETS.map(([k]) => `<button type="button" class="secondary chip" data-q="${k}"></button>`).join("")}</div>
      <form class="chat-form" id="chatForm">
        <label for="chatInput" class="sr-only" id="chatInputLabel"></label>
        <input id="chatInput" type="text" maxlength="300" autocomplete="off" enterkeyhint="send">
        <button type="submit" class="primary send" id="chatSend">${ICON_SEND}</button>
      </form>
      <p class="muted chat-foot" id="chatFoot"></p>
    </section>`;
  document.body.appendChild(dlg);
  const $ = (sel) => dlg.querySelector(sel);

  let msgs = []; // {role: "user"|"bot"|"warn", text, todo?, detail?, est?}
  let busy = false;
  let used = null;
  let limit = 5;
  let limited = false;
  let shown = 0;
  let wanted = false;

  // Keep the button just above the bottom tab bar, whatever its height (text size, safe area).
  const bar = document.getElementById("tabbar");
  const place = () => document.documentElement.style.setProperty("--tabbar-h", `${bar && !bar.hidden ? bar.offsetHeight : 0}px`);
  if (bar && "ResizeObserver" in window) new ResizeObserver(place).observe(bar);
  window.addEventListener("resize", place);

  function bubble(m) {
    if (m.role === "user") return `<div class="msg user"><span class="sr-only">${t("chat_you")}: </span>${esc(m.text)}</div>`;
    if (m.role === "warn") return `<div class="msg warn" role="alert"><span aria-hidden="true">⚠</span> ${esc(m.text)}${m.todo ? `<br><span>${esc(m.todo)}</span>` : ""}${m.detail ? `<details class="detail"><summary>${t("details")}</summary><div class="mono">${esc(m.detail)}</div></details>` : ""}</div>`;
    return `<div class="msg bot"><span class="sr-only">${t("chat_bot")}: </span>${esc(m.text)}${m.est ? ` <span class="badge est">${t("estimate")}</span>` : ""}</div>`;
  }

  function render() {
    $("#chatTitle").textContent = t("chat_title");
    $(".close").setAttribute("aria-label", t("close"));
    $(".chat-presets").setAttribute("aria-label", t("chat_presets"));
    dlg.querySelectorAll("[data-q]").forEach((b) => {
      const label = t(PRESETS.find(([k]) => k === b.dataset.q)[1]);
      b.textContent = label; b.setAttribute("aria-label", label);
      b.disabled = busy || limited;
    });
    const input = $("#chatInput");
    $("#chatInputLabel").textContent = t("chat_input_label");
    input.placeholder = preset ? t("chat_sample_only") : t("chat_placeholder");
    input.disabled = Boolean(preset) || busy || limited;
    const send = $("#chatSend");
    send.setAttribute("aria-label", t("chat_send"));
    send.disabled = Boolean(preset) || busy || limited;
    $("#chatFoot").textContent = preset ? t("chat_sample_note")
      : limited ? t("chat_limit")
      : used != null ? fmt("chat_left", { n: Math.max(0, limit - used) }) : t("chat_foot");
    const log = $("#chatLog");
    log.innerHTML = `<div class="msg bot intro">${esc(t("chat_intro"))}</div>${msgs.map(bubble).join("")}${busy ? `<div class="msg bot typing"><span aria-hidden="true">⏳</span> ${t("chat_thinking")}</div>` : ""}`;
    const count = msgs.length + (busy ? 1 : 0);
    if (count !== shown) { shown = count; log.scrollTop = log.scrollHeight; }
    fab.setAttribute("aria-label", t("chat_open"));
    fab.hidden = !wanted || !dlg.hidden;
    document.body.classList.toggle("has-fab", wanted);
    place();
  }

  async function ask(q, key = null) {
    if (busy || limited || !q) return;
    msgs.push({ role: "user", text: q });
    if (preset) {
      const a = key && preset.chat?.[getLang()]?.[key];
      msgs.push(a ? { role: "bot", text: a, est: true } : { role: "warn", text: t("chat_sample_only") });
      render();
      return;
    }
    busy = true; render();
    const r = await api("/api/llm/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body(), lang: getLang(), question: q, device: deviceId() }) });
    busy = false;
    if (r.ok) {
      msgs.push({ role: "bot", text: r.data.answer, est: r.data.onTopic });
      if (r.data.chat) { used = r.data.chat.used; limit = r.data.chat.limit; limited = used != null && used >= limit; }
    } else {
      const e = r.data?.error || { code: `http_${r.status}` };
      if (e.code === "chat_daily_limit") { limited = true; used = e.chat?.used ?? limit; msgs.push({ role: "warn", text: t("chat_limit") }); }
      else msgs.push({ role: "warn", text: t("chat_error"), todo: todoFor(t, e), detail: detailOf(e) });
    }
    render();
    // Keep focus inside the panel when the pressed button became disabled (limit reached).
    if (!dlg.contains(document.activeElement) || document.activeElement.disabled) $("#chatLog").focus();
    onAnswer();
  }

  function open() {
    dlg.hidden = false;
    outside().forEach((el) => (el.inert = true));
    fab.hidden = true;
    render();
    requestAnimationFrame(() => dlg.classList.add("open"));
    (dlg.querySelector("[data-q]:not(:disabled)") || $(".close")).focus();
  }
  function close() {
    if (dlg.hidden) return;
    dlg.classList.remove("open");
    dlg.hidden = true;
    outside().forEach((el) => (el.inert = false));
    render();
    if (!fab.hidden) fab.focus();
  }

  fab.onclick = open;
  dlg.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) close();
    const b = e.target.closest("[data-q]");
    if (b) ask(t(PRESETS.find(([k]) => k === b.dataset.q)[1]), b.dataset.q);
  });
  $("#chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("#chatInput");
    const q = input.value.trim();
    if (!q) return;
    input.value = "";
    ask(q.slice(0, 300));
  });
  // On the document: a disabled button can drop focus out of the panel while it is open.
  document.addEventListener("keydown", (e) => {
    if (dlg.hidden) return;
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key !== "Tab") return;
    const f = [...dlg.querySelectorAll("button, summary, input")].filter((x) => !x.disabled && x.offsetParent);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  });

  return {
    render,
    /** Show the button (report ready, not on the Analyze tab, no other panel open). */
    setVisible(v) { if (wanted !== v) { wanted = v; if (!v) close(); render(); } },
    /** New report: new conversation (the daily count stays). */
    reset() { msgs = []; busy = false; shown = 0; close(); render(); },
    close,
  };
}
