# Decisions

Technical decisions with trade-offs, newest first. Keep entries short.
Add a dated entry whenever a choice would surprise a future reader.

See also: [project-map](project-map.md) · [conventions](conventions.md) · [performance](performance.md).

Format:
```
## YYYY-MM-DD — <title>
- Decision: …
- Why: …
- Trade-off / alternative rejected: …
```

---

## 2026-11-28 — Report Year Comes From Today; Backfill Months From Older Runs
- Why: On 2026-11-17 template 12127 "Weekly Review RF" was changed in PriceLabs to a rolling window (today → +12 months, e.g. 2026-11-28 → 2027-11-27). `getClientReport` took `year` from the first row and layouts index months by month number, so dashboards showed "2027", mixed Jan–Oct 2027 OTB into "this year", lost Jan–Oct 2026 actuals and showed only the days left of the current month.
- Decision: `lib/reports.js` owns the shape — `year` = current calendar year; keep only that year's **full** months (a run whose first period repeats 12 months later is rolling, so its first month is partial and dropped); backfill each missing month from the **newest completed run that has it as a full month**. Layouts stay unchanged and keep getting Jan–Dec.
- Trade-off: while the template is rolling, the current month comes from the last calendar-shaped run (stale since 2026-11-17) — closer to truth than the partial slice but not live. The real fix is the template window starting Jan 1 of the current year; the code works with either shape.
- Follow-up: rolling runs also drop their partial 13th month; next-year full months are exposed as `listing.nextMonths`, and the Performance Report's monthly table gets a CSS-only year switch (radio + labels, works with JS off, same 12-row height) shown only when next-year data exists.

## 2026-11-06 — No-data clients get a 200 setup page, not a 500
- Decision: Every model (standard, performance-report, pricelabs-report, empty mock) renders a branded "we're setting up your properties" page with 200 + `no-store` when there is no data.
- Why: The Assembly Custom App (via the Hub redirect) shows the dashboard to every client from day one, including brand-new ones with no listings.
- Trade-off / alternative rejected: A global `Cache-Control: private, no-store` (suggested in the Hub plan) — rejected; only empty responses skip the CDN, populated ones keep `s-maxage=21600` to avoid cold-start cost across all clients.

## 2026-10-12 — PriceLabs Report model reads the pricelabs-dashboard DB directly

- **Decision:** The `pricelabs-report` model reads the sibling app's serving database (read-only `dashboard_reader` login, postgres.js) instead of the Hub, so it can show the price calendar, price reasons and neighborhood data the Hub doesn't have. Ported to server-rendered HTML/SVG; calendar details are `<template>`s opened by JS, with `?date=`/`?res=`/`?others=` URLs as the no-JS path.
- **Why:** Requested port of the per-client pricelabs-dashboard report into the Assembly portal; copying that data into the Hub would duplicate the nightly pipeline.
- **Trade-offs:** A second DB + server-only secret; figures may differ slightly from the Hub-based models (different pipelines). Calendar pages are ~350 KB raw (~22 KB gzipped) because each open day carries its detail template. Alternatives rejected: Hub-only replica (no calendar/neighborhood); live PriceLabs API (no neighborhood/price reasons, slower).

## 2026-10-12 — Dashboard models live in code, assignment lives in the DB

- **Decision:** A "model" is a render function in `lib/layouts/` registered by key; `clients.dashboard_layout` / `dashboards.layout` pick one (migration 006). New models are built in code (with Claude in chat) and deployed; `/admin` only assigns them.
- **Why:** Keeps dashboards server-rendered and reviewable in git; avoids building a visual dashboard builder.
- **Trade-offs:** A new model needs a deploy; assigning/reverting doesn't. Non-standard models are served `no-store`. Switching a client's *existing* link can lag up to 6 h because the prior standard response may be in the CDN — test with clients via beta dashboard links (always `no-store`).

## 2026-10-12 — Dashboard Manager: password-protected `/admin` + `dashboards` table

- **Decision:** Add an internal admin (`/admin`, React server components + Server Actions) behind a single shared password (`ADMIN_PASSWORD`, HMAC-signed HttpOnly cookie). Supabase Auth was tried first and dropped: the Hub project's Auth belongs to the Hub app, and magic links would create users there. Beta dashboards are rows in a new `dashboards` table (own slug + token, sample or linked-real data, enable/expiry), plus a per-client `clients.dashboard_variant` flag.
- **Why:** New demo/beta dashboards previously required a code change + deploy (`demo-blackbird`) and reused the shared demo token. Betas for client feedback need self-serve creation and revocable, per-dashboard links.
- **Trade-offs:** First React/JS-dependent surface in the repo — acceptable because it's internal; Critical Rule #1 (progressive enhancement) still applies to client dashboards, and admin forms still submit without JS. Managed/beta dashboards are served `no-store` (no CDN cache) so disable/expiry is immediate; per-instance memory cache is 60 s for managed rows and 10 min for clients, so a client variant toggle can lag up to 10 min. Hardcoded demos kept for back-compat. Password = no per-user audit (`created_by` is `'admin'`); failed logins are delayed 1 s but not rate-limited.
- **Admin styling follows the Hub, not the dashboard brand:** `app/admin/styles.js` copies the RevFactor Hub's shadcn tokens (neutral oklch palette, green primary, Geist via the `geist` package, rounded controls, hairline borders + soft elevation, `prefers-color-scheme` dark). Critical Rule #3 (design tokens, no 1px borders/shadows) applies to client dashboards only. Plain CSS — no Tailwind added; resync by hand if the Hub's `app/globals.css` tokens change.

## 2026-07-02 — Adopt client-side JS as progressive enhancement (relax the no-JS rule)

- **Decision:** The old "no client-side JavaScript" rule is relaxed to **"JS only as progressive enhancement."** The server still renders all content/data (charts stay inline SVG); JS may add client-side sub-tabs and hover tooltips, but every view must remain reachable and readable with JS off (URL-param routing + stacked panels).
- **Why:** Per-listing reports (pricing detail with 4 sub-views, SEO drill-down) need interactivity (tabs, tooltips) to reach parity with the Hub's `listing-report-dashboard.tsx`. A throwaway probe (`/api/dashboard/jstest`) confirmed **Assembly's iframe executes JS** and does not sandbox it out.
- **Details:** Pricing per-listing detail (`renderListingDetail` in `lib/render.js`) ships server-rendered SVG + tables for all 4 panels; a small inline script (`LISTING_DETAIL_JS`) toggles panels + drives one shared `#ld-tip` tooltip. SEO drill-down (cards/matrix → single funnel) is server-routed via `?listing=<hubListingId>` (works fully without JS).
- **Trade-off / guardrails:** Rule #2 (no secrets in HTML) is unchanged and now more important — any JSON embedded for the client must carry only already-public report metrics. Avoid JS that changes iframe height (breaks Assembly's fixed-height embed); tabs/tooltips are height-neutral.

## 2026-07-02 — SEO Visibility tab (Rankbreeze)

- **Decision:** Add a second dashboard tab (`?tab=seo`) showing each listing's Airbnb search funnel (visibility → interest → conversion) vs. similar listings, from a manually-loaded Rankbreeze CSV. Same URL/auth as pricing.
- **Why:** Give owners a view of *how guests find and book*, alongside revenue/occupancy.
- **Details:** Data lives in `seo_metrics_raw` (+ `seo_metrics` view). Join to listings via a generated `listings.airbnb_id` parsed from `airbnb_link`. Layout by matched-listing count: 1 → funnel, 2–7 → cards, 8+ → matrix (`SEO_LAYOUT`). Funnel period: see 2026-12-31 (replaced "last complete month"). Portfolio drafts in `docs/seo-drafts/` are the visual source of truth.
- **Trade-off:** Manual CSV import for the MVP (no scheduled ingestion); ~27/218 listings don't match and are skipped; rank shown as a single by-guest-count snapshot, not a time series.

## 2026-12-31 — SEO funnel period = download month + 3 (match Rankbreeze)

- **Decision:** The Booking Funnel no longer uses the last complete month. Per listing, the **anchor month** is the month of its chosen batch's `download_date` (read from the text, never today, so no timezone shift; unparsable → current month). The funnel window is the anchor + the next 3 months (`FUNNEL_FORWARD_MONTHS` in `lib/seo.js`), crossing the year. Both sides aggregate the same way: impressions, views, wishlists = **sum**; CTR, booking rate, overall conversion = **simple mean of the non-zero months** (all null → null, all 0 → 0). Ratio and health come from the aggregated values; rank is unchanged. Each listing carries `period` (anchor) + `periodLabel` ("Dec 2026 – Mar 2027"); the client-level pair comes from the most recent batch. The Metrics Board stays monthly (prev / anchor / next, "Now" = anchor); the trend splits actuals vs pace at the listing's anchor.
- **Why:** Rankbreeze shows the download month and the following months. With the Dec 29, 2026 export, the old rule showed November only (0 impressions) while Rankbreeze showed 23,013. The new rule reproduces Rankbreeze exactly for listing 1705888034357620489 (all six stages, health 4/6).
- **Limit:** Deduced from one listing, not from Rankbreeze docs. In that export Apr–Jun were 0, so "anchor + 3" vs "all future months with data" can't be told apart. Keep the length in the constant; don't tweak the rule per case without a new Rankbreeze comparison.

## 2026-07-02 — Enable RLS on `seo_metrics_raw`

- **Decision:** Create the SEO tables with Row Level Security enabled and no policies.
- **Why:** The app reads via the service-role key (bypasses RLS), so enabling RLS locks out anon/authenticated keys with zero functional impact.
- **Trade-off:** Anon key can't read the table (intended). Other Hub tables may predate this convention — enable RLS on new tables going forward.

## 2026-07-02 — Commit the previously-uncommitted report data module

- **Decision:** Commit `lib/reports.js` + its `route.js`/`mock-data.js` integration as its own commit so the branch builds.
- **Why:** The report feature (primary pricing source via Supabase `report_*` tables) existed only as uncommitted local WIP; the committed route imported a file that wasn't in git.
- **Trade-off:** None — closes a latent broken-build gap.

---

## Earlier (from git history, dates approximate)

- **Client registry → Supabase Hub.** Migrated from a static `clients.json` to the Supabase `clients` table; adding a client = inserting a row (commit `9ead48f`).
- **Skip edge cache when zero listings.** Return `no-store` for empty dashboards (commit `86cd3a8`).
- **Report as primary pricing source, live API as fallback.** `getClientReport` (daily Supabase report) is primary; `fetchClientData` (live PriceLabs `/v1/listings`) is the fallback for clients without a report run.
- **Pricing calendar removed.** The Customer API exposes no per-date pricing, so the per-date calendar was dropped.

## 2026-11-06 — Admin inside Assembly via the Internal-facing URL

- **Decision:** Let Assembly sign internal users into `/admin`: verify the Custom App `?token=` in middleware, then keep a partitioned third-party cookie (`rf_admin_embed`). The password login stays for direct access.
- **Why:** The team wants the Dashboard Manager inside Assembly without a second password. In a cross-site iframe a `SameSite=Lax` cookie is never sent, so the password session can't work there; `SameSite=None; Partitioned` (CHIPS) is the only cookie that browsers keep in that context.
- **Trade-off:** Token decryption is reimplemented (~20 lines of Web Crypto) instead of adding `@assembly-js/node-sdk` (TypeScript-only, large codegen). CBC has no MAC, so every new token costs one Assembly API lookup of the internal user (cached 10 min). Browsers that drop partitioned cookies stay signed in only on pages loaded with a fresh `?token=` (the first page); in-app navigation would hit the login page. `/admin` is now framable, but only by the `ADMIN_FRAME_ANCESTORS` allowlist.
