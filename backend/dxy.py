"""
US Dollar Index (DXY) from Yahoo Finance (ticker DX-Y.NYB) - free, no API key, no Trading Economics quota.

Fetched on view only: when the chart asks for a period, the source candles it needs are topped up
from Yahoo (only bars since the last fetch), stored in MongoDB and served from there. Each source
interval is refreshed at most every REFRESH_SECONDS, concurrent viewers share one fetch.

Yahoo keeps:  1m - last ~8 days   5m - last 60 days   1h - last 2 years   1d - since 1971
15m candles are built from 5m, weekly / monthly from daily.
Yahoo's chart API is unofficial (no SLA): if it fails, the stored candles are still served.
"""

import asyncio
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional
from zoneinfo import ZoneInfo

import pandas as pd
import requests
from pymongo import UpdateOne

from database import Database
from response_cache import cached, invalidate

SYMBOL = 'DX-Y.NYB'
YAHOO_HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com']
HEADERS = {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'}
ET = ZoneInfo('America/New_York')

# source interval -> (how far back Yahoo serves it, refresh at most every N seconds)
SOURCES = {
    '1m': (timedelta(days=7), 60),
    '5m': (timedelta(days=59), 300),
    '1h': (timedelta(days=729), 1800),
    '1d': (None, 1800),
}
# chart candle -> (source interval, pandas resample rule or None)
CANDLES = {
    '1m': ('1m', None), '5m': ('5m', None), '15m': ('5m', '15min'), '1h': ('1h', None),
    '1d': ('1d', None), '1w': ('1d', 'W-FRI'), '1M': ('1d', 'ME'),
}
INTRADAY = {'1m', '5m', '15m', '1h'}
RANGES = {
    '1D': 1, '1W': 7, '1M': 31, '3M': 92, '6M': 183, '1Y': 366,
    '5Y': 1827, '10Y': 3653, '25Y': 9132, '50Y': 18263, 'ALL': None,
}
ALLOWED = {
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
    'ALL': ['1w', '1M'],
}


def _bars():
    return Database.get_db().dxy_bars


def _meta():
    return Database.get_db().dxy_meta


async def ensure_dxy_indexes():
    await _bars().create_index([('interval', 1), ('ts', 1)], unique=True)


# ── Yahoo ────────────────────────────────────────────────────────────────────

def _fetch_yahoo(interval: str, start: Optional[datetime]) -> List[Dict]:
    """Candles since `start` (None = full history). Blocking - run in an executor."""
    params = {'interval': interval, 'period1': int(start.replace(tzinfo=timezone.utc).timestamp()) if start else 0,
              'period2': int(time.time()), 'includePrePost': 'false'}
    last_error = None
    for host in YAHOO_HOSTS:
        try:
            resp = requests.get(f"{host}/v8/finance/chart/{SYMBOL}", params=params, headers=HEADERS, timeout=30)
            if resp.status_code != 200:
                last_error = f"Yahoo {resp.status_code}: {resp.text[:150]}"
                continue
            result = (resp.json().get('chart') or {}).get('result') or []
            if not result:
                return []
            res = result[0]
            quote = res['indicators']['quote'][0]
            rows = []
            for i, ts in enumerate(res.get('timestamp') or []):
                c = quote['close'][i]
                if not c:  # Yahoo leaves gaps as null and sometimes a forming bar at 0
                    continue
                o, h, l = (quote[k][i] or c for k in ('open', 'high', 'low'))
                rows.append({'ts': datetime.fromtimestamp(ts, timezone.utc).replace(tzinfo=None),
                             'o': float(o), 'h': float(h), 'l': float(l), 'c': float(c)})
            return rows
        except Exception as e:
            last_error = f"Yahoo: {e}"
    raise RuntimeError(last_error or 'Yahoo returned nothing')


def _merge(bar: Optional[Dict], later: Dict) -> Dict:
    """Combine two pieces of the same candle (Yahoo sends the forming candle plus a separate live tick)."""
    if not bar:
        return later
    return {**later, 'o': bar['o'], 'h': max(bar['h'], later['h']), 'l': min(bar['l'], later['l'])}


def _session_date(ts: datetime) -> datetime:
    """Daily DXY bars belong to the session that opens at 6 PM ET the evening before.
    Yahoo stamps finished bars at midnight ET and the live one at its last trade time."""
    et = ts.replace(tzinfo=timezone.utc).astimezone(ET) + timedelta(hours=6)
    return datetime(et.year, et.month, et.day)


async def _refresh(interval: str):
    lookback, refresh_s = SOURCES[interval]
    now = datetime.utcnow()
    meta = await _meta().find_one({'_id': interval}) or {}
    if meta.get('fetched_at') and (now - meta['fetched_at']).total_seconds() < refresh_s:
        return
    await _meta().update_one({'_id': interval}, {'$set': {'fetched_at': now}}, upsert=True)

    latest = await _bars().find_one({'interval': interval}, sort=[('ts', -1)])
    if latest:
        # re-fetch the last stored bars so the still-forming one gets its final values
        start = latest['ts'] - (timedelta(days=5) if interval == '1d' else timedelta(hours=2))
    else:
        start = now - lookback if lookback else None
    if lookback:
        start = max(start, now - lookback)

    try:
        rows = await asyncio.get_running_loop().run_in_executor(None, _fetch_yahoo, interval, start)
    except Exception as e:
        await _meta().update_one({'_id': interval}, {'$set': {'last_error': str(e)[:200]}})
        print(f"✗ DXY {interval} refresh failed: {e}")
        return

    if interval != '1d':
        # Yahoo stamps the live bar with its last trade time - snap it to its candle
        step = {'1m': 60, '5m': 300, '1h': 3600}[interval]
        snapped = {}
        for r in rows:
            ts = datetime.utcfromtimestamp(int(r['ts'].replace(tzinfo=timezone.utc).timestamp()) // step * step)
            snapped[ts] = _merge(snapped.get(ts), {**r, 'ts': ts})
        rows = list(snapped.values())
    if interval == '1d':
        by_day = {}
        for r in rows:
            day = _session_date(r['ts'])
            if day.weekday() < 5:
                by_day[day] = _merge(by_day.get(day), {**r, 'ts': day})
        rows = list(by_day.values())
    if rows:
        await _bars().bulk_write([UpdateOne({'interval': interval, 'ts': r['ts']},
                                            {'$set': {**r, 'interval': interval}}, upsert=True) for r in rows],
                                 ordered=False)
        if lookback:
            await _bars().delete_many({'interval': interval, 'ts': {'$lt': now - lookback - timedelta(days=2)}})
        invalidate('dxy-series')
    await _meta().update_one({'_id': interval}, {'$set': {'last_error': None, 'last_success': now}})
    print(f"✓ DXY {interval}: {len(rows)} bar(s) from Yahoo")


async def ensure_dxy_fresh(interval: str):
    try:
        await cached(('dxy-refresh', interval), 30, lambda: _refresh(interval))
    except Exception as e:
        print(f"✗ DXY refresh failed: {e}")


# ── Series ───────────────────────────────────────────────────────────────────

def _resample(df: pd.DataFrame, rule: Optional[str]) -> pd.DataFrame:
    if rule is None or df.empty:
        return df
    intraday = rule.endswith('min')
    agg = {'o': 'first', 'h': 'max', 'l': 'min', 'c': 'last'}
    if not intraday:
        df = df.assign(_last=df.index)
        agg['_last'] = 'last'
    try:
        out = df.resample(rule, label='left' if intraday else 'right', closed='left' if intraday else 'right').agg(agg)
    except ValueError:
        if rule != 'ME':
            raise
        out = df.resample('M', label='right', closed='right').agg(agg)  # pandas < 2.2
    out = out.dropna(subset=['c'])
    if not intraday:
        out = out.set_index('_last')  # label by the last trading day in the week / month
        out.index.name = None
    return out


async def get_dxy_series(range_key: str, interval: str) -> Dict:
    range_key = range_key.upper()
    if range_key not in RANGES:
        raise ValueError(f"Unknown period {range_key}")
    if interval not in ALLOWED[range_key]:
        raise ValueError(f"{interval} candles aren't offered for {range_key}. Choose one of: {', '.join(ALLOWED[range_key])}")
    source, rule = CANDLES[interval]
    await ensure_dxy_fresh(source)

    async def build():
        latest = await _bars().find_one({'interval': source}, sort=[('ts', -1)])
        query = {'interval': source}
        days = RANGES[range_key]
        if latest and days is not None:
            query['ts'] = {'$gte': latest['ts'] - timedelta(days=days)}
        rows = await _bars().find(query, {'_id': 0, 'ts': 1, 'o': 1, 'h': 1, 'l': 1, 'c': 1}).sort('ts', 1).to_list(None)
        df = pd.DataFrame(rows).set_index('ts') if rows else pd.DataFrame(columns=['o', 'h', 'l', 'c'])
        df = _resample(df, rule)
        intraday = interval in INTRADAY
        fmt = '%Y-%m-%dT%H:%M:%SZ' if intraday else '%Y-%m-%d'
        points = [{'t': ts.strftime(fmt), 'o': round(float(r.o), 3), 'h': round(float(r.h), 3),
                   'l': round(float(r.l), 3), 'c': round(float(r.c), 3)} for ts, r in df.iterrows()]
        meta = await _meta().find_one({'_id': source}) or {}
        return {
            'symbol': SYMBOL, 'source': 'Yahoo Finance', 'range': range_key, 'interval': interval,
            'intraday': intraday, 'points': points,
            'updated_at': meta['last_success'].isoformat() + 'Z' if meta.get('last_success') else None,
            'last_error': meta.get('last_error'),
        }

    return await cached(('dxy-series', range_key, interval), 30 if interval in INTRADAY else 300, build)
