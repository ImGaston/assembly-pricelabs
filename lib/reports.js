import { getSupabase } from './supabase.js';

/**
 * Report data layer.
 *
 * The Hub runs a daily ingestion pipeline that pulls a rich PriceLabs performance
 * report into Supabase (tables `report_runs`, `report_listings`, `report_metrics`).
 * Unlike the live PriceLabs `/v1/listings` snapshot, this gives 12 monthly rows per
 * listing (past months = actuals, future months = pace) with revenue, RevPAR,
 * occupancy, MPI, booking window and pickup — each with year-over-year comparisons.
 *
 * This module is the primary data source for the dashboard. `lib/pricelabs.js`
 * (live API) remains as a fallback for clients not yet covered by a report run.
 */

const runCache = { id: null, completedAt: null, timestamp: 0 };
const clientCache = new Map();
const TTL = 30 * 60 * 1000; // report refreshes once per day; 30 min is plenty

function num(x) {
  return x == null ? null : Number(x);
}

/** Resolve the most recent completed report run. */
async function getLatestRun() {
  if (runCache.id && Date.now() - runCache.timestamp < TTL) {
    return { id: runCache.id, completedAt: runCache.completedAt };
  }

  const sb = getSupabase();
  const { data, error } = await sb
    .from('report_runs')
    .select('id, completed_at')
    .eq('status', 'completed')
    .order('completed_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  if (!data) return null;

  runCache.id = data.id;
  runCache.completedAt = data.completed_at;
  runCache.timestamp = Date.now();
  return { id: data.id, completedAt: data.completed_at };
}

const MONTH_LABELS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function mapMetricRow(m) {
  const [year, monthNum] = String(m.period).split('-').map((v) => parseInt(v, 10));
  const revenue = num(m.rental_revenue);
  const revenueStly = num(m.rental_revenue_stly);
  let revenueYoy = num(m.rental_revenue_stly_yoy_pct);
  if (revenueYoy == null && revenue != null && revenueStly) {
    revenueYoy = ((revenue - revenueStly) / revenueStly) * 100;
  }

  return {
    period: m.period,
    year,
    monthNum,
    label: MONTH_LABELS[monthNum - 1] || String(monthNum),
    revenue,
    revenueStly,
    revenueYoy,
    revenueLy: num(m.rental_revenue_ly), // last year's final close (full month)
    revparLy: num(m.rental_revpar_ly),
    revparStly: num(m.rental_revpar_stly),
    occStly: num(m.adjusted_occupancy_stly_pct),
    marketRevparLy: num(m.market_revpar_ly),
    marketOccLy: num(m.market_occupancy_ly_pct),
    adr: num(m.rental_adr),
    adrYoy: num(m.rental_adr_stly_yoy_pct),
    marketAdr: num(m.market_adr),
    marketAdrYoy: num(m.market_adr_stly_yoy_pct),
    revpar: num(m.rental_revpar),
    marketRevpar: num(m.market_revpar),
    revparIndex: num(m.revpar_index),
    occ: num(m.adjusted_occupancy_pct),
    occLy: num(m.adjusted_occupancy_ly_pct),
    marketOcc: num(m.market_occupancy_pct),
    mpi: num(m.market_penetration_index_pct),
    bookingWindow: num(m.median_booking_window),
    bookingWindowLy: num(m.median_booking_window_ly),
    marketBookingWindow: num(m.market_median_booking_window),
    pickup30: num(m.booked_nights_pickup_30d),
    potentialRevenue: num(m.potential_revenue_open_inventory),
  };
}

const METRIC_COLUMNS =
  'listing_id, period, rental_revenue, rental_revenue_stly, rental_revenue_stly_yoy_pct, ' +
  'rental_revenue_ly, rental_adr, rental_adr_stly_yoy_pct, market_adr, market_adr_stly_yoy_pct, ' +
  'rental_revpar, rental_revpar_ly, rental_revpar_stly, market_revpar, market_revpar_ly, revpar_index, ' +
  'adjusted_occupancy_pct, adjusted_occupancy_ly_pct, adjusted_occupancy_stly_pct, market_occupancy_pct, market_occupancy_ly_pct, market_penetration_index_pct, ' +
  'median_booking_window, median_booking_window_ly, market_median_booking_window, ' +
  'booked_nights_pickup_30d, potential_revenue_open_inventory';

const PAGE = 1000; // Hub PostgREST caps every select at db-max-rows = 1000

/** `2026-11`, `2026-11-01` → `2026-11-01`. */
function normPeriod(p) {
  const [y, m] = String(p).split('-');
  return `${y}-${String(m).padStart(2, '0')}-01`;
}

/** Read every matching row, paging past the 1000-row cap under a stable order. */
async function fetchAllPaged(build) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < PAGE) return out;
  }
}

/** Metric rows for the given runs / listings (optionally only some periods). */
function fetchMetrics(sb, { runIds, listingIds, periods = null, columns = METRIC_COLUMNS }) {
  return fetchAllPaged(() => {
    let q = sb
      .from('report_metrics')
      .select(columns)
      .in('report_run_id', runIds)
      .in('listing_id', listingIds);
    if (periods) q = q.in('period', periods);
    return q.order('period').order('listing_id').order('report_run_id');
  });
}

/** `2026-11-01` + n months → `YYYY-MM-01`. */
function addMonths(period, n) {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

/**
 * Periods of one run that hold a full month. A rolling template window starts
 * *today* (e.g. 2026-11-28 → 2027-11-27), so its first month only covers the days
 * left and its 13th month (same month, a year later) stops at yesterday's date;
 * drop both partial ends. Calendar-year windows (Jan–Dec) are full throughout.
 */
function fullPeriods(periods) {
  const sorted = [...periods].sort();
  const first = sorted[0];
  const last = first && addMonths(first, 12);
  if (first && periods.has(last)) return new Set(sorted.filter((p) => p !== first && p !== last));
  return new Set(sorted);
}

/**
 * Rows for `periods` the latest run lacks as full months, each taken from the
 * newest completed run that holds it as a full month (closed months are actuals,
 * so an older run is a valid source). Probes a few listings to learn every run's
 * window (cheap), then loads only the chosen runs for all listings.
 */
async function backfillMetrics(sb, { latestRunId, listingIds, periods }) {
  const { data: runs, error } = await sb
    .from('report_runs')
    .select('id, completed_at')
    .eq('status', 'completed')
    .neq('id', latestRunId)
    .order('completed_at', { ascending: false })
    .limit(60);
  if (error) throw error;
  if (!runs?.length) return [];

  const probe = await fetchMetrics(sb, {
    runIds: runs.map((r) => r.id),
    listingIds: listingIds.slice(0, 3),
    columns: 'report_run_id, period',
  });
  const windows = new Map(); // run id → Set(period)
  for (const r of probe) {
    if (!windows.has(r.report_run_id)) windows.set(r.report_run_id, new Set());
    windows.get(r.report_run_id).add(normPeriod(r.period));
  }

  const byRun = new Map(); // run id → periods to load from it
  for (const p of periods) {
    const src = runs.find((r) => windows.has(r.id) && fullPeriods(windows.get(r.id)).has(p));
    if (!src) continue;
    if (!byRun.has(src.id)) byRun.set(src.id, []);
    byRun.get(src.id).push(p);
  }
  const rows = [];
  for (const [id, ps] of byRun) {
    rows.push(...(await fetchMetrics(sb, { runIds: [id], listingIds, periods: ps })));
  }
  return rows;
}

/**
 * Build the report-backed data shape for a client. Returns null when the client
 * has no coverage in the latest run (caller should fall back to the live API).
 *
 * @param {Object} client - Canonical client from lib/clients.js (id === hub_client_id)
 * @returns {Promise<Object|null>} Report data shape consumed by lib/render.js
 */
export async function getClientReport(client) {
  const cached = clientCache.get(client.id);
  if (cached && Date.now() - cached.timestamp < TTL) return cached.data;

  const run = await getLatestRun();
  if (!run) return null;

  const sb = getSupabase();
  const { data: listingRows, error: listingErr } = await sb
    .from('report_listings')
    .select('listing_id, hub_listing_id, listing_name, city, bedroom_count, group_name')
    .eq('hub_client_id', client.id)
    .eq('report_run_id', run.id);

  if (listingErr) throw listingErr;

  // Sub-units of a multi-unit parent (only a couple exist, all empty) — the parent
  // already represents them, so drop them to avoid an inflated listing count.
  const listings = (listingRows || []).filter(
    (l) => l.listing_id && !String(l.listing_id).startsWith('_units_')
  );
  if (listings.length === 0) return null;

  const listingIds = listings.map((l) => String(l.listing_id));
  const metricRows = await fetchMetrics(sb, { runIds: [run.id], listingIds });

  // The run's window is set in the PriceLabs template and is not always the
  // calendar year (2026-11-17 → it was a rolling today → +12 months, whose first
  // month is partial). Layouts expect one calendar year, Jan–Dec, keyed by month
  // number, so normalize here: keep only full months of the current year, and
  // backfill the rest from the newest completed run that has them as full months.
  const now = new Date();
  const year = now.getFullYear();
  const asOf = year * 100 + (now.getMonth() + 1);

  const monthsByListing = new Map(); // current year
  const nextByListing = new Map(); // next year (OTB), only when the run reaches it
  const add = (m) => {
    const row = mapMetricRow(m);
    const target = row.year === year ? monthsByListing : row.year === year + 1 ? nextByListing : null;
    if (!target) return;
    const key = String(m.listing_id);
    if (!target.has(key)) target.set(key, new Map());
    const byMonth = target.get(key);
    if (!byMonth.has(row.monthNum)) byMonth.set(row.monthNum, row);
  };
  const present = fullPeriods(new Set(metricRows.map((m) => normPeriod(m.period))));
  for (const m of metricRows) if (present.has(normPeriod(m.period))) add(m);

  const missing = [];
  for (let mo = 1; mo <= 12; mo++) {
    const p = `${year}-${String(mo).padStart(2, '0')}-01`;
    if (!present.has(p)) missing.push(p);
  }
  if (missing.length) {
    for (const m of await backfillMetrics(sb, { latestRunId: run.id, listingIds, periods: missing })) add(m);
  }
  const sorted = (byMonth) => [...(byMonth?.values() || [])].sort((a, b) => a.monthNum - b.monthNum);

  const overrides = client.nameOverrides || {};
  const enriched = listings.map((l) => {
    const id = String(l.listing_id);
    const override = overrides[id] || {};
    const months = sorted(monthsByListing.get(id));
    const cityFromReport = l.city || '';
    return {
      listingId: id,
      hubListingId: l.hub_listing_id || null,
      name: override.name || l.listing_name || id,
      city: override.city || cityFromReport,
      bedrooms: l.bedroom_count || null,
      group: l.group_name || '',
      months,
      nextMonths: sorted(nextByListing.get(id)), // year + 1, on the books
    };
  });

  const data = {
    source: 'report',
    isUsingMockData: false,
    fetchedAt: run.completedAt,
    year,
    asOf, // numeric YYYYMM used to split actuals vs forecast
    listings: enriched,
  };

  clientCache.set(client.id, { data, timestamp: Date.now() });
  return data;
}

export function clearReportCache() {
  runCache.id = null;
  clientCache.clear();
}
