// Small shared view helpers.

/**
 * Yellow warning card: one plain sentence, what to do, and the technical detail folded under
 * "Details" (HTTP status, error code, provider message). `inline` renders it inside another card.
 */
export function warnCard({ t, esc }, sentence, todo, detail, { inline = false, extra = "" } = {}) {
  const tag = inline ? "div" : "section";
  return `<${tag} class="${inline ? "warncard inline" : "card warncard"}" role="alert">
    <p class="wtitle">⚠ ${esc(sentence)}</p>
    ${todo ? `<details class="detail todo"><summary>${esc(t("what_to_do"))}</summary><p>${esc(todo)}</p></details>` : ""}
    ${extra}
    ${detail ? `<details class="detail"><summary>${esc(t("details"))}</summary><div class="mono">${esc(detail)}</div></details>` : ""}
  </${tag}>`;
}

/** Longer explanations folded under "More" (closed by default). `html` is already escaped. */
export function more({ t }, html) {
  return html ? `<details class="more"><summary>${t("more")}</summary><div class="morebody">${html}</div></details>` : "";
}

/** What to do for an error code (LLM, limits, network, store). */
export function todoFor(t, err) {
  const c = err?.code || "";
  if (["llm_not_configured", "llm_auth"].includes(c)) return t("todo_llm_config");
  if (["llm_daily_limit", "chat_daily_limit", "limit_ip", "limit_global"].includes(c)) return t("todo_limit");
  if (c === "ticket_invalid") return t("todo_restart");
  if (c.startsWith("llm_") || c === "network") return t("todo_llm_busy");
  return t("todo_retry");
}

/** "code · HTTP status · message" for the Details box. */
export function detailOf(err) {
  if (!err) return "";
  if (typeof err === "string") return err;
  return [err.code, err.httpStatus ? `HTTP ${err.httpStatus}` : "", err.message].filter(Boolean).join(" · ");
}
