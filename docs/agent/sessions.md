# Sessions

Rolling summary of working sessions. Keep it **short**: newest entry on top, a few
bullets each, and prune so this file stays scannable (roughly the last ~10 sessions).
For durable facts, update the topic files instead (see [AGENTS.md](../../AGENTS.md) →
Durable Memory Updates).

How to maintain:
- At the end of a session, add one dated entry: what changed, what's verified, what's next.
- Move anything durable (a decision, a new module/table, a convention) into the right
  `docs/agent/*` file and just reference it here.
- Don't store secrets, tokens, or client PII.

---


## 2026-12-31 — SEO funnel period matches Rankbreeze

- Funnel window = download month of each listing's batch + 3 months; counts summed, rates averaged over non-zero months (decisions 2026-12-31). `lib/seo.js` (new pure `buildClientSeo`), `lib/render.js` (per-listing period in title/trend/cards/matrix, totals-vs-averages note), `lib/mock-data.js` (same rule, covers cross-year months from a separate seed).
- Verified against real Hub data with the service-role key: SoundHaus listing matches Rankbreeze exactly (23,013 / 2,733 impressions … health 4/6); mixed-batch clients (cards + matrix show "Period: Oct 2026 – Jan 2027" on older rows), rank-only client, all-0 → 0, all-null → null, Oct/Nov/Dec anchors cross the year, unparsable date → current month. Demo SEO views render; Performance Report demo HTML unchanged; `npm run build` passes.

## 2026-11-28 — Performance Report showed "2027"
- Cause: PriceLabs template 12127 switched to a rolling today → +12 window on 2026-11-17 (no code change in the Hub).
- `lib/reports.js`: paged metric reads, year from today, current-year full months only, backfill from older runs (decisions 2026-11-28). Checked with real data on two clients (49 and 70 listings) and the demo.
- Monthly table: CSS-only 2026 | 2027 switch (`renderMonthlyTables`), shown only when the run reaches next year. Checked on Tayce's dashboard (switch, keyboard focus) and the demo (no switch).
- Next: set the template window back to start Jan 1 of the current year in PriceLabs.

## 2026-08-06 — Recent Reservations section (pricing tab)

- **New section after Portfolio Overview**: last 6 confirmed bookings (listing,
  booked date, stay, nights, channel, revenue). Renders in both report and legacy
  layouts; hidden in the per-listing drill-down and when there's no data.
- **New module** [`lib/reservations.js`](../../lib/reservations.js) reading the
  `pricelabs_reservations_cache` **materialized view** (per-client, `booking_status
  = 'booked'`, newest `booked_at` first). The view duplicates a reservation across
  listing-name mappings → over-fetch 4× and dedupe by `reservation_key`. Fetch
  errors degrade to an empty section (no 500). Demo uses `generateMockReservations`.
- Added ADR (revenue ÷ nights) and Book Window (`booking_window_days`) columns.
- The pricing drill-down's Overview panel ends with the same table filtered to
  that listing (`getListingReservations`, keyed cache `clientId|listingId`).
- **Drill-down affordance**: listing names in portfolio tables now render in cedar
  with the "View report →" CTA always visible (opacity .6 → 1 + arrow nudge on
  hover) — it was invisible until hover. Applied to both pricing and SEO tables.
- **Focus list → Highlights** (pricing drill-down, `ldOverview`): the card is
  client-facing, so it now surfaces only positive signals (pacing ahead of STLY,
  RevPAR Index ≥ 105, occupancy above market, YoY > 10) — the internal
  action/watch flags ("check rates", "below market") were removed; RevFactor
  raises those directly, not via the dashboard.
- **SEO funnel polish**: stage rows wrapped in `g.fn-row` with a CSS-only hover
  spotlight (hovered stage scales 1.04, siblings dim via `svg:has(...)`; no JS).
  Fixed value overflow on the two narrowest stages (Booking rate, Overall
  conversion): white in-polygon numbers spilled onto the paper background and
  vanished — now smaller (`geo.inSize` 12/11px) and recentered on the polygon.
- Verified on `next dev`: demo + a real client (deduped rows, no secrets in HTML),
  drill-down unaffected; funnel values checked in-bounds via `getBBox()`.
  Gotcha: running `next build` while `next dev` is up
  corrupts `.next` (500s, MODULE_NOT_FOUND) — stop dev or `rm -rf .next` after.

## 2026-07-13 — Fix 404 on "← Back to portfolio" (SWC minifier bug)

- **Diagnosed prod-only 404**: back links in the drill-down views rendered as
  `/api/dashboard/<id>&token=…` (missing `?tab=…`) in production, so the slug became
  `<id>&token=…` → 404. `next dev` rendered correctly; only minified builds broke.
- **Root cause**: SWC minifier drops the static `?tab=…` chunk when folding
  template-literal concatenation inlined into another template — see
  [conventions](conventions.md) → Gotchas. Not a stale deploy: a fresh clean build
  reproduced it.
- **Fix**: `pricingBackHref` / `seoBackHref` rewritten as single template literals.
  Verified with `next build && next start`: back links correct, and dev-vs-prod href
  parity checked across all four demo views. Deployed to prod.

## 2026-07-08 — SEO read-side fixes: pagination + per-listing batch selection

- **Diagnosed "new SEO upload not visible"** (Derek Clifton, listing `3ba45167…`): data + view join were fine; the real causes were in `lib/seo.js`.
- **Fixed 1000-row truncation**: PostgREST caps responses at 1000 rows; `getClientSeo` fetched unpaged, so large clients silently lost listings (prod showed 3 of 36 for the biggest client). Now pages by `raw_id` (migration `004_seo_metrics_raw_id.sql`, applied to the Hub DB).
- **Fixed multi-batch mixing**: multiple `download_date` batches coexist; buckets mixed dates non-deterministically and "Last updated" showed an arbitrary row's date. Now each listing keeps its newest batch **with non-null monthly values** — the Jul 3 export arrived all-null for 112/237 listings (Rankbreeze-side; needs re-export + re-upload).
- **Verified** locally against real Hub data: single-funnel client, 36-listing matrix client, demo; no secrets in HTML.
- **Next:** push to `main` (deploy also purges the 6 h CDN cache — that's the only invalidation mechanism after an upload); re-export the Jul 3 CSV from Rankbreeze and re-upload it in the Hub.

- **Shipped the SEO Visibility tab** (`?tab=seo`): migration `003_seo_metrics.sql`, `lib/seo.js`, SEO render components in `lib/render.js`, route branch, `generateMockSeoData`. Two commits on branch `claude/keen-merkle-3664ed` (`575c4ca` report module, `38645f0` SEO tab). See [decisions](decisions.md).
- **Verified** all three layouts (1 = funnel, 2–7 = cards, 8+ = matrix) against `docs/seo-drafts/` via the browser preview; no client JS.
- **Data loaded:** Rankbreeze CSV imported into `seo_metrics_raw` (43,991 rows, 218 Airbnb IDs; 191 matched, 27 unmatched, 76 clients with coverage). RLS enabled on the table.
- **Initialized this agent-memory system**: `AGENTS.md` as the routing file, `CLAUDE.md` → `@AGENTS.md`, and `docs/agent/` (this folder). The former knowledge-dump `AGENTS.md`/`CLAUDE.md` content was distilled into `project-map.md` / `conventions.md` / `integrations.md`.
- **Next:** confirm real clients render with `.env.local` creds; open PR `claude/keen-merkle-3664ed` → `main`; then run migration `003` in Supabase for prod (already imported to the Hub); decide funnel period semantics (last-complete-month vs snapshot-month) once reviewing real exports.


## 2026-09-17 — Two-property Blackbird training demo
Added `demo-blackbird` as a separate synthetic client in `lib/clients.js`, reusing the existing demo authorization and mock data path. Ashwood (Grand Prairie) and Guatemala (Buenos Aires) only; header is Blackbird Demo Portfolio with Sample Data badge and fictional-training context. Pricing, SEO, reservations and both listing drill-downs use generated data, with no database reads or mutations. The generic eight-property demo and real clients are unchanged. Production build and six rendered route checks passed without database credentials; invalid token rejects. This route is intended for the internal Assembly test account's Dashboard embed, replacing its incorrect real-client URL.

## 2026-10-12 — Dashboard Manager (beta dashboards)
Added `/admin` (single password `ADMIN_PASSWORD`; first built on Supabase Auth, switched same day), migration `005_dashboard_manager.sql` (`clients.dashboard_variant`, `dashboards` table), managed-slug resolution in `lib/clients.js`, `dataClient` routing + `no-store` for beta/managed in the route, and a "Beta Preview" header badge. Moved the misplaced Blackbird note out of `project-map.md`. Verified: `next build`, demo + demo-blackbird unchanged, `/admin` redirects to login. **Next:** apply migration 005 **before deploying** (`lib/clients.js` selects `clients.dashboard_variant`; without it every real client 503s), set `ADMIN_PASSWORD` + `NEXT_PUBLIC_SITE_URL` in Vercel, then test create/disable/expire end to end.
- Same day: admin restyled to match the RevFactor Hub; added dashboard **models** (`lib/layouts/`, migration `006_dashboard_layouts.sql`, Model selectors in `/admin`). Apply 006 before deploying (`lib/clients.js` selects `dashboard_layout`).
- First new model: **Performance Report** (`lib/layouts/performance-report.js`) from a client-facing mockup. Added LY/STLY fields + `hubListingId` to `lib/reports.js`, `lib/day-of-week.js`, mock day-of-week. SEO has no prior-year history (Rankbreeze rolling window), so funnel deltas are **vs similar listings**, not vs LY. Verified on demo and a real 77-listing client.
- Same day: new model **PriceLabs Report** (`lib/layouts/pricelabs-report.js`) — port of the `pricelabs-dashboard` per-client report (overview KPIs, revenue pacing, portfolio table, recent reservations; per-listing Calendar with price reasons / Booking insights / Neighborhood). Reads the pricelabs-dashboard DB (`lib/serving*.js`, new dep `postgres`, env `PRICELABS_SERVING_DATABASE_URL`); route gained a generic `layout.load()` hook; channel colors added to design tokens. Verified on the demo only (desktop + mobile, JS and no-JS detail paths, 404 for foreign listing keys, `next build`). **Next:** set `PRICELABS_SERVING_DATABASE_URL` (Vercel + `.env.local`), confirm `owner_key` = Hub `clients.id` on a real client via a beta dashboard link.
- 2026-10-13: confirmed `listing_owners.owner_key` = Hub `clients.id` on real data (both models render real clients). Extracted the calendar into `lib/calendar.js` and added it as a **Calendar** sub-view (2nd, after Overview) of the standard per-listing detail (matched by PriceLabs `listing_id`; hidden if the serving DB is unset or the listing is missing). Verified demo + a real client (7/7 listings), no-JS `?view=calendar&date=`, `next build`. Day-detail modal trimmed for clients: only last-pushed price + min stay, market factors, and market averages (no pre-customization/recommended price, customizations, thresholds or overrides).

## 2026-11-06 — Empty state for the Assembly Custom App
The Hub now serves one Assembly Custom App (`/portal/dashboard`) that redirects each client to their `dashboard_url`, for all clients. Here: added `renderSetupPage` (`lib/render.js`) + `setupResponse` (route) so no-data clients get a 200 branded setup page (`no-store`) instead of 500 in all three models; `pricelabs-report` `load()` returns `{ empty: true }`; header "Last updated" line drops missing parts. Verified by calling the route handler with real creds on a client with no `listings` rows (standard / performance-report / pricelabs-report → 200 setup; SEO → existing empty state; bad token → 401; demo unchanged). **Next:** deploy, then open the Custom App in Assembly as the test client.

## 2026-11-06 — Admin as the Assembly Internal-facing URL
`/admin` can be set as the Custom App's Internal-facing URL: `middleware.js` + `lib/assembly-auth.js` verify Assembly's `?token=` (AES-128-CBC with a key derived from `ASSEMBLY_DASHBOARD_APP_API_KEY`, plus an internal-user lookup) and set a partitioned `rf_admin_embed` cookie; `X-Frame-Options: DENY` on `/admin` replaced by CSP `frame-ancestors` (Assembly domains). Verified locally with self-made tokens: internal user → 200 "via Assembly" + cookie; client token, unknown user, garbage, spoofed header, tampered cookie → login; cookie alone works on other admin pages; no key in HTML. **Not verified:** a real token from Assembly, and whether Assembly's dashboard domain is in the default frame-ancestors list. **Next:** set the URL in Assembly App Setup, add the env var on Vercel, open the app as an internal user.

## 2026-11-06 — Admin: hide inactive, client search/filters, templates view
`lib/admin.js` `listClients` now excludes `status = 'inactive'` (28 clients; `keepId` keeps a dashboard's already-linked client in its edit form). Client table gained search + status/model/variant filters (`ClientFilters.js`, server-side `filterClients`, actions keep filters via a `back` field). New `/admin/templates` (+ `/[key]`): model catalog with demo-data previews and assign-to-client. To make previews work in production, the dashboard route now honours `?layout=` on the hardcoded demo slugs only. Verified in the dev preview (111 of 139 clients listed, search + filter, all three model previews, in-preview links keep `layout`); assignment form not submitted (would change a real client). `npm install` was needed locally (`geist`, `postgres` missing from node_modules).

## 2026-12-05 — MPI in the standard pricing report
Client ask (Lisa Roche, Dec 3): show MPI next to occupancy. Standard report layout: portfolio table gained **MPI (4mo)** (avg occupancy ÷ avg market occupancy over the same 4 forward months as `Occ (4mo)`, ratio, `indexColor`), and the per-listing Market Position "Position detail" table gained a monthly **MPI** column (`market_penetration_index_pct` / 100, falls back to occ ÷ market occ) with a one-line explainer. Helpers `formatMpi`, `mpiFromOcc`, `MPI_HELP` in `lib/render.js`. Verified on the demo (dev server, both views render, no console errors). Note: a 4-month MPI can read ~1.00 when one strong month is offset by empty far-out months; the monthly table shows the split.

## 2026-12-05 — "next 4 months" window runs into next year

- After #5 went live, Lisa Roche's MPI (4mo) read 2.29: in December the forward window held only December, because `listing.months` is the calendar year. `forwardMonths` (lib/render.js) now appends `listing.nextMonths` (next-year OTB rows that `getClientReport` already loads), so Sep–Dec still look 4 months ahead. Affects the "Occupancy (next 4 mo)" KPI, the Occ (4mo) / vs Market / MPI (4mo) columns. No next-year rows → old behavior.
