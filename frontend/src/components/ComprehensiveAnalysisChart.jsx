import React, { useState, useEffect, useMemo } from 'react'
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer
} from 'recharts'
import TimeframeSelector from './TimeframeSelector'
import FullscreenChartModal from './FullscreenChartModal'
import SignalCalendar from './SignalCalendar'
import PairEconomicCalendar from './PairEconomicCalendar'
import { BondRangeToolbar, BondSpreadCustomChart } from './BondSpreadAdvanced'
import { bondAPI, historyAPI } from '../api/api'
import { calculateATR } from '../utils/indicatorUtils'
import './ComprehensiveAnalysisChart.css'
import { Activity, ArrowLeftRight, ChartNoAxesColumn, ChartNoAxesCombined, Landmark, TrendingUp, TriangleAlert } from 'lucide-react'

// Compact current/min/max delta readout shown under the Interest Rate and
// Bond Spread charts. `stats` is { current, min, minDate, max, maxDate }.
const formatShortDate = (dateStr) => {
  if (!dateStr) return ''
  // dateStr is a plain 'YYYY-MM-DD' — format directly, no timezone conversion
  const [y, m, d] = dateStr.split('-')
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${MONTHS[parseInt(m, 10) - 1]} ${parseInt(d, 10)}, ${y}`
}

const DeltaStatsBar = ({ label, stats, deltaColor }) => {
  const fmt = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`
  return (
    <div className="delta-stats-bar">
      <span className="delta-stats-item">
        <span className="delta-stats-label">{label}:</span>
        <span className="delta-stats-value" style={{ color: deltaColor }}>{fmt(stats.current)}</span>
      </span>
      <span className="delta-stats-item" title={formatShortDate(stats.minDate)}>
        <span className="delta-stats-label">Min:</span>
        <span className="delta-stats-value">{fmt(stats.min)}</span>
        <span className="delta-stats-date">({formatShortDate(stats.minDate)})</span>
      </span>
      <span className="delta-stats-item" title={formatShortDate(stats.maxDate)}>
        <span className="delta-stats-label">Max:</span>
        <span className="delta-stats-value">{fmt(stats.max)}</span>
        <span className="delta-stats-date">({formatShortDate(stats.maxDate)})</span>
      </span>
    </div>
  )
}

// Price / EMA 9 colours follow TradingView (blue price, orange moving average). The ATR lines use
// green and charcoal so they stand apart from both (and from each other), dashed on their own axis
const PRICE_COLOR = '#2962FF'
const EMA9_COLOR = '#FF6D00'
const ATR_SERIES = [
  { key: 'atr9', name: 'ATR 9', color: '#00A86B' },
  { key: 'atr14', name: 'ATR 14', color: '#37474F' },
]

// -- Shared time axis --------------------------------------------------------------------------
// Interest rates, bond spreads and price are drawn on ONE time scale (same domain, same ticks,
// same axis widths), so a given date sits at the same horizontal position in all three charts.
const DAY_MS = 86400000
const AXIS_LEFT_WIDTH = 64
const AXIS_RIGHT_WIDTH = 56          // ATR axis on the price chart, an empty spacer on the others
const CHART_MARGIN = { top: 6, right: 8, left: 0, bottom: 0 }
const INTRADAY_INTERVALS = ['1m', '5m', '15m', '1h']
const BOND_RANGE_DAYS = { '1D': 7, '1W': 7, '1M': 31, '3M': 92, '6M': 183, '1Y': 365, '5Y': 1826, '10Y': 3652, '25Y': 9131, '50Y': 18262, ALL: 18262 }
const MAX_FETCH_DAYS = 3652          // price / interest history loaded for long bond periods (10 years)

const todayUtcMs = () => {
  const now = new Date()
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
}

// Calendar-aligned ticks (Mondays, months, quarters, years) - identical for all three charts
const buildTimeTicks = (start, end) => {
  const span = (end - start) / DAY_MS
  const ticks = []
  const d = new Date(start)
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

const timeTickFormatter = (start, end) => {
  const span = (end - start) / DAY_MS
  const opts = span <= 130 ? { month: 'short', day: 'numeric' } : span <= 1200 ? { month: 'short', year: 'numeric' } : { year: 'numeric' }
  const fmt = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' })
  return (ms) => fmt.format(new Date(ms))
}

// Pip size for ATR in pips: 0.01 for JPY-quoted / high-priced pairs, else 0.0001 (same as the backtest)
const pipSize = (pair, price) => (/JPY$/i.test(pair || '') || price >= 20 ? 0.01 : 0.0001)

const ComprehensiveAnalysisChart = ({ selectedCurrencyPair, onPairChange, watchlist }) => {
  const [interestRateData, setInterestRateData] = useState([])
  const [bondSpreadData, setBondSpreadData] = useState([])
  const [ema9Data, setEma9Data] = useState([])
  const [loadingInterest, setLoadingInterest] = useState(true)
  const [loadingBond, setLoadingBond] = useState(true)
  const [loadingEma9, setLoadingEma9] = useState(true)
  const loading = loadingInterest || loadingBond || loadingEma9
  const [error, setError] = useState(null)
  const [timeframe, setTimeframe] = useState(365)
  // Bond Yield section's own period / candle size (null = follow the page timeframe, synced with other charts)
  const [bondView, setBondView] = useState(null)
  // The three charts share one window: the page timeframe, or the Bond Yield period when one is
  // picked (intraday excepted - daily rates / prices have nothing to show inside one day).
  const bondIntraday = !!bondView && INTRADAY_INTERVALS.includes(bondView.interval)
  const alignDays = bondView && !bondIntraday ? (BOND_RANGE_DAYS[bondView.range] || timeframe) : timeframe
  const fetchDays = Math.min(Math.max(timeframe, alignDays), MAX_FETCH_DAYS)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [dataAvailability, setDataAvailability] = useState({
    interestRates: true,
    bondYields: true
  })

  // Comprehensive currency to country mappings
  const currencyToCountry = {
    'USD': { code: 'US', name: 'United States', file: 'united_states', bond: 'us' },
    'EUR': { code: 'EUR', name: 'Euro Area', file: 'euro_area', bond: 'germany' },
    'GBP': { code: 'UK', name: 'United Kingdom', file: 'united_kingdom', bond: 'uk' },
    'JPY': { code: 'JPY', name: 'Japan', file: 'japan', bond: 'japan' },
    'CAD': { code: 'CAD', name: 'Canada', file: 'canada', bond: 'canada' },
    'AUD': { code: 'AUD', name: 'Australia', file: 'australia', bond: 'australia' },
    'CHF': { code: 'CHF', name: 'Switzerland', file: 'switzerland', bond: 'switzerland' },
    'NOK': { code: 'NOK', name: 'Norway', file: 'norway', bond: 'norway' },
    'SEK': { code: 'SEK', name: 'Sweden', file: 'sweden', bond: 'sweden' },
    'DKK': { code: 'DKK', name: 'Denmark', file: 'denmark', bond: 'denmark' },
    'CNH': { code: 'CNH', name: 'China', file: 'china', bond: 'china' },
    'CZK': { code: 'CZK', name: 'Czech Republic', file: 'czech_republic', bond: 'czech' },
    'HKD': { code: 'HKD', name: 'Hong Kong', file: 'hong_kong', bond: 'hong_kong' },
    'HUF': { code: 'HUF', name: 'Hungary', file: 'hungary', bond: 'hungary' },
    'ILS': { code: 'ILS', name: 'Israel', file: 'israel', bond: 'israel' },
    'MXN': { code: 'MXN', name: 'Mexico', file: 'mexico', bond: 'mexico' },
    'NZD': { code: 'NZD', name: 'New Zealand', file: 'new_zealand', bond: 'new_zealand' },
    'RUB': { code: 'RUB', name: 'Russia', file: 'russia', bond: 'russia' },
    'SGD': { code: 'SGD', name: 'Singapore', file: 'singapore', bond: 'singapore' }
  }

  // Parse currency pair to get base and quote currencies
  const parseCurrencyPair = (pair) => {
    // Extract the 6-character pair (USDCAD, EURJPY, etc.)
    const cleanPair = pair.replace('C:', '')
    
    // Try to parse as 3+3 characters
    if (cleanPair.length >= 6) {
      const base = cleanPair.substring(0, 3)
      const quote = cleanPair.substring(3, 6)
      
      return {
        base: currencyToCountry[base],
        quote: currencyToCountry[quote],
        baseCurrency: base,
        quoteCurrency: quote
      }
    }
    
    return null
  }

  useEffect(() => {
    console.log('🔄 useEffect triggered - loading all data')
    console.log('Dependencies:', { selectedCurrencyPair, fetchDays, watchlistLength: watchlist?.length })
    loadAllData()
  }, [selectedCurrencyPair, fetchDays, watchlist])

  // Handle ESC key to close fullscreen
  useEffect(() => {
    const handleEsc = (e) => {
      if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false)
      }
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [isFullscreen])

  const loadAllData = () => {
    setError(null)
    setDataAvailability({ interestRates: true, bondYields: true })
    setInterestRateData([])
    setBondSpreadData([])
    setEma9Data([])
    setLoadingInterest(true)
    setLoadingBond(true)
    setLoadingEma9(true)

    const mapping = parseCurrencyPair(selectedCurrencyPair)
    if (!mapping || !mapping.base || !mapping.quote) {
      setError(`Currency pair not supported: ${selectedCurrencyPair}`)
      setLoadingInterest(false)
      setLoadingBond(false)
      setLoadingEma9(false)
      return
    }

    // Each dataset fetches and sets state independently — chart appears as soon as ready
    loadInterestRates(mapping)
      .then(data => setInterestRateData(data))
      .catch(() => setDataAvailability(prev => ({ ...prev, interestRates: false })))
      .finally(() => setLoadingInterest(false))

    loadBondData(mapping)
      .then(data => setBondSpreadData(data))
      .catch(() => setDataAvailability(prev => ({ ...prev, bondYields: false })))
      .finally(() => setLoadingBond(false))

    loadEMA9Data(selectedCurrencyPair)
      .then(data => setEma9Data(data))
      .catch(err => console.error('Error loading EMA9:', err))
      .finally(() => setLoadingEma9(false))
  }

  // Merge all three series onto one shared, sorted date axis so every chart
  // renders off the exact same array (same length/order/index-to-date mapping).
  // Missing values are forward-filled; dates before a series' first point stay
  // null so recharts simply omits the line there instead of drawing a wrong value.
  const { commonDateRange, mergedData } = useMemo(() => {
    const interestMap = new Map(interestRateData.map(d => [d.date, d]))
    const bondMap = new Map(bondSpreadData.map(d => [d.date, d]))
    const ema9Map = new Map(ema9Data.map(d => [d.date, d]))

    const allDates = new Set([...interestMap.keys(), ...bondMap.keys(), ...ema9Map.keys()])
    const sortedDates = Array.from(allDates).sort()

    let lastInterest = null
    let lastBond = null
    let lastEma9 = null

    const merged = sortedDates.map(date => {
      if (interestMap.has(date)) lastInterest = interestMap.get(date)
      if (bondMap.has(date)) lastBond = bondMap.get(date)
      if (ema9Map.has(date)) lastEma9 = ema9Map.get(date)

      return {
        date,
        ms: Date.parse(date + 'T00:00:00Z'),
        baseRate: lastInterest?.baseRate ?? null,
        quoteRate: lastInterest?.quoteRate ?? null,
        spread10Y: lastBond?.spread10Y ?? null,
        spread2Y: lastBond?.spread2Y ?? null,
        price: lastEma9?.price ?? null,
        ema9: lastEma9?.ema9 ?? null,
        atr9: lastEma9?.atr9 ?? null,
        atr14: lastEma9?.atr14 ?? null
      }
    })

    return { commonDateRange: sortedDates, mergedData: merged }
  }, [interestRateData, bondSpreadData, ema9Data])

  // One window and one set of ticks for all three charts (same domain => same x position for a date)
  const xEnd = todayUtcMs()
  const xStart = xEnd - alignDays * DAY_MS
  const xTicks = useMemo(() => buildTimeTicks(xStart, xEnd), [xStart, xEnd])
  const xTickFmt = useMemo(() => timeTickFormatter(xStart, xEnd), [xStart, xEnd])
  const viewRows = useMemo(() => mergedData.filter(r => r.ms >= xStart && r.ms <= xEnd), [mergedData, xStart, xEnd])
  const interestChartData = viewRows
  const bondChartData = viewRows
  const priceChartData = viewRows

  const xAxisProps = {
    dataKey: 'ms', type: 'number', scale: 'time', domain: [xStart, xEnd], allowDataOverflow: true,
    ticks: xTicks, tickFormatter: xTickFmt, interval: 0, stroke: '#43524c', style: { fontSize: '12px' },
  }
  const rightSpacer = <YAxis yAxisId="spacer" orientation="right" width={AXIS_RIGHT_WIDTH} tick={false} axisLine={false} tickLine={false} />

  // Current/min/max delta (base - quote) over the selected timeframe, for the
  // Interest Rate and Bond Spread charts. Bond spreads are already base-quote
  // deltas at the source, so the "delta" there is the value itself. Tracks
  // the date each min/max occurred on, not just the value.
  const deltaStats = (rows, key) => {
    const points = rows
      .map(r => ({ value: r[key], date: r.date }))
      .filter(p => p.value !== null && p.value !== undefined && Number.isFinite(p.value))
    if (points.length === 0) return null

    let minPoint = points[0]
    let maxPoint = points[0]
    for (const p of points) {
      if (p.value < minPoint.value) minPoint = p
      if (p.value > maxPoint.value) maxPoint = p
    }

    return {
      current: points[points.length - 1].value,
      min: minPoint.value,
      minDate: minPoint.date,
      max: maxPoint.value,
      maxDate: maxPoint.date
    }
  }

  const interestRateDelta = useMemo(() => {
    const withDelta = viewRows
      .filter(r => r.baseRate !== null && r.quoteRate !== null)
      .map(r => ({ date: r.date, delta: r.baseRate - r.quoteRate }))
    return deltaStats(withDelta, 'delta')
  }, [viewRows])

  const spread10YStats = useMemo(() => deltaStats(viewRows, 'spread10Y'), [viewRows])
  const spread2YStats = useMemo(() => deltaStats(viewRows, 'spread2Y'), [viewRows])

  // Bond legend / tooltip / delta readouts list the line that is on top first, so they match the chart
  const bondSeries = useMemo(() => {
    const s10 = { key: 'spread10Y', name: '10Y Bond Spread', label: '10Y Delta', color: '#3b82f6', stats: spread10YStats }
    const s2 = { key: 'spread2Y', name: '2Y Bond Spread', label: '2Y Delta', color: '#ef4444', stats: spread2YStats }
    return (spread2YStats?.current ?? -Infinity) > (spread10YStats?.current ?? -Infinity) ? [s2, s10] : [s10, s2]
  }, [spread10YStats, spread2YStats])

  const filterDataByTimeframe = (data, dateField = 'date') => {
    if (!data || data.length === 0) return data

    // Anchor the cutoff to UTC midnight "today" (matching how date fields are
    // stored as plain 'YYYY-MM-DD' strings elsewhere) instead of the exact
    // current instant — otherwise the cutoff's time-of-day/timezone can push
    // it past the intended start date, excluding that day's row and shifting
    // the visible start of the chart by a day depending on the viewer's
    // local timezone and time of day.
    const now = new Date()
    const todayUTCMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    const cutoffDate = new Date(todayUTCMidnight - (fetchDays * 24 * 60 * 60 * 1000))

    const sorted = [...data].sort((a, b) => new Date(a[dateField]) - new Date(b[dateField]))
    const inWindow = sorted.filter(item => new Date(item[dateField]) >= cutoffDate)

    // Rate-change data is sparse (values only recorded on days they actually
    // changed), so the first in-window row can land weeks/months after the
    // window's start, leaving the chart blank until then. If the last known
    // value before the window started still applies, carry it forward to the
    // window's start date instead of leaving a gap.
    const lastBeforeWindow = [...sorted].reverse().find(item => new Date(item[dateField]) < cutoffDate)
    if (lastBeforeWindow && (inWindow.length === 0 || new Date(inWindow[0][dateField]) > cutoffDate)) {
      inWindow.unshift({ ...lastBeforeWindow, [dateField]: cutoffDate.toISOString().split('T')[0] })
    }

    return inWindow
  }

  const loadInterestRates = async (mapping) => {
    try {
      console.log('📊 Loading interest rates from MongoDB for:', mapping.base.name, 'and', mapping.quote.name)
      
      // Only the two countries for this pair, over the selected timeframe (the server also
      // includes the last rate before the window so the step line starts at the right level)
      const response = await bondAPI.getInterestRates(fetchDays, [mapping.base.name, mapping.quote.name])
      const allData = response.data || []
      
      // Filter data for the two countries we need
      const baseData = allData.filter(item => item.Country === mapping.base.name)
      const quoteData = allData.filter(item => item.Country === mapping.quote.name)
      
      console.log('✓ Interest rates loaded from MongoDB:', {
        base: `${mapping.base.name}: ${baseData.length} records`,
        quote: `${mapping.quote.name}: ${quoteData.length} records`
      })

      if (baseData.length === 0 && quoteData.length === 0) {
        console.warn('No interest rate data available for this pair')
        setDataAvailability(prev => ({ ...prev, interestRates: false }))
        return []
      }

      // Process and merge data by date (daily, not monthly)
      const mergedData = processInterestRateData(baseData, quoteData, mapping)
      const filtered = filterDataByTimeframe(mergedData, 'date')
      return filtered
    } catch (error) {
      console.error('Error loading interest rates from MongoDB:', error)
      setDataAvailability(prev => ({ ...prev, interestRates: false }))
      return []
    }
  }

  const processInterestRateData = (baseData, quoteData, mapping) => {
    // Create a map of dates to rates for both countries (daily data)
    const baseMap = {}
    baseData.forEach(item => {
      const date = new Date(item.DateTime)
      const dateKey = date.toISOString().split('T')[0]
      baseMap[dateKey] = item.Value
    })

    const quoteMap = {}
    quoteData.forEach(item => {
      const date = new Date(item.DateTime)
      const dateKey = date.toISOString().split('T')[0]
      quoteMap[dateKey] = item.Value
    })

    // Get all unique dates from both datasets
    const allDates = new Set([...Object.keys(baseMap), ...Object.keys(quoteMap)])
    const sortedDates = Array.from(allDates).sort()

    // Fill forward missing values
    let lastBaseRate = null
    let lastQuoteRate = null
    
    const result = sortedDates.map(date => {
      if (baseMap[date] !== undefined) lastBaseRate = baseMap[date]
      if (quoteMap[date] !== undefined) lastQuoteRate = quoteMap[date]
      
      return {
        date: date,
        baseRate: lastBaseRate || 0,
        quoteRate: lastQuoteRate || 0,
        baseName: mapping.base.name,
        quoteName: mapping.quote.name
      }
    })
    
    // console.log('Interest rates loaded (daily):', {
    //   baseDataPoints: baseData.length,
    //   quoteDataPoints: quoteData.length,
    //   uniqueDates: sortedDates.length,
    //   resultPoints: result.length,
    //   sampleResult: result.slice(-3)
    // })
    
    return result
  }

  const loadBondData = async (mapping) => {
    try {
      console.log('📊 Loading bond data from MongoDB for:', mapping.base.name, 'and', mapping.quote.name)
      
      // Map display names to MongoDB country names
      const countryNameMap = {
        'United States': 'United States',
        'Canada': 'Canada',
        'Euro Area': 'Euro Area',
        'Japan': 'Japan',
        'United Kingdom': 'United Kingdom',
        'Australia': 'Australia'
      }
      
      const baseCountry = countryNameMap[mapping.base.name] || mapping.base.name
      const quoteCountry = countryNameMap[mapping.quote.name] || mapping.quote.name

      // Load bond data for both countries from MongoDB API
      const [base10Y, base2Y, quote10Y, quote2Y] = await Promise.all([
        bondAPI.getBondYields(baseCountry, '10y', fetchDays).then(r => r.data || []).catch(err => {
          console.error(`Error loading ${baseCountry} 10y:`, err)
          return []
        }),
        bondAPI.getBondYields(baseCountry, '2y', fetchDays).then(r => r.data || []).catch(err => {
          console.error(`Error loading ${baseCountry} 2y:`, err)
          return []
        }),
        bondAPI.getBondYields(quoteCountry, '10y', fetchDays).then(r => r.data || []).catch(err => {
          console.error(`Error loading ${quoteCountry} 10y:`, err)
          return []
        }),
        bondAPI.getBondYields(quoteCountry, '2y', fetchDays).then(r => r.data || []).catch(err => {
          console.error(`Error loading ${quoteCountry} 2y:`, err)
          return []
        })
      ])

      console.log('✓ Bond data loaded from MongoDB:', {
        base10Y: `${baseCountry} 10Y: ${base10Y.length} records`,
        base2Y: `${baseCountry} 2Y: ${base2Y.length} records`,
        quote10Y: `${quoteCountry} 10Y: ${quote10Y.length} records`,
        quote2Y: `${quoteCountry} 2Y: ${quote2Y.length} records`
      })

      if (base10Y.length === 0 && base2Y.length === 0 && quote10Y.length === 0 && quote2Y.length === 0) {
        console.warn('No bond yield data available for this pair')
        setDataAvailability(prev => ({ ...prev, bondYields: false }))
        return []
      }

      // Process bond spread data (daily, not monthly)
      const spreadData = processBondSpreadData(base10Y, base2Y, quote10Y, quote2Y, mapping)
      const filtered = filterDataByTimeframe(spreadData, 'date')
      return filtered
    } catch (error) {
      console.error('Error loading bond data from MongoDB:', error)
      setDataAvailability(prev => ({ ...prev, bondYields: false }))
      return []
    }
  }

  const processBondSpreadData = (base10Y, base2Y, quote10Y, quote2Y, mapping) => {
    // Convert bond data to date-keyed maps (daily data)
    const convertToMap = (data) => {
      const map = {}
      data.forEach(item => {
        const dateStr = item.date || item.Date
        const closeValue = item.close || item.Close
        
        if (!dateStr || closeValue === undefined) return
        
        // Convert DD/MM/YYYY to YYYY-MM-DD
        const parts = dateStr.split('/')
        if (parts.length === 3) {
          const dateKey = `${parts[2]}-${parts[1]}-${parts[0]}`
          map[dateKey] = closeValue
        }
      })
      return map
    }

    const base10YMap = convertToMap(base10Y)
    const base2YMap = convertToMap(base2Y)
    const quote10YMap = convertToMap(quote10Y)
    const quote2YMap = convertToMap(quote2Y)

    console.log('Bond data loaded (daily):', {
      base10YDays: Object.keys(base10YMap).length,
      base2YDays: Object.keys(base2YMap).length,
      quote10YDays: Object.keys(quote10YMap).length,
      quote2YDays: Object.keys(quote2YMap).length
    })

    // Get all unique dates from all datasets
    const allDates = new Set([
      ...Object.keys(base10YMap),
      ...Object.keys(base2YMap),
      ...Object.keys(quote10YMap),
      ...Object.keys(quote2YMap)
    ])
    const sortedDates = Array.from(allDates).sort()

    // Fill forward missing values
    let lastBase10 = null
    let lastBase2 = null
    let lastQuote10 = null
    let lastQuote2 = null

    const result = sortedDates.map(date => {
      if (base10YMap[date] !== undefined) lastBase10 = base10YMap[date]
      if (base2YMap[date] !== undefined) lastBase2 = base2YMap[date]
      if (quote10YMap[date] !== undefined) lastQuote10 = quote10YMap[date]
      if (quote2YMap[date] !== undefined) lastQuote2 = quote2YMap[date]

      const base10 = lastBase10 || 0
      const base2 = lastBase2 || 0
      const quote10 = lastQuote10 || 0
      const quote2 = lastQuote2 || 0

      return {
        date: date,
        spread10Y: parseFloat((base10 - quote10).toFixed(3)),
        spread2Y: parseFloat((base2 - quote2).toFixed(3)),
        base10Y: base10,
        base2Y: base2,
        quote10Y: quote10,
        quote2Y: quote2
      }
    })
    
    console.log('Bond yields processed (daily):', {
      uniqueDates: sortedDates.length,
      resultPoints: result.length,
      sampleResult: result.slice(-3)
    })
    
    return result
  }

  const loadEMA9Data = async (pair) => {
    try {
      // Ensure Polygon ticker format: C:USDCAD
      const symbol = pair.startsWith('C:') ? pair : `C:${pair}`

      const response = await historyAPI.getPriceHistory(symbol, fetchDays, 'day')
      const candles = response.data?.candles || []

      if (candles.length === 0) {
        console.warn('No price data returned for', symbol)
        return []
      }

      // Sort ascending by date; exclude Saturday (forex trades Sun–Fri)
      const sorted = [...candles]
        .filter(c => new Date(c.time + 'T00:00:00Z').getUTCDay() !== 6)
        .sort((a, b) => a.time.localeCompare(b.time))

      // Calculate EMA9 from real close prices
      const period = 9
      const multiplier = 2 / (period + 1)
      let ema = sorted[0].close

      // ATR 9 / 14 from the same daily candles (TradingView formula)
      const atr9 = calculateATR(sorted, 9)
      const atr14 = calculateATR(sorted, 14)

      const data = sorted.map((candle, i) => {
        if (i === 0) {
          ema = candle.close
        } else {
          ema = candle.close * multiplier + ema * (1 - multiplier)
        }
        return {
          date: candle.time,            // 'YYYY-MM-DD'
          price: candle.close,
          ema9: parseFloat(ema.toFixed(5)),
          atr9: atr9[i] == null ? null : parseFloat(atr9[i].toFixed(6)),
          atr14: atr14[i] == null ? null : parseFloat(atr14[i].toFixed(6))
        }
      })

      return data
    } catch (error) {
      console.error('Error loading price/EMA9 data:', error)
      return []
    }
  }

  const generateStubInterestRateData = (mapping, dates) => {
    const baseRate = 4.5
    const quoteRate = 3.5

    return dates.map(() => ({
      date: dates,
      baseRate: parseFloat((baseRate + Math.random() * 0.5 - 0.25).toFixed(2)),
      quoteRate: parseFloat((quoteRate + Math.random() * 0.5 - 0.25).toFixed(2)),
      baseName: mapping.baseName,
      quoteName: mapping.quoteName
    }))
  }

  const generateStubBondSpreadData = (mapping, dates) => {
    return dates.map(date => ({
      date: date,
      spread10Y: parseFloat((0.5 + Math.random() * 0.3 - 0.15).toFixed(3)),
      spread2Y: parseFloat((0.3 + Math.random() * 0.2 - 0.1).toFixed(3))
    }))
  }

  const formatFullDate = (dateStr) => {
    try {
      const date = new Date(dateStr)
      return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short', timeZone: 'UTC' })
    } catch {
      return dateStr
    }
  }

  // ATR 9 / ATR 14 can be switched off; they share a right-hand axis (ATR is in price units,
  // far smaller than the price itself)
  const [showAtr, setShowAtr] = useState({ atr9: true, atr14: true })
  const anyAtr = ATR_SERIES.some(a => showAtr[a.key])
  const atrToggles = (
    <div className="atr-toggles" role="group" aria-label="ATR lines">
      {ATR_SERIES.map(a => (
        <button key={a.key} type="button" aria-pressed={showAtr[a.key]}
          className={`atr-toggle ${showAtr[a.key] ? 'on' : ''}`} style={{ '--atr-color': a.color }}
          onClick={() => setShowAtr(prev => ({ ...prev, [a.key]: !prev[a.key] }))}>
          <span className="atr-swatch" /> {a.name}
        </button>
      ))}
    </div>
  )
  const atrTick = (v) => (Number.isFinite(v) ? v.toFixed(pipSize(selectedCurrencyPair, priceChartData.at(-1)?.price) === 0.01 ? 2 : 4) : '')

  const renderInterestChart = (height, syncId) => (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={interestChartData} syncId={syncId} syncMethod="value" margin={CHART_MARGIN}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e6e9e3" />
        <XAxis {...xAxisProps} />
        <YAxis width={AXIS_LEFT_WIDTH} stroke="#43524c" style={{ fontSize: '12px' }} label={{ value: 'Interest Rate (%)', angle: -90, position: 'insideLeft' }} />
        {rightSpacer}
        <Tooltip content={<CustomTooltip title="Interest Rate" />} />
        <Legend />
        <Line type="monotone" dataKey="baseRate" name={mapping.base.name} stroke="#3b82f6" strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="quoteRate" name={mapping.quote.name} stroke="#10b981" strokeWidth={2} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  )

  const bondDeltaRow = (
    <div className="delta-stats-row">
      {bondSeries.map(b => b.stats && <DeltaStatsBar key={b.key} label={b.label} stats={b.stats} deltaColor={b.color} />)}
    </div>
  )

  const renderBondChart = (height, syncId) => (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={bondChartData} syncId={syncId} syncMethod="value" margin={CHART_MARGIN}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e6e9e3" />
        <XAxis {...xAxisProps} />
        <YAxis width={AXIS_LEFT_WIDTH} stroke="#43524c" style={{ fontSize: '12px' }} label={{ value: 'Spread (%)', angle: -90, position: 'insideLeft' }} />
        {rightSpacer}
        <Tooltip content={<CustomTooltip title="Spread" />} />
        <Legend />
        {bondSeries.map(b => (
          <Line key={b.key} type="monotone" dataKey={b.key} name={b.name} stroke={b.color} strokeWidth={2} dot={false} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  )

  // Custom Bond Yield period: drawn on the same window / ticks / axis widths as the other two charts
  const renderBondCustom = (height) => (
    <>
      <BondSpreadCustomChart baseCountry={mapping.base.name} quoteCountry={mapping.quote.name} view={bondView} height={height}
        align={bondIntraday ? null : { domain: [xStart, xEnd], ticks: xTicks, tickFormatter: xTickFmt, margin: CHART_MARGIN, leftWidth: AXIS_LEFT_WIDTH, rightWidth: AXIS_RIGHT_WIDTH }} />
      {bondIntraday && (
        <p className="bond-footnote">Intraday view: the interest-rate and price charts stay on the page period, since they are daily.</p>
      )}
    </>
  )

  const renderPriceChart = (height, syncId) => (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={priceChartData} syncId={syncId} syncMethod="value" margin={CHART_MARGIN}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e6e9e3" />
        <XAxis {...xAxisProps} />
        <YAxis
          yAxisId="price"
          width={AXIS_LEFT_WIDTH}
          stroke="#43524c"
          style={{ fontSize: '12px' }}
          domain={['auto', 'auto']}
          label={{ value: 'Price', angle: -90, position: 'insideLeft' }}
        />
        {anyAtr && (
          <YAxis
            yAxisId="atr"
            orientation="right"
            stroke="#43524c"
            style={{ fontSize: '12px' }}
            domain={[0, 'auto']}
            tickFormatter={atrTick}
            width={AXIS_RIGHT_WIDTH}
            label={{ value: 'ATR', angle: 90, position: 'insideRight' }}
          />
        )}
        {!anyAtr && rightSpacer}
        <Tooltip content={<CustomTooltip title="Price" />} />
        <Legend />
        <Line yAxisId="price" type="monotone" dataKey="price" name="Price" stroke={PRICE_COLOR} strokeWidth={2} dot={false} />
        <Line yAxisId="price" type="monotone" dataKey="ema9" name="EMA 9" stroke={EMA9_COLOR} strokeWidth={2} dot={false} />
        {ATR_SERIES.filter(a => showAtr[a.key]).map(a => (
          <Line key={a.key} yAxisId="atr" type="monotone" dataKey={a.key} name={a.name} stroke={a.color}
            strokeWidth={1.5} strokeDasharray="4 3" dot={false} connectNulls={false} />
        ))}
      </LineChart>
    </ResponsiveContainer>
  )

  const CustomTooltip = ({ active, payload, label, title }) => {
    if (active && payload && payload.length) {
      // Interest Rate and Spread charts both plot exactly two series — show
      // their delta alongside the individual values. (Price/EMA9 chart has
      // two series too but a delta between price and its own EMA isn't a
      // meaningful "Delta" in the same sense, so it's excluded.)
      const isRate = title.includes('Rate')
      const showDelta = (isRate || title === 'Spread') && payload.length === 2
        && Number.isFinite(payload[0]?.value) && Number.isFinite(payload[1]?.value)
      const byKey = Object.fromEntries(payload.map(p => [p.dataKey, p.value]))
      const delta = !showDelta ? null
        : title === 'Spread' ? byKey.spread10Y - byKey.spread2Y
        : payload[0].value - payload[1].value

      return (
        <div className="custom-tooltip">
          <p className="label">{`${formatFullDate(label)}`}</p>
          {payload.map((entry, index) => {
            if (String(entry.dataKey).startsWith('atr') && Number.isFinite(entry.value)) {
              const pip = pipSize(selectedCurrencyPair, entry.payload?.price)
              return (
                <p key={index} style={{ color: entry.color }}>
                  {`${entry.name}: ${entry.value.toFixed(pip === 0.01 ? 3 : 5)} (${(entry.value / pip).toFixed(1)} pips)`}
                </p>
              )
            }
            return (
              <p key={index} style={{ color: entry.color }}>
                {`${entry.name}: ${entry.value}${isRate ? '%' : ''}`}
              </p>
            )
          })}
          {delta !== null && (
            <p className="custom-tooltip-delta">
              {`Delta: ${delta >= 0 ? '+' : ''}${delta.toFixed(2)}%`}
            </p>
          )}
        </div>
      )
    }
    return null
  }

  const mapping = parseCurrencyPair(selectedCurrencyPair) || { 
    base: { name: 'United States' }, 
    quote: { name: 'Canada' }, 
    baseCurrency: 'USD', 
    quoteCurrency: 'CAD' 
  }

  // Handle ESC key to close fullscreen
  useEffect(() => {
    const handleEsc = (e) => {
      if (e.key === 'Escape' && isFullscreen) {
        setIsFullscreen(false)
      }
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [isFullscreen])

  return (
    <div className="comprehensive-chart-container">
      {/* Header with pair selector */}
      <div className="chart-header">
        <h2><ChartNoAxesCombined size={18} /> Comprehensive Currency Analysis</h2>
        <div className="pair-selector">
          <button 
            className="zoom-chart-btn"
            onClick={() => setIsFullscreen(true)}
            title="View Fullscreen"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
            </svg>
          </button>
          <label>Currency Pair:</label>
          <select 
            value={selectedCurrencyPair} 
            onChange={(e) => onPairChange(e.target.value)}
            className="pair-select"
          >
            {watchlist && [...watchlist]
              .sort((a, b) => {
                const symbolA = a.symbol.replace('C:', '')
                const symbolB = b.symbol.replace('C:', '')
                return symbolA.localeCompare(symbolB)
              })
              .map(item => {
                const symbol = item.symbol.replace('C:', '')
                return (
                  <option key={symbol} value={symbol}>
                    {symbol.substring(0, 3)}/{symbol.substring(3, 6)}
                  </option>
                )
              })}
          </select>
        </div>
      </div>

      {/* Timeframe Selector */}
      <TimeframeSelector
        selectedTimeframe={timeframe}
        onTimeframeChange={setTimeframe}
      />

      {error && (
        <div className="chart-error" style={{ margin: '0 0 16px 0' }}>
          <p><TriangleAlert size={16} /> {error}</p>
          <button onClick={loadAllData} className="retry-btn">Retry</button>
        </div>
      )}

      {/* 1. Interest Rate Comparison Chart */}
      <div className="chart-section">
        <div className="chart-title">
          <h3><Landmark size={16} /> Interest Rate Comparison</h3>
          <p className="chart-subtitle">{mapping.base.name} vs {mapping.quote.name}</p>
        </div>
        {!loadingInterest && dataAvailability.interestRates && interestRateDelta && (
          <DeltaStatsBar label="Delta" stats={interestRateDelta} deltaColor="var(--text)" />
        )}
        {loadingInterest ? (
          <div className="chart-skeleton">
            <div className="skeleton-shimmer" />
            <div className="skeleton-spinner" />
            <span className="skeleton-label">Loading interest rates…</span>
          </div>
        ) : !dataAvailability.interestRates ? (
          <div className="data-not-available">
            <p><ChartNoAxesColumn size={16} /> DATA NOT AVAILABLE</p>
            <p className="unavailable-subtitle">Interest rate data not available for this currency pair</p>
          </div>
        ) : (
        renderInterestChart(250, 'comprehensiveAnalysis')
        )}
      </div>

      {/* 2. Bond Yield Spread Chart */}
      <div className="chart-section">
        <div className="chart-title">
          <h3><TrendingUp size={16} /> Bond Yield Spread</h3>
          <p className="chart-subtitle">Difference between {mapping.base.name} and {mapping.quote.name}</p>
        </div>
        <BondRangeToolbar value={bondView} onChange={setBondView} />
        {bondView ? (
          renderBondCustom(250)
        ) : (
        <>

        {!loadingBond && dataAvailability.bondYields && (spread10YStats || spread2YStats) && bondDeltaRow}
        {loadingBond ? (
          <div className="chart-skeleton">
            <div className="skeleton-shimmer" />
            <div className="skeleton-spinner" />
            <span className="skeleton-label">Loading bond yields…</span>
          </div>
        ) : !dataAvailability.bondYields ? (
          <div className="data-not-available">
            <p><ChartNoAxesColumn size={16} /> DATA NOT AVAILABLE</p>
            <p className="unavailable-subtitle">Bond yield data not available for this currency pair</p>
          </div>
        ) : (
        renderBondChart(250, 'comprehensiveAnalysis')
        )}
        </>
        )}
      </div>

      {/* 3. EMA9 & Price Chart */}
      <div className="chart-section">
        <div className="chart-title">
          <h3><ArrowLeftRight size={16} /> Price & EMA 9 (Daily)</h3>
          <p className="chart-subtitle">{selectedCurrencyPair} · ATR on the right axis</p>
          {atrToggles}
        </div>
        {loadingEma9 ? (
          <div className="chart-skeleton">
            <div className="skeleton-shimmer" />
            <div className="skeleton-spinner" />
            <span className="skeleton-label">Loading price data…</span>
          </div>
        ) : (
        renderPriceChart(250, 'comprehensiveAnalysis')
        )}
      </div>

      {/* Analysis Summary */}
      <div className="analysis-summary">
        <div className="summary-card">
          <h4><Activity size={15} /> Current Spread Analysis</h4>
          <div className="summary-content">
            {bondSpreadData.length > 0 && (
              <>
                <div className="summary-item">
                  <span className="label">10Y Spread:</span>
                  <span className="value" style={{ color: 'var(--info)' }}>
                    {bondSpreadData[bondSpreadData.length - 1].spread10Y}%
                  </span>
                </div>
                <div className="summary-item">
                  <span className="label">2Y Spread:</span>
                  <span className="value" style={{ color: 'var(--series-violet)' }}>
                    {bondSpreadData[bondSpreadData.length - 1].spread2Y}%
                  </span>
                </div>
              </>
            )}
            {interestRateData.length > 0 && (
              <>
                <div className="summary-item">
                  <span className="label">{mapping.base.name} Rate:</span>
                  <span className="value">{interestRateData[interestRateData.length - 1].baseRate}%</span>
                </div>
                <div className="summary-item">
                  <span className="label">{mapping.quote.name} Rate:</span>
                  <span className="value">{interestRateData[interestRateData.length - 1].quoteRate}%</span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Daily Signal Calendar (current + previous month, bullish & bearish) */}
      <SignalCalendar symbol={selectedCurrencyPair} watchlist={watchlist} />

      {/* Upcoming central bank events for this pair's two currencies */}
      <PairEconomicCalendar baseCountry={mapping.base.name} quoteCountry={mapping.quote.name} />

      {/* Fullscreen Modal */}
      <FullscreenChartModal
        isOpen={isFullscreen}
        onClose={() => setIsFullscreen(false)}
        title={`Comprehensive Currency Analysis - ${selectedCurrencyPair}`}
      >
        <div className="fullscreen-content">
          <TimeframeSelector
            selectedTimeframe={timeframe}
            onTimeframeChange={setTimeframe}
          />

          {/* 1. Interest Rate Comparison */}
          <div className="chart-section">
            <div className="chart-title">
              <h3><Landmark size={16} /> Interest Rate Comparison</h3>
              <p className="chart-subtitle">{mapping.base.name} vs {mapping.quote.name}</p>
            </div>
            {dataAvailability.interestRates && interestRateDelta && (
              <DeltaStatsBar label="Delta" stats={interestRateDelta} deltaColor="var(--text)" />
            )}
            {!dataAvailability.interestRates ? (
              <div className="data-not-available">
                <p><ChartNoAxesColumn size={16} /> DATA NOT AVAILABLE</p>
                <p className="unavailable-subtitle">Interest rate data not available for this currency pair</p>
              </div>
            ) : (
              renderInterestChart(280, 'comprehensiveAnalysisFS')
            )}
          </div>

          {/* 2. Bond Yield Spread */}
          <div className="chart-section">
            <div className="chart-title">
              <h3><TrendingUp size={16} /> Bond Yield Spread</h3>
              <p className="chart-subtitle">Difference between {mapping.base.name} and {mapping.quote.name}</p>
            </div>
            <BondRangeToolbar value={bondView} onChange={setBondView} />
            {bondView ? (
              renderBondCustom(280)
            ) : (
            <>

            {dataAvailability.bondYields && (spread10YStats || spread2YStats) && bondDeltaRow}
            {!dataAvailability.bondYields ? (
              <div className="data-not-available">
                <p><ChartNoAxesColumn size={16} /> DATA NOT AVAILABLE</p>
                <p className="unavailable-subtitle">Bond yield data not available for this currency pair</p>
              </div>
            ) : (
              renderBondChart(280, 'comprehensiveAnalysisFS')
            )}
            </>
            )}
          </div>

          {/* 3. Price & EMA 9 */}
          <div className="chart-section">
            <div className="chart-title">
              <h3><ArrowLeftRight size={16} /> Price & EMA 9 (Daily)</h3>
              <p className="chart-subtitle">{selectedCurrencyPair} · ATR on the right axis</p>
              {atrToggles}
            </div>
            {renderPriceChart(280, 'comprehensiveAnalysisFS')}
          </div>
        </div>
      </FullscreenChartModal>
    </div>
  )
}

export default ComprehensiveAnalysisChart
