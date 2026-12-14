# Store Reality Check

A phone-first web app for dropshippers: give it a Shopify store URL (or a product CSV export) and get a
per-market (US / EU / UK) profit reality check, a listing-risk check and an AI-shopping readiness score.
All numbers are **estimates**. Not legal, tax or customs advice. Full spec: [BRIEF.md](BRIEF.md).

Runs on **Cloudflare Pages** (free `*.pages.dev`), backend as TypeScript **Pages Functions**.
Setup from a phone: **[DEPLOY.md](DEPLOY.md)**.

## Layout
```
public/                 static frontend (plain HTML/CSS/JS, no build) + i18n.json (all UI strings, TR/EN)
functions/api/          Pages Functions routes (TypeScript)
  _middleware.ts        access code check for every /api/* route
  health.ts             GET  /api/health
  probe/index.ts        GET  /api/probe          hidden probe page
  probe/check.ts        GET  /api/probe/check    probe one store
  ingest/index.ts       POST /api/ingest         start a report from a store URL (1 usage unit, returns a ticket)
  ingest/pages.ts       POST /api/ingest/pages   read JSON-LD from ≤5 product pages (route 2)
  ingest/csv.ts         POST /api/ingest/csv     products grouped from a Shopify CSV by the browser (1 usage unit)
  store-info.ts         POST /api/store-info     home page + shipping/refund policies
src/ingest/             Product model, products.json / JSON-LD / CSV mappers, store info, product selection
public/csv.js           CSV parsing in the browser (large files never hit the Function CPU limit)
src/lib/                shared code: fetcher, URL guard, access, KV limits, HTML helpers
src/                    feature modules (ingest, margin, llm, ...)
config/rules/           duty/VAT rules per market (source, checked_on, confidence)
tests/                  Vitest unit tests (run in GitHub Actions)
```

## Secrets and settings (Cloudflare dashboard, never in the repo)
`ACCESS_CODE` (required), `USAGE_KV` (KV binding), `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`,
`LLM_FALLBACK_*`, optional `LIMIT_PER_IP_PER_DAY`, `LIMIT_GLOBAL_PER_DAY`, `DEMO_MODE`. Details in DEPLOY.md.

## Tests
Run automatically by GitHub Actions on every push (`.github/workflows/test.yml`): `npm ci && npm run typecheck && npm test`.

## Optional local development (needs a computer)
```bash
npm install
cp .dev.vars.example .dev.vars        # set ACCESS_CODE
npx wrangler pages dev public --kv USAGE_KV
```
