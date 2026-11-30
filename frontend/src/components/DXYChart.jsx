import React, { useEffect, useMemo, useState } from 'react'
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'
import { DollarSign, RefreshCw } from 'lucide-react'
import { dxyAPI } from '../api/api'
import './BondSpreadAdvanced.css'
import './DXYChart.css'

// Same option set as the server (dxy.py ALLOWED)
const RANGES = ['1D', '1W', '1M', '3M', '6M', '1Y', '5Y', '10Y', '25Y', '50Y', 'ALL']
const ALLOWED = {
  '1D': ['1m', '5m', '15m', '1h'],
  '1W': ['5m', '15m', '1h', '1d'],
  '1M': ['15m', '1h', '1d', '1w'],
  '3M': ['1h', '1d', '1w'],
  '6M': ['1h', '1d', '1w', '1M'],
  '1Y': ['1d', '1w', '1M'],
  '5Y': ['1d', '1w', '1M'],
  '10Y': ['1d', '1w', '1M'],
  '25Y': ['1w', '1M'],
  '50Y': ['1w', '1M'],
  ALL: ['1w', '1M'],
}
const DEFAULT_INTERVAL = {
  '1D': '5m', '1W': '1h', '1M': '1d', '3M': '1d', '6M': '1d', '1Y': '1d',
  '5Y': '1w', '10Y': '1w', '25Y': '1M', '50Y': '1M', ALL: '1M',
}
const INTERVAL_GROUPS = [
  { label: 'Intraday', items: [['1m', '1 Minute'], ['5m', '5 Minutes'], ['15m', '15 Minutes'], ['1h', '1 Hour']] },
  { label: 'Days', items: [['1d', '1 Day'], ['1w', '1 Week'], ['1M', '1 Month']] },
]
const INTERVAL_LABEL = Object.fromEntries(INTERVAL_GROUPS.flatMap(g => g.items))
const isIntraday = (iv) => ['1m', '5m', '15m', '1h'].includes(iv)

const ET = (opts) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...opts })
const ET_TIME = ET({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const ET_DAY = ET({ month: 'short', day: 'numeric' })
const ET_FULL = ET({ month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' })
const DAY_FULL = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' })
const MONTH_TICK = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', year: 'numeric' })
const toDate = (t) => new Date(t.length === 10 ? `${t}T00:00:00Z` : t)

const DXYChart = ({ height = 260 }) => {
  const [view, setView] = useState({ range: '1M', interval: '1d' })
  const [menuOpen, setMenuOpen] = useState(false)
  const [reload, setReload] = useState(0)
  const [state, setState] = useState({ loading: true, data: null, error: null })

  useEffect(() => {
    let cancelled = false
    setState(s => ({ ...s, loading: true, error: null }))
    dxyAPI.getSeries(view.range, view.interval)
      .then(res => { if (!cancelled) setState({ loading: false, data: res.data, error: null }) })
      .catch(err => { if (!cancelled) setState({ loading: false, data: null, error: err.response?.data?.detail || err.message }) })
    return () => { cancelled = true }
  }, [view.range, view.interval, reload])

  const intraday = isIntraday(view.interval)
  const rows = useMemo(() => (state.data?.points || []).map(p => ({ ...p, ms: toDate(p.t).getTime() })), [state.data])

  const stats = useMemo(() => {
    if (!rows.length) return null
    let min = rows[0], max = rows[0]
    for (const r of rows) { if (r.l < min.l) min = r; if (r.h > max.h) max = r }
    const first = rows[0].o, last = rows[rows.length - 1].c
    return { last, change: last - first, pct: ((last - first) / first) * 100, min, max }
  }, [rows])

  const pickRange = (r) => {
    setView(v => ({ range: r, interval: ALLOWED[r].includes(v.interval) ? v.interval : DEFAULT_INTERVAL[r] }))
  }
  const fmtTick = (ms) => {
    const d = new Date(ms)
    if (intraday) return view.range === '1D' ? ET_TIME.format(d) : ET_DAY.format(d)
    return ['1M', '1w'].includes(view.interval) && !['1M', '3M', '6M'].includes(view.range) ? MONTH_TICK.format(d) : DAY_FULL.format(d)
  }
  const fmtFull = (t) => (intraday ? ET_FULL.format(toDate(t)) : DAY_FULL.format(toDate(t)))
  const up = stats && stats.change >= 0

  return (
    <div className="comprehensive-chart-container dxy-card">
      <div className="chart-header dxy-header">
        <div>
          <h2><DollarSign size={18} /> US Dollar Index (DXY)</h2>
          {stats && (
            <div className="dxy-quote">
              <span className="dxy-last">{stats.last.toFixed(3)}</span>
              <span className={`dxy-change ${up ? 'up' : 'down'}`}>
                {up ? '+' : ''}{stats.change.toFixed(3)} ({up ? '+' : ''}{stats.pct.toFixed(2)}%)
              </span>
              <span className="dxy-period">{view.range === 'ALL' ? 'all history' : `over ${view.range}`}</span>
            </div>
          )}
        </div>
        <button className="bond-chip" onClick={() => setReload(n => n + 1)} disabled={state.loading} title="Check Yahoo Finance for newer data">
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      <div className="bond-toolbar">
        <div className="bond-ranges" role="group" aria-label="Period">
          {RANGES.map(r => (
            <button key={r} className={`bond-range ${view.range === r ? 'on' : ''}`} onClick={() => pickRange(r)}>
              {r === 'ALL' ? 'All' : r}
            </button>
          ))}
        </div>
        <div className="bond-interval">
          <button className="bond-interval-btn" onClick={() => setMenuOpen(o => !o)} aria-haspopup="listbox" aria-expanded={menuOpen}>
            {INTERVAL_LABEL[view.interval]} ▾
          </button>
          {menuOpen && (
            <div className="bond-interval-menu" role="listbox" onMouseLeave={() => setMenuOpen(false)}>
              {INTERVAL_GROUPS.map(g => (
                <div key={g.label}>
                  <div className="bond-interval-group">{g.label}</div>
                  {g.items.map(([iv, label]) => {
                    const allowed = ALLOWED[view.range].includes(iv)
                    return (
                      <button key={iv} role="option" aria-selected={iv === view.interval}
                        className={`bond-interval-item ${iv === view.interval ? 'on' : ''}`}
                        disabled={!allowed} title={allowed ? '' : `Not offered for ${view.range}`}
                        onClick={() => { setView(v => ({ ...v, interval: iv })); setMenuOpen(false) }}>
                        {label}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {state.loading && !rows.length ? (
        <div className="chart-skeleton" style={{ height }}>
          <div className="skeleton-shimmer" />
          <div className="skeleton-spinner" />
          <span className="skeleton-label">Loading {view.range} · {INTERVAL_LABEL[view.interval]} DXY…</span>
        </div>
      ) : state.error ? (
        <div className="bond-empty" style={{ minHeight: height }}>
          <strong>Couldn't load the Dollar Index</strong><span>{state.error}</span>
        </div>
      ) : !rows.length ? (
        <div className="bond-empty" style={{ minHeight: height }}>
          <strong>No DXY data for this period yet</strong>
          {state.data?.last_error && <span>Last attempt: <em>{state.data.last_error}</em></span>}
        </div>
      ) : (
        <div className={state.loading ? 'dxy-refreshing' : ''}>
          {stats && (
            <div className="delta-stats-bar">
              <span className="delta-stats-item">
                <span className="delta-stats-label">Low:</span>
                <span className="delta-stats-value">{stats.min.l.toFixed(3)}</span>
                <span className="delta-stats-date">({fmtFull(stats.min.t)})</span>
              </span>
              <span className="delta-stats-item">
                <span className="delta-stats-label">High:</span>
                <span className="delta-stats-value">{stats.max.h.toFixed(3)}</span>
                <span className="delta-stats-date">({fmtFull(stats.max.t)})</span>
              </span>
            </div>
          )}
          <ResponsiveContainer width="100%" height={height}>
            <AreaChart data={rows} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="dxyFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--info)" stopOpacity={0.25} />
                  <stop offset="100%" stopColor="var(--info)" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" />
              <XAxis dataKey="ms" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={fmtTick}
                stroke="var(--text-2)" style={{ fontSize: '12px' }} minTickGap={40} />
              <YAxis stroke="var(--text-2)" style={{ fontSize: '12px' }} domain={['auto', 'auto']} width={56}
                tickFormatter={(v) => v.toFixed(1)} />
              <Tooltip
                labelFormatter={(ms) => { const r = rows.find(x => x.ms === ms); return r ? fmtFull(r.t) : '' }}
                formatter={(v, name, item) => {
                  const p = item.payload
                  return [`${v.toFixed(3)}  (O ${p.o.toFixed(3)} · H ${p.h.toFixed(3)} · L ${p.l.toFixed(3)})`, 'Close']
                }}
                contentStyle={{ borderRadius: 8, border: '1px solid var(--line)', background: 'var(--paper)', fontSize: 12 }}
              />
              <Area type="monotone" dataKey="c" stroke="var(--info)" strokeWidth={2} fill="url(#dxyFill)" dot={false} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="bond-footnote">
        Yahoo Finance (DX-Y.NYB, free, ~10 min delayed) · {view.range === 'ALL' ? 'All history' : view.range} · {INTERVAL_LABEL[view.interval]} candles (close)
        {intraday ? ' · times in US Eastern' : ''}
        {state.data?.updated_at ? ` · checked ${ET_FULL.format(new Date(state.data.updated_at))}` : ''}
      </p>
    </div>
  )
}

export default DXYChart
