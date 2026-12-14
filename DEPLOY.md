# DEPLOY — Cloudflare Pages from a phone

Everything below works from a phone browser. No computer, no terminal.
Tip: the Cloudflare dashboard is easier in landscape, or with the browser's **"Desktop site"** option on.

> Menu names were written from memory on 2026-12-14 and could not be checked against Cloudflare's docs at that time.
> If a label differs slightly, look for the closest match; the order of steps stays the same.

## 0. What you need
- A GitHub account with access to the repo `perso1224/dropship` (the GitHub app is handy for checking tests).
- A free Cloudflare account: sign up at `dash.cloudflare.com`.
- Free API keys for the AI providers (needed from Phase 3):
  - Gemini: Google AI Studio → *Get API key*.
  - Groq (fallback): console.groq.com → *API Keys*.
- An **access code**: 12+ random characters (for example 3 random words joined with dashes and a number). This is what you type on the phone to open the app.

## 1. Connect the GitHub repo
1. Cloudflare dashboard → **Workers & Pages** → **Create** → choose the **Pages** tab → **Import an existing Git repository** (or **Connect to Git**).
2. Choose **GitHub** → sign in → in GitHub's screen pick **Only select repositories** → `perso1224/dropship` → **Install & Authorize**.
3. Back in Cloudflare, select the repo → **Begin setup**.

## 2. Build settings
| Field | Value |
|---|---|
| Project name | e.g. `store-reality-check` → the address becomes `https://store-reality-check.pages.dev` |
| Production branch | `claude/beautiful-brown-2w8lrn` (the branch the code is pushed to; change to `main` later if you merge) |
| Framework preset | **None** |
| Build command | *(leave empty)* |
| Build output directory | `public` |
| Root directory | *(leave empty / `/`)* |

Tap **Save and Deploy**. The first deploy takes 1–2 minutes. Cloudflare compiles the TypeScript in `functions/` by itself.
The site will open but say "access code not set" until step 4.

## 3. Create the usage-limit storage (KV)
1. Dashboard → **Storage & Databases** → **KV** (older layout: Workers & Pages → KV) → **Create namespace** → name `src-usage` → **Add**.
2. Open your Pages project → **Settings** → **Bindings** → **Add** → **KV namespace**.
   - Variable name: `USAGE_KV`
   - KV namespace: `src-usage`
   - Do this for **Production** (and **Preview** too if you will use preview links).

Without this binding the app still works, but the status line says "daily limits are off".

## 4. Add secrets
Project → **Settings** → **Variables and Secrets** → **Add**. Choose type **Secret** (encrypted) for each:

| Name | Value | Needed from |
|---|---|---|
| `ACCESS_CODE` | your access code (12+ chars) | now |
| `LLM_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai/` | Phase 3 |
| `LLM_API_KEY` | your Gemini key | Phase 3 |
| `LLM_MODEL` | `gemini-2.5-flash` (or the current free Flash model) | Phase 3 |
| `LLM_FALLBACK_BASE_URL` | `https://api.groq.com/openai/v1` | Phase 3 |
| `LLM_FALLBACK_API_KEY` | your Groq key | Phase 3 |
| `LLM_FALLBACK_MODEL` | `llama-3.3-70b-versatile` (or the current free model) | Phase 3 |

Optional plain-text variables (type **Text**): `LIMIT_PER_IP_PER_DAY` (default 40), `LIMIT_GLOBAL_PER_DAY` (default 200), `DEMO_MODE` (`1` = offline demo only).

Secrets are never shown again after saving, are not in the repo and are never sent to the browser.

## 5. Redeploy so the settings apply
Secrets and bindings only apply to **new** deployments.
Project → **Deployments** → latest deployment → **⋯** → **Retry deployment**.
(Every later `git push` to the production branch deploys automatically.)

## 6. Check it works
1. Open `https://<project>.pages.dev` → enter the access code → the status line shows the AI provider and daily uses.
2. Open `https://<project>.pages.dev/api/probe` (hidden page) → the access code is filled in automatically → **Run probe** → a card per store fills in. Each store uses 1 daily unit (12 per run).
3. Tests: GitHub app → repo → **Actions** → the latest "tests" run should be green.

## Troubleshooting
| Symptom | Fix |
|---|---|
| "Access code not set" | Step 4 `ACCESS_CODE` missing or shorter than 8 chars, or step 5 not done. |
| "Daily limits are off" | Step 3 binding missing, or step 5 not done. |
| Build fails while installing packages | Settings → Variables → add Text variable `SKIP_DEPENDENCY_INSTALL` = `1` (the site needs no packages; they are only for tests). Retry deployment. |
| An API error you want to see | Project → Deployments → the deployment → **Functions** / **Real-time logs**, then repeat the action on the phone. |
| Daily limit reached during testing | Raise `LIMIT_PER_IP_PER_DAY`, redeploy; counters also reset at 00:00 UTC (03:00 Turkey time). |
| Want to start over | Change `ACCESS_CODE` (everyone must re-enter it). |
