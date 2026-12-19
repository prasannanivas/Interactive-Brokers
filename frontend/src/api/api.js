import axios from 'axios'

// Separate services for auth and trading
const AUTH_API_URL = import.meta.env.VITE_AUTH_API_URL || 'http://167.172.215.78:8001'
const TRADING_API_URL = import.meta.env.VITE_TRADING_API_URL || 'http://167.172.215.78:8000'

// Auth service API client
const authApi = axios.create({
  baseURL: AUTH_API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
})

// Trading service API client
const tradingApi = axios.create({
  baseURL: TRADING_API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
})

// Add token to auth API requests (disabled for now)
// authApi.interceptors.request.use(
//   (config) => {
//     const token = localStorage.getItem('token')
//     if (token) {
//       config.headers.Authorization = `Bearer ${token}`
//     }
//     return config
//   },
//   (error) => {
//     return Promise.reject(error)
//   }
// )

// Add token to trading API requests
tradingApi.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token')
    if (token) {
      config.headers.Authorization = `Bearer ${token}`
    }
    return config
  },
  (error) => {
    return Promise.reject(error)
  }
)

// Handle 401 errors for auth API (disabled for now)
// authApi.interceptors.response.use(
//   (response) => response,
//   (error) => {
//     if (error.response?.status === 401) {
//       localStorage.removeItem('token')
//       localStorage.removeItem('user')
//       window.location.href = '/login'
//     }
//     return Promise.reject(error)
//   }
// )

// Handle 401 errors for trading API (disabled for now)
// tradingApi.interceptors.response.use(
//   (response) => response,
//   (error) => {
//     if (error.response?.status === 401) {
//       localStorage.removeItem('token')
//       localStorage.removeItem('user')
//       window.location.href = '/login'
//     }
//     return Promise.reject(error)
//   }
// )

// Auth API - uses auth service (port 8001)
export const authAPI = {
  register: (data) => authApi.post('/auth/register', data),
  login: (data) => authApi.post('/auth/login', data),
  logout: () => authApi.post('/auth/logout'),
  simpleLogin: (data) => tradingApi.post('/api/auth/simple-login', data),
  getMe: () => authApi.get('/auth/me'),
  getLoginHistory: (limit = 50) => authApi.get(`/auth/login-history?limit=${limit}`),
  getUserStats: () => authApi.get('/users/me/stats'),
}

// Trading API - uses trading service (port 8000) - only monitoring operations
export const tradingAPI = {
  getStatus: () => tradingApi.get('/'),
  getAlgorithmConfig: () => tradingApi.get('/api/algorithm/config'),
  configureAlgorithm: (data) => tradingApi.post('/api/algorithm/configure', data),
  getTelegramStatus: () => tradingApi.get('/api/telegram/status'),
  configureTelegram: (data) => tradingApi.post('/api/telegram/configure', data),
  getSnapshotByDate: (date) => tradingApi.get(`/api/signals/daily-snapshots/${date}`),
  getSignalsDelta: (days = 7) => tradingApi.get(`/api/signals/delta?days=${days}`),
  getEconomicCalendar: (daysPast = 0, daysFuture = 30) => tradingApi.get(`/api/economic-calendar?days_past=${daysPast}&days_future=${daysFuture}`),
  getMACrossAlerts: (limit = 50) => tradingApi.get(`/api/ma-cross-alerts?limit=${limit}`),
}

// Settings API - per-user Telegram bot for alerts (signal service, requires login)
export const settingsAPI = {
  getTelegram: () => tradingApi.get('/api/settings/telegram'),
  saveTelegram: (data) => tradingApi.put('/api/settings/telegram', data),
  deleteTelegram: () => tradingApi.delete('/api/settings/telegram'),
  testTelegram: (data) => tradingApi.post('/api/settings/telegram/test', data),
  detectTelegramChat: (data) => tradingApi.post('/api/settings/telegram/detect-chat', data),
  sendTestAlert: () => tradingApi.post('/api/settings/telegram/test-alert'),
  getTelegramHistory: (limit = 50) => tradingApi.get(`/api/settings/telegram/history?limit=${limit}`),
  getTeUsage: () => tradingApi.get('/api/settings/te-usage'),
}

// Backtest API - MA Cross EMA fast/slow grid search per pair (signal service)
export const backtestAPI = {
  runMACross: ({ symbol, years = 3, costBps = 1.0, testFraction = 0.3, maType = 'ema', jmaPhase = 100, jmaPower = 2 }) =>
    tradingApi.post('/api/backtest/ma-cross', {
      symbol, years, cost_bps: costBps, test_fraction: testFraction, ma_type: maType, jma_phase: jmaPhase, jma_power: jmaPower,
    }, { timeout: 120000 }),
}

// Data API - uses data service (port 8001) - watchlist and search operations
export const dataAPI = {
  searchSymbols: (query) => authApi.get(`/api/symbols/search?query=${query}`),
  addToWatchlist: (data) => authApi.post('/api/watchlist/add', data),
  removeFromWatchlist: (symbol) => authApi.delete(`/api/watchlist/remove/${symbol}`),
  getWatchlist: () => authApi.get('/api/watchlist'),
}

// History API - uses data service (port 8001)
export const historyAPI = {
  getSignalHistory: (symbol, limit = 100) => authApi.get(`/api/history/signals/${symbol}?limit=${limit}`),
  getSignalChanges: (symbol, limit = 100) => tradingApi.get(`/api/signals/changes/${symbol}?limit=${limit}`),
  getRecentSignals: (limit = 50) => authApi.get(`/api/history/signals/recent?limit=${limit}`),
  getWatchlistChanges: (limit = 100) => authApi.get(`/api/history/watchlist-changes?limit=${limit}`),
  getPriceHistory: (symbol, days = 30, timespan = 'hour') => authApi.get(`/api/history/price-data/${symbol}?days=${days}&timespan=${timespan}`),
}

// Backtesting API - uses data service (port 8001)
export const backtestingAPI = {
  getSignalBatches: (limit = 100, skip = 0) => authApi.get(`/api/backtesting/signal-batches?limit=${limit}&skip=${skip}`),
  getSignalBatchDetails: (batchId) => authApi.get(`/api/backtesting/signal-batches/${batchId}`),
  getStatistics: (days = 30) => authApi.get(`/api/backtesting/statistics?days=${days}`),
}

// Bond/Interest Rate API - uses trading service (port 8000)
// US Dollar Index from Yahoo Finance (signal service) - fetched on view and stored server-side
export const dxyAPI = {
  getSeries: (range = '1M', interval = '1d') => tradingApi.get('/api/dxy/series', { params: { range, interval } }),
}

export const bondAPI = {
  // countries: optional array of country names - only fetch what the chart needs
  getInterestRates: (days = 0, countries = null) =>
    tradingApi.get('/api/bond/interest-rates', { params: countries ? { days, countries: countries.join(',') } : { days } }),
  
  getHistoricalRates: (refArea, days = 365) => 
    tradingApi.get(`/api/bond/interest-rates/${refArea}?days=${days}`),
  
  // Bond yields from MongoDB
  getBondYields: (country, maturity, days = 365) => 
    tradingApi.get('/api/bond/yields', { params: { country, maturity, days } }),

  // Candles for several series with a chosen period and candle size (incl. intraday)
  // series: [['United States', '10y'], ['Canada', '10y'], ...]
  getBondSeries: (series, range, interval) =>
    tradingApi.get('/api/bond/series', {
      params: { series: series.map(([c, m]) => `${c}:${m}`).join(','), range, interval },
      timeout: 90000,
    }),
  
  // Last few daily closes for many countries in one call: { country: [{date, close}, ...] }
  getBondLatest: (countries, maturity = '10y', points = 15) =>
    tradingApi.get('/api/bond/latest', { params: { countries: countries.join(','), maturity, points } }),

  getBondYieldsByCountry: (country, maturity, days = 365) => 
    tradingApi.get(`/api/bond/yields/${country}`, { params: { maturity, days } }),
  
  // Check if bond data is stale
  checkDataFreshness: () => tradingApi.get('/api/bond/data-freshness'),
  
  // Trigger manual data refresh (requires auth)
  refreshData: () => tradingApi.post('/api/bond/refresh-data')
}

export default authApi
