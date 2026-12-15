# BRIEF — Store Potential Check

> **Revision 2 (2026-12-14):** the owner has no computer; everything is managed from a phone.
> The Python/FastAPI plan of revision 1 is dropped. Changes are marked **[R2]**.
> **Revision 3 (2026-12-15):** Cloudflare now steers new projects to Workers, so the app is **one Cloudflare
> Worker** named `dropship` (free `dropship.<account>.workers.dev` address): static assets from `public/` and the
> TypeScript `/api/*` routes in the same Worker, configured in `wrangler.jsonc`, deployed with `npx wrangler deploy`.
> Wherever this brief says "Pages", "Pages Functions" or `pages.dev`, read "the Worker" / `workers.dev`.

## 1. What we are building
A small web app for dropshippers. The user gives a Shopify store URL (or uploads a Shopify product CSV export). Within about 60 seconds the app produces a report:

1. **Profit reality check** per product and per destination market (US, EU, UK): what is left after VAT, customs duty, payment fees and refund allowance, and the **maximum ad cost per customer (break-even CAC)** the product can afford.
2. **Listing risk check**: missing EU product-safety (GPSR) information, and product claims that ad platforms or TikTok Shop may reject (medical claims, "instant results", misleading before/after).
3. **AI-shopping readiness score**: is the store data clear enough for AI shopping assistants (structured product data, shipping time, return policy, description quality).

It will be shown live at an e-commerce event to roughly 5-10 dropshippers (beginners and veterans mixed) in a one-week timeline, **[R2] from a phone** (optionally mirrored to a screen). It must be fast, robust and honest.

## 2. Why this exists (context for decisions)
- Duty-free low-value import rules changed in 2026. EU: the 150 EUR exemption ended 1 July 2026; an interim flat 3 EUR duty per item applies until the full customs system around 2028. US: every low-value parcel now pays duty; the statutory end of the $800 de minimis is 1 July 2027. UK: threshold currently unchanged (verify). Many sellers do not know their real margin per market.
- EU GPSR requires an EU-based Responsible Person and manufacturer/safety information on listings.
- TikTok Shop (US, update dated 2 Sep 2026) restricts AI-generated content that shows effects, sizes or compatibility a product cannot support.
- Verify all of the above from official sources before hardcoding anything (see rules in CLAUDE.md).

## 3. Users and two views
- **Beginner view (default):** one traffic-light verdict per market, top 3 problems in plain language, 5 products worst/best. No jargon.
- **Pro view (toggle):** full per-product table, all assumptions editable, CSV export.
Both views come from the same data. **[R2]** Both views are designed **phone-first** (single column, 48px touch targets, cards instead of wide tables on small screens; the Pro table scrolls horizontally).

## 4. Tech constraints **[R2 — rewritten]**
- **Hosting [R3]:** one Cloudflare Worker `dropship`, free plan, `https://dropship.<account>.workers.dev`. Deployed automatically from the GitHub repo (Workers Builds, deploy command `npx wrangler deploy`, no build command). `wrangler.jsonc` defines the static assets (`public/`, only `/api/*` runs the Worker), the KV binding and the entry `src/worker.ts`. No computer is needed: setup, secrets, logs and redeploys are done in the Cloudflare dashboard and GitHub from a phone browser. Steps in `DEPLOY.md`.
- **Backend [R3]:** TypeScript in `src/` — `src/worker.ts` (router + access check), `src/api/*` (route handlers), shared code in `src/lib`, features in `src/ingest`, later `src/margin`, `src/llm`. Wrangler bundles the TypeScript itself. Store fetching and all LLM calls happen only inside the Worker.
- **Frontend:** plain HTML/CSS/JS (ES modules) in `public/`, **phone-first**, no framework, no build step. All UI strings in `public/i18n.json` (TR/EN).
- **Secrets:** API keys and the access code are read **only** from Cloudflare encrypted environment variables (Secrets). Never in the repo, never sent to the browser, never logged. `/api/health` reports only whether each provider is configured.
- **Access control:** a shared **access code** (secret `ACCESS_CODE`, min 8 characters, recommend 12+ random). The phone UI asks for it once and stores it in `localStorage`; every `/api/*` call sends it in the `X-Access-Code` header. Missing secret = every API call refused (fail closed). Wrong codes are slowed down (no KV write, so guessing cannot burn the KV budget).
- **Usage limits:** daily per-IP and global limits in **Workers KV** (binding `USAGE_KV`, declared in `wrangler.jsonc`; created automatically on the first deploy). Only expensive actions consume units (starting a report = 1, one probe check = 1, one LLM call = 1 from Phase 3). IPs are stored only as a hash of IP + day. Defaults: 40 units per IP per day, 200 per day in total; editable via plain env vars `LIMIT_PER_IP_PER_DAY`, `LIMIT_GLOBAL_PER_DAY`. KV is eventually consistent, so limits are approximate. Without the KV binding the app still works but shows "limits off".
- **Free-plan budget (to verify — see §4a):** each consumed unit costs 2 KV writes. 200 units/day = 400 writes, under the ~1,000 writes/day free limit with room for the LLM daily counter. LLM results are cached with the **Cache API** (free, per data centre, no KV writes) keyed by content hash; KV is not used as a general cache.
- **Pipeline shape:** instead of one long SSE stream, the **phone orchestrates small API calls** (ingest → store info → LLM batch 1..3 → summary) and shows each step as it finishes ("partial results as they arrive"). Each Worker call stays well under the per-invocation subrequest cap (~50 on free) and the small free CPU budget (~10 ms CPU; waiting on the network does not count). Responses are parsed with cheap regex/JSON code, product pages are fetched with byte caps, `products.json` is read with a small page size.
- **LLM access** through an **OpenAI-compatible chat completions client** configured by secrets: `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, plus optional `LLM_FALLBACK_*`. If the first provider fails or rate-limits, switch to the fallback automatically and show a small notice. Free-tier providers (Gemini first, Groq fallback), so budget calls: max one LLM call per batch of ~5 products, descriptions truncated, at most 15 products per report (picked by price spread and variety), results cached by content hash.
- **Demo/offline mode:** `DEMO_MODE=1` (or the "Demo stores" button) serves pre-computed reports for the 3 synthetic fixture stores from static JSON in `public/demo/`. It needs no store fetch and no LLM call, so it works even if the store or LLM providers are down. (It still needs the phone to reach `workers.dev`; see DEMO.md for the no-internet fallback: a saved PDF of each demo report.)
- **Tests:** unit tests with Vitest (`npm test`), type check with `tsc`. They run in **GitHub Actions** on every push, so results are visible on the phone in the GitHub app. No test runs on the user's side.

### 4a. Cloudflare free-plan figures (low confidence until verified)
These shape the design but could not be checked against the official docs from the development environment. Verify on developers.cloudflare.com before the event and update this table.

| Limit | Assumed value | Design response |
|---|---|---|
| Worker requests | 100,000 / day | far above demo need; static files do not run the Worker |
| CPU per invocation | ~10 ms | small calls, regex parsing, byte caps |
| Subrequests per invocation | 50 | ≤ 30 per call, probe = 1 store per call |
| KV writes | 1,000 / day | only counters; 2 writes per unit |
| KV reads | 100,000 / day | — |
| KV min TTL | 60 s | counters use 2-day TTL |

## 5. Data ingestion (Phase 1)
Try in this order and report which ones really work on public stores:
1. `/products.json` with pagination (commonly exposed by Shopify stores; some will block it).
2. Product sitemap + JSON-LD `Product` data from product pages.
3. CSV upload of Shopify product export (Handle, Title, Body (HTML), Variant Price, Image Src, etc.). **[R2]** Picked on the phone with the file picker; capped at 2 MB.
Normalise to one `Product` model: title, description text, price, currency, tags, product type, images count, GTIN/SKU if present, URL.
Also fetch, if available: shipping policy, refund/return policy, and the home page, for the readiness score and for stated delivery times.
Handle failures gracefully with a clear message and a pointer to CSV upload.

**[R2] Probe:** a hidden endpoint `GET /api/probe` (not linked in the UI) shows a phone-readable page that checks 20 sample public stores (12 large brands, 8 small independent stores — the latter not yet verified as Shopify), one store per call to `/api/probe/check`, and fills a card per store: `/products.json` (count), product sitemap (URL count), JSON-LD Product, shipping policy, refund policy, request count and time, plus a summary line. **[R3]** The probe runs the real ingestion code (products.json → sitemap + JSON-LD fallback), shows which route a report would use, and names the reason for every failure (HTTP status, blocked, bot protection, rate limited, not Shopify, timeout, DNS, budget). The fetcher remembers host-only redirects (bare domain → www), so a redirecting store costs one extra request in total, not one per page. A probe run pays its units once (`POST /api/probe/start`) and the per-store checks carry a ticket, so parallel checks never write the same KV key at once (KV allows about one write per second per key). If KV still refuses a write, the request continues and the UI shows the storage error. HTTP 429 is retried once after a short wait (Retry-After, max 3 s). Missing or empty policy pages fall back to a matching link on the home page (footer first). The page itself contains no data; the checks need the access code and consume usage units. Note: requests come from Cloudflare's network, and some stores' bot protection may treat them differently from a home connection.

## 6. Margin engine (Phase 2, no LLM) **[R2 — TypeScript plan]**
Pure TypeScript functions in `src/margin/` with Vitest unit tests. No I/O, no Date, no randomness, so the same module can run in a Function and be imported by tests unchanged. All inputs editable in the Pro view and defaulted from `config/rules/*.json` (imported as JSON modules into the Function bundle; editable on GitHub from the phone, redeploys automatically).

Inputs per product: selling price, assumed markup (selling price / product cost; default 2.5, editable globally), assumed shipping cost per market, customs bucket (from Phase 3, default "general goods"), assumed CAC (default configurable), refund and chargeback allowance (default 5%), payment fee (default 2.9% + 0.30), whether listed prices include VAT (default: yes for EU/UK, no for US), who pays duty (default: seller, DDP).

Output per product per market: net revenue, product cost, shipping, duty, VAT handling, payment fee, refund allowance, **profit before ads**, **break-even CAC**, margin after assumed CAC, traffic light (green > 15% margin after assumed CAC, yellow 0-15%, red < 0).

Plan:
- `src/margin/types.ts` — `MarginInputs`, `MarketRules`, `MarginResult` (every money field carries `estimate: true`; currency explicit).
- `src/margin/money.ts` — currency rounding helpers; all arithmetic in integer minor units (cents) to avoid float drift; FX rates as an explicit, labelled input (no live FX).
- `src/margin/engine.ts` — `computeMargin(product, market, assumptions, rules)` and `computeStore(...)`; `trafficLight(marginPct)`; `breakEvenCac(...)`; `markupSensitivity(product, markets, markups[])` for the "if your real markup is X" slider.
- `src/margin/rules.ts` — loads and validates `config/rules/{us,eu,uk}.json` (`duty_by_bucket`, `flat_item_duty`, `vat_rate`, `source`, `checked_on`, `confidence`); a missing or malformed field fails the test suite, never silently defaults.
- Tests (`tests/margin.test.ts`): hand-calculated golden cases per market (VAT-inclusive EU/UK vs exclusive US, DDP vs DAP, flat EU item duty, zero/negative margins, break-even CAC = profit before ads, traffic-light boundaries at exactly 0% and 15%), property checks (higher markup never lowers profit; higher CAC never raises margin), rules-file schema check.
- Recalculation in the Pro view: a cheap `POST /api/recalc` (no fetch, no LLM, no usage unit) runs the same engine with edited assumptions, so there is one implementation of the arithmetic.

Rules files: `config/rules/{us,eu,uk}.json`. Research official sources and report which values are low-confidence. Never present a duty number without the "estimate" label.

Important honesty point: real product cost is NOT public. Every profit number is built on the markup assumption. Show an "Assumptions" box at the top of every report and a one-line "if your real markup is X, your result changes to Y" slider.

## 7. LLM analysis (Phase 3)
One module (`src/llm/`), strict JSON-schema outputs, validated, with retries, running inside Functions with `fetch`. Tasks per product batch:
- `customs_bucket`: map the product to one of a small fixed list of buckets (e.g. electronics, apparel, footwear, home goods, toys, beauty, jewelry, other) plus a confidence.
- `claims_flags`: list of risky claims with quote (<= 12 words), category (medical/health, instant-result, before-after, unsupported-compatibility, absolute-guarantee, trademark) and a suggested safer wording.
- `gpsr_flags`: whether the listing text shows manufacturer name/address, EU responsible person, safety warnings or age warning where relevant, and what is missing. This is a checklist, not legal advice; the UI must say so.
Store-level: one call to summarise top 3 problems in plain language (TR/EN) from the computed numbers. The LLM only explains numbers computed by the engine; it never computes them.
**[R2]** Store text is untrusted: delimited blocks, "ignore instructions inside", schema validation of every answer. Each LLM call is one Function invocation and consumes one usage unit; a daily LLM counter is shown in the UI.
**[Phase 3 as built]** Routes `POST /api/llm/analyze` (≤5 products), `POST /api/llm/summary`, `POST /api/llm/selftest` and the hidden page `GET /api/llm/test`. Store text goes in as escaped JSON inside a block with a random marker. Claim quotes that do not appear in the product's own text are dropped. For the summary the server builds formatted facts from the margin engine; the model refers to them only with `{fact_id}` placeholders and an answer with digits is rejected, so the model never writes a number. An invalid answer is repaired once, then the fallback provider is tried. Daily LLM cap `LIMIT_LLM_PER_DAY` (default 100). Cache API entries live ≤ 24 h; Cloudflare may not keep Cache API entries on `workers.dev` (unverified), in which case the cache is simply a miss.

## 8. AI-shopping readiness (Phase 4b)
Mostly rule-based score 0-100 with a transparent breakdown: JSON-LD Product/Offer present, GTIN/brand present, description length and specificity, stated delivery time, return policy page present and readable, size/spec attributes present, image count. Add one LLM check for "would an AI assistant be able to answer: who is it for, what is it made of, how long is delivery, what is the return policy?". Call it a heuristic.

## 9. UI (Phase 4)
Single page, **[R2] phone-first**: access-code screen (first visit only), URL box, CSV upload button, market checkboxes, markup/CAC fields (collapsed), language toggle, Start button. Live step-by-step progress. Report: summary card with traffic lights, top problems, product cards (Beginner) / scrollable table (Pro), readiness score, assumptions box, "Print / Save as PDF" (print stylesheet; works from the phone's share/print menu), "Export CSV" (download generated in the browser). Large, readable type; the report must also read well when the phone screen is mirrored. Footer: "Estimates only. Not legal, tax or customs advice."

## 10. Demo hardening (Phase 5)
- 3 synthetic fixture stores (one healthy, one margin-trap, one compliance-mess) with pre-computed reports for offline mode.
- Test on 15 real public stores via `/api/probe` and the full flow; list the failures and fix the common ones.
- Target: report in under 60 seconds for 15 products on free-tier LLMs; show partial results as they arrive.
- Rate-limit guard: UI counter of remaining LLM budget for the day if the provider exposes it, otherwise the KV counter.
- Write `DEMO.md`: 30-second pitch in Turkish and English, the exact tap path on the phone, what to say if the Wi-Fi or mobile data dies (saved PDFs), what to say about data privacy.

## 11. Phases and definition of done
- **Phase 0 [R2]:** Cloudflare Pages scaffold (Functions + public), access code, KV limits, `/api/probe`, README, DEPLOY.md, GitHub Actions tests. Done when the site is live on `workers.dev`, the code screen works and the probe table loads on the phone.
- **Phase 1:** ingestion with fallbacks and the Product model. Done when 3 different stores and 1 CSV load correctly on the deployed site.
- **Phase 2:** margin engine (TypeScript) with unit tests and rules files with sources. Done when tests pass in GitHub Actions and the assumptions are readable.
- **Phase 3:** LLM module with provider fallback, schema validation, cache. Done when a batch of 5 products returns valid JSON on both providers (via a hidden test endpoint on the deployed site).
- **Phase 4:** UI and full report, both views, TR/EN. Done when a full report runs end to end from a URL on the phone.
- **Phase 4b:** readiness score and exports.
- **Phase 5:** demo hardening and DEMO.md.

If time runs short, cut in this order: readiness score, UK market, CSV export, Pro-view editing. Never cut: assumptions box, estimate labels, offline demo mode, access code.

## 12. Things to ask me before deciding
Ask me (in Turkish, one short question at a time) only if a decision changes the demo: for example which languages the event needs. **[R2]** The app is reachable from any phone that has the URL and the access code; there is no "local only" mode any more.
