"""KIS prices, day-over-day denominators and provider clocks."""

import re
from datetime import datetime
from decimal import Decimal, InvalidOperation


def number(value: object, *, positive: bool = False) -> Decimal | None:
    try:
        n = Decimal(str(value).replace(",", ""))
        if n.is_finite() and abs(n) < Decimal("1e30") and (not positive or n > 0):
            return n
    except (InvalidOperation, TypeError, ValueError):
        pass
    return None


def daily_basis(
    price: Decimal, change: object, rate: object, sign: object, base: object,
) -> dict:
    """Use the supplied base or the signed amount. A rounded % is never a base."""
    delta, percent = number(change), number(rate)
    # An overseas 'diff' can be an unsigned magnitude, even on down days.
    negative = str(sign) in {"4", "5"} or (percent is not None and percent < 0)
    if negative:
        if delta is not None:
            delta = -abs(delta)
        if percent is not None:
            percent = -abs(percent)
    previous = number(base, positive=True)
    basis = "REPORTED" if previous else None
    if previous is None and delta is not None and price > delta:
        previous = price - delta
        basis = "CHANGE"
    if previous and delta is None:
        delta = price - previous
    if previous and percent is None:
        percent = number((price / previous - 1) * 100)
    return {
        "change": float(delta) if delta is not None else None,
        "changePercent": float(percent) if percent is not None else None,
        "previousBase": float(previous) if previous else None,
        "baseSource": basis,
    }


def provider_clock(day: object, clock: object, session: object) -> dict:
    """Preserve a missing date or time, including on non-trading days."""
    trading_day = local_time = None
    if re.fullmatch(r"[0-9]{8}", str(day)):
        try:
            trading_day = datetime.strptime(str(day), "%Y%m%d").date().isoformat()
        except ValueError:
            pass
    if re.fullmatch(r"[0-9]{6}", str(clock)):
        try:
            local_time = datetime.strptime(str(clock), "%H%M%S").time().isoformat()
        except ValueError:
            pass
    code = str(session or "").strip()
    return {
        "tradingDate": trading_day,
        "sourceTime": local_time,
        "sessionCode": code if re.fullmatch("[A-Za-z0-9]{1,8}", code) else None,
    }


def newer_quote(candidate: dict, current: dict | None, *, direct: bool = False) -> bool:
    """Don't restore an old shared snapshot over a newer per-instrument read."""
    try:
        timestamp = datetime.fromisoformat(candidate["asOf"])
        if timestamp.tzinfo is None:
            return False
        if current:
            received = datetime.fromisoformat(current["asOf"])
            # Multiple trades in a single provider frame can share a system tick.
            # Only a direct provider correction can replace an equal timestamp.
            if timestamp < received or (timestamp == received and not direct):
                return False
            if current.get("venue") and current["venue"] == candidate.get("venue"):
                old_day, new_day = current.get("tradingDate"), candidate.get("tradingDate")
                old_time, new_time = current.get("sourceTime"), candidate.get("sourceTime")
                # REST may omit the time even when the trading day is known.
                if old_day and new_day and (
                    new_day < old_day or
                    (new_day == old_day and old_time and new_time and new_time < old_time)
                ):
                    return False
        return True
    except (KeyError, ValueError, TypeError):
        return False
