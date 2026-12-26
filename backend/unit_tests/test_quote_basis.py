from datetime import UTC, datetime, timedelta
from decimal import Decimal
from unittest.mock import AsyncMock

import httpx
import pytest
from app.core.traffic import traffic_store
from app.routes import trading
from app.services.kis_market import TOP_INSTRUMENTS, KISMarket
from app.services.market_rankings import normalize_row
from app.services.quote_basis import daily_basis, provider_clock
from fastapi import FastAPI

KR = TOP_INSTRUMENTS[0]
US = next(row for row in TOP_INSTRUMENTS if row.market == "US")


def test_daily_base_never_uses_rounded_rate_or_history():
    price = Decimal("123.45")
    down = daily_basis(price, "1.05", "0.84", "5", None)
    assert down == {
        "previousBase": 124.5, "baseSource": "CHANGE",
        "change": -1.05, "changePercent": -0.84,
    }
    assert daily_basis(price, None, "0.84", None, None)["previousBase"] is None
    reported = daily_basis(price, None, None, None, "100")
    assert reported["previousBase"] == 100 and reported["baseSource"] == "REPORTED"
    assert reported["change"] == 23.45 and reported["changePercent"] == 23.45
    assert daily_basis(price, "NaN", "", None, "0")["previousBase"] is None


def test_ranking_and_individual_quotes_have_separate_provenance():
    raw = {
        "stck_shrn_iscd": KR.symbol, "stck_prpr": "11200",
        "prdy_vrss": "1200", "prdy_ctrt": "12",
    }
    rank = normalize_row(raw, "KR", "KOSPI", "2026-10-11T04:12:00Z")
    market = KISMarket()
    market._store(KR, "11100", "1100", "11", "REST")
    quote = market.quote(KR.symbol)
    assert rank["venue"] == "KRX" and rank["quoteCache"] == "RANKING"
    assert quote["venue"] == "KRX+NXT 통합" and quote["quoteCache"] == "DIRECT"
    assert rank["previousBase"] == quote["previousBase"] == 10000
    assert rank["tradingDate"] is None and quote["sourceTime"] is None
    assert provider_clock("20260229", "240100", "?") == {
        "tradingDate": None, "sourceTime": None, "sessionCode": None,
    }


def test_stream_uses_last_consolidated_trade_and_preserves_source_clock():
    market = KISMarket()

    def event(hour, price):
        fields = [""] * 47
        fields[:6] = [KR.symbol, hour, price, "2", "100", "1"]
        fields[33], fields[43] = "20261012", "0"
        return "^".join(fields)

    first, last = event("090101", "10000"), event("090202", "10100")
    market._consume_tick(f"0|H0UNCNT0|002|{first}^{last}")
    market._consume_tick(f"0|H0UNCNT0|001|{first}")
    market._consume_tick(f"0|H0STCNT0|001|{first}")
    quote = market.quote(KR.symbol)
    assert quote["price"] == 10100 and quote["tradingDate"] == "2026-10-12"
    assert quote["sourceTime"] == "09:02:02" and quote["sessionCode"] == "0"
    assert quote["asOf"] != quote["sourceTime"]


def test_us_trade_stream_reads_symbol_and_last_instead_of_low():
    market = KISMarket()
    fields = [""] * 26
    fields[:6] = [US.ws_key, US.symbol, "2", "20261012", "20261012", "093100"]
    fields[10:15] = ["34", "39.80", "5", "0.20", "0.50"]
    fields[25] = "1"
    market._consume_tick("0|HDFSCNT0|001|" + "^".join(fields))
    quote = market.quote(US.symbol)
    assert quote["price"] == 39.8 and quote["previousBase"] == 40
    assert quote["change"] == -0.2 and quote["changePercent"] == -0.5
    assert quote["tradingDate"] == "2026-10-12" and quote["sourceTime"] == "09:31:00"


@pytest.mark.parametrize("instrument", [KR, US])
async def test_rest_provider_base_and_cache_reuse(instrument, monkeypatch):
    market = KISMarket()
    monkeypatch.setattr(market, "_rate_limit_rest", AsyncMock())
    monkeypatch.setattr(market, "_token", AsyncMock(return_value=""))

    def upstream(request):
        if instrument.market == "KR":
            assert request.url.params["FID_COND_MRKT_DIV_CODE"] == "UN"
            payload = {"stck_prpr": "10300", "stck_sdpr": "10000", "prdy_vrss": "300", "prdy_ctrt": "3"}
        else:
            assert request.url.params["EXCD"] == instrument.exchange
            payload = {"last": "103", "base": "100", "diff": "3", "rate": "3"}
        return httpx.Response(200, json={"rt_cd": "0", "output": payload})

    async def uncached(key, ttl, fetch):
        assert ttl == 5
        return await fetch()

    monkeypatch.setattr(traffic_store, "get_or_set", uncached)
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        market._http = client
        fresh = await market.fetch_quote(instrument)
        reused = await market.fetch_quote(instrument)
    assert fresh["baseSource"] == "REPORTED" and fresh["quoteCache"] == "DIRECT"
    assert reused["asOf"] == fresh["asOf"] and reused["quoteCache"] == "MEMORY"
    assert reused["previousBase"] == (10000 if instrument == KR else 100)


async def test_old_replica_cannot_overwrite_newer_price(monkeypatch):
    market = KISMarket()
    market._store(KR, "15200", "200", "1.33", "REST")
    old = market.quote(KR.symbol)
    old["asOf"] = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    market._quotes[KR.id] = old

    async def delayed(*args):
        market._store(KR, "15300", "300", "2", "WebSocket")
        return old

    monkeypatch.setattr(traffic_store, "get_or_set", delayed)
    monkeypatch.setattr(traffic_store, "get_json", AsyncMock(return_value=[old]))
    monkeypatch.setattr(market, "schedule_featured_refresh", lambda: None)
    assert (await market.fetch_quote(KR))["price"] == 15300
    assert (await market.shared_snapshot())[0]["price"] == 15300


async def test_failed_refresh_does_not_relabel_old_read_as_new(monkeypatch):
    market = KISMarket()
    market._store(KR, "15200", "200", "1.33", "REST")
    old = (datetime.now(UTC) - timedelta(minutes=5)).isoformat()
    market._quotes[KR.id]["asOf"] = old

    async def uncached(key, ttl, fetch):
        return await fetch()

    monkeypatch.setattr(traffic_store, "get_or_set", uncached)
    monkeypatch.setattr(market, "_fetch_rest", AsyncMock())
    assert await market.fetch_quote(KR) is None
    assert market.quote(KR.symbol)["asOf"] == old


@pytest.mark.parametrize(("old_clock", "late_clock"), [(None, "154501"), ("090000", None), (None, None)])
def test_delayed_previous_day_cannot_replace_a_quote_without_full_clocks(old_clock, late_clock):
    market = KISMarket()
    market._store(KR, "10500", "500", "5", "REST", day="20261223", clock=old_clock)
    market._store(KR, "10000", "0", "0", "REST", day="20261222", clock=late_clock)
    assert market.quote(KR.symbol)["price"] == 10500
    market._store(KR, "11000", "500", "4.76", "REST", day="20261224", clock="080000")
    assert market.quote(KR.symbol)["price"] == 11000


async def test_single_quote_http_cache_contract_and_retry(monkeypatch):
    market = KISMarket()
    monkeypatch.setattr(traffic_store, "get_or_set", AsyncMock(return_value=None))
    market._store(KR, "10200", "200", "2", "REST")
    monkeypatch.setattr(trading, "kis_market", market)
    monkeypatch.setattr(trading.instrument_catalog, "get", AsyncMock(side_effect=[KR, None, KR, KR]))
    app = FastAPI()
    app.include_router(trading.router)
    path = f"/api/trading/quote?symbol={KR.symbol}&market=KR&exchange={KR.exchange}"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as client:
        response = await client.get(path)
        assert response.status_code == 200 and response.json()["quoteCache"] == "MEMORY"
        assert response.headers["cache-control"] == "no-store"
        missing = await client.get(path)
        assert missing.status_code == 404 and missing.headers["cache-control"] == "no-store"
        monkeypatch.setattr(market, "fetch_quote", AsyncMock(return_value=None))
        unavailable = await client.get(path)
        assert unavailable.status_code == 503 and unavailable.headers["cache-control"] == "no-store"
        assert int(unavailable.headers["retry-after"]) > 0
        market._store(KR, "10300", "300", "3", "REST")
        market.fetch_quote.return_value = market.quote(KR.symbol)
        recovered = await client.get(path)
        assert recovered.json()["price"] == 10300
        assert recovered.headers["cache-control"] == "no-store"
