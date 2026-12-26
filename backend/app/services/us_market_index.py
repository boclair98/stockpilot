"""Normalize the KIS .DJI daily series without using individual stock prices."""

import math
from datetime import datetime


def parse_dow_index(payload: dict, now: datetime) -> dict:
    if payload.get("rt_cd") not in {None, "0"}:
        raise ValueError("KIS overseas index unavailable")
    header = payload.get("output1") or {}
    if isinstance(header, list):
        header = header[0] if header else {}
    if (
        header.get("stck_shrn_iscd")
        and header["stck_shrn_iscd"].strip().upper().lstrip(".") != "DJI"
    ):
        raise ValueError("unexpected overseas index")
    closes: dict[str, float] = {}
    for row in payload.get("output2") or []:
        day = str(row.get("stck_bsop_date") or "")
        if len(day) != 8 or not row.get("ovrs_nmix_prpr"):
            continue
        date = datetime.strptime(day, "%Y%m%d").date().isoformat()
        price = float(row["ovrs_nmix_prpr"])
        if math.isfinite(price) and price > 0:
            closes[date] = price
    points = [{"date": day, "close": closes[day]} for day in sorted(closes)[-30:]]
    if len(points) < 2:
        raise ValueError("not enough US daily index points")
    # Use one series for the chart, headline and denominator. The feed may
    # include an intraday point, so identify its local trading date in the UI.
    value = points[-1]["close"]
    previous = points[-2]["close"]
    return {
        "name": "다우존스",
        "marketName": "Dow Jones Industrial Average",
        "value": value,
        "previousClose": previous,
        "change": round(value - previous, 2),
        "changePercent": round((value / previous - 1) * 100, 4),
        "asOf": now.isoformat(),
        "source": "한국투자증권 KIS Open API · .DJI",
        "points": points,
    }
