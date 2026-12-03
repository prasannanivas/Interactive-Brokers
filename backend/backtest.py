"""
MA Cross backtest - find the best fast/slow moving-average combination per currency pair.

Two kinds of moving average:
- EMA (the live MA Cross alerts)
- JMA - Jurik Moving Average surrogate (Alex Orekhov's TradingView script, phase / power inputs),
  tested on exactly the same days so the two can be compared. The "vs 9/21" baseline is always the
  live EMA 9/21, and a JMA run also reports how much earlier JMA 9/21 crosses than EMA 9/21.

Rules (match how the alerts are used):
- Daily candles, weekends dropped (same as the chart and the live MA Cross alerts).
- EMA with SMA seed (same formula as IndicatorCalculator.calculate_ema).
- Always in the market: long while MA fast > MA slow, short while MA fast < MA slow.
  The position is decided on a day's close and held over the next day.
- Every change of position pays cost_bps per side (a long->short flip pays twice).

Overfitting guard: combinations are ranked on the first part of the history (train) and
judged on the rest (test), which the ranking never saw. The ranking uses each combo's
neighbourhood-average train Sharpe, so a stable region of good settings wins over a lone spike.
"""

import math
from datetime import datetime, timedelta
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

FAST_RANGE = range(3, 21)      # 3..20
SLOW_RANGE = range(10, 61)     # 10..60
BASELINE = (9, 21)             # current live alert settings
TRADING_DAYS = 252
JMA_PHASE = 100                # defaults of the TradingView JMA script
JMA_POWER = 2
REACTION_WINDOW = 15           # bars either side to pair an EMA cross with the matching JMA cross
MIN_TRAIN_TRADES = 3           # ignore combos that barely trade in the train window
TOP_N = 10
EQUITY_POINTS = 400            # downsample equity curves for the chart


def fetch_daily_bars(client, symbol: str, years: int) -> pd.DataFrame:
    """Daily OHLC from the market data API (blocking - run in an executor). Weekends dropped."""
    end = datetime.utcnow()
    start = end - timedelta(days=int(years * 365.25) + 120)  # + warm-up for the slowest EMA
    rows = []
    for agg in client.list_aggs(ticker=symbol, multiplier=1, timespan="day",
                                from_=start.strftime('%Y-%m-%d'), to=end.strftime('%Y-%m-%d'),
                                adjusted=True, sort="asc", limit=50000):
        rows.append({'t': agg.timestamp, 'open': agg.open, 'high': agg.high, 'low': agg.low, 'close': agg.close})
    if not rows:
        return pd.DataFrame(columns=['open', 'high', 'low', 'close'])
    df = pd.DataFrame(rows)
    df.index = pd.to_datetime(df.pop('t'), unit='ms')
    df = df[~df.index.duplicated(keep='last')].sort_index()
    return df[df.index.dayofweek < 5].astype(float)


def fetch_daily_closes(client, symbol: str, years: int) -> pd.Series:
    """Daily closes only (weekends dropped)."""
    return fetch_daily_bars(client, symbol, years)['close']


def _bar_close_et(day: pd.Timestamp) -> str:
    """Daily candles are UTC days, so a candle closes at the next midnight UTC (8 PM EDT / 7 PM EST)."""
    close_utc = (pd.Timestamp(day.date()) + pd.Timedelta(days=1)).tz_localize('UTC')
    return close_utc.tz_convert('America/New_York').strftime('%Y-%m-%d %H:%M %Z')


def _pip_size(symbol: str, price: float) -> float:
    """0.01 for JPY-quoted and other high-priced pairs (e.g. EUR/HUF), else 0.0001."""
    return 0.01 if symbol.upper().endswith('JPY') or price >= 20 else 0.0001


def _ema(closes: np.ndarray, period: int) -> np.ndarray:
    out = np.full(len(closes), np.nan)
    if len(closes) < period:
        return out
    out[period - 1] = closes[:period].mean()
    k = 2.0 / (period + 1)
    for i in range(period, len(closes)):
        out[i] = (closes[i] - out[i - 1]) * k + out[i - 1]
    return out


def _jma(src: np.ndarray, length: int, phase: int = JMA_PHASE, power: int = JMA_POWER) -> np.ndarray:
    """Jurik Moving Average surrogate - line-for-line port of the Pine script (everget).
    Recursions are seeded with the source, so the line starts at price."""
    phase_ratio = 0.5 if phase < -100 else 2.5 if phase > 100 else phase / 100 + 1.5
    beta = 0.45 * (length - 1) / (0.45 * (length - 1) + 2)
    alpha = beta ** power
    out = np.empty(len(src))
    e0 = e1 = e2 = None
    jma = None
    for i, x in enumerate(src):
        e0 = (1 - alpha) * x + alpha * (x if e0 is None else e0)
        e1 = (1 - beta) * (x - e0) + beta * (0.0 if e1 is None else e1)
        prev = x if jma is None else jma
        e2 = (1 - alpha) ** 2 * (e0 + phase_ratio * e1 - prev) + alpha ** 2 * (0.0 if e2 is None else e2)
        jma = e2 + prev
        out[i] = jma
    return out


def _cross_bars(diff: np.ndarray, a: int, b: int) -> List[tuple]:
    """(bar index, +1 golden / -1 death) for every sign change of diff within [a, b)."""
    side = np.sign(diff)
    out = []
    for i in range(max(a, 1), b):
        if side[i] != 0 and side[i - 1] != 0 and side[i] != side[i - 1]:
            out.append((i, int(side[i])))
    return out


def _reaction(ema_diff: np.ndarray, jma_diff: np.ndarray, a: int, b: int) -> Dict:
    """How much earlier (+) or later (-) JMA crosses than EMA, in trading days, pairing each EMA cross
    with the nearest JMA cross in the same direction within REACTION_WINDOW bars."""
    ema_x, jma_x = _cross_bars(ema_diff, a, b), _cross_bars(jma_diff, a, b)
    leads = []
    for i, d in ema_x:
        near = [j for j, dj in jma_x if dj == d and abs(j - i) <= REACTION_WINDOW]
        if near:
            j = min(near, key=lambda j: abs(j - i))
            leads.append(i - j)
    return {
        'ema_crosses': len(ema_x),
        'jma_crosses': len(jma_x),
        'matched': len(leads),
        'avg_bars_earlier': float(np.mean(leads)) if leads else None,
        'median_bars_earlier': float(np.median(leads)) if leads else None,
        'earlier': int(sum(1 for x in leads if x > 0)),
        'same_day': int(sum(1 for x in leads if x == 0)),
        'later': int(sum(1 for x in leads if x < 0)),
    }


def _metrics(strat: np.ndarray, pos: np.ndarray) -> Dict:
    """Performance of one window. strat: daily strategy returns, pos: position held for each return."""
    n = len(strat)
    if n < 2:
        return {'total_return': None, 'cagr': None, 'sharpe': None, 'max_drawdown': None,
                'trades': 0, 'win_rate': None, 'days': n}
    equity = np.cumprod(1.0 + strat)
    total = equity[-1] - 1.0
    years = n / TRADING_DAYS
    cagr = (equity[-1] ** (1 / years) - 1.0) if equity[-1] > 0 and years > 0 else -1.0
    std = strat.std(ddof=1)
    sharpe = float(strat.mean() / std * math.sqrt(TRADING_DAYS)) if std > 0 else 0.0
    peak = np.maximum.accumulate(np.concatenate([[1.0], equity]))[1:]
    max_dd = float((equity / peak - 1.0).min())

    # Trades = runs of constant position; a trade wins if its compounded return is positive
    starts = np.flatnonzero(np.concatenate([[True], pos[1:] != pos[:-1]]))
    log_r = np.log1p(np.clip(strat, -0.999999, None))
    trade_r = np.add.reduceat(log_r, starts)
    wins = int((trade_r > 0).sum())
    return {
        'total_return': float(total),
        'cagr': float(cagr),
        'sharpe': sharpe,
        'max_drawdown': max_dd,
        'trades': int(len(starts)),
        'win_rate': wins / len(starts) if len(starts) else None,
        'days': n,
    }


def _downsample(idx: np.ndarray, n: int) -> np.ndarray:
    if len(idx) <= n:
        return idx
    pick = np.linspace(0, len(idx) - 1, n).round().astype(int)
    return idx[np.unique(pick)]


def run_backtest(symbol: str, closes, cost_bps: float = 1.0, test_fraction: float = 0.3,
                 ma_type: str = 'ema', jma_phase: int = JMA_PHASE, jma_power: int = JMA_POWER) -> Dict:
    """Grid-search fast/slow MA combos (ma_type 'ema' or 'jma') on one pair's daily data
    (closes Series or OHLC DataFrame)."""
    ma_type = ma_type.lower()
    if ma_type not in ('ema', 'jma'):
        raise ValueError("ma_type must be 'ema' or 'jma'")
    ma = ma_type.upper()
    if isinstance(closes, pd.DataFrame):
        bars = closes
        closes = bars['close']
        highs, lows = bars['high'].values, bars['low'].values
    else:
        highs = lows = closes.values
    max_slow = max(SLOW_RANGE)
    if len(closes) < max_slow + 120:
        raise ValueError(f"Not enough daily history for {symbol} ({len(closes)} bars)")

    c = closes.values
    dates = closes.index
    ret = np.zeros(len(c))
    ret[1:] = c[1:] / c[:-1] - 1.0
    cost = cost_bps / 10000.0

    periods = sorted(set(FAST_RANGE) | set(SLOW_RANGE))
    emas = {p: _ema(c, p) for p in periods}
    lines = {'ema': emas}
    if ma_type == 'jma':
        lines['jma'] = {p: _jma(c, p, jma_phase, jma_power) for p in periods}

    # Common evaluation window so every combo is judged on the same days
    start = max_slow                      # first index where every EMA (up to 60) is defined
    end = len(c)                          # returns at t use the position decided at t-1
    split = start + int((end - start) * (1 - test_fraction))

    def simulate(fast: int, slow: int, kind: str = ma_type):
        diff = lines[kind][fast] - lines[kind][slow]
        side = np.sign(diff)
        # carry the previous side through exact ties / undefined values
        side = pd.Series(np.where(np.isnan(diff), np.nan, np.where(side == 0, np.nan, side))).ffill().fillna(0).values
        held = np.zeros(len(c))
        held[1:] = side[:-1]              # position decided at yesterday's close
        turnover = np.zeros(len(c))
        turnover[1:] = np.abs(held[1:] - held[:-1])
        strat = held * ret - turnover * cost
        return strat, held

    def window(strat, held, a, b):
        return _metrics(strat[a:b], held[a:b])

    fasts, slows = list(FAST_RANGE), list(SLOW_RANGE)
    train_grid = [[None] * len(slows) for _ in fasts]
    test_grid = [[None] * len(slows) for _ in fasts]
    combos = []
    for fi, f in enumerate(fasts):
        for si, s in enumerate(slows):
            if f >= s:
                continue
            strat, held = simulate(f, s)
            tr = window(strat, held, start + 1, split)
            te = window(strat, held, split, end)
            train_grid[fi][si] = round(tr['sharpe'], 3)
            test_grid[fi][si] = round(te['sharpe'], 3)
            combos.append({'fast': f, 'slow': s, 'train': tr, 'test': te})

    # Rank on the neighbourhood-average train Sharpe (fast +/-1, slow +/-2): a combo sitting on a
    # plateau of good settings generalises better than an isolated lucky spike.
    fi_of = {f: i for i, f in enumerate(fasts)}
    si_of = {s: i for i, s in enumerate(slows)}
    for x in combos:
        fi, si = fi_of[x['fast']], si_of[x['slow']]
        hood = [train_grid[a][b]
                for a in range(max(fi - 1, 0), min(fi + 2, len(fasts)))
                for b in range(max(si - 2, 0), min(si + 3, len(slows)))
                if train_grid[a][b] is not None]
        x['train']['sharpe_smoothed'] = float(np.mean(hood)) if hood else x['train']['sharpe']

    eligible = [x for x in combos if x['train']['trades'] >= MIN_TRAIN_TRADES] or combos
    ranked = sorted(eligible, key=lambda x: x['train']['sharpe_smoothed'], reverse=True)
    best = ranked[0]
    same_lengths = next(x for x in combos if (x['fast'], x['slow']) == BASELINE)  # 9/21 of this MA type
    if ma_type == 'ema':
        baseline = same_lengths
    else:
        b_strat, b_held = simulate(*BASELINE, kind='ema')
        baseline = {'fast': BASELINE[0], 'slow': BASELINE[1],
                    'train': window(b_strat, b_held, start + 1, split), 'test': window(b_strat, b_held, split, end)}
        baseline['train']['sharpe_smoothed'] = baseline['train']['sharpe']

    def with_full(combo, kind=ma_type):
        strat, held = simulate(combo['fast'], combo['slow'], kind)
        return {**combo, 'full': window(strat, held, start + 1, end)}

    best = with_full(best)
    baseline = with_full(baseline, 'ema')

    def trade_list(fast: int, slow: int, kind: str = ma_type) -> List[Dict]:
        """Every trade inside the evaluation window. A trade is a run of one position (long/short);
        it is entered at the close before its first day and exited at the close of its last day.
        Costs: one side on entry + one side on exit (a flip closes one trade and opens the next)."""
        strat, held = simulate(fast, slow, kind)
        line = lines[kind]
        label = kind.upper()
        a0 = start + 1
        seg = held[a0:end]
        if len(seg) == 0:
            return []
        starts = np.flatnonzero(np.concatenate([[True], seg[1:] != seg[:-1]])) + a0
        bounds = list(starts) + [end]
        trades, equity = [], 1.0
        for n, (a, b) in enumerate(zip(bounds[:-1], bounds[1:]), start=1):
            side = held[a]
            if side == 0:
                continue
            last = b - 1
            entry_i = a - 1                   # signal confirmed on this bar's close -> entry
            entry_px, exit_px = float(c[entry_i]), float(c[last])
            gross = float(np.prod(1 + side * ret[a:b]) - 1)
            is_open = b == end
            sides_paid = 1 if is_open else 2
            net = (1 + gross) * (1 - cost * sides_paid) - 1
            equity *= 1 + net
            pip = _pip_size(symbol, entry_px)
            hi, lo = float(np.max(highs[a:b])), float(np.min(lows[a:b]))
            if side > 0:
                mfe, mae = hi / entry_px - 1, lo / entry_px - 1
            else:
                mfe, mae = entry_px / lo - 1, entry_px / hi - 1
            first_in_window = a == a0 and held[a0 - 1] == side   # position carried in from before the window
            trades.append({
                'n': n,
                'direction': 'LONG' if side > 0 else 'SHORT',
                'signal': ('Already in position at window start' if first_in_window
                           else f'Golden cross ({label} fast above slow)' if side > 0 else f'Death cross ({label} fast below slow)'),
                'entry_date': dates[entry_i].strftime('%Y-%m-%d'),
                'entry_time_et': _bar_close_et(dates[entry_i]),
                'entry_price': entry_px,
                'ma': label,
                'entry_ema_fast': float(line[fast][entry_i]),
                'entry_ema_slow': float(line[slow][entry_i]),
                'exit_date': dates[last].strftime('%Y-%m-%d'),
                'exit_time_et': None if is_open else _bar_close_et(dates[last]),
                'exit_price': exit_px,
                'exit_ema_fast': float(line[fast][last]),
                'exit_ema_slow': float(line[slow][last]),
                'exit_reason': 'Still open - marked at latest price' if is_open else ('Death cross - reversed to SHORT' if side > 0 else 'Golden cross - reversed to LONG'),
                'days': int(b - a),
                'calendar_days': int((dates[last] - dates[entry_i]).days),
                'pips': float(side * (exit_px - entry_px) / pip),
                'pip_size': pip,
                'gross_return': gross,
                'cost': cost * sides_paid,
                'net_return': float(net),
                'mfe': float(mfe),
                'mae': float(mae),
                'equity_after': float(equity),
                'period': 'test' if a >= split else 'train',
                'status': 'open' if is_open else 'closed',
            })
        return trades

    # Equity curves (best vs baseline vs buy & hold), downsampled for the chart
    b_strat, _ = simulate(best['fast'], best['slow'])
    base_strat, _ = simulate(*BASELINE, kind='ema')
    seg = slice(start + 1, end)
    eq_best = np.cumprod(1 + b_strat[seg])
    eq_base = np.cumprod(1 + base_strat[seg])
    eq_hold = c[seg] / c[start]
    pick = _downsample(np.arange(len(eq_best)), EQUITY_POINTS)
    seg_dates = dates[seg]

    reaction = None
    if ma_type == 'jma':
        reaction = _reaction(emas[BASELINE[0]] - emas[BASELINE[1]],
                             lines['jma'][BASELINE[0]] - lines['jma'][BASELINE[1]], start + 1, end)

    return {
        'symbol': symbol,
        'ma_type': ma_type,
        'ma_label': ma,
        'jma_phase': jma_phase if ma_type == 'jma' else None,
        'jma_power': jma_power if ma_type == 'jma' else None,
        'same_lengths': {'fast': same_lengths['fast'], 'slow': same_lengths['slow'],
                         'train': same_lengths['train'], 'test': same_lengths['test']},
        'reaction_vs_ema': reaction,
        'bars': int(len(c)),
        'start_date': dates[start + 1].strftime('%Y-%m-%d'),
        'split_date': dates[split].strftime('%Y-%m-%d'),
        'end_date': dates[-1].strftime('%Y-%m-%d'),
        'cost_bps': cost_bps,
        'test_fraction': test_fraction,
        'combos_tested': len(combos),
        'best': best,
        'baseline': baseline,
        'beats_baseline_out_of_sample': (best['test']['sharpe'] or 0) > (baseline['test']['sharpe'] or 0),
        'trades': {
            'best': trade_list(best['fast'], best['slow']),
            'baseline': trade_list(*BASELINE, kind='ema'),
        },
        'top': [{'fast': x['fast'], 'slow': x['slow'], 'train': x['train'], 'test': x['test']} for x in ranked[:TOP_N]],
        'heatmap': {'fast': fasts, 'slow': slows, 'train_sharpe': train_grid, 'test_sharpe': test_grid},
        'equity': {
            'dates': [seg_dates[i].strftime('%Y-%m-%d') for i in pick],
            'best': [round(float(eq_best[i]), 5) for i in pick],
            'baseline': [round(float(eq_base[i]), 5) for i in pick],
            'buy_hold': [round(float(eq_hold[i]), 5) for i in pick],
        },
    }
