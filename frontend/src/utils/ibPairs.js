// Currency pairs tradable on Interactive Brokers (from IB's supported-pairs table, Dec 2026),
// written base -> quotes exactly as IB quotes them. The watchlist must match this list.
export const IB_PAIRS_BY_BASE = {
  EUR: 'USD AUD CHF HKD JPY CAD CNH CZK DKK GBP HUF ILS MXN NOK NZD PLN RUB SEK SGD TRY ZAR',
  USD: 'CHF HKD JPY CAD CNH CZK DKK HUF ILS KRW MXN NOK PLN RON RUB SEK SGD TRY ZAR',
  GBP: 'USD AUD CHF HKD JPY CAD CNH CZK DKK HUF SEK SGD TRY ZAR',
  CHF: 'USD JPY CNH CZK DKK HUF NOK PLN SEK TRY ZAR',
  AUD: 'USD CHF HKD JPY CAD CNH NZD ZAR',
  CAD: 'CHF HKD JPY CNH',
  NZD: 'USD CHF JPY CAD',
  NOK: 'JPY SEK',
  CNH: 'HKD JPY',
  SEK: 'JPY',
  DKK: 'JPY',
  HKD: 'JPY',
  MXN: 'JPY',
  ZAR: 'JPY',
}

export const IB_PAIRS = Object.entries(IB_PAIRS_BY_BASE)
  .flatMap(([base, quotes]) => quotes.split(' ').map(q => base + q))

// IB pairs deliberately not on the watchlist, and why
export const IB_EXCLUDED = {
  CADCNH: 'no price data on Massive (only CADCNY)',
  CHFCNH: 'no price data on Massive (only CHFCNY)',
  CHFUSD: 'same market as USDCHF (already on the watchlist, the standard quote)',
}
