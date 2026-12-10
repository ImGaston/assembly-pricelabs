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

/** Read run-wide bounds independently of the current client's sparse listing rows. */
async function runBounds(sb, runId) {
  const boundary = async (ascending) => {
    const { data, error } = await sb.from('report_metrics').select('period')
      .eq('report_run_id', runId).order('period', { ascending }).limit(1);
    if (error) throw error;
    return data?.length ? normPeriod(data[0].period) : null;
  };
  return Promise.all([boundary(true), boundary(false)]);
}

function isFullMonth(period, [first, last]) {
  if (!first || !last) return false;
  // A rolling window has 13 calendar months, with two partial endpoints.
  return addMonths(first, 12) !== last || (period !== first && period !== last);
}

/** Use the newest full row for each listing/month. Keep unresolved gaps explicit. */
export async function fillMissingMonths(missing, runs, loadRows, loadBounds) {
  const filled = [];
  for (let start = 0; start < runs.length && missing.size; start += 4) {
    const batch = runs.slice(start, start + 4);
    const periods = [...new Set([...missing.values()].flatMap(set => [...set]))];
    const rows = await loadRows(batch.map(run => run.id), [...missing.keys()], periods);
    const rowsByRun = new Map();
    for (const row of rows) {
      if (!rowsByRun.has(row.report_run_id)) rowsByRun.set(row.report_run_id, []);
      rowsByRun.get(row.report_run_id).push(row);
    }
    for (const run of batch) {
      const candidates = (rowsByRun.get(run.id) || []).filter(row =>
        missing.get(String(row.listing_id))?.has(normPeriod(row.period)));
      if (!candidates.length) continue;
      const bounds = await loadBounds(run.id);
      for (const row of candidates) {
        const id = String(row.listing_id);
        const period = normPeriod(row.period);
        const needed = missing.get(id);
        if (!isFullMonth(period, bounds) || !needed?.delete(period)) continue;
        filled.push(row);
        if (!needed.size) missing.delete(id);
      }
    }
  }
  return filled;
}

async function backfillMetrics(sb, latestRunId, missing) {
  const { data: runs, error } = await sb.from('report_runs').select('id')
    .eq('status', 'completed').neq('id', latestRunId)
    .order('completed_at', { ascending: false }).order('id', { ascending: false }).limit(60);
  if (error) throw error;
  return fillMissingMonths(missing, runs || [],
    (runIds, listingIds, periods) => fetchMetrics(sb, {
      runIds, listingIds, periods, columns: 'report_run_id, ' + METRIC_COLUMNS,
    }),
    id => runBounds(sb, id));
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
  const listingRows = await fetchAllPaged(() => sb
    .from('report_listings')
    .select('listing_id, hub_listing_id, listing_name, city, bedroom_count, group_name')
    .eq('hub_client_id', client.id)
    .eq('report_run_id', run.id).order('listing_id'));

  // Sub-units of a multi-unit parent (only a couple exist, all empty) — the parent
  // already represents them, so drop them to avoid an inflated listing count.
  const listings = (listingRows || []).filter(
    (l) => l.listing_id && !String(l.listing_id).startsWith('_units_')
  );
  if (listings.length === 0) return null;

  const listingIds = listings.map((l) => String(l.listing_id));
  const [metricRows, bounds] = await Promise.all([
    fetchMetrics(sb, { runIds: [run.id], listingIds }), runBounds(sb, run.id),
  ]);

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
  for (const m of metricRows) if (isFullMonth(normPeriod(m.period), bounds)) add(m);

  const missing = new Map();
  for (const id of listingIds) {
    const gaps = new Set();
    for (let month = 1; month <= 12; month++) {
      if (!monthsByListing.get(id)?.has(month)) {
        gaps.add(`${year}-${String(month).padStart(2, '0')}-01`);
      }
    }
    if (gaps.size) missing.set(id, gaps);
  }
  if (missing.size) {
    for (const row of await backfillMetrics(sb, run.id, missing)) add(row);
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
    coverage: { expected: listingIds.length * 12, available: enriched.reduce((n, l) => n + l.months.length, 0) },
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
