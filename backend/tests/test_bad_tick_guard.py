import pandas as pd

from massive_monitor_v2 import MassiveMonitorV2


def _daily(*closes):
    idx = pd.date_range('2026-11-17', periods=len(closes), freq='D')
    return pd.DataFrame({'close': list(closes)}, index=idx)


def test_rollover_junk_print_is_rejected():
    # USDNOK 2026-11-23 22:03 UTC: last close ~9.72, junk print 8.72217
    reason = MassiveMonitorV2._bad_tick_reason(8.72217, _daily(9.70, 9.72, 8.72217))
    assert reason and 'live price' in reason


def test_junk_candle_close_is_rejected_even_if_quote_looks_fine():
    assert MassiveMonitorV2._bad_tick_reason(9.71, _daily(9.70, 9.72, 8.72217))


def test_normal_moves_pass():
    assert MassiveMonitorV2._bad_tick_reason(9.80, _daily(9.70, 9.72, 9.80)) is None
    assert MassiveMonitorV2._bad_tick_reason(9.30, _daily(9.70, 9.72, 9.30)) is None  # -4.3%


def test_not_enough_data_passes():
    assert MassiveMonitorV2._bad_tick_reason(9.7, None) is None
    assert MassiveMonitorV2._bad_tick_reason(9.7, _daily(9.7)) is None
