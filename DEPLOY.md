# DEPLOY — one Cloudflare Worker, from a phone

The app is **one Worker named `dropship`**. It serves the static files in `public/` and the `/api/*` routes.
Everything is in [`wrangler.jsonc`](wrangler.jsonc): Worker name, static assets, and the KV binding for daily limits.
Cloudflare builds it from GitHub with **`npx wrangler deploy`**. There is no build command.

Everything below works from a phone browser. No computer, no terminal.
Tip: the Cloudflare dashboard is easier in landscape or with the browser's **Desktop site** option on.

> Menu names were written on 2026-12-15 without access to Cloudflare's docs. If a label differs slightly, pick
> the closest match; the order of steps stays the same.
> **Do not touch the existing `cupped-updates` project.** This app is a separate Worker called `dropship`.

## 0. What you need
- Access to the GitHub repo `perso1224/dropship`. The GitHub app is handy for checking tests.
- A free Cloudflare account.
- An **access code**: 12+ random characters, e.g. three random words joined with dashes plus a number.
- From Phase 3: free API keys for Gemini (Google AI Studio → *Get API key*) and Groq (console.groq.com → *API Keys*).

## 1. Create the Worker from the GitHub repo
1. Cloudflare dashboard → **Workers & Pages** (or **Compute → Workers**) → **Create application** → **Import a repository** (Continue with GitHub).
2. If asked, allow the Cloudflare GitHub app for **Only select repositories** → `perso1224/dropship`.
3. Select `perso1224/dropship` and fill in:

| Field | Value |
|---|---|
| Project name | **`dropship`** (must match `"name"` in `wrangler.jsonc`) |
| Build command | *(leave empty)* |
| Deploy command | `npx wrangler deploy` |
| Non-production branch deploy command | leave the default (`npx wrangler versions upload`) |
| Path / root directory | `/` *(leave empty)* |
| Production branch | `claude/beautiful-brown-2w8lrn` (the repo's default branch; it should be pre-selected) |

4. Tap **Create and deploy** (or **Deploy**). The first build takes 1–3 minutes. Cloudflare installs the packages, Wrangler bundles the TypeScript, and on the first deploy it **creates the KV namespace automatically** (named like `dropship-usage-kv`) and connects it.
5. When it finishes, the address is shown: `https://dropship.<your-subdomain>.workers.dev`.
   Opening it now shows the code screen, but no code works until step 2.

## 2. Add secrets
Where: Cloudflare dashboard → **Workers & Pages** → `dropship` → **Settings** → **Variables and Secrets** → **+ Add**.
For every row below: **Type = Secret**, **Variable name** exactly as written (capital letters, underscores), **Value**, then **Deploy** / **Save**.
Saving applies at once; no redeploy is needed. A secret is never shown again, never in the repo and never sent to the browser.
`wrangler.jsonc` has `"keep_vars": true`, so later deploys from GitHub keep these values.

### 2a. Access code (required)
| Variable name | Value |
|---|---|
| `ACCESS_CODE` | your access code, 12+ random characters (letters and digits) |

### 2b. LLM — Gemini (primary, needed for Phase 3)
**Get the key on the phone:**
1. Open **aistudio.google.com** in the phone browser and sign in with a Google account.
2. Tap the menu → **Get API key** → **Create API key** (accept the terms, pick or create a project).
3. Tap **Copy** next to the new key. It is a long text that starts with `AIza`. Do not paste it anywhere except Cloudflare.

**Add these 3 secrets (all three are needed; with one missing the LLM is "not configured"):**
| Variable name | Value | Note |
|---|---|---|
| `LLM_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai` | Gemini's OpenAI-compatible address. Checked 2026-12-15: it answers and asks for a key. Without `/chat/completions` at the end. |
| `LLM_API_KEY` | the key you copied (`AIza…`) | |
| `LLM_MODEL` | `gemini-3.5-flash-lite` | Verified by the owner on the live site (2026-12-15): 5/5 valid JSON on the self-test. If Google retires it, open the model list in AI Studio and use the exact name of a current free **Flash-Lite** or **Flash** model. |

Tips for typing on the phone: paste values with no space or line break before or after; check that auto-capitalisation did not change the first letter.

### 2c. LLM — Groq (fallback, optional, add later)
Leave these out for now. The app runs with Gemini alone; when Gemini is rate-limited the report then shows the error instead of switching.
When you have a Groq key (console.groq.com → **API Keys** → **Create API Key**, starts with `gsk_`), add the same three secrets with the `FALLBACK` names:

| Variable name | Value |
|---|---|
| `LLM_FALLBACK_BASE_URL` | `https://api.groq.com/openai/v1` |
| `LLM_FALLBACK_API_KEY` | your Groq key (`gsk_…`) |
| `LLM_FALLBACK_MODEL` | `llama-3.3-70b-versatile` (not verified; if the test says "model not found", pick a current model from the Groq console) |

### 2d. Optional plain settings (Type = **Text**, not Secret)
`LIMIT_PER_IP_PER_DAY` (default 40), `LIMIT_GLOBAL_PER_DAY` (default 200), `LIMIT_LLM_PER_DAY` (default 100 LLM calls a day for the whole app), `DEMO_MODE` (`1` = offline demo only).

### 2e. Check the LLM from the phone
1. Open `https://dropship.<your-subdomain>.workers.dev/api/llm/test` (hidden page; the access code is filled in if you used the app on this phone).
2. Tap **Ana sağlayıcıyı test et**. Wait 10–40 s.
3. Success: a green **"Geçerli JSON, şemaya uygun"** line, provider `primary` with the model name, and 5 product cards (most with ✔ next to the bucket). Each run uses 1 daily unit.
4. Failure: the card shows the code and the reason (see Troubleshooting below). Send Claude a screenshot.
5. **Yedek sağlayıcıyı test et** says "not configured" until 2c is done; that is expected.

## 3. Check it works
1. Open `https://dropship.<your-subdomain>.workers.dev`, enter the access code. The bottom card should show "Günlük kullanım: 0/40". If it says "limitler kapalı" instead, see Troubleshooting.
2. Open `https://dropship.<your-subdomain>.workers.dev/api/probe` (hidden page). The code is filled in automatically → **Run probe** → one card per store. A run uses 1 daily unit per store, taken once when the run starts (20 for the default list; the default per-IP limit of 40 allows 2 runs a day).
3. LLM: see step 2e.
4. Tests: GitHub app → repo → **Actions** → the latest "tests" run should be green.

Every later `git push` to the production branch rebuilds and deploys automatically.
Build logs: Worker → **Deployments** (or **Builds**) → the build → **View logs**. Runtime logs: Worker → **Observability** / **Logs**.

## Troubleshooting
| Symptom | Fix |
|---|---|
| Build fails: name mismatch | The project name in Cloudflare must be `dropship`, the same as `wrangler.jsonc`. |
| Build fails while creating KV | Create it by hand: **Storage & Databases → KV → Create namespace** `dropship-usage`, copy its **ID**, then on GitHub edit `wrangler.jsonc` and add `"id": "<ID>"` under `"binding": "USAGE_KV"`. The commit redeploys. |
| "Erişim kodu ayarlanmadı" | `ACCESS_CODE` is missing or shorter than 8 characters (step 2). |
| "Günlük limitler kapalı" | The KV binding is missing. Check Worker → **Settings → Bindings** for `USAGE_KV`. If it is missing, use the "Build fails while creating KV" fix. |
| "Kullanım sayacı sorunu" / storage error | KV refused a write (too many writes at once, or the free daily write quota is used up). The request still runs; counts may be low for that day. If it repeats every day, tell Claude. |
| Report says "Canlı kur alınamadı" | The free exchange-rate APIs (open.er-api.com, then api.frankfurter.dev, listed in `config/defaults.json` → `fx_live`) did not answer. The report uses the fallback rates in `config/defaults.json` and retries after 10 minutes. Live rates are cached for 24 h in the same KV namespace (key `fx:usd:v1`, one write a day). No key or secret is needed. |
| LLM test: "key refused" (llm_auth), or HTTP 400 "API key not valid" | The `*_API_KEY` secret is wrong, has a space, or is for another provider. Delete it and add it again (Secret type). Gemini reports a bad key as HTTP 400; the app shows it as "key refused". |
| LLM test: "llm_not_configured" | One of the three `LLM_*` secrets is missing or misspelled, or `LLM_BASE_URL` does not start with `https://`. |
| LLM test: "HTTP 404" | `*_BASE_URL` or `*_MODEL` is wrong. The app calls `<BASE_URL>/chat/completions`, so the base URL must end before `/chat/completions`. |
| LLM test: "rate limited" | The provider's free quota is used up for now. The report switches to the fallback automatically; the test page tests one provider only. |
| Report: "Grup x/y incelenemedi … [HTTP 503]" or "[HTTP 429]" | The provider was busy (503 overloaded) or over its per-minute quota (429). The Worker already waits and retries once, and the phone waits 4–8 s and retries the batch once more. If it still fails, the products of that batch count as "general goods" and the problems list is rule-based. Wait a minute and run the report again; the line under the message shows the provider's own words. |
| "Bugünkü LLM çağrı sınırı" | `LIMIT_LLM_PER_DAY` reached (counter resets 00:00 UTC). Raise it as a Text variable if the provider's free quota allows. |
| Sohbet: "Bugünlük 5 soru hakkın doldu" | Report chat allows 5 questions per device per day (stored as a daily hash of a random device id; resets 00:00 UTC). Each question also counts in `LIMIT_LLM_PER_DAY`. |
| Sohbet: "Oturum süresi doldu" | The chat needs the report's 15-minute ticket. Run the analysis again. |
| Daily limit reached while testing | Raise `LIMIT_PER_IP_PER_DAY` (Text variable). Counters also reset at 00:00 UTC (03:00 Turkey time). |
| Need to lock everyone out | Change `ACCESS_CODE`. Everyone must enter the new code. |
