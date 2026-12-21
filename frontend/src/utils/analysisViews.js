// Pure logic shared by the dashboard and the signal audit (no React):
//   - Interest Rate Differential matrix (CurrencyMatrix.jsx)
//   - one period bar + one time axis for the Interest Rate / Bond Yield / Price charts
//     (ComprehensiveAnalysisChart.jsx, BondSpreadAdvanced.jsx)
//   - Bond Yield legend order (line on top listed first)

export const DAY_MS = 86400000

// ── Interest Rate Differential matrix ─────────────────────────────────────────

// Central bank (policy rate) country for each currency - same names as the Interest Rate chart
export const RATE_COUNTRY = {
  USD: 'United States', EUR: 'Euro Area', GBP: 'United Kingdom', JPY: 'Japan', CAD: 'Canada',
  AUD: 'Australia', NZD: 'New Zealand', CHF: 'Switzerland', NOK: 'Norway', SEK: 'Sweden',
  DKK: 'Denmark', CNH: 'China', CNY: 'China', CZK: 'Czech Republic', HKD: 'Hong Kong',
  HUF: 'Hungary', ILS: 'Israel', MXN: 'Mexico', RUB: 'Russia', SGD: 'Singapore',
  PLN: 'Poland', TRY: 'Turkey', ZAR: 'South Africa', KRW: 'South Korea', RON: 'Romania',
}

// Rates move only on decision days, so the matrix compares with ~one central bank cycle ago
// (independent of the 1 / 7 day switch used by the signal matrices)
export const RATE_DELTA_DAYS = 90
export const RATE_FETCH_DAYS = RATE_DELTA_DAYS + 10   // the server adds the rate in force before this window

export const dayKey = (daysAgo, now = Date.now()) => new Date(now - daysAgo * DAY_MS).toISOString().slice(0, 10)

// /api/bond/interest-rates rows -> { country: [{date, value}] } oldest first
export const ratesByCountry = (rows) => {
  const out = {}
  for (const r of rows || []) {
    const date = String(r.DateTime || '').slice(0, 10)
    if (!date || !Number.isFinite(r.Value)) continue
    ;(out[r.Country] ||= []).push({ date, value: r.Value })
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.date.localeCompare(b.date))
  return out
}

// Policy rate in force on a given day (points = oldest first)
export const rateOn = (points, day) => {
  if (!points?.length) return null
  for (let i = points.length - 1; i >= 0; i--) if (points[i].date <= day) return points[i]
  return null
}

// One matrix cell: base rate - quote rate today, and its change vs `before` (in % points)
export const rateDifferential = (rates, base, quote, today, before) => {
  if (base === quote) return { isNull: true }
  const b = rateOn(rates?.[RATE_COUNTRY[base]], today)
  const q = rateOn(rates?.[RATE_COUNTRY[quote]], today)
  if (!b || !q) return { missing: true, b, q }
  const value = b.value - q.value
  const bPrev = rateOn(rates[RATE_COUNTRY[base]], before)
  const qPrev = rateOn(rates[RATE_COUNTRY[quote]], before)
  const delta = bPrev && qPrev ? value - (bPrev.value - qPrev.value) : null
  return { value, delta, b, q }
}

// ── One period bar for the three analysis charts ──────────────────────────────

export const INTRADAY_INTERVALS = ['1m', '5m', '15m', '1h']
export const PAGE_RANGES = ['1D', '1W', '1M', '3M', '6M', '1Y', '3Y', '5Y', '10Y']
export const RANGE_DAYS = { '1W': 7, '1M': 31, '3M': 92, '6M': 183, '1Y': 365, '3Y': 1095, '5Y': 1826, '10Y': 3652 }
export const INTRADAY_CONTEXT_DAYS = 31     // 1D (intraday bonds): rates and price show the last month
export const MAX_FETCH_DAYS = 3652          // price / interest history loaded for the longest period

// Candle sizes per period (same option set as the server, bond_series.py ALLOWED, plus 3Y daily)
export const BOND_RANGES = ['1D', '1W', '1M', '3M', '6M', '1Y', '5Y', '10Y', '25Y', '50Y', 'ALL']
export const ALLOWED_INTERVALS = {
  '1D': ['1m', '5m', '15m', '1h'],
  '1W': ['1d'],
  '1M': ['1d', '1w'],
  '3M': ['1d', '1w'],
  '6M': ['1d', '1w', '1M'],
  '1Y': ['1d', '1w', '1M'],
  '3Y': ['1d'],                // page-level period only (daily rows shared with the other charts)
  '5Y': ['1d', '1w', '1M'],
  '10Y': ['1d', '1w', '1M'],
  '25Y': ['1w', '1M'],
  '50Y': ['1w', '1M'],
  ALL: ['1w', '1M'],
}
export const DEFAULT_INTERVAL = {
  '1D': '5m', '1W': '1d', '1M': '1d', '3M': '1d', '6M': '1d', '1Y': '1d', '3Y': '1d',
  '5Y': '1w', '10Y': '1w', '25Y': '1M', '50Y': '1M', ALL: '1M',
}
export const isIntraday = (iv) => INTRADAY_INTERVALS.includes(iv)

export const todayUtcMs = (now = new Date()) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())

// The single window all three charts are drawn on
export const chartWindow = (period, now = new Date()) => {
  const intraday = isIntraday(period.interval)
  const days = intraday ? INTRADAY_CONTEXT_DAYS : (RANGE_DAYS[period.range] || 365)
  const end = todayUtcMs(now)
  return { start: end - days * DAY_MS, end, days, fetchDays: Math.min(days, MAX_FETCH_DAYS), intraday, custom: period.interval !== '1d' }
}

// Calendar-aligned ticks (Mondays, months, quarters, years) - identical for all three charts
export const buildTimeTicks = (start, end) => {
  const span = (end - start) / DAY_MS
  const ticks = []
  const d = new Date(start)
  if (span <= 14) {                                                         // 1W: every day
    for (d.setUTCDate(d.getUTCDate() + 1); d.getTime() <= end; d.setUTCDate(d.getUTCDate() + 1)) ticks.push(d.getTime())
    return ticks
  }
  if (span <= 130) {
    const every = span <= 60 ? 7 : 14
    d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7))
    for (; d.getTime() <= end; d.setUTCDate(d.getUTCDate() + every)) ticks.push(d.getTime())
    return ticks
  }
  const step = span <= 400 ? 1 : span <= 1200 ? 3 : span <= 4000 ? 12 : 60   // months between ticks
  d.setUTCDate(1)
  if (step >= 12) d.setUTCMonth(0)
  if (step === 60) d.setUTCFullYear(Math.floor(d.getUTCFullYear() / 5) * 5)
  if (step === 3) d.setUTCMonth(Math.floor(d.getUTCMonth() / 3) * 3)
  while (d.getTime() < start) d.setUTCMonth(d.getUTCMonth() + step)
  for (; d.getTime() <= end; d.setUTCMonth(d.getUTCMonth() + step)) ticks.push(d.getTime())
  return ticks
}

export const timeTickFormatter = (start, end) => {
  const span = (end - start) / DAY_MS
  const opts = span <= 130 ? { month: 'short', day: 'numeric' } : span <= 1200 ? { month: 'short', year: 'numeric' } : { year: 'numeric' }
  const fmt = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' })
  return (ms) => fmt.format(new Date(ms))
}

// Horizontal position (0..1) of a timestamp on the shared axis
export const xFraction = (ms, start, end) => (ms - start) / (end - start)

// ── Bond Yield legend: the line on top is listed first ────────────────────────

export const bondLineOrder = (current10Y, current2Y) =>
  ((current2Y ?? -Infinity) > (current10Y ?? -Infinity) ? ['spread2Y', 'spread10Y'] : ['spread10Y', 'spread2Y'])

// ── Bond yield table under the Bond Yield Spread chart (like TradingEconomics' bond table) ──

// /api/bond/yields rows ({Date: 'DD/MM/YYYY', Close}) -> [{date: 'YYYY-MM-DD', close}] oldest first
export const bondPoints = (rows) => {
  const byDay = new Map()
  for (const r of rows || []) {
    const m = String(r.Date || '').match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
    const close = Number(r.Close)
    if (m && Number.isFinite(close)) byDay.set(`${m[3]}-${m[2]}-${m[1]}`, close)
  }
  return [...byDay].sort((a, b) => a[0].localeCompare(b[0])).map(([date, close]) => ({ date, close }))
}

// Base - quote on every day either has a close (each carried forward), from the first day both exist
export const spreadPoints = (base, quote) => {
  const days = [...new Set([...base, ...quote].map(p => p.date))].sort()
  const b = new Map(base.map(p => [p.date, p.close])), q = new Map(quote.map(p => [p.date, p.close]))
  let lb = null, lq = null
  const out = []
  for (const d of days) {
    if (b.has(d)) lb = b.get(d)
    if (q.has(d)) lq = q.get(d)
    if (lb != null && lq != null) out.push({ date: d, close: +(lb - lq).toFixed(6) })
  }
  return out
}

const closeOnOrBefore = (points, day) => {
  for (let i = points.length - 1; i >= 0; i--) if (points[i].date <= day) return points[i]
  return null
}
const shiftDay = (day, { days = 0, months = 0, years = 0 }) => {
  const d = new Date(day + 'T00:00:00Z')
  d.setUTCFullYear(d.getUTCFullYear() + years, d.getUTCMonth() + months, d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

// Latest close and its change (in percentage points) vs the previous close, 1 week, 1 month,
// the last close of last year (YTD) and 1 year before - all measured from the latest close's date
export const yieldChanges = (points) => {
  if (!points?.length) return null
  const last = points[points.length - 1]
  const prev = points.length > 1 ? points[points.length - 2] : null
  const vs = (base) => (base ? +(last.close - base.close).toFixed(6) : null)
  return {
    yield: last.close,
    date: last.date,
    chg: vs(prev),
    weekly: vs(closeOnOrBefore(points, shiftDay(last.date, { days: -7 }))),
    monthly: vs(closeOnOrBefore(points, shiftDay(last.date, { months: -1 }))),
    ytd: vs(closeOnOrBefore(points, `${Number(last.date.slice(0, 4)) - 1}-12-31`)),
    yoy: vs(closeOnOrBefore(points, shiftDay(last.date, { years: -1 }))),
  }
}

export const YIELD_TABLE_DAYS = 400   // enough history for YoY and YTD
