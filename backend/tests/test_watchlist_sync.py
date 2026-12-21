"""Signal service picks up watchlist edits made by the data service (port 8001) without a restart."""
import asyncio

import massive_monitor_v2 as mm


class _Cursor:
    def __init__(self, docs):
        self._docs = docs

    def __aiter__(self):
        self._it = iter(self._docs)
        return self

    async def __anext__(self):
        try:
            return next(self._it)
        except StopIteration:
            raise StopAsyncIteration


class _Coll:
    def __init__(self, docs):
        self.docs = {d['symbol']: d for d in docs}
        self.upserts = []

    def find(self, query=None, projection=None):
        wanted = (query or {}).get('symbol', {}).get('$in')
        return _Cursor([d for s, d in self.docs.items() if wanted is None or s in wanted])

    async def update_one(self, flt, update, upsert=False):
        s = flt['symbol']
        if s in self.docs:
            self.docs[s].update(update['$set'])
        elif upsert:
            self.docs[s] = dict(update['$set'])
            self.upserts.append(s)


def _monitor(coll, monkeypatch, symbols):
    monkeypatch.setattr(mm, 'get_watchlist_collection', lambda: coll)
    m = mm.MassiveMonitorV2.__new__(mm.MassiveMonitorV2)
    m._use_db = True
    m.watchlist = {s: {'symbol': s, 'last_price': 1.0, 'live': True} for s in symbols}
    return m


def test_sync_adds_new_and_drops_removed_without_touching_live_entries(monkeypatch):
    coll = _Coll([{'symbol': 'C:EURUSD', 'last_price': 0.5}, {'symbol': 'C:AUDJPY', 'last_price': 99.0}])
    m = _monitor(coll, monkeypatch, ['C:EURUSD', 'C:GBPMXN'])
    out = asyncio.run(m.sync_watchlist_from_db())
    assert out == {'added': ['C:AUDJPY'], 'removed': ['C:GBPMXN']}
    assert set(m.watchlist) == {'C:EURUSD', 'C:AUDJPY'}
    assert m.watchlist['C:EURUSD']['live'] is True          # live entry kept, not reloaded from DB
    assert m.watchlist['C:AUDJPY']['last_price'] == 99.0


def test_sync_never_empties_the_watchlist_on_an_empty_read(monkeypatch):
    m = _monitor(_Coll([]), monkeypatch, ['C:EURUSD'])
    assert asyncio.run(m.sync_watchlist_from_db()) == {'added': [], 'removed': []}
    assert set(m.watchlist) == {'C:EURUSD'}


def test_routine_save_does_not_recreate_a_removed_symbol(monkeypatch):
    coll = _Coll([])
    m = _monitor(coll, monkeypatch, ['C:GBPNOK'])
    asyncio.run(m._save_watchlist_symbol('C:GBPNOK', m.watchlist['C:GBPNOK']))
    assert 'C:GBPNOK' not in coll.docs
    asyncio.run(m._save_watchlist_symbol('C:AUDJPY', {'last_price': 1}, upsert=True))
    assert coll.upserts == ['C:AUDJPY']
