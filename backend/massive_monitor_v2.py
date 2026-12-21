"""
MASSIVE API Monitor V2 - New Indicator Logic
Implements comprehensive technical indicators for daily and hourly timeframes
"""

from polygon import RESTClient
import pandas as pd
import numpy as np
from typing import Dict, List, Optional, Any
from datetime import datetime, timedelta
import asyncio
import json
import os
from database import (
    get_watchlist_collection, 
    get_signal_batches_collection, 
    get_watchlist_changes_collection,
    get_signals_collection,
    get_indicator_states_collection
)
from indicator_calculator import IndicatorCalculator, DAILY_LOOKBACK_DAYS, HOURLY_LOOKBACK_DAYS, WEEKLY_LOOKBACK_DAYS


def convert_datetime_to_string(obj: Any) -> Any:
    """Recursively convert all datetime objects to ISO format strings"""
    if isinstance(obj, datetime):
        return obj.isoformat()
    elif isinstance(obj, dict):
        return {key: convert_datetime_to_string(value) for key, value in obj.items()}
    elif isinstance(obj, list):
        return [convert_datetime_to_string(item) for item in obj]
    else:
        return obj


def preserve_signal_timestamps(old_indicators: Optional[Dict], new_indicators: Optional[Dict]) -> Optional[Dict]:
    """
    Preserve signal_timestamp from old indicators if the signal hasn't changed.
    Only update timestamp if signal is new or has changed.
    """
    if not new_indicators:
        return new_indicators
    
    if not old_indicators:
        return new_indicators
    
    # Handle different indicator structures
    result = {}
    
    for key, new_value in new_indicators.items():
        if isinstance(new_value, dict) and 'signal' in new_value:
            # This is an indicator with a signal
            old_value = old_indicators.get(key, {})
            
            if isinstance(old_value, dict):
                old_signal = old_value.get('signal')
                new_signal = new_value.get('signal')
                
                # If signal hasn't changed and old timestamp exists, preserve it
                if old_signal == new_signal and old_value.get('signal_timestamp'):
                    result[key] = {**new_value, 'signal_timestamp': old_value['signal_timestamp']}
                else:
                    # Signal changed or no old timestamp, use new one
                    result[key] = new_value
            else:
                result[key] = new_value
        else:
            # Not an indicator object, just copy
            result[key] = new_value
    
    return result


class MassiveMonitorV2:
    def __init__(self, api_key: Optional[str] = None, use_db: bool = True):
        """
        Initialize MASSIVE API Monitor V2 with new indicator logic
        
        Args:
            api_key: MASSIVE API key
            use_db: Whether to use MongoDB for storage
        """
        self.api_key = api_key or os.getenv('MASSIVE_API_KEY')
        self.client = None
        self.watchlist: Dict[str, dict] = {}
        self._connected = False
        self._use_db = use_db
        self.indicator_calculator = IndicatorCalculator()

    async def connect(self):
        """Connect to MASSIVE API"""
        try:
            if not self.api_key:
                raise ValueError("MASSIVE_API_KEY not provided")
            
            self.client = RESTClient(self.api_key)
            self._connected = True
            
            # Load watchlist from DB
            if self._use_db:
                await self._load_watchlist()
            
            print(f"✓ Connected to MASSIVE API")
            return True
            
        except Exception as e:
            print(f"✗ Connection error: {e}")
            self._connected = False
            return False

    async def disconnect(self):
        """Disconnect from MASSIVE API"""
        self.client = None
        self._connected = False
        print("✓ Disconnected from MASSIVE API")

    def is_connected(self) -> bool:
        """Check if connected"""
        return self._connected and self.client is not None

    async def _load_watchlist(self):
        """Load watchlist from MongoDB"""
        try:
            if not self._use_db:
                return
            
            watchlist_collection = get_watchlist_collection()
            cursor = watchlist_collection.find({})
            
            async for doc in cursor:
                symbol = doc.get('symbol')
                if symbol:
                    self.watchlist[symbol] = self._entry_from_doc(doc)
            
            print(f"✓ Loaded {len(self.watchlist)} symbols from MongoDB")
        except Exception as e:
            print(f"✗ Failed to load watchlist: {e}")

    @staticmethod
    def _entry_from_doc(doc: dict) -> dict:
        """In-memory watchlist entry from a stored MongoDB document"""
        # Convert the entire document recursively to handle all datetime objects
        clean_doc = convert_datetime_to_string(dict(doc))
        return {
            'symbol': clean_doc.get('symbol'),
            'exchange': clean_doc.get('exchange', 'US'),
            'currency': clean_doc.get('currency', 'USD'),
            'sec_type': clean_doc.get('sec_type', 'FX'),
            'market_type': clean_doc.get('market_type', 'forex'),
            'last_price': clean_doc.get('last_price'),
            'last_updated': clean_doc.get('last_updated'),
            'daily_indicators': clean_doc.get('daily_indicators'),
            'hourly_indicators': clean_doc.get('hourly_indicators'),
            'weekly_indicators': clean_doc.get('weekly_indicators'),
            'buy_signals': clean_doc.get('buy_signals', []),
            'sell_signals': clean_doc.get('sell_signals', [])
        }

    async def sync_watchlist_from_db(self) -> dict:
        """Pick up pairs added / removed in MongoDB by the other service (watchlist edits go through
        port 8001) without a restart. Returns {'added': [...], 'removed': [...]}."""
        if not self._use_db:
            return {'added': [], 'removed': []}
        db_symbols = set()
        async for doc in get_watchlist_collection().find({}, {'symbol': 1}):
            if doc.get('symbol'):
                db_symbols.add(doc['symbol'])
        if not db_symbols:          # never wipe the in-memory list on an empty / failed read
            return {'added': [], 'removed': []}
        removed = [s for s in list(self.watchlist) if s not in db_symbols]
        for s in removed:
            del self.watchlist[s]
        missing = db_symbols - set(self.watchlist)
        added = []
        if missing:                                # only new symbols; live entries are left untouched
            async for doc in get_watchlist_collection().find({'symbol': {'$in': sorted(missing)}}):
                self.watchlist[doc['symbol']] = self._entry_from_doc(doc)
                added.append(doc['symbol'])
        added.sort()
        if added or removed:
            print(f"✓ Watchlist sync: +{len(added)} {added} / -{len(removed)} {removed}")
        return {'added': added, 'removed': removed}

    async def _save_watchlist_symbol(self, symbol: str, data: dict, upsert: bool = False):
        """Update the symbol in MongoDB (upsert=True only when adding it). Routine updates never
        re-create a symbol another service has removed - it is dropped at the next DB sync."""
        try:
            if not self._use_db:
                return
            
            watchlist_collection = get_watchlist_collection()
            
            # Convert datetime to ISO string for JSON serialization
            last_updated = data.get('last_updated')
            if isinstance(last_updated, datetime):
                last_updated = last_updated.isoformat()
            elif isinstance(last_updated, str):
                # Already a string, keep as is
                last_updated = last_updated
            else:
                # None or other type, use current time
                last_updated = datetime.now().isoformat()
            
            doc = {
                'symbol': symbol,
                'exchange': data.get('exchange', 'US'),
                'currency': data.get('currency', 'USD'),
                'sec_type': data.get('sec_type', 'FX'),
                'market_type': data.get('market_type', 'forex'),
                'last_price': data.get('last_price'),
                'last_updated': last_updated,
                'daily_indicators': data.get('daily_indicators'),
                'hourly_indicators': data.get('hourly_indicators'),
                'weekly_indicators': data.get('weekly_indicators'),
                'buy_signals': data.get('buy_signals', []),
                'sell_signals': data.get('sell_signals', [])
            }
            
            await watchlist_collection.update_one(
                {'symbol': symbol},
                {'$set': doc},
                upsert=upsert
            )
        except Exception as e:
            print(f"✗ Failed to save {symbol}: {e}")

    async def _remove_watchlist_symbol(self, symbol: str):
        """Remove symbol from MongoDB"""
        try:
            if not self._use_db:
                return
            
            watchlist_collection = get_watchlist_collection()
            await watchlist_collection.delete_one({'symbol': symbol})
        except Exception as e:
            print(f"✗ Failed to remove {symbol}: {e}")

    async def _log_signal(self, symbol: str, signal_type: str, data: dict):
        """Log signal to MongoDB"""
        try:
            if not self._use_db:
                return
            
            signals_collection = get_signals_collection()
            
            signal_doc = {
                'symbol': symbol,
                'signal_type': signal_type,
                'timestamp': datetime.now(),
                'price': data.get('last_price'),
                'daily_indicators': data.get('daily_indicators'),
                'hourly_indicators': data.get('hourly_indicators'),
                'weekly_indicators': data.get('weekly_indicators'),
                'buy_signals': data.get('buy_signals', []),
                'sell_signals': data.get('sell_signals', [])
            }
            
            await signals_collection.insert_one(signal_doc)
        except Exception as e:
            print(f"✗ Failed to log signal: {e}")

    async def _log_signal_changes(self, symbol: str, old_data: Optional[dict], new_data: dict):
        """Log only signal changes to a dedicated collection"""
        try:
            if not self._use_db or not old_data:
                return
            
            changes = []
            timestamp = datetime.now()
            
            # Helper function to check and log changes
            def check_indicator_change(indicator_name: str, old_indicator: dict, new_indicator: dict, timeframe: str):
                if not old_indicator or not new_indicator:
                    return
                
                old_signal = old_indicator.get('signal')
                new_signal = new_indicator.get('signal')
                
                # Log change if signal actually changed
                if old_signal != new_signal:
                    changes.append({
                        'indicator': indicator_name,
                        'timeframe': timeframe,
                        'old_signal': old_signal,
                        'new_signal': new_signal,
                        'timestamp': timestamp,
                        'price': new_data.get('last_price')
                    })
            
            # Check daily indicators
            if old_data.get('daily_indicators') and new_data.get('daily_indicators'):
                old_daily = old_data['daily_indicators']
                new_daily = new_data['daily_indicators']
                
                check_indicator_change('RSI 9', old_daily.get('rsi_9'), new_daily.get('rsi_9'), 'Daily')
                check_indicator_change('EMA 9', old_daily.get('ema_9'), new_daily.get('ema_9'), 'Daily')
                check_indicator_change('EMA 20', old_daily.get('ema_20'), new_daily.get('ema_20'), 'Daily')
                check_indicator_change('EMA 50', old_daily.get('ema_50'), new_daily.get('ema_50'), 'Daily')
                check_indicator_change('EMA 200', old_daily.get('ema_200'), new_daily.get('ema_200'), 'Daily')
                check_indicator_change('MA Crossover', old_daily.get('ma_crossover'), new_daily.get('ma_crossover'), 'Daily')
                check_indicator_change('MACD', old_daily.get('macd'), new_daily.get('macd'), 'Daily')
            
            # Check hourly indicators
            if old_data.get('hourly_indicators') and new_data.get('hourly_indicators'):
                old_hourly = old_data['hourly_indicators']
                new_hourly = new_data['hourly_indicators']
                
                check_indicator_change('EMA 100', old_hourly.get('ema_100'), new_hourly.get('ema_100'), 'Hourly')
            
            # Check weekly indicators
            if old_data.get('weekly_indicators') and new_data.get('weekly_indicators'):
                old_weekly = old_data['weekly_indicators']
                new_weekly = new_data['weekly_indicators']
                
                check_indicator_change('Bollinger Band', old_weekly.get('bollinger_band'), new_weekly.get('bollinger_band'), 'Weekly')
                check_indicator_change('EMA 20', old_weekly.get('ema_20'), new_weekly.get('ema_20'), 'Weekly')
            
            # Save changes to database
            if changes:
                indicator_states_collection = get_indicator_states_collection()
                
                for change in changes:
                    change_doc = {
                        'symbol': symbol,
                        'indicator': change['indicator'],
                        'timeframe': change['timeframe'],
                        'old_signal': change['old_signal'],
                        'new_signal': change['new_signal'],
                        'timestamp': change['timestamp'],
                        'price': change['price']
                    }
                    
                    await indicator_states_collection.insert_one(change_doc)
                    
                    # Print change notification
                    print(f"📝 {symbol}: {change['indicator']} ({change['timeframe']}) changed from {change['old_signal'] or 'Neutral'} to {change['new_signal'] or 'Neutral'}")
            
        except Exception as e:
            print(f"✗ Failed to log signal changes: {e}")

    async def _fetch_quote(self, symbol: str, market_type: str = "forex") -> Optional[dict]:
        """Fetch current quote for symbol"""
        if not self.is_connected():
            return None

        try:
            from polygon.exceptions import BadResponse
            
            try:
                snapshot = self.client.get_snapshot_ticker(market_type, symbol)
            except BadResponse:
                return None
            
            if snapshot:
                price = 0

                # Live price: last trade, then the latest minute bar / today's bar.
                # The client exposes snake_case attributes (last_trade, min, day, prev_day);
                # forex snapshots usually have no last_trade, so min/day carry the live price.
                last_trade = getattr(snapshot, 'last_trade', None)
                if last_trade:
                    price = getattr(last_trade, 'price', 0) or 0

                for bar_name in ('min', 'day'):
                    if not price:
                        bar = getattr(snapshot, bar_name, None)
                        price = (getattr(bar, 'close', 0) or 0) if bar else 0

                # Fallback to previous close
                if not price:
                    prev_day = getattr(snapshot, 'prev_day', None)
                    price = (getattr(prev_day, 'close', 0) or 0) if prev_day else 0
                
                # Last resort: use previous close aggregate
                if price == 0:
                    try:
                        prev_close = self.client.get_previous_close_agg(symbol)
                        if prev_close and len(prev_close) > 0:
                            agg = prev_close[0] if isinstance(prev_close, list) else prev_close
                            price = agg.close if hasattr(agg, 'close') else agg.get('c', 0)
                    except:
                        pass
                
                return {
                    'symbol': symbol,
                    'price': price,
                    'timestamp': datetime.now()
                }
            
            return None

        except Exception as e:
            print(f"✗ Error fetching quote for {symbol}: {e}")
            return None

    async def _fetch_daily_data(self, symbol: str, days: int = DAILY_LOOKBACK_DAYS) -> Optional[pd.DataFrame]:
        """Fetch daily historical data (calendar days; see DAILY_LOOKBACK_DAYS)."""
        if not self.is_connected():
            return None

        try:
            # UTC, not server-local time: bars are dated in UTC, and a local date behind UTC
            # would silently drop today's live bar. `to` is inclusive, +1 day for safety.
            end_date = datetime.utcnow()
            start_date = end_date - timedelta(days=days)
            
            aggs = []
            for agg in self.client.list_aggs(
                ticker=symbol,
                multiplier=1,
                timespan="day",
                from_=start_date.strftime('%Y-%m-%d'),
                to=(end_date + timedelta(days=1)).strftime('%Y-%m-%d'),
                adjusted=True,
                sort="asc",
                limit=50000
            ):
                aggs.append({
                    'timestamp': agg.timestamp,
                    'open': agg.open,
                    'high': agg.high,
                    'low': agg.low,
                    'close': agg.close,
                    'volume': agg.volume
                })
            
            if aggs:
                df = pd.DataFrame(aggs)
                df['date'] = pd.to_datetime(df['timestamp'], unit='ms')
                df = df.set_index('date')
                return df[['open', 'high', 'low', 'close', 'volume']]
            
            return None

        except Exception as e:
            print(f"✗ Error fetching daily data for {symbol}: {e}")
            return None

    async def _fetch_hourly_data(self, symbol: str, days: int = HOURLY_LOOKBACK_DAYS) -> Optional[pd.DataFrame]:
        """Fetch hourly historical data (calendar days; see HOURLY_LOOKBACK_DAYS)"""
        if not self.is_connected():
            return None

        try:
            # UTC, not server-local time: bars are dated in UTC, and a local date behind UTC
            # would silently drop today's live bar. `to` is inclusive, +1 day for safety.
            end_date = datetime.utcnow()
            start_date = end_date - timedelta(days=days)
            
            aggs = []
            for agg in self.client.list_aggs(
                ticker=symbol,
                multiplier=1,
                timespan="hour",
                from_=start_date.strftime('%Y-%m-%d'),
                to=(end_date + timedelta(days=1)).strftime('%Y-%m-%d'),
                adjusted=True,
                sort="asc",
                limit=50000
            ):
                aggs.append({
                    'timestamp': agg.timestamp,
                    'open': agg.open,
                    'high': agg.high,
                    'low': agg.low,
                    'close': agg.close,
                    'volume': agg.volume
                })
            
            if aggs:
                df = pd.DataFrame(aggs)
                df['date'] = pd.to_datetime(df['timestamp'], unit='ms')
                df = df.set_index('date')
                return df[['open', 'high', 'low', 'close', 'volume']]
            
            return None

        except Exception as e:
            print(f"✗ Error fetching hourly data for {symbol}: {e}")
            return None

    async def _fetch_weekly_data(self, symbol: str, days: int = WEEKLY_LOOKBACK_DAYS) -> Optional[pd.DataFrame]:
        """Fetch weekly historical data (calendar days; see WEEKLY_LOOKBACK_DAYS)"""
        if not self.is_connected():
            return None

        try:
            # UTC, not server-local time: bars are dated in UTC, and a local date behind UTC
            # would silently drop today's live bar. `to` is inclusive, +1 day for safety.
            end_date = datetime.utcnow()
            start_date = end_date - timedelta(days=days)
            
            aggs = []
            for agg in self.client.list_aggs(
                ticker=symbol,
                multiplier=1,
                timespan="week",
                from_=start_date.strftime('%Y-%m-%d'),
                to=(end_date + timedelta(days=1)).strftime('%Y-%m-%d'),
                adjusted=True,
                sort="asc",
                limit=50000
            ):
                aggs.append({
                    'timestamp': agg.timestamp,
                    'open': agg.open,
                    'high': agg.high,
                    'low': agg.low,
                    'close': agg.close,
                    'volume': agg.volume
                })
            
            if aggs:
                df = pd.DataFrame(aggs)
                df['date'] = pd.to_datetime(df['timestamp'], unit='ms')
                df = df.set_index('date')
                return df[['open', 'high', 'low', 'close', 'volume']]
            
            return None

        except Exception as e:
            print(f"✗ Error fetching weekly data for {symbol}: {e}")
            return None

    async def search_symbols(self, query: str, limit: int = 20) -> List[dict]:
        """Search for symbols using MASSIVE API"""
        if not self.is_connected():
            return []
        
        try:
            results = []
            
            # Run synchronous API call in executor to avoid blocking
            loop = asyncio.get_event_loop()
            tickers = await loop.run_in_executor(
                None,
                lambda: list(self.client.list_tickers(
                    search=query,
                    market='fx',  # Forex only for now
                    active=True,
                    limit=limit
                ))
            )
            
            for ticker in tickers:
                results.append({
                    'symbol': ticker.ticker,
                    'name': ticker.name if hasattr(ticker, 'name') else ticker.ticker,
                    'currency': ticker.currency_name if hasattr(ticker, 'currency_name') else 'USD',
                    'exchange': 'FX',
                    'market_type': 'forex'
                })
            
            return results
        except Exception as e:
            print(f"✗ Error searching symbols: {e}")
            import traceback
            traceback.print_exc()
            return []

    async def add_to_watchlist(self, symbol: str, exchange: str = "FX", currency: str = "USD", 
                                sec_type: str = "FX", market_type: str = "forex"):
        """Add symbol to watchlist and immediately calculate indicators"""
        try:
            if symbol.startswith('C:'):
                market_type = 'forex'
                sec_type = 'FX'
            
            # Fetch initial data
            quote = await self._fetch_quote(symbol, market_type)
            if not quote:
                raise Exception(f"Could not fetch data for {symbol}")

            self.watchlist[symbol] = {
                'symbol': symbol,
                'exchange': exchange,
                'currency': currency,
                'sec_type': sec_type,
                'market_type': market_type,
                'last_price': quote['price'],
                'last_updated': datetime.now().isoformat(),
                'daily_indicators': None,
                'hourly_indicators': None,
                'buy_signals': [],
                'sell_signals': []
            }

            await self._save_watchlist_symbol(symbol, self.watchlist[symbol], upsert=True)
            print(f"✓ Added {symbol} to watchlist, calculating indicators...")

            # Immediately update with indicators
            await self._update_single_symbol(symbol)
            print(f"✓ Indicators calculated for {symbol}")

        except Exception as e:
            print(f"✗ Error adding {symbol}: {e}")
            raise

    async def remove_from_watchlist(self, symbol: str):
        """Remove symbol from watchlist"""
        if symbol in self.watchlist:
            del self.watchlist[symbol]
            await self._remove_watchlist_symbol(symbol)
            print(f"✓ Removed {symbol} from watchlist")

    async def load_watchlist_from_json(self, json_file: str = "watchlist.json"):
        """Load watchlist from JSON file"""
        try:
            with open(json_file, 'r') as f:
                data = json.load(f)
            
            for symbol, info in data.items():
                if symbol not in self.watchlist:
                    await self.add_to_watchlist(
                        symbol=symbol,
                        exchange=info.get('exchange', 'FX'),
                        currency=info.get('currency', 'USD'),
                        sec_type=info.get('sec_type', 'FX'),
                        market_type=info.get('market_type', 'forex')
                    )
            
            print(f"✓ Loaded {len(data)} symbols from {json_file}")
        except Exception as e:
            print(f"✗ Error loading watchlist: {e}")

    async def update_all(self):
        """Update all symbols in watchlist"""
        if not self.is_connected() or not self.watchlist:
            return
        
        print(f"📊 Updating {len(self.watchlist)} symbols...")
        
        for symbol in list(self.watchlist.keys()):
            await self._update_single_symbol(symbol)
        
        print(f"✓ Update complete")

    # Largest believable move vs the last completed daily close. Real FX moves this big are
    # extremely rare; junk prints at the rollover are far larger (7-10% on NOK).
    MAX_TICK_MOVE = 0.05

    @classmethod
    def _bad_tick_reason(cls, current_price: float, daily_data) -> Optional[str]:
        """Return why the live price / newest daily close looks like a bad print, else None."""
        if daily_data is None or len(daily_data) < 2:
            return None
        closes = daily_data['close']
        ref = float(closes.iloc[-2])  # last completed daily close
        if not ref or ref <= 0:
            return None
        for name, value in (('live price', current_price), ('latest candle close', float(closes.iloc[-1]))):
            if value and abs(value / ref - 1) > cls.MAX_TICK_MOVE:
                return f"{name} {value:g} is {(value / ref - 1) * 100:+.1f}% from last daily close {ref:g} (bad tick?)"
        return None

    async def _update_single_symbol(self, symbol: str) -> Optional[dict]:
        """Update a single symbol with new indicator logic"""
        try:
            market_type = self.watchlist[symbol].get('market_type', 'forex')
            
            # Get old indicators to preserve timestamps
            old_daily = self.watchlist[symbol].get('daily_indicators')
            old_hourly = self.watchlist[symbol].get('hourly_indicators')
            old_weekly = self.watchlist[symbol].get('weekly_indicators')
            
            # Fetch current quote
            quote = await self._fetch_quote(symbol, market_type)
            if not quote:
                return None
            
            current_price = quote['price']
            
            # Fetch historical data
            daily_data = await self._fetch_daily_data(symbol)
            hourly_data = await self._fetch_hourly_data(symbol)
            weekly_data = await self._fetch_weekly_data(symbol)

            # Bad-tick guard. At the 5pm New York rollover illiquid pairs (NOK, SEK...) can
            # print junk for a few minutes (USDNOK 8.72 vs ~9.7 on 2026-11-23 22:03 UTC). The
            # newest daily bar closes at that junk print, every indicator follows it and the
            # MA Cross alerter fires a false cross. Skip the update instead: the table keeps
            # its last good values and the next cycle (minutes later) retries.
            suspect = self._bad_tick_reason(current_price, daily_data)
            if suspect:
                print(f"⚠ {symbol}: skipped update - {suspect}")
                return None

            # Calculate indicators
            daily_indicators = self.indicator_calculator.calculate_all_daily_indicators(daily_data, current_price)
            hourly_indicators = self.indicator_calculator.calculate_all_hourly_indicators(hourly_data, current_price)
            weekly_indicators = self.indicator_calculator.calculate_all_weekly_indicators(weekly_data, current_price)
            
            # Preserve signal timestamps if signals haven't changed
            daily_indicators = preserve_signal_timestamps(old_daily, daily_indicators)
            hourly_indicators = preserve_signal_timestamps(old_hourly, hourly_indicators)
            weekly_indicators = preserve_signal_timestamps(old_weekly, weekly_indicators)
            
            # Extract signals
            buy_signals, sell_signals = self.indicator_calculator.extract_signals(daily_indicators, hourly_indicators, weekly_indicators)
            
            # Store old data for change detection
            old_watchlist_data = self.watchlist[symbol].copy() if symbol in self.watchlist else None
            
            # Update watchlist
            self.watchlist[symbol].update({
                'last_price': current_price,
                'last_updated': datetime.now().isoformat(),
                'daily_indicators': daily_indicators,
                'hourly_indicators': hourly_indicators,
                'weekly_indicators': weekly_indicators,
                'buy_signals': buy_signals,
                'sell_signals': sell_signals
            })
            
            # Log signal changes (only what actually changed)
            await self._log_signal_changes(symbol, old_watchlist_data, self.watchlist[symbol])
            
            # Save to DB
            await self._save_watchlist_symbol(symbol, self.watchlist[symbol])
            
            # Log signal snapshot to history (log every update for change tracking)
            await self._log_signal(symbol, 'UPDATE', self.watchlist[symbol])
            
            # Log signals if any
            if buy_signals:
                print(f"🟢 {symbol}: BUY signals - {', '.join(buy_signals)}")
            
            if sell_signals:
                print(f"🔴 {symbol}: SELL signals - {', '.join(sell_signals)}")
            
            if not buy_signals and not sell_signals:
                print(f"⚪ {symbol}: No signals")
            
            return self.watchlist[symbol]

        except Exception as e:
            print(f"✗ Error updating {symbol}: {e}")
            return None

    async def update_batch(self, start_index: int = 0, batch_size: int = 15) -> dict:
        """Update a batch of symbols in the watchlist"""
        try:
            if not self.watchlist:
                return {
                    'batch_start': 0,
                    'batch_end': 0,
                    'total': 0,
                    'symbols': [],
                    'changes': []
                }
            
            symbols_list = list(self.watchlist.keys())
            total = len(symbols_list)
            end_index = min(start_index + batch_size, total)
            batch = symbols_list[start_index:end_index]
            
            updated_symbols = []
            changes = []
            
            print(f"🔄 Updating batch {start_index+1}-{end_index}/{total}: {', '.join(batch)}")
            
            for symbol in batch:
                updated_data = await self._update_single_symbol(symbol)
                if updated_data:
                    updated_symbols.append(updated_data)
                    
                    # Check for signal changes (for notifications)
                    if updated_data.get('buy_signals') or updated_data.get('sell_signals'):
                        changes.append({
                            'symbol': symbol,
                            'signal': 'BULLISH' if updated_data.get('buy_signals') else 'BEARISH',
                            'price': updated_data.get('last_price'),
                            'buy_signals': updated_data.get('buy_signals', []),
                            'sell_signals': updated_data.get('sell_signals', [])
                        })
            
            return {
                'batch_start': start_index,
                'batch_end': end_index,
                'total': total,
                'symbols': updated_symbols,
                'changes': changes
            }
        
        except Exception as e:
            print(f"✗ Error updating batch: {e}")
            import traceback
            traceback.print_exc()
            return {
                'batch_start': start_index,
                'batch_end': start_index,
                'total': len(self.watchlist),
                'symbols': [],
                'changes': []
            }

    def get_watchlist_data(self) -> dict:
        """Get current watchlist data with JSON-serializable datetime"""
        # Use the recursive converter to ensure ALL datetime objects are converted
        symbols = [convert_datetime_to_string(symbol_data) for symbol_data in self.watchlist.values()]
        
        return {
            'symbols': symbols,
            'count': len(self.watchlist),
            'last_update': datetime.now().isoformat()
        }
