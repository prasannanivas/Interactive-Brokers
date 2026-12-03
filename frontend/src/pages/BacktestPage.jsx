import React, { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, ReferenceLine,
} from 'recharts'
import { backtestAPI, dataAPI } from '../api/api'
import { SectionLoader } from '../components/SectionLoader'
import './BacktestPage.css'
import ThemeToggle from '../components/ThemeToggle'
import { ArrowLeft, Download, FlaskConical, Star, Zap } from 'lucide-react'

const CONCURRENCY = 3
const SERIES = { best: '#2f5f9e', baseline: '#b8661a', hold: '#43524c' }

const displaySymbol = (s) => (s || '').replace('C:', '')
const maOf = (r) => r?.ma_label || 'EMA'
const MA_MODES = [['ema', 'EMA (current)'], ['jma', 'JMA (Jurik)'], ['compare', 'Compare both']]
const pct = (v, digits = 1) => (v == null ? '–' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(digits)}%`)
const num = (v, digits = 2) => (v == null ? '–' : `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`)

// Diverging blue (good) <-> red (bad) around a neutral gray at Sharpe 0
const sharpeColor = (v) => {
  if (v == null) return 'transparent'
  const t = Math.max(-1, Math.min(1, v / 2))
  const pole = t >= 0 ? 'var(--info)' : 'var(--bear)'
  return `color-mix(in srgb, ${pole} ${Math.round(Math.abs(t) * 100)}%, var(--paper-2))`
}
const inkOn = (v) => (v != null && Math.abs(v) > 1.1 ? 'var(--on-state)' : 'var(--text)')

// ── Heat map: Sharpe for every fast/slow combo ────────────────────────────────
const SharpeHeatmap = ({ result, which }) => {
  const [hover, setHover] = useState(null)
  const { fast, slow } = result.heatmap
  const grid = which === 'test' ? result.heatmap.test_sharpe : result.heatmap.train_sharpe
  const cell = 14
  const gap = 1
  const left = 34
  const top = 8
  const width = left + slow.length * (cell + gap) + 8
  const height = top + fast.length * (cell + gap) + 30
  const isBest = (f, s) => f === result.best.fast && s === result.best.slow
  // the heat map shows this MA type, so the EMA 9/21 marker only applies to EMA runs
  const isBase = (f, s) => maOf(result) === 'EMA' && f === result.baseline.fast && s === result.baseline.slow

  return (
    <div className="bt-heatmap">
      <div className="bt-heatmap-scroll">
        <svg width={width} height={height} role="img"
          aria-label={`${which === 'test' ? 'Out-of-sample' : 'Train'} Sharpe for each ${maOf(result)} fast/slow combination`}
          onMouseLeave={() => setHover(null)}>
          {fast.map((f, fi) => (
            <text key={`f${f}`} x={left - 6} y={top + fi * (cell + gap) + cell * 0.75} textAnchor="end" className="bt-axis-label">{f}</text>
          ))}
          {slow.map((s, si) => (si % 5 === 0 || s === 21) && (
            <text key={`s${s}`} x={left + si * (cell + gap) + cell / 2} y={top + fast.length * (cell + gap) + 14}
              textAnchor="middle" className="bt-axis-label">{s}</text>
          ))}
          <text x={left + (slow.length * (cell + gap)) / 2} y={height - 2} textAnchor="middle" className="bt-axis-title">Slow {maOf(result)}</text>
          {fast.map((f, fi) => slow.map((s, si) => {
            const v = grid[fi][si]
            if (v == null) return null
            const x = left + si * (cell + gap)
            const y = top + fi * (cell + gap)
            return (
              <rect key={`${f}-${s}`} x={x} y={y} width={cell} height={cell} rx={2}
                fill={sharpeColor(v)}
                stroke={isBest(f, s) ? '#1c2a26' : isBase(f, s) ? SERIES.baseline : 'none'}
                strokeWidth={isBest(f, s) || isBase(f, s) ? 2 : 0}
                onMouseEnter={() => setHover({ f, s, v, x, y, fi, si })} />
            )
          }))}
        </svg>
        {hover && (
          <div className="bt-tooltip" style={{ left: hover.x + 20, top: hover.y - 6 }}>
            <strong>{maOf(result)} {hover.f} / {hover.s}</strong>
            <span>{which === 'test' ? 'Test' : 'Train'} Sharpe {num(hover.v)}</span>
            {(() => {
              const other = (which === 'test' ? result.heatmap.train_sharpe : result.heatmap.test_sharpe)[hover.fi][hover.si]
              return <span className="bt-tooltip-muted">{which === 'test' ? 'Train' : 'Test'} Sharpe {num(other)}</span>
            })()}
            {isBest(hover.f, hover.s) && <span className="bt-tooltip-muted"><Star size={11} fill="currentColor" /> Selected best</span>}
            {isBase(hover.f, hover.s) && <span className="bt-tooltip-muted">Current alert setting</span>}
          </div>
        )}
      </div>
      <div className="bt-heatmap-legend">
        <span className="bt-axis-title bt-fast-title">Fast {maOf(result)} ↓</span>
        <span>Sharpe</span>
        <span className="bt-legend-scale">
          <span className="bt-legend-ramp" />
          <span className="bt-legend-ticks"><span>−2</span><span>0</span><span>+2</span></span>
        </span>
        <span className="bt-legend-key"><span className="bt-key-box best" /> Selected best</span>
        {maOf(result) === 'EMA' && <span className="bt-legend-key"><span className="bt-key-box base" /> EMA 9/21 (current)</span>}
      </div>
    </div>
  )
}

// ── Equity curve: best vs EMA 9/21 vs buy & hold ──────────────────────────────
const EquityChart = ({ result }) => {
  const data = result.equity.dates.map((d, i) => ({
    date: d,
    best: result.equity.best[i],
    baseline: result.equity.baseline[i],
    hold: result.equity.buy_hold[i],
  }))
  const splitDate = result.equity.dates.find(d => d >= result.split_date)
  const fmt = (v) => `${((v - 1) * 100).toFixed(1)}%`
  return (
    <ResponsiveContainer width="100%" height={280}>
      <LineChart data={data} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="#d6dbd3" strokeDasharray="2 4" vertical={false} />
        <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#1c2a26' }} minTickGap={50} tickLine={false} axisLine={{ stroke: '#63716b' }} />
        <YAxis tickFormatter={fmt} tick={{ fontSize: 11, fill: '#1c2a26' }} width={56} tickLine={false} axisLine={false} domain={['auto', 'auto']} />
        <Tooltip formatter={(v, name) => [fmt(v), name]} labelStyle={{ color: 'var(--text)', fontWeight: 600 }}
          contentStyle={{ borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 12 }} />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        {splitDate && (
          <ReferenceLine x={splitDate} stroke="#63716b" strokeDasharray="4 4"
            label={{ value: 'Out-of-sample →', position: 'insideTopRight', fill: '#1c2a26', fontSize: 11 }} />
        )}
        <Line type="monotone" dataKey="best" name={`Best ${maOf(result)} ${result.best.fast}/${result.best.slow}`} stroke={SERIES.best} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="baseline" name="EMA 9/21 (current)" stroke={SERIES.baseline} strokeWidth={2} dot={false} />
        <Line type="monotone" dataKey="hold" name="Buy & hold" stroke={SERIES.hold} strokeWidth={1.5} strokeDasharray="4 3" dot={false} />
      </LineChart>
    </ResponsiveContainer>
  )
}

// ── CSV export ────────────────────────────────────────────────────────────────
const downloadCsv = (filename, header, rows) => {
  const esc = (v) => {
    if (v == null) return ''
    const str = String(v)
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
  }
  const csv = [header, ...rows].map(r => r.map(esc).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
  URL.revokeObjectURL(a.href)
}

const TRADE_HEADER = [
  'Pair', 'Strategy', 'Trade #', 'Direction', 'Signal',
  'Entry date', 'Entry time (ET)', 'Entry price', 'MA fast at entry', 'MA slow at entry',
  'Exit date', 'Exit time (ET)', 'Exit price', 'MA fast at exit', 'MA slow at exit', 'Exit reason',
  'Trading days held', 'Calendar days held', 'Pips', 'Pip size',
  'Gross return %', 'Cost %', 'Net return %', 'Best point during trade % (MFE)', 'Worst point during trade % (MAE)',
  'Equity after (start = 1)', 'Period', 'Status', 'Cost bps per side',
]

const p3 = (v) => (v == null ? '' : (v * 100).toFixed(3))
const px = (v) => (v == null ? '' : Number(v.toPrecision(8)))

// One row per trade; which = 'best' | 'baseline'
const tradeRows = (r, which) => {
  const combo = which === 'best' ? r.best : r.baseline
  const label = which === 'baseline' ? `EMA ${combo.fast}/${combo.slow} (current)` : `${maOf(r)} ${combo.fast}/${combo.slow} (best)`
  return (r.trades?.[which] || []).map(t => [
    displaySymbol(r.symbol), label, t.n, t.direction, t.signal,
    t.entry_date, t.entry_time_et, px(t.entry_price), px(t.entry_ema_fast), px(t.entry_ema_slow),
    t.exit_date, t.exit_time_et ?? '', px(t.exit_price), px(t.exit_ema_fast), px(t.exit_ema_slow), t.exit_reason,
    t.days, t.calendar_days, t.pips?.toFixed(1), t.pip_size,
    p3(t.gross_return), p3(t.cost), p3(t.net_return), p3(t.mfe), p3(t.mae),
    t.equity_after?.toFixed(5), t.period === 'test' ? 'out-of-sample' : 'train', t.status, r.cost_bps,
  ])
}

const today = () => new Date().toISOString().slice(0, 10)

// ── Page ──────────────────────────────────────────────────────────────────────
const BacktestPage = () => {
  const navigate = useNavigate()
  const [pairs, setPairs] = useState([])
  const [selected, setSelected] = useState(new Set())
  const [pairFilter, setPairFilter] = useState('')
  const [years, setYears] = useState(3)
  const [costBps, setCostBps] = useState(1.0)
  const [testFraction, setTestFraction] = useState(0.3)
  const [maMode, setMaMode] = useState('ema')  // 'ema' | 'jma' | 'compare'
  const [jmaPhase, setJmaPhase] = useState(100)
  const [jmaPower, setJmaPower] = useState(2)
  const [results, setResults] = useState({ ema: {}, jma: {} })   // ma type -> symbol -> result
  const [errors, setErrors] = useState({})     // symbol -> message
  const [detailType, setDetailType] = useState('jma')           // which type the tables show in compare mode
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [active, setActive] = useState(null)
  const [heatWhich, setHeatWhich] = useState('test')
  const [sort, setSort] = useState({ key: 'testSharpe', dir: -1 })

  useEffect(() => {
    dataAPI.getWatchlist()
      .then(res => {
        const syms = (res.data || []).map(i => i.symbol).filter(s => s.startsWith('C:')).sort()
        setPairs(syms)
        setSelected(new Set(syms))
      })
      .catch(err => console.error('Failed to load watchlist:', err))
  }, [])

  const run = async () => {
    const queue = pairs.filter(p => selected.has(p))
    if (queue.length === 0) return
    const types = maMode === 'compare' ? ['ema', 'jma'] : [maMode]
    const tasks = queue.flatMap(symbol => types.map(maType => ({ symbol, maType })))
    setRunning(true)
    setResults({ ema: {}, jma: {} })
    setErrors({})
    setActive(null)
    const total = tasks.length
    setProgress({ done: 0, total })
    let done = 0
    const worker = async () => {
      while (tasks.length) {
        const { symbol, maType } = tasks.shift()
        try {
          const res = await backtestAPI.runMACross({ symbol, years, costBps, testFraction, maType, jmaPhase, jmaPower })
          setResults(prev => ({ ...prev, [maType]: { ...prev[maType], [symbol]: res.data } }))
        } catch (err) {
          setErrors(prev => ({ ...prev, [symbol]: err.response?.data?.detail || err.message }))
        }
        done += 1
        setProgress({ done, total })
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker))
    setRunning(false)
  }

  const viewType = maMode === 'compare' ? detailType : maMode
  const viewResults = results[viewType] || {}
  const viewLabel = viewType.toUpperCase()

  const rows = useMemo(() => {
    const list = Object.values(viewResults).map(r => ({
      symbol: r.symbol,
      r,
      best: `${r.best.fast}/${r.best.slow}`,
      trainSharpe: r.best.train.sharpe_smoothed,
      testSharpe: r.best.test.sharpe,
      testReturn: r.best.test.total_return,
      maxDD: r.best.test.max_drawdown,
      trades: r.best.test.trades,
      winRate: r.best.test.win_rate,
      baseSharpe: r.baseline.test.sharpe,
      baseReturn: r.baseline.test.total_return,
      edge: (r.best.test.sharpe ?? 0) - (r.baseline.test.sharpe ?? 0),
    }))
    const { key, dir } = sort
    return list.sort((a, b) => {
      const x = a[key], y = b[key]
      if (typeof x === 'string') return x.localeCompare(y) * dir
      return ((x ?? -Infinity) - (y ?? -Infinity)) * dir
    })
  }, [viewResults, sort])

  // EMA vs JMA side by side (compare mode) - pairs that finished both runs
  const compareRows = useMemo(() => {
    if (maMode !== 'compare') return []
    return Object.keys(results.jma).filter(s => results.ema[s]).sort().map(symbol => {
      const e = results.ema[symbol], j = results.jma[symbol]
      const rx = j.reaction_vs_ema || {}
      return {
        symbol, e, j, rx,
        edge: (j.best.test.sharpe ?? 0) - (e.best.test.sharpe ?? 0),
        sameEdge: (j.same_lengths.test.sharpe ?? 0) - (e.same_lengths.test.sharpe ?? 0),
      }
    })
  }, [results, maMode])

  const compareSummary = useMemo(() => {
    if (!compareRows.length) return null
    const leads = compareRows.map(r => r.rx.avg_bars_earlier).filter(v => v != null)
    const sum = (k) => compareRows.reduce((a, r) => a + (r.rx[k] || 0), 0)
    return {
      count: compareRows.length,
      jmaBestWins: compareRows.filter(r => r.edge > 0).length,
      jmaSameWins: compareRows.filter(r => r.sameEdge > 0).length,
      avgLead: leads.length ? leads.reduce((a, b) => a + b, 0) / leads.length : null,
      crossRatio: sum('ema_crosses') ? sum('jma_crosses') / sum('ema_crosses') : null,
    }
  }, [compareRows])

  const summary = useMemo(() => {
    if (rows.length === 0) return null
    const median = (arr) => {
      const s = arr.filter(v => v != null).sort((a, b) => a - b)
      return s.length ? s[Math.floor((s.length - 1) / 2)] : null
    }
    return {
      count: rows.length,
      beats: rows.filter(r => r.edge > 0).length,
      medBest: median(rows.map(r => r.testSharpe)),
      medBase: median(rows.map(r => r.baseSharpe)),
    }
  }, [rows])

  const sortBy = (key) => setSort(prev => ({ key, dir: prev.key === key ? -prev.dir : (key === 'symbol' || key === 'best' ? 1 : -1) }))
  const sortMark = (key) => (sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : '')

  const exportCsv = () => {
    const header = ['Pair', 'MA', 'Best fast', 'Best slow', 'Train Sharpe (smoothed)', 'Test Sharpe', 'Test return', 'Test max drawdown',
      'Test trades', 'Test win rate', 'EMA 9/21 test Sharpe', 'EMA 9/21 test return', 'Beats 9/21 out-of-sample',
      'Start', 'Out-of-sample from', 'End', 'Cost bps']
    const lines = rows.map(({ r }) => [
      displaySymbol(r.symbol), maOf(r), r.best.fast, r.best.slow, r.best.train.sharpe_smoothed?.toFixed(3), r.best.test.sharpe?.toFixed(3),
      r.best.test.total_return?.toFixed(4), r.best.test.max_drawdown?.toFixed(4), r.best.test.trades, r.best.test.win_rate?.toFixed(3),
      r.baseline.test.sharpe?.toFixed(3), r.baseline.test.total_return?.toFixed(4), r.beats_baseline_out_of_sample ? 'yes' : 'no',
      r.start_date, r.split_date, r.end_date, r.cost_bps,
    ].join(','))
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `ma-cross-backtest-${viewType}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const exportPairTrades = (r, which) => {
    const combo = which === 'best' ? r.best : r.baseline
    const ma = which === 'baseline' ? 'ema' : maOf(r).toLowerCase()
    downloadCsv(`trades-${displaySymbol(r.symbol)}-${ma}${combo.fast}-${combo.slow}-${today()}.csv`, TRADE_HEADER, tradeRows(r, which))
  }

  const exportAllTrades = () => {
    const all = rows.flatMap(({ r }) => [...tradeRows(r, 'best'), ...tradeRows(r, 'baseline')])
    downloadCsv(`ma-cross-trades-${viewType}-all-pairs-${today()}.csv`, TRADE_HEADER, all)
  }

  const visiblePairs = pairs.filter(p => p.toLowerCase().includes(pairFilter.toLowerCase()))
  const activeResult = active ? viewResults[active] : null

  return (
    <div className="bt-page">
      <div className="bt-header">
        <button className="bt-back" onClick={() => navigate('/dashboard')}><ArrowLeft size={15} /> Back to Dashboard</button>
        <div>
          <h1><FlaskConical size={24} /> MA Cross Backtest</h1>
          <p>Find the fast/slow moving-average combination with the best risk-adjusted return for each pair, and check it against the current EMA 9/21. Compare EMA with the Jurik Moving Average (JMA).</p>
        </div>
        <ThemeToggle className="on-band page-theme-toggle" />
      </div>

      <div className="bt-card">
        <div className="bt-controls">
          <div className="bt-control bt-pairs">
            <div className="bt-control-head">
              <label>Pairs ({selected.size}/{pairs.length})</label>
              <span className="bt-links">
                <button onClick={() => setSelected(new Set(pairs))} disabled={running}>All</button>
                <button onClick={() => setSelected(new Set())} disabled={running}>None</button>
              </span>
            </div>
            <input className="bt-input" placeholder="Filter pairs…" value={pairFilter} onChange={e => setPairFilter(e.target.value)} />
            <div className="bt-pair-list">
              {pairs.length === 0 && <span className="bt-muted">Loading watchlist…</span>}
              {visiblePairs.map(p => (
                <label key={p} className={`bt-pair ${selected.has(p) ? 'on' : ''}`}>
                  <input type="checkbox" checked={selected.has(p)} disabled={running}
                    onChange={() => setSelected(prev => { const n = new Set(prev); n.has(p) ? n.delete(p) : n.add(p); return n })} />
                  {displaySymbol(p)}
                </label>
              ))}
            </div>
          </div>

          <div className="bt-control-col">
            <div className="bt-control">
              <label>Moving average</label>
              <div className="bt-toggle bt-ma-toggle" role="radiogroup" aria-label="Moving average">
                {MA_MODES.map(([k, label]) => (
                  <button key={k} role="radio" aria-checked={maMode === k} className={maMode === k ? 'on' : ''}
                    onClick={() => { setMaMode(k); setActive(null) }} disabled={running}>{label}</button>
                ))}
              </div>
              {maMode !== 'ema' && (
                <div className="bt-jma-params">
                  <label htmlFor="bt-jma-phase">Phase
                    <input id="bt-jma-phase" className="bt-input" type="number" min="-100" max="100" step="10" value={jmaPhase}
                      onChange={e => setJmaPhase(Number(e.target.value))} disabled={running} />
                  </label>
                  <label htmlFor="bt-jma-power">Power
                    <input id="bt-jma-power" className="bt-input" type="number" min="1" max="5" step="1" value={jmaPower}
                      onChange={e => setJmaPower(Number(e.target.value))} disabled={running} />
                  </label>
                  <span className="bt-hint">JMA script defaults: phase 100, power 2. Lengths are searched like EMA.</span>
                </div>
              )}
            </div>
            <div className="bt-control">
              <label htmlFor="bt-years">History</label>
              <select id="bt-years" className="bt-input" value={years} onChange={e => setYears(Number(e.target.value))} disabled={running}>
                {[1, 2, 3, 5, 10].map(y => <option key={y} value={y}>{y} year{y > 1 ? 's' : ''}</option>)}
              </select>
            </div>
            <div className="bt-control">
              <label htmlFor="bt-cost">Spread cost (bps per side)</label>
              <input id="bt-cost" className="bt-input" type="number" min="0" max="50" step="0.5" value={costBps}
                onChange={e => setCostBps(Number(e.target.value))} disabled={running} />
              <span className="bt-hint">1 bp ≈ 1 pip on EUR/USD. Use more for exotics (HUF, MXN, NOK…).</span>
            </div>
            <div className="bt-control">
              <label htmlFor="bt-test">Out-of-sample test period</label>
              <select id="bt-test" className="bt-input" value={testFraction} onChange={e => setTestFraction(Number(e.target.value))} disabled={running}>
                {[0.2, 0.3, 0.4, 0.5].map(f => <option key={f} value={f}>Last {Math.round(f * 100)}% of history</option>)}
              </select>
            </div>
            <button className="bt-run" onClick={run} disabled={running || selected.size === 0}>
              {running ? `Running… ${progress.done}/${progress.total}` : `Run backtest (${selected.size} pair${selected.size === 1 ? '' : 's'}${maMode === 'compare' ? ' × EMA + JMA' : ''})`}
            </button>
            {running && (
              <div className="bt-progress" role="progressbar" aria-valuenow={progress.done} aria-valuemax={progress.total}>
                <span style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
              </div>
            )}
          </div>

          <div className="bt-control-col bt-method">
            <h3>How it works</h3>
            <ul>
              <li>Daily candles, weekends dropped - the same data as the chart and the alerts.</li>
              <li>Tests every fast 3–20 × slow 10–60 (852 combinations) of the chosen moving average: EMA, or the Jurik Moving Average (JMA), a faster, smoother average.</li>
              <li>Always in the market: <strong>long</strong> after a golden cross, <strong>short</strong> after a death cross. Each flip pays the spread cost.</li>
              <li>Ranked by Sharpe on the <strong>earlier</strong> part of the history, averaged over neighbouring settings so stable regions beat lucky spikes.</li>
              <li>Judged on the <strong>later</strong> part it never saw. That out-of-sample result is what matters.</li>
              <li><strong>Compare both</strong> runs EMA and JMA on the same days and shows how many days earlier JMA 9/21 crosses than EMA 9/21, and how many more crosses (whipsaws) it makes.</li>
            </ul>
          </div>
        </div>
      </div>

      {summary && (
        <div className="bt-summary">
          <div><span className="bt-stat">{summary.count}</span><span className="bt-stat-label">pairs tested · {viewLabel}</span></div>
          <div><span className="bt-stat">{summary.beats}/{summary.count}</span><span className="bt-stat-label">beat EMA 9/21 out-of-sample</span></div>
          <div><span className="bt-stat">{num(summary.medBest)}</span><span className="bt-stat-label">median test Sharpe, best {viewLabel}</span></div>
          <div><span className="bt-stat">{num(summary.medBase)}</span><span className="bt-stat-label">median test Sharpe, EMA 9/21</span></div>
          <span className="bt-export-group">
            <button className="bt-export" onClick={exportCsv}><Download size={14} /> Results CSV</button>
            <button className="bt-export" onClick={exportAllTrades}
              title="Every trade for each pair's best combo and for EMA 9/21"><Download size={14} /> All trades CSV</button>
          </span>
        </div>
      )}

      {running && rows.length === 0 && <SectionLoader variant="table" title="Results" label="Running backtests…" />}

      {compareSummary && (
        <div className="bt-card">
          <h2><Zap size={18} /> EMA vs JMA <span className="bt-muted">· out-of-sample test Sharpe · reaction measured over the whole test window</span></h2>
          <div className="bt-summary bt-summary-inline">
            <div><span className="bt-stat">{compareSummary.avgLead == null ? '–' : `${compareSummary.avgLead >= 0 ? '' : '−'}${Math.abs(compareSummary.avgLead).toFixed(1)} d`}</span>
              <span className="bt-stat-label">JMA 9/21 crosses {compareSummary.avgLead != null && compareSummary.avgLead < 0 ? 'later' : 'earlier'} than EMA 9/21 (avg)</span></div>
            <div><span className="bt-stat">{compareSummary.crossRatio == null ? '–' : `${compareSummary.crossRatio.toFixed(1)}×`}</span>
              <span className="bt-stat-label">as many crosses as EMA (whipsaws)</span></div>
            <div><span className="bt-stat">{compareSummary.jmaSameWins}/{compareSummary.count}</span><span className="bt-stat-label">pairs where JMA 9/21 beats EMA 9/21</span></div>
            <div><span className="bt-stat">{compareSummary.jmaBestWins}/{compareSummary.count}</span><span className="bt-stat-label">pairs where best JMA beats best EMA</span></div>
            <span className="bt-export-group">
              <button className="bt-export" onClick={() => downloadCsv(`ema-vs-jma-${today()}.csv`,
                ['Pair', 'EMA 9/21 test Sharpe', 'JMA 9/21 test Sharpe', 'Best EMA', 'Best EMA test Sharpe', 'Best EMA test return', 'Best EMA trades',
                  'Best JMA', 'Best JMA test Sharpe', 'Best JMA test return', 'Best JMA trades',
                  'JMA 9/21 avg days earlier', 'JMA 9/21 median days earlier', 'Crosses earlier', 'Same day', 'Later', 'EMA 9/21 crosses', 'JMA 9/21 crosses', 'JMA phase', 'JMA power'],
                compareRows.map(({ symbol, e, j, rx }) => [displaySymbol(symbol), e.same_lengths.test.sharpe?.toFixed(3), j.same_lengths.test.sharpe?.toFixed(3),
                  `${e.best.fast}/${e.best.slow}`, e.best.test.sharpe?.toFixed(3), e.best.test.total_return?.toFixed(4), e.best.test.trades,
                  `${j.best.fast}/${j.best.slow}`, j.best.test.sharpe?.toFixed(3), j.best.test.total_return?.toFixed(4), j.best.test.trades,
                  rx.avg_bars_earlier?.toFixed(2), rx.median_bars_earlier, rx.earlier, rx.same_day, rx.later, rx.ema_crosses, rx.jma_crosses, j.jma_phase, j.jma_power]))}>
                <Download size={14} /> Comparison CSV
              </button>
            </span>
          </div>
          <div className="bt-table-scroll">
            <table className="bt-table">
              <thead>
                <tr>
                  <th>Pair</th>
                  <th title="Out-of-sample Sharpe">EMA 9/21</th>
                  <th title="Out-of-sample Sharpe">JMA 9/21</th>
                  <th>Best EMA</th>
                  <th>Best JMA</th>
                  <th title="How many trading days earlier (+) JMA 9/21 crosses than EMA 9/21, on average">JMA reacts</th>
                  <th title="Crossovers of the 9/21 lines over the evaluation window">Crosses EMA → JMA</th>
                  <th>Better</th>
                </tr>
              </thead>
              <tbody>
                {compareRows.map(({ symbol, e, j, rx, edge }) => (
                  <tr key={symbol} className={active === symbol ? 'active' : ''} onClick={() => setActive(symbol)}>
                    <td className="bt-pair-cell">{displaySymbol(symbol)}</td>
                    <td>{num(e.same_lengths.test.sharpe)}</td>
                    <td>{num(j.same_lengths.test.sharpe)}</td>
                    <td><strong>{e.best.fast}/{e.best.slow}</strong> <span className="bt-muted">{num(e.best.test.sharpe)}</span></td>
                    <td><strong>{j.best.fast}/{j.best.slow}</strong> <span className="bt-muted">{num(j.best.test.sharpe)}</span></td>
                    <td>{rx.avg_bars_earlier == null ? '–' : `${rx.avg_bars_earlier >= 0 ? '+' : '−'}${Math.abs(rx.avg_bars_earlier).toFixed(1)} d`}
                      <span className="bt-muted"> ({rx.earlier}/{rx.matched} earlier)</span></td>
                    <td>{rx.ema_crosses} → {rx.jma_crosses}</td>
                    <td><span className={`bt-verdict ${edge > 0 ? 'better' : 'worse'}`}>{edge > 0 ? 'JMA' : 'EMA'} {num(Math.abs(edge))}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div className="bt-card">
          <h2>
            Results · {viewLabel} <span className="bt-muted">· out-of-sample figures unless noted · click a row for details</span>
            {maMode === 'compare' && (
              <span className="bt-toggle bt-inline-toggle" role="tablist">
                <button className={detailType === 'ema' ? 'on' : ''} onClick={() => setDetailType('ema')}>EMA</button>
                <button className={detailType === 'jma' ? 'on' : ''} onClick={() => setDetailType('jma')}>JMA</button>
              </span>
            )}
          </h2>
          <div className="bt-table-scroll">
            <table className="bt-table">
              <thead>
                <tr>
                  <th onClick={() => sortBy('symbol')}>Pair{sortMark('symbol')}</th>
                  <th onClick={() => sortBy('best')}>Best {viewLabel}{sortMark('best')}</th>
                  <th onClick={() => sortBy('trainSharpe')} title="Neighbourhood-average Sharpe on the train period">Train Sharpe{sortMark('trainSharpe')}</th>
                  <th onClick={() => sortBy('testSharpe')}>Test Sharpe{sortMark('testSharpe')}</th>
                  <th onClick={() => sortBy('testReturn')}>Test return{sortMark('testReturn')}</th>
                  <th onClick={() => sortBy('maxDD')}>Max drawdown{sortMark('maxDD')}</th>
                  <th onClick={() => sortBy('trades')}>Trades{sortMark('trades')}</th>
                  <th onClick={() => sortBy('winRate')}>Win rate{sortMark('winRate')}</th>
                  <th onClick={() => sortBy('baseSharpe')}>9/21 Sharpe{sortMark('baseSharpe')}</th>
                  <th onClick={() => sortBy('baseReturn')}>9/21 return{sortMark('baseReturn')}</th>
                  <th onClick={() => sortBy('edge')}>vs 9/21{sortMark('edge')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.symbol} className={active === row.symbol ? 'active' : ''} onClick={() => setActive(row.symbol)}>
                    <td className="bt-pair-cell">{displaySymbol(row.symbol)}</td>
                    <td><strong>{row.best}</strong></td>
                    <td>{num(row.trainSharpe)}</td>
                    <td><strong>{num(row.testSharpe)}</strong></td>
                    <td>{pct(row.testReturn)}</td>
                    <td>{pct(row.maxDD)}</td>
                    <td>{row.trades}</td>
                    <td>{row.winRate == null ? '–' : `${Math.round(row.winRate * 100)}%`}</td>
                    <td>{num(row.baseSharpe)}</td>
                    <td>{pct(row.baseReturn)}</td>
                    <td>
                      <span className={`bt-verdict ${row.edge > 0 ? 'better' : 'worse'}`}>
                        {row.edge > 0 ? '▲ Better' : '▼ Worse'} {num(row.edge)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {Object.keys(errors).length > 0 && (
            <p className="bt-errors">
              Skipped: {Object.entries(errors).map(([s, e]) => `${displaySymbol(s)} (${e})`).join(' · ')}
            </p>
          )}
        </div>
      )}

      {activeResult && (
        <div className="bt-card bt-detail">
          <div className="bt-detail-head">
            <h2>{displaySymbol(activeResult.symbol)} · best {maOf(activeResult)} {activeResult.best.fast}/{activeResult.best.slow}</h2>
            <span className="bt-muted">
              {activeResult.start_date} → {activeResult.end_date} · out-of-sample from {activeResult.split_date} · {activeResult.cost_bps} bps per side
            </span>
            <span className="bt-export-group bt-detail-exports">
              <button className="bt-export" onClick={() => exportPairTrades(activeResult, 'best')}>
                <Download size={14} /> Trades: {maOf(activeResult)} {activeResult.best.fast}/{activeResult.best.slow} ({activeResult.trades?.best?.length ?? 0})
              </button>
              <button className="bt-export" onClick={() => exportPairTrades(activeResult, 'baseline')}>
                <Download size={14} /> Trades: EMA 9/21 ({activeResult.trades?.baseline?.length ?? 0})
              </button>
            </span>
          </div>

          {activeResult.reaction_vs_ema && (() => {
            const rx = activeResult.reaction_vs_ema
            return (
              <p className="bt-reaction">
                <Zap size={14} /> JMA 9/21 crossed <strong>{rx.avg_bars_earlier == null ? '–' : `${Math.abs(rx.avg_bars_earlier).toFixed(1)} trading days ${rx.avg_bars_earlier >= 0 ? 'earlier' : 'later'}`}</strong> than
                EMA 9/21 on average (median {rx.median_bars_earlier ?? '–'}): earlier {rx.earlier}, same day {rx.same_day}, later {rx.later} of {rx.matched} matched crosses.
                It crossed {rx.jma_crosses} times vs {rx.ema_crosses} for EMA. Phase {activeResult.jma_phase}, power {activeResult.jma_power}.
              </p>
            )
          })()}

          <div className="bt-detail-grid">
            <div>
              <div className="bt-subhead">
                <h3>Sharpe by combination</h3>
                <div className="bt-toggle" role="tablist">
                  <button className={heatWhich === 'test' ? 'on' : ''} onClick={() => setHeatWhich('test')}>Out-of-sample</button>
                  <button className={heatWhich === 'train' ? 'on' : ''} onClick={() => setHeatWhich('train')}>Train</button>
                </div>
              </div>
              <SharpeHeatmap result={activeResult} which={heatWhich} />
            </div>
            <div>
              <h3>Top 10 (ranked on train)</h3>
              <table className="bt-table bt-top">
                <thead><tr><th>{maOf(activeResult)}</th><th>Train Sharpe</th><th>Test Sharpe</th><th>Test return</th><th>Trades</th></tr></thead>
                <tbody>
                  {activeResult.top.map(t => (
                    <tr key={`${t.fast}-${t.slow}`}>
                      <td><strong>{t.fast}/{t.slow}</strong></td>
                      <td>{num(t.train.sharpe_smoothed)}</td>
                      <td>{num(t.test.sharpe)}</td>
                      <td>{pct(t.test.total_return)}</td>
                      <td>{t.test.trades}</td>
                    </tr>
                  ))}
                  {maOf(activeResult) !== 'EMA' && (
                    <tr>
                      <td><strong>9/21</strong> <span className="bt-muted">{maOf(activeResult)}</span></td>
                      <td>{num(activeResult.same_lengths.train.sharpe_smoothed)}</td>
                      <td>{num(activeResult.same_lengths.test.sharpe)}</td>
                      <td>{pct(activeResult.same_lengths.test.total_return)}</td>
                      <td>{activeResult.same_lengths.test.trades}</td>
                    </tr>
                  )}
                  <tr className="bt-baseline-row">
                    <td><strong>EMA 9/21</strong> <span className="bt-muted">current</span></td>
                    <td>{num(activeResult.baseline.train.sharpe_smoothed)}</td>
                    <td>{num(activeResult.baseline.test.sharpe)}</td>
                    <td>{pct(activeResult.baseline.test.total_return)}</td>
                    <td>{activeResult.baseline.test.trades}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <h3>Equity curve (growth of 1 unit, after costs)</h3>
          <EquityChart result={activeResult} />
        </div>
      )}
    </div>
  )
}

export default BacktestPage
