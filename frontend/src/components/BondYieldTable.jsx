import React, { useEffect, useMemo, useState } from 'react'
import { bondAPI } from '../api/api'
import { bondPoints, spreadPoints, yieldChanges, YIELD_TABLE_DAYS } from '../utils/analysisViews'
import './BondYieldTable.css'

// Bond yield table under the Bond Yield Spread chart, laid out like TradingEconomics' bond table:
// for 10Y and 2Y, each country's yield and the base - quote differential, with the change vs the
// previous close, 1 week, 1 month, year to date and 1 year ago (in percentage points).

const COLS = [
  ['weekly', 'Weekly'],
  ['monthly', 'Monthly'],
  ['ytd', 'YTD'],
  ['yoy', 'YoY'],
]
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const shortDate = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]}/${d.slice(8, 10)}`
const signed = (v, digits = 2) => `${v > 0 ? '+' : ''}${v.toFixed(digits)}`

// Green for a rise, red for a fall; stronger for bigger moves (1 point = full colour)
const cellStyle = (v) => {
  if (v == null || Math.abs(v) < 0.005) return undefined
  const pct = Math.round(12 + Math.min(Math.abs(v), 1) * 38)
  return { backgroundColor: `color-mix(in srgb, ${v > 0 ? 'var(--bull)' : 'var(--bear)'} ${pct}%, var(--paper))` }
}

const BondYieldTable = ({ baseCountry, quoteCountry, baseCode, quoteCode, colors }) => {
  const [state, setState] = useState({ loading: true, series: null, error: null })

  useEffect(() => {
    let cancelled = false
    setState({ loading: true, series: null, error: null })
    const get = (country, m) => bondAPI.getBondYields(country, m, YIELD_TABLE_DAYS).then(r => bondPoints(r.data)).catch(() => [])
    Promise.all([get(baseCountry, '10y'), get(quoteCountry, '10y'), get(baseCountry, '2y'), get(quoteCountry, '2y')])
      .then(([b10, q10, b2, q2]) => { if (!cancelled) setState({ loading: false, series: { b10, q10, b2, q2 }, error: null }) })
      .catch(err => { if (!cancelled) setState({ loading: false, series: null, error: err.message }) })
    return () => { cancelled = true }
  }, [baseCountry, quoteCountry])

  const groups = useMemo(() => {
    const s = state.series
    if (!s) return []
    const group = (label, base, quote, color) => {
      const rows = [
        { key: 'base', name: `${baseCountry}`, code: baseCode, c: yieldChanges(base) },
        { key: 'quote', name: `${quoteCountry}`, code: quoteCode, c: yieldChanges(quote) },
        { key: 'spread', name: `Differential (${baseCode} − ${quoteCode})`, spread: true, color,
          c: base.length && quote.length ? yieldChanges(spreadPoints(base, quote)) : null },
      ]
      return rows.some(r => r.c) ? { label, rows } : null
    }
    return [group('10Y', s.b10, s.q10, colors?.spread10Y), group('2Y', s.b2, s.q2, colors?.spread2Y)].filter(Boolean)
  }, [state.series, baseCountry, quoteCountry, baseCode, quoteCode, colors])

  if (state.loading) return <div className="bond-yield-table-note">Loading bond yield table…</div>
  if (!groups.length) return <div className="bond-yield-table-note">No bond yields stored for {baseCountry} / {quoteCountry}.</div>

  return (
    <div className="bond-yield-table-wrap">
      <table className="bond-yield-table">
        <thead>
          <tr>
            <th className="byt-name">Bond</th>
            <th>Yield</th>
            <th>Chg</th>
            {COLS.map(([k, l]) => <th key={k}>{l}</th>)}
            <th>Date</th>
          </tr>
        </thead>
        {groups.map(g => (
          <tbody key={g.label}>
            <tr className="byt-group"><td colSpan={3 + COLS.length + 1}>{g.label}</td></tr>
            {g.rows.map(r => (
              <tr key={r.key} className={r.spread ? 'byt-spread' : ''}>
                <td className="byt-name" style={r.spread && r.color ? { color: r.color } : undefined}>
                  {r.spread ? r.name : <>{r.name} <span className="byt-code">{r.code}</span></>}
                </td>
                {!r.c ? (
                  <td colSpan={2 + COLS.length + 1} className="byt-missing">
                    {g.label === '2Y' ? 'No 2Y bond on Trading Economics' : 'No data'}
                  </td>
                ) : (
                  <>
                    <td className="byt-num">{r.c.yield.toFixed(r.spread ? 3 : 4)}{r.spread ? '%' : ''}</td>
                    <td className={`byt-num ${r.c.chg > 0 ? 'up' : r.c.chg < 0 ? 'down' : ''}`}>
                      {r.c.chg == null ? '–' : <>{r.c.chg > 0 ? '▲' : r.c.chg < 0 ? '▼' : ''} {Math.abs(r.c.chg).toFixed(4)}</>}
                    </td>
                    {COLS.map(([k]) => (
                      <td key={k} className="byt-num byt-heat" style={cellStyle(r.c[k])}
                        title={r.c[k] == null ? 'Not enough history' : `${signed(r.c[k] * 100, 0)} bp`}>
                        {r.c[k] == null ? '–' : `${signed(r.c[k])}%`}
                      </td>
                    ))}
                    <td className="byt-date">{shortDate(r.c.date)}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      <p className="bond-yield-table-note">
        Changes are in percentage points (hover for basis points), measured from each row's latest close.
        Differential = {baseCode} yield − {quoteCode} yield.
      </p>
    </div>
  )
}

export default BondYieldTable
