# Store Reality Check

A phone-first web app for dropshippers: give it a Shopify store URL (or a product CSV export) and get a
per-market (US / EU / UK) profit reality check, a listing-risk check and an AI-shopping readiness score.
All numbers are **estimates**. Not legal, tax or customs advice. Full spec: [BRIEF.md](BRIEF.md).

Runs as **one Cloudflare Worker** named `dropship` (free `dropship.<account>.workers.dev`): static files from
`public/` plus the TypeScript `/api/*` routes, configured in [`wrangler.jsonc`](wrangler.jsonc).
Deploy: `npx wrangler deploy` (no build command). Setup from a phone: **[DEPLOY.md](DEPLOY.md)**.

## Layout
```
wrangler.jsonc          Worker config: name, entry, static assets, KV binding
src/worker.ts           entry: /api/* router + access-code check; everything else is a static file
src/api/                route handlers
  health.ts             GET  /api/health
  probepage.ts          GET  /api/probe          hidden probe page (no data, asks for the code)
  probe.ts              GET  /api/probe/check    probe one store (1 usage unit)
  ingest.ts             POST /api/ingest         start a report from a store URL (1 usage unit, returns a ticket)
  pages.ts              POST /api/ingest/pages   read JSON-LD from ≤5 product pages (route 2)
  csv.ts                POST /api/ingest/csv     products grouped from a Shopify CSV by the browser (1 usage unit)
  storeinfo.ts          POST /api/store-info     home page + shipping/refund policies
  margin.ts             POST /api/margin         margin engine on the phone's products (no fetch, no usage unit)
  llm.ts                POST /api/llm/analyze    bucket + risky claims + GPSR for ≤5 products (1 unit per LLM request, cached)
                        POST /api/llm/summary    top 3 problems from engine numbers (1 unit, cached)
                        POST /api/llm/selftest   5 synthetic products on one provider (1 unit)
  llmtestpage.ts        GET  /api/llm/test       hidden LLM self-test page (no data, asks for the code)
src/llm/                OpenAI-compatible client with fallback, JSON-schema validator, prompts, Cache API cache
src/margin/             margin engine: pure functions in integer cents, rules loader/validator, store summaries
config/rules/*.json     duty/VAT rules per market (source, checked_on, confidence)
config/defaults.json    default assumptions (markup, shipping, CAC, fees, exchange rates)
src/ingest/             Product model, products.json / JSON-LD / CSV mappers, store info, product selection
src/lib/                fetcher, URL guard, access code, KV limits, tickets, HTML helpers
public/                 static frontend (plain HTML/CSS/JS, no build) + i18n.json (all UI strings, TR/EN)
public/csv.js           CSV parsing in the browser (large files never hit the Worker CPU limit)
public/report.js        report flow (ingest -> margin -> AI batches -> summary) and the simple / pro views
public/margin.js        assumptions box, market verdicts, margin lines (numbers from POST /api/margin)
public/analysis.js      AI results: buckets, risky claims, GPSR checklist, top problems
tests/                  Vitest unit tests (run in GitHub Actions)
```

## Secrets and settings
- In `wrangler.jsonc` (repo): Worker name, static assets, KV binding `USAGE_KV`.
- In the Cloudflare dashboard (never in the repo): secrets `ACCESS_CODE` (required), `LLM_BASE_URL`, `LLM_API_KEY`,
  `LLM_MODEL`, `LLM_FALLBACK_*`; optional plain vars `LIMIT_PER_IP_PER_DAY`, `LIMIT_GLOBAL_PER_DAY`, `LIMIT_LLM_PER_DAY`, `DEMO_MODE`.
  `keep_vars: true` keeps them across deploys. Details in DEPLOY.md.

## Tests
Run automatically by GitHub Actions on every push (`.github/workflows/test.yml`): `npm ci && npm run typecheck && npm test`.

## Optional local development (needs a computer)
```bash
npm install
cp .dev.vars.example .dev.vars        # set ACCESS_CODE
npm run dev                           # wrangler dev, local KV simulated
```
