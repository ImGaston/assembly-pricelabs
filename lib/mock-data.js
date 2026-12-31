/**
 * Mock data module for development and API fallback.
 * Defines the canonical internal data shape that lib/pricelabs.js maps to
 * and lib/render.js consumes.
 */

// Seeded pseudo-random for deterministic mock data per listing
function seededRandom(seed) {
  let s = seed;
  return function () {
    s = (s * 16807 + 0) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

function randomBetween(rng, min, max) {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function formatDate(date) {
  return date.toISOString().split('T')[0];
}

function isWeekend(date) {
  const day = date.getDay();
  return day === 5 || day === 6; // Friday, Saturday
}

function generatePriceArray(days, basePrice, rng) {
  const prices = [];
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (let i = 0; i < days; i++) {
    const date = new Date(today);
    date.setDate(date.getDate() + i);

    const weekend = isWeekend(date);
    const weekendMultiplier = weekend ? 1.2 + rng() * 0.3 : 1.0;
    // Seasonal variation: slight bump for dates further out
    const seasonalMultiplier = 0.9 + (rng() * 0.2) + (i / days) * 0.1;
    const demandScore = weekend ? 0.5 + rng() * 0.4 : 0.2 + rng() * 0.5;

    const recommendedPrice = Math.round(basePrice * weekendMultiplier * seasonalMultiplier);
    const minStay = weekend ? 2 : 1;
    // ~35% of dates are booked, more likely for near-term dates
    const bookingChance = i < 15 ? 0.45 : i < 30 ? 0.3 : 0.2;
    const isBooked = rng() < bookingChance;

    prices.push({
      date: formatDate(date),
      recommendedPrice,
      minStay,
      basePrice,
      isWeekend: weekend,
      isBooked,
      demandScore: +demandScore.toFixed(2),
    });
  }
  return prices;
}

/**
 * Generate mock data for a set of listings.
 * @param {Object[]} listings - Array of {listingId, name, city} from clients.json
 * @returns {Object} Canonical data shape
 */
function generateMockData(listings) {
  const now = new Date();

  const enrichedListings = listings.map((listing) => {
    const rng = seededRandom(hashString(listing.listingId));
    const basePrice = randomBetween(rng, 150, 500);
    const occupancy = randomBetween(rng, 55, 85);
    const marketOcc = randomBetween(rng, 58, 72);
    const nightsBooked = randomBetween(rng, 3, 12);

    // Random recent booking date (within last 30 days)
    const daysAgo = randomBetween(rng, 1, 30);
    const lastBooked = new Date(now);
    lastBooked.setDate(lastBooked.getDate() - daysAgo);

    const adrPast30 = randomBetween(rng, 200, 600);
    const stlyAdrPast30 = Math.round(adrPast30 * (0.85 + rng() * 0.3));

    return {
      listingId: listing.listingId,
      name: listing.name,
      city: listing.city,
      bedrooms: randomBetween(rng, 1, 6),
      bathrooms: randomBetween(rng, 1, 4),
      basePrice,
      dataUnavailable: false,
      occupancy30d: occupancy,
      marketOccupancy30d: marketOcc,
      nightsBooked15d: nightsBooked,
      lastBookedDate: formatDate(lastBooked),
      mpi30d: +(occupancy / marketOcc).toFixed(2),
      adrPast30,
      adrNext30: randomBetween(rng, 200, 600),
      stlyAdrPast30,
      adrPast90: randomBetween(rng, 250, 550),
    };
  });

  return {
    listings: enrichedListings,
    fetchedAt: now.toISOString(),
    hasErrors: false,
    isUsingMockData: true,
  };
}

const MONTH_LABELS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

// Seasonal demand curve for a Smoky Mountains STR market (peak summer + fall).
const SEASON = [0.55, 0.6, 0.75, 0.8, 0.85, 1.0, 0.95, 0.8, 0.7, 0.85, 0.75, 0.65];

/**
 * Generate mock report data (12 monthly rows per listing) matching the shape of
 * lib/reports.js, so the demo client showcases the report-backed dashboard layout.
 * @param {Object[]} listings - Array of {listingId, name, city}
 * @returns {Object} Report data shape consumed by lib/render.js
 */
function generateMockReportData(listings) {
  const now = new Date();
  const year = now.getFullYear();
  const asOf = year * 100 + (now.getMonth() + 1);

  const enriched = listings.map((listing) => {
    const rng = seededRandom(hashString(listing.listingId));
    const bedrooms = randomBetween(rng, 2, 6);
    const baseAdr = 180 + bedrooms * 70 + randomBetween(rng, -30, 60);
    // Separate stream for last-year fields so the existing demo figures don't shift.
    const lyRng = seededRandom(hashString('ly-' + listing.listingId));

    const months = MONTH_LABELS.map((label, i) => {
      const season = SEASON[i];
      const occ = Math.min(98, Math.round((45 + season * 45 + (rng() * 10 - 5))));
      const marketOcc = Math.min(95, Math.round(occ * (0.78 + rng() * 0.15)));
      const adr = Math.round(baseAdr * (0.85 + season * 0.5));
      const marketAdr = Math.round(adr * (0.7 + rng() * 0.15));
      const revpar = Math.round((adr * occ) / 100);
      const marketRevpar = Math.round((marketAdr * marketOcc) / 100);
      const revparIndex = marketRevpar > 0 ? +((revpar / marketRevpar) * 100).toFixed(1) : null;
      // ~30 nights of inventory per month
      const revenue = Math.round((adr * occ * 30) / 100);
      const revenueStly = Math.round(revenue * (0.82 + rng() * 0.35));
      const revenueYoy = revenueStly > 0 ? +(((revenue - revenueStly) / revenueStly) * 100).toFixed(1) : null;
      const lyFactor = 0.82 + lyRng() * 0.3;
      const occLy = Math.min(98, Math.round(occ * (0.88 + lyRng() * 0.2)));

      return {
        period: `${year}-${String(i + 1).padStart(2, '0')}-01`,
        year,
        monthNum: i + 1,
        label,
        revenue,
        revenueStly,
        revenueYoy,
        revenueLy: Math.round(revenue * lyFactor),
        revparLy: Math.round(revpar * lyFactor),
        revparStly: Math.round(revpar * (revenueStly / Math.max(revenue, 1))),
        occLy,
        occStly: Math.max(0, occLy - randomBetween(lyRng, 0, 4)),
        marketRevparLy: Math.round(marketRevpar * (0.9 + lyRng() * 0.15)),
        marketOccLy: Math.min(95, Math.round(marketOcc * (0.92 + lyRng() * 0.12))),
        adr,
        marketAdr,
        revpar,
        marketRevpar,
        revparIndex,
        occ,
        marketOcc,
        mpi: marketOcc > 0 ? +((occ / marketOcc) * 100).toFixed(1) : null,
        bookingWindow: randomBetween(rng, 14, 120),
        pickup30: randomBetween(rng, 4, 28),
        potentialRevenue: randomBetween(rng, 500, 6000),
      };
    });

    return {
      listingId: listing.listingId,
      hubListingId: listing.listingId, // mock SEO keys listings by the same id
      name: listing.name,
      city: listing.city,
      bedrooms,
      group: '',
      months,
    };
  });

  return {
    source: 'report',
    isUsingMockData: true,
    fetchedAt: now.toISOString(),
    year,
    asOf,
    listings: enriched,
  };
}

/**
 * Generate mock recent reservations matching the shape of lib/reservations.js,
 * so the demo client showcases the Recent Reservations section.
 * @param {Object[]} listings - Array of {listingId, name, city}
 * @param {number} count - How many reservations to generate
 * @returns {Object[]} Reservation rows consumed by lib/render.js
 */
function generateMockReservations(listings, count = 6) {
  if (!listings || listings.length === 0) return [];
  const channels = ['airbnb', 'airbnb', 'vrbo', 'airbnb', 'bcom', 'manual'];
  const now = new Date();

  return Array.from({ length: count }, (_, i) => {
    const listing = listings[i % listings.length];
    const rng = seededRandom(hashString(listing.listingId) + i);

    const bookedAt = new Date(now);
    bookedAt.setDate(bookedAt.getDate() - i * 2 - randomBetween(rng, 0, 1));
    const checkIn = new Date(bookedAt);
    checkIn.setDate(checkIn.getDate() + randomBetween(rng, 10, 90));
    const nights = randomBetween(rng, 2, 7);
    const checkOut = new Date(checkIn);
    checkOut.setDate(checkOut.getDate() + nights);
    const adr = randomBetween(rng, 180, 480);

    return {
      listingId: listing.listingId,
      listingName: listing.name,
      bookedAt: bookedAt.toISOString(),
      checkIn: formatDate(checkIn),
      checkOut: formatDate(checkOut),
      nights,
      channel: channels[i % channels.length],
      revenue: adr * nights,
      adr,
      bookingWindow: Math.round((checkIn - bookedAt) / 86400000),
      currency: 'USD',
    };
  });
}

// --- SEO (Airbnb search-funnel) mock data ---

const MONTH_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

const SEO_FUNNEL_KEYS = [
  'first_page_impressions', 'ctr', 'views',
  'wishlists', 'booking_rate', 'overall_conversion',
];
const SEO_BOARD_KEYS = [...SEO_FUNNEL_KEYS, 'occupancy', 'adr'];
// Same funnel window + aggregation rule as lib/seo.js (anchor + 3 months;
// counts summed, rates = mean of non-zero months).
const SEO_FORWARD_MONTHS = 3;
const SEO_SUM_KEYS = new Set(['first_page_impressions', 'views', 'wishlists']);

function aggregateSeoStage(key, values) {
  const present = values.filter((v) => v != null);
  if (present.length === 0) return null;
  if (SEO_SUM_KEYS.has(key)) return present.reduce((s, v) => s + v, 0);
  const nonZero = present.filter((v) => v !== 0);
  if (nonZero.length === 0) return 0;
  return nonZero.reduce((s, v) => s + v, 0) / nonZero.length;
}

function seoShortLabel(k) {
  return `${MONTH_SHORT[(k % 100) - 1]} ${Math.floor(k / 100)}`;
}

function keyToPeriod(k) {
  const year = Math.floor(k / 100);
  const month = k % 100;
  return `${String(month).padStart(2, '0')}-${year}`;
}

function addMonths(key, delta) {
  let year = Math.floor(key / 100);
  let month = (key % 100) + delta;
  while (month > 12) { month -= 12; year += 1; }
  while (month < 1) { month += 12; year -= 1; }
  return year * 100 + month;
}

// Rates keep two decimals; occupancy one; counts/levels are whole numbers.
function roundSeoMetric(key, v) {
  if (key === 'ctr' || key === 'booking_rate' || key === 'overall_conversion') {
    return +v.toFixed(2);
  }
  if (key === 'occupancy') return +v.toFixed(1);
  return Math.round(v);
}

/**
 * Generate mock SEO data matching the shape of lib/seo.js `getClientSeo`, so the
 * demo client showcases the SEO Visibility tab without any Supabase data. Mirrors
 * the drafts' narrative: strong on reach (impressions/views/wishlists), softer on
 * click-through and conversion.
 * @param {Object[]} listings - Array of {listingId, name, city}
 * @returns {Object} SEO data shape consumed by lib/render.js
 */
function generateMockSeoData(listings) {
  const now = new Date();
  const year = now.getFullYear();
  // No download_date in the demo: anchor on the current month (the "export
  // downloaded today" case, and seo.js's fallback for an unparsable date).
  const anchorKey = year * 100 + now.getMonth() + 1;
  const monthKeys = Array.from({ length: 12 }, (_, i) => year * 100 + (i + 1));
  const funnelKeys = Array.from({ length: SEO_FORWARD_MONTHS + 1 }, (_, i) => addMonths(anchorKey, i));
  const boardKeys = [addMonths(anchorKey, -1), anchorKey, addMonths(anchorKey, 1)];
  // Months the window/board need outside the current year (Oct–Dec anchors run
  // into next year, a Jan anchor's board reaches back a year).
  const extraKeys = [...new Set([...funnelKeys, ...boardKeys])].filter((k) => !monthKeys.includes(k));

  // Baseline (mid-year) level per metric — the seasonal curve scales it.
  const BASE = (rng) => ({
    first_page_impressions: randomBetween(rng, 18000, 130000),
    ctr: 2.5 + rng() * 8,
    views: randomBetween(rng, 1200, 5200),
    wishlists: randomBetween(rng, 30, 400),
    booking_rate: 0.7 + rng() * 1.8,
    overall_conversion: 0.03 + rng() * 0.25,
    occupancy: randomBetween(rng, 60, 97),
    adr: randomBetween(rng, 190, 700),
  });

  const enriched = listings.map((listing) => {
    const rng = seededRandom(hashString('seo-' + listing.listingId));
    const base = BASE(rng);
    // Edge vs. similar listings: reach metrics run far ahead, rate metrics behind.
    const edge = {
      first_page_impressions: 8 + rng() * 55,
      views: 4 + rng() * 22,
      wishlists: 1.5 + rng() * 7,
      ctr: 0.3 + rng() * 0.45,
      booking_rate: 0.35 + rng() * 0.5,
      overall_conversion: 0.08 + rng() * 0.5,
      occupancy: 0.9 + rng() * 0.35,
      adr: 0.9 + rng() * 0.5,
    };

    // monthly[metric] = Map(periodKey -> {my, similar})
    const monthly = {};
    for (const key of SEO_BOARD_KEYS) {
      monthly[key] = new Map();
      monthKeys.forEach((mk, i) => {
        const season = SEASON[i];
        const noise = 0.9 + rng() * 0.2;
        const my = base[key] * (0.7 + season * 0.5) * noise;
        const similar = my / edge[key];
        monthly[key].set(mk, {
          my: roundSeoMetric(key, my),
          similar: roundSeoMetric(key, similar),
        });
      });
    }
    // Cross-year months come from their own seeded stream so the current-year
    // values (and the rank draws below) stay exactly as before.
    if (extraKeys.length) {
      const xrng = seededRandom(hashString('seo-x-' + listing.listingId));
      for (const key of SEO_BOARD_KEYS) {
        for (const mk of extraKeys) {
          const season = SEASON[(mk % 100) - 1];
          const my = base[key] * (0.7 + season * 0.5) * (0.9 + xrng() * 0.2);
          monthly[key].set(mk, {
            my: roundSeoMetric(key, my),
            similar: roundSeoMetric(key, my / edge[key]),
          });
        }
      }
    }
    const allKeys = [...monthly.first_page_impressions.keys()].sort((a, b) => a - b);

    // Funnel over the window (aggregated) + health count.
    const funnel = {};
    let above = 0;
    for (const key of SEO_FUNNEL_KEYS) {
      const my = aggregateSeoStage(key, funnelKeys.map((k) => monthly[key].get(k)?.my ?? null));
      const similar = aggregateSeoStage(key, funnelKeys.map((k) => monthly[key].get(k)?.similar ?? null));
      const ratio = my != null && similar ? +(my / similar).toFixed(3) : null;
      funnel[key] = { my, similar, ratio };
      if (my != null && similar != null && my >= similar) above += 1;
    }

    // Board: prev / anchor / next month, raw my-side monthly values.
    const board = {};
    for (const key of SEO_BOARD_KEYS) {
      board[key] = boardKeys.map((k) => ({
        period: keyToPeriod(k),
        label: MONTH_SHORT[(k % 100) - 1],
        value: monthly[key].get(k) ? monthly[key].get(k).my : null,
        isNow: k === anchorKey,
      }));
    }

    // Trend: my-vs-similar series over every generated month.
    const trend = {};
    for (const key of Object.keys(monthly)) {
      trend[key] = allKeys.map((k) => {
        const b = monthly[key].get(k);
        return { period: keyToPeriod(k), my: b.my, similar: b.similar };
      });
    }

    // Rank snapshot by guest count (position — lower is better). Vary the base
    // per listing so the portfolio shows a mix of strong and weak positions.
    const rankBase = randomBetween(rng, 3, 130);
    const pods = [];
    for (let g = 1; g <= 6; g++) {
      pods.push({ guest_count: g, position: Math.max(1, rankBase + randomBetween(rng, -6, 8)) });
    }
    const positions = pods.map((p) => p.position);
    const avg = +(positions.reduce((s, v) => s + v, 0) / positions.length).toFixed(1);
    const marketAvg = Math.round(avg * (2 + rng() * 1.5));

    return {
      hubListingId: listing.listingId,
      listingId: listing.listingId,
      name: listing.name,
      city: listing.city || '',
      period: keyToPeriod(anchorKey),
      periodLabel: `${seoShortLabel(anchorKey)} – ${seoShortLabel(funnelKeys[funnelKeys.length - 1])}`,
      funnel,
      health: { above, total: SEO_FUNNEL_KEYS.length },
      rank: { pods, avg, marketAvg },
      board,
      trend,
    };
  });

  return {
    source: 'seo',
    isUsingMockData: true,
    fetchedAt: now.toISOString(),
    period: keyToPeriod(anchorKey),
    periodLabel: `${seoShortLabel(anchorKey)} – ${seoShortLabel(funnelKeys[funnelKeys.length - 1])}`,
    listings: enriched,
  };
}

export { generateMockData, generateMockReportData, generateMockReservations, generateMockSeoData };

/**
 * Mock day-of-week buckets for a demo portfolio, matching lib/day-of-week.js
 * (weekends book fuller and pricier). Returns the input for buildDayOfWeek.
 */
export function generateMockDayOfWeekBuckets(listings, year, targets = {}) {
  const rng = seededRandom(hashString('dow-' + listings.map((l) => l.listingId).join('|')));
  const OCC = [0.56, 0.45, 0.42, 0.44, 0.53, 0.76, 0.83]; // Sun..Sat
  const ADR = [250, 225, 220, 222, 240, 285, 295];
  const weeks = 52;
  const nights = OCC.map((o) => Math.round(o * (0.95 + rng() * 0.1) * weeks * listings.length));
  const revenue = nights.map((n, i) => Math.round(n * ADR[i] * (0.95 + rng() * 0.1)));
  // Optionally match the demo's report totals so the sections agree.
  if (targets.occ) {
    const want = (targets.occ / 100) * 365 * listings.length;
    const k = want / nights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < 7; i++) nights[i] = Math.round(nights[i] * k);
  }
  if (targets.revenue) {
    const k = targets.revenue / revenue.reduce((a, b) => a + b, 0);
    for (let i = 0; i < 7; i++) revenue[i] = Math.round(revenue[i] * k);
  }
  return { nights, revenue };
}
