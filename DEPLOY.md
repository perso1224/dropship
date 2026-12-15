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
Worker `dropship` → **Settings** → **Variables and Secrets** → **Add**. For each one choose type **Secret**:

| Name | Value | Needed from |
|---|---|---|
| `ACCESS_CODE` | your access code (12+ chars) | now |
| `LLM_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai/` | Phase 3 |
| `LLM_API_KEY` | your Gemini key | Phase 3 |
| `LLM_MODEL` | `gemini-2.5-flash` (or the current free Flash model) | Phase 3 |
| `LLM_FALLBACK_BASE_URL` | `https://api.groq.com/openai/v1` | Phase 3 |
| `LLM_FALLBACK_API_KEY` | your Groq key | Phase 3 |
| `LLM_FALLBACK_MODEL` | `llama-3.3-70b-versatile` (or the current free model) | Phase 3 |

Optional, type **Text**: `LIMIT_PER_IP_PER_DAY` (default 40), `LIMIT_GLOBAL_PER_DAY` (default 200), `DEMO_MODE` (`1` = offline demo only).

Saving a secret applies it at once; no redeploy is needed. Secrets are never shown again, never stored in the repo and never sent to the browser.
`wrangler.jsonc` has `"keep_vars": true`, so later deploys from GitHub keep these values.

## 3. Check it works
1. Open `https://dropship.<your-subdomain>.workers.dev`, enter the access code. The bottom card should show "Günlük kullanım: 0/40". If it says "limitler kapalı" instead, see Troubleshooting.
2. Open `https://dropship.<your-subdomain>.workers.dev/api/probe` (hidden page). The code is filled in automatically → **Run probe** → one card per store. A run uses 1 daily unit per store, taken once when the run starts (20 for the default list; the default per-IP limit of 40 allows 2 runs a day).
3. Tests: GitHub app → repo → **Actions** → the latest "tests" run should be green.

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
| Daily limit reached while testing | Raise `LIMIT_PER_IP_PER_DAY` (Text variable). Counters also reset at 00:00 UTC (03:00 Turkey time). |
| Need to lock everyone out | Change `ACCESS_CODE`. Everyone must enter the new code. |
