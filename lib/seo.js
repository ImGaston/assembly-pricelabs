import { getSupabase } from './supabase.js';

/**
 * SEO (Airbnb search-funnel) data layer.
 *
 * Data originates from a manual Rankbreeze CSV export loaded into Supabase
 * (`seo_metrics_raw`) and read back through the `seo_metrics` view, which
 * normalizes metric labels + side and resolves each row to a Hub listing/client
 * via the generated `listings.airbnb_id` join (see migrations/003_seo_metrics.sql).
 *
 * Unlike the PriceLabs report, every metric is a `my` vs `similar` pair — the
 * funnel and all coloring compare the two, never absolute values. Monthly metrics
 * span a rolling window around the export date (e.g. Jul 2026 – Jun 2027 for a
 * Dec 2026 download); `city_rank` is a single snapshot broken out by guest count
 * (1–16).
 *
 * Funnel period (matches what Rankbreeze shows): anchor month = the month of the
 * listing's chosen batch `download_date` (not today), window = anchor + the next
 * FUNNEL_FORWARD_MONTHS months, crossing the year when needed. Counts are summed
 * over the window, rates are a simple average of the non-zero months (see
 * aggregateStage). The Metrics Board keeps raw monthly values around the anchor.
 *
 * Mirrors lib/reports.js conventions: Supabase singleton, in-memory cache w/ TTL,
 * returns a render-ready shape (or null when the client has no SEO coverage).
 */

const clientCache = new Map();
const TTL = 30 * 60 * 1000; // export refreshes rarely; 30 min like reports.js

// The six funnel stages, ordered visibility → interest → conversion.
const FUNNEL_KEYS = [
  'first_page_impressions', // 1 · Positioning & Views
  'ctr',                    // 2 · Openings & Clicks
  'views',                  // 2 · Openings & Clicks
  'wishlists',              // 3 · Conversion
  'booking_rate',           // 3 · Conversion (view → booking)
  'overall_conversion',     // 3 · Conversion (impression → booking)
];

// Funnel window length after the anchor month (anchor + 3 = 4 months). Deduced
// by matching one listing against Rankbreeze (Dec 29, 2026 export), not from
// Rankbreeze docs — change it here only, never per case.
const FUNNEL_FORWARD_MONTHS = 3;

// Funnel stages that are counts (summed over the window). The rest are rates,
// averaged over the months with a non-zero value.
const SUM_KEYS = new Set(['first_page_impressions', 'views', 'wishlists']);

// Metrics shown on the metrics board (my-side monthly trend).
const BOARD_KEYS = [...FUNNEL_KEYS, 'occupancy', 'adr'];

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function num(x) {
  return x == null ? null : Number(x);
}

// 'Jun 25, 2026' (Rankbreeze download_date, text) -> epoch ms; 0 when unparsable
// so undated rows sort oldest. Memoized — called per row on large clients.
const dateMsCache = new Map();
function downloadDateMs(s) {
  if (!s) return 0;
  if (!dateMsCache.has(s)) {
    const t = Date.parse(s);
    dateMsCache.set(s, Number.isNaN(t) ? 0 : t);
  }
  return dateMsCache.get(s);
}

// PostgREST caps every response at 1000 rows; large clients (36 listings ≈ 14k
// view rows) silently lose listings without paging. Ordered by raw_id for a
// stable page sequence (added to the view in migrations/004).
const PAGE_SIZE = 1000;
async function fetchClientRows(sb, clientId) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await sb
      .from('seo_metrics')
      .select('hub_listing_id, listing_name, metric_key, side, period, guest_count, value, download_date')
      .eq('hub_client_id', clientId)
      .order('raw_id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    if (data) rows.push(...data);
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

// 'MM-YYYY' -> { year, month, key }. Returns null for rank rows / blank periods.
function parsePeriod(p) {
  if (!p) return null;
  const parts = String(p).split('-');
  if (parts.length !== 2) return null;
  const month = parseInt(parts[0], 10);
  const year = parseInt(parts[1], 10);
  if (!month || !year) return null;
  return { year, month, key: year * 100 + month };
}

// year*100+month -> 'MM-YYYY'
function keyToPeriod(k) {
  if (k == null) return null;
  const year = Math.floor(k / 100);
  const month = k % 100;
  return `${String(month).padStart(2, '0')}-${year}`;
}

// Shift a year*100+month key by ±N months, rolling the year.
function addMonths(key, delta) {
  if (key == null) return null;
  let year = Math.floor(key / 100);
  let month = (key % 100) + delta;
  while (month > 12) { month -= 12; year += 1; }
  while (month < 1) { month += 12; year -= 1; }
  return year * 100 + month;
}

function shortLabel(k) {
  return `${MONTH_SHORT[(k % 100) - 1]} ${Math.floor(k / 100)}`;
}

// Window range label, e.g. 'Dec 2026 – Mar 2027'.
function windowLabel(anchorKey) {
  return `${shortLabel(anchorKey)} – ${shortLabel(addMonths(anchorKey, FUNNEL_FORWARD_MONTHS))}`;
}

function currentMonthKey() {
  const now = new Date();
  return now.getUTCFullYear() * 100 + now.getUTCMonth() + 1;
}

const MONTH_INDEX = Object.fromEntries(MONTH_SHORT.map((m, i) => [m.toLowerCase(), i + 1]));

/**
 * Anchor month (year*100+month) from a Rankbreeze download_date. Reads the
 * month/year straight from the text ('Dec 29, 2026', 'December 2026',
 * '2026-12-29') so no timezone conversion can shift it to a neighbouring
 * month. Unparsable or missing → current month.
 */
function anchorKeyFromDownloadDate(s) {
  if (s) {
    const str = String(s).trim();
    const iso = str.match(/^(\d{4})-(\d{1,2})/);
    if (iso) {
      const y = +iso[1], m = +iso[2];
      if (m >= 1 && m <= 12) return y * 100 + m;
    }
    const named = str.match(/^([A-Za-z]{3})[A-Za-z]*\.?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?(\d{4})\b/);
    if (named && MONTH_INDEX[named[1].toLowerCase()]) {
      return +named[2] * 100 + MONTH_INDEX[named[1].toLowerCase()];
    }
  }
  return currentMonthKey();
}

/**
 * Aggregate one side of a funnel stage over the window months.
 * Counts: sum. Rates: simple (unweighted) mean of the months whose value ≠ 0.
 * No value at all (all null/missing) → null; values present but all 0 → 0.
 * Unrounded — rounding happens at display time.
 */
function aggregateStage(key, values) {
  const present = values.filter((v) => v != null);
  if (present.length === 0) return null;
  if (SUM_KEYS.has(key)) return present.reduce((s, v) => s + v, 0);
  const nonZero = present.filter((v) => v !== 0);
  if (nonZero.length === 0) return 0;
  return nonZero.reduce((s, v) => s + v, 0) / nonZero.length;
}

/** Build the render shape for one listing from its chosen batch's view rows. */
function buildListing(hubListingId, listRows, anchorKey) {
  const name = listRows.find((r) => r.listing_name)?.listing_name || String(hubListingId);

  // Index monthly metrics: metric_key -> Map(periodKey -> {my, similar}).
  const monthly = {};
  const rankRows = [];
  for (const r of listRows) {
    if (r.metric_key === 'city_rank') {
      rankRows.push(r);
      continue;
    }
    const p = parsePeriod(r.period);
    if (!p) continue;
    if (!monthly[r.metric_key]) monthly[r.metric_key] = new Map();
    const bucket = monthly[r.metric_key].get(p.key) || { my: null, similar: null };
    if (r.side === 'my') bucket.my = num(r.value);
    else bucket.similar = num(r.value);
    monthly[r.metric_key].set(p.key, bucket);
  }

  // Funnel over the window (anchor + FUNNEL_FORWARD_MONTHS), aggregated the same
  // way for both sides; ratio + health (stages where my ≥ similar) from the
  // aggregated values.
  const windowKeys = Array.from({ length: FUNNEL_FORWARD_MONTHS + 1 }, (_, i) => addMonths(anchorKey, i));
  const funnel = {};
  let above = 0;
  for (const key of FUNNEL_KEYS) {
    const at = (side) => windowKeys.map((k) => monthly[key]?.get(k)?.[side] ?? null);
    const my = aggregateStage(key, at('my'));
    const similar = aggregateStage(key, at('similar'));
    const ratio =
      my != null && similar != null && similar !== 0 ? +(my / similar).toFixed(3) : null;
    funnel[key] = { my, similar, ratio };
    if (my != null && similar != null && my >= similar) above += 1;
  }

  // Board: raw monthly my-side values for prev / anchor / next month (e.g.
  // Nov / Dec / Jan for a Dec download), "Now" on the anchor.
  const boardKeys = [addMonths(anchorKey, -1), anchorKey, addMonths(anchorKey, 1)];
  const board = {};
  for (const key of BOARD_KEYS) {
    board[key] = boardKeys.map((k) => {
      const b = monthly[key]?.get(k);
      return {
        period: keyToPeriod(k),
        label: MONTH_SHORT[(k % 100) - 1] || String(k % 100),
        value: b ? b.my : null,
        isNow: k === anchorKey,
      };
    });
  }

  // Trend: 12-month my-vs-similar series per available metric_key.
  const trend = {};
  for (const key of Object.keys(monthly)) {
    const entries = [...monthly[key].entries()].sort((a, b) => a[0] - b[0]);
    trend[key] = entries.map(([k, b]) => ({ period: keyToPeriod(k), my: b.my, similar: b.similar }));
  }

  // Rank: my-side city_rank snapshot, by guest count, + average position. When
  // the export carries a similar-side rank, expose the market average too.
  const pods = rankRows
    .filter((r) => r.side === 'my' && r.guest_count != null)
    .map((r) => ({ guest_count: Number(r.guest_count), position: num(r.value) }))
    .sort((a, b) => a.guest_count - b.guest_count);
  const positions = pods.map((p) => p.position).filter((v) => v != null);
  const avg = positions.length
    ? +(positions.reduce((s, v) => s + v, 0) / positions.length).toFixed(1)
    : null;
  const marketPositions = rankRows
    .filter((r) => r.side === 'similar' && r.guest_count != null)
    .map((r) => num(r.value))
    .filter((v) => v != null);
  const marketAvg = marketPositions.length
    ? +(marketPositions.reduce((s, v) => s + v, 0) / marketPositions.length).toFixed(1)
    : null;

  return {
    hubListingId,
    listingId: hubListingId,
    name,
    city: '',
    period: keyToPeriod(anchorKey),
    periodLabel: windowLabel(anchorKey),
    funnel,
    health: { above, total: FUNNEL_KEYS.length },
    rank: { pods, avg, marketAvg },
    board,
    trend,
  };
}

/**
 * Build the SEO data shape for a client. Returns null when the client has no SEO
 * coverage in the loaded export (caller renders an empty state).
 *
 * @param {Object} client - Canonical client from lib/clients.js (id === hub_client_id)
 * @returns {Promise<Object|null>} SEO data shape consumed by lib/render.js
 */
export async function getClientSeo(client) {
  const cached = clientCache.get(client.id);
  if (cached && Date.now() - cached.timestamp < TTL) return cached.data;

  const sb = getSupabase();
  const rows = await fetchClientRows(sb, client.id);
  const data = buildClientSeo(rows);
  if (!data) return null;

  clientCache.set(client.id, { data, timestamp: Date.now() });
  return data;
}

/**
 * Pure shaping step (no I/O): `seo_metrics` view rows for one client → render
 * shape, or null when no row resolves to a listing. Exported for verification.
 */
export function buildClientSeo(rows) {
  if (!rows || rows.length === 0) return null;

  // Group by listing; skip unmatched / metric-less rows.
  const byListing = new Map();
  for (const r of rows) {
    if (!r.hub_listing_id || !r.metric_key) continue;
    if (!byListing.has(r.hub_listing_id)) byListing.set(r.hub_listing_id, []);
    byListing.get(r.hub_listing_id).push(r);
  }
  if (byListing.size === 0) return null;

  // Every upload batch coexists in seo_metrics_raw (one per download_date), so
  // mixing dates would make the funnel/board buckets non-deterministic. Keep
  // each listing's newest batch that actually carries monthly values —
  // Rankbreeze exports can arrive with all-null values for listings it hasn't
  // refreshed (112/237 in the Jul 2026 export) — falling back to the newest
  // batch outright. Per-listing (not per-client) so a listing missing or empty
  // in the newest export keeps showing its last known data. The chosen batch's
  // download_date also sets that listing's funnel anchor month.
  let latestMs = -1;
  let latestDate = null;
  const listings = [];
  for (const [id, listRows] of byListing) {
    const batchHasValues = new Map(); // download_date ms -> any non-null monthly value
    const batchText = new Map(); // download_date ms -> raw download_date text
    for (const r of listRows) {
      const ms = downloadDateMs(r.download_date);
      const monthlyValue =
        r.metric_key !== 'city_rank' && r.value != null && parsePeriod(r.period) != null;
      batchHasValues.set(ms, batchHasValues.get(ms) || monthlyValue);
      if (!batchText.has(ms)) batchText.set(ms, r.download_date);
    }
    const batches = [...batchHasValues.keys()].sort((a, b) => b - a);
    const chosen = batches.find((ms) => batchHasValues.get(ms)) ?? batches[0];
    const chosenRows = listRows.filter((r) => downloadDateMs(r.download_date) === chosen);
    const chosenDate = batchText.get(chosen);
    listings.push(buildListing(id, chosenRows, anchorKeyFromDownloadDate(chosenDate)));
    if (chosen > latestMs) {
      latestMs = chosen;
      latestDate = chosenDate;
    }
  }

  // Client-level period = the most recent chosen batch's window.
  const clientAnchor = anchorKeyFromDownloadDate(latestDate);
  const fetchedAt = latestMs > 0 ? new Date(latestMs).toISOString() : new Date().toISOString();

  return {
    source: 'seo',
    isUsingMockData: false,
    fetchedAt,
    period: keyToPeriod(clientAnchor),
    periodLabel: windowLabel(clientAnchor),
    listings,
  };
}

export function clearSeoCache() {
  clientCache.clear();
}
