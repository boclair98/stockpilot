import asyncio
from datetime import UTC, datetime
from unittest.mock import AsyncMock, call

import httpx
import pytest
from app.core.config import settings
from app.core.traffic import traffic_store
from app.routes import engagement
from app.services import kis_market
from app.services.instrument_catalog import InstrumentCatalog
from app.services.kis_market import KISMarket
from fastapi import FastAPI, HTTPException, Response


@pytest.fixture
def history(monkeypatch):
    market = KISMarket()
    catalog = InstrumentCatalog()
    monkeypatch.setattr(engagement, "instrument_catalog", catalog)
    monkeypatch.setattr(engagement, "kis_market", market)
    monkeypatch.setattr(catalog, "ensure_loaded", AsyncMock())
    monkeypatch.setattr(traffic_store, "get_json", AsyncMock(return_value=None))
    monkeypatch.setattr(traffic_store, "set_json", AsyncMock())
    monkeypatch.setattr(settings, "kis_app_key", "test")
    monkeypatch.setattr(settings, "kis_app_secret", "test")
    monkeypatch.setattr(market, "_rate_limit_rest", AsyncMock())
    monkeypatch.setattr(market, "_token", AsyncMock(return_value="test"))
    return market, catalog


@pytest.fixture
def seoul_clock(monkeypatch):
    class Clock(datetime):
        instant = datetime(2026, 12, 22, 14, 59, 40, tzinfo=UTC)

        @classmethod
        def now(cls, tz=None):
            return cls.instant.astimezone(tz)

    monkeypatch.setattr(kis_market, "datetime", Clock)
    monkeypatch.setattr(engagement, "datetime", Clock)
    return Clock


async def test_domestic_history_turns_over_at_local_midnight(history, seoul_clock, monkeypatch):
    market, catalog = history
    instrument = catalog.get_cached("005930", "KR", "KRX")
    writes = {}
    traffic_store.get_json.side_effect = writes.get
    traffic_store.set_json.side_effect = lambda key, rows, ttl: writes.update({key: rows})
    ends = []

    def provider(request):
        end = request.url.params["FID_INPUT_DATE_2"]
        ends.append(end)
        return httpx.Response(200, json={"rt_cd": "0", "output2": [
            {"stck_bsop_date": end, "stck_clpr": "10200"},
        ]})

    app = FastAPI()
    app.include_router(engagement.router)
    path = "/api/features/history?symbol=005930&market=KR&exchange=KRX"
    async with (
        httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client,
        httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as web,
    ):
        market._http = client
        before = await web.get(path)
        assert before.json()["items"][-1]["date"] == "20261221"
        assert "s-maxage=20" in before.headers["cache-control"]
        assert "must-revalidate" in before.headers["cache-control"]
        assert "stale-while-revalidate" not in before.headers["cache-control"]
        seoul_clock.instant = datetime(2026, 12, 22, 15, 0, 1, tzinfo=UTC)
        after = await web.get(path)
        assert after.json()["items"][-1]["date"] == "20261222"
        assert (await market.daily_history(instrument))[-1]["date"] == "20261222"
        # A second worker sees the new shared entry, not yesterday's result.
        monkeypatch.setattr(settings, "kis_app_key", "")
        replica = KISMarket()
        assert (await replica.daily_history(instrument))[-1]["date"] == "20261222"
    assert ends == ["20261221", "20261222"]
    assert len(writes) == 2


async def test_domestic_history_before_nine_and_inflight_rollover(history, seoul_clock):
    market, catalog = history
    instrument = catalog.get_cached("005930", "KR", "KRX")
    ends = []
    entered, release = asyncio.Event(), asyncio.Event()

    async def provider(request):
        end = request.url.params["FID_INPUT_DATE_2"]
        ends.append(end)
        entered.set()
        await release.wait()
        return httpx.Response(200, json={"rt_cd": "0", "output2": [
            {"stck_bsop_date": end, "stck_clpr": "10000"},
        ]})

    async with asyncio.timeout(3), httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
        market._http = client
        first = asyncio.create_task(market.daily_history(instrument))
        await entered.wait()
        seoul_clock.instant = datetime(2026, 12, 22, 15, 0, 1, tzinfo=UTC)
        second = asyncio.create_task(market.daily_history(instrument))
        release.set()
        results = await asyncio.gather(first, second)
        assert [rows[-1]["date"] for rows in results] == ["20261222", "20261222"]
        seoul_clock.instant = datetime(2026, 12, 22, 23, 30, tzinfo=UTC)
        assert (await market.daily_history(instrument))[-1]["date"] == "20261222"
    assert ends == ["20261221", "20261222", "20261222"]


async def test_featured_history_skips_masters_but_wrong_exchange_requires_lookup(history):
    _, catalog = history
    traffic_store.get_json.return_value = [{"date": "20260102", "close": 10}]
    response = Response()
    result = await engagement.history(response, "aapl", "US", "nas")
    assert result["items"][0]["close"] == 10
    assert result["items"][0]["volume"] is None
    assert "s-maxage=3600" in response.headers["cache-control"]
    catalog.ensure_loaded.assert_not_awaited()
    with pytest.raises(HTTPException) as error:
        await engagement.history(Response(), "AAPL", "US", "NYS")
    assert error.value.status_code == 404
    catalog.ensure_loaded.assert_awaited_once()
    traffic_store.get_json.assert_awaited_once_with("market:history:US:NAS:AAPL")


async def test_one_provider_call_for_overlapping_charts_even_after_cancellation(history):
    market, catalog = history
    instrument = catalog.get_cached("005930", "KR", "KRX")
    started, release = asyncio.Event(), asyncio.Event()
    calls = []

    async def provider(request):
        calls.append(request.url.path)
        started.set()
        await release.wait()
        return httpx.Response(200, json={"rt_cd": "0", "output2": [
            {"stck_bsop_date": "20260102", "stck_clpr": "10"},
        ]})

    async with asyncio.timeout(2), httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
        market._http = client
        first = asyncio.create_task(market.daily_history(instrument))
        await started.wait()
        readers = [asyncio.create_task(market.daily_history(instrument)) for _ in range(4)]
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        release.set()
        results = await asyncio.gather(*readers)
    assert len(calls) == 1
    traffic_store.set_json.assert_awaited_once()
    results[0][0]["close"] = -1
    assert results[1][0]["close"] == 10
    assert (await market.daily_history(instrument))[0]["close"] == 10


async def test_slow_shared_cache_write_keeps_completed_chart(history, monkeypatch):
    market, catalog = history
    instrument = catalog.get_cached("AAPL", "US", "NAS")
    monkeypatch.setattr(settings, "market_data_request_timeout_seconds", 0.05)

    async def stalled(*args):
        await asyncio.Future()

    def provider(request):
        return httpx.Response(200, json={"rt_cd": "0", "output2": [
            {"xymd": "20260102", "clos": "10"},
        ]})

    traffic_store.set_json.side_effect = stalled
    async with asyncio.timeout(2), httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
        market._http = client
        assert (await market.daily_history(instrument))[0]["close"] == 10
        traffic_store.set_json.assert_awaited_once()


@pytest.mark.parametrize(("failure", "status"), [
    ("timeout", 503), ("http", 502), ("provider", 502), ("empty", 200),
    ("missing_list", 502), ("invalid_date", 502),
])
async def test_empty_or_failed_history_never_poisons_cache_and_retry_works(
    history, monkeypatch, failure, status,
):
    market, _ = history
    monkeypatch.setattr(settings, "market_data_request_timeout_seconds", 0.05)
    calls = []
    app = FastAPI()
    app.include_router(engagement.router)
    path = "/api/features/history?symbol=AAPL&market=US&exchange=NAS"

    async def provider(request):
        calls.append(request.url.path)
        rows = [{"xymd": "20260102", "clos": "10"}]
        if len(calls) == 1:
            if failure == "timeout":
                await asyncio.Future()
            if failure == "missing_list":
                return httpx.Response(200, json={"rt_cd": "0"})
            if failure == "invalid_date":
                rows[0]["xymd"] = "20260229"
            return httpx.Response(503 if failure == "http" else 200, json={
                "rt_cd": "1" if failure == "provider" else "0",
                "output2": [] if failure == "empty" else rows,
                "msg1": "test-provider-private",
            })
        return httpx.Response(200, json={"rt_cd": "0", "output2": rows})

    async with (
        asyncio.timeout(2),
        httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client,
        httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test") as web,
    ):
        market._http = client
        response = await web.get(path)
        assert response.status_code == status and response.headers["cache-control"] == "no-store"
        if status == 200:
            assert response.json()["items"] == []
        else:
            assert int(response.headers["retry-after"]) > 0
            assert "items" not in response.json() and "test-provider-private" not in response.text
        traffic_store.set_json.assert_not_awaited()
        recovered = await web.get(path)
        assert recovered.json()["items"][0]["close"] == 10
        assert len(calls) == 2


async def test_slow_history_never_holds_quote_slot_and_bulk_is_serialized(history, monkeypatch):
    _, catalog = history
    # Exercise the real rate limiter and token path with no external network.
    market = KISMarket()
    monkeypatch.setattr(settings, "kis_rest_calls_per_second", 10)
    monkeypatch.setattr(traffic_store, "allow", AsyncMock(return_value=True))
    monkeypatch.setattr(settings, "redis_url", None)
    started, release = asyncio.Event(), asyncio.Event()
    requests = []

    async def provider(request):
        endpoint = request.url.path.rsplit("/", 1)[-1]
        requests.append(endpoint)
        if endpoint == "tokenP":
            return httpx.Response(200, json={"access_token": "test"})
        if endpoint == "price":
            return httpx.Response(200, json={"rt_cd": "0", "output": {"last": "123"}})
        started.set()
        await release.wait()
        return httpx.Response(200, json={"rt_cd": "0", "output2": [
            {"xymd": "20260102", "clos": "10"},
        ]})

    apple = catalog.get_cached("AAPL", "US", "NAS")
    other = catalog.get_cached("MSFT", "US", "NAS")
    async with asyncio.timeout(3), httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
        market._http = client
        first = asyncio.create_task(market.daily_history(apple))
        await started.wait()
        second = asyncio.create_task(market.daily_history(other))
        try:
            quote = await asyncio.wait_for(market.fetch_quote(apple), 1)
            assert quote["price"] == 123
            assert requests == ["tokenP", "dailyprice", "price"]
            assert not first.done() and not second.done()
        finally:
            release.set()
            results = await asyncio.gather(first, second)
        assert [chart[0]["close"] for chart in results] == [10, 10]
        assert requests == ["tokenP", "dailyprice", "price", "dailyprice"]
        assert traffic_store.allow.await_args_list == [call("kis:rest:global", 10, 1)] * 3


@pytest.mark.parametrize("source", ["shared", "provider"])
@pytest.mark.parametrize(("field", "value"), [
    ("date", "20260230"), ("date", "2026-01-02"), ("date", "29990101"),
    ("date", "20260101"),  # Duplicate of the first row.
    ("close", float("inf")), ("close", float("nan")), ("close", 0),
    ("close", -1), ("close", True), ("open", float("-inf")), ("close", "1,2"),
])
async def test_invalid_rows_reject_whole_series_without_cache_poisoning(
    history, source, field, value,
):
    market, catalog = history
    instrument = catalog.get_cached("005930", "KR", "KRX")
    rows = [{"date": "20260101", "close": 10}, {"date": "20260102", "close": 11, field: value}]
    if source == "shared":
        traffic_store.get_json.return_value = rows
    calls = []

    async def provider(request):
        calls.append(request.url.params["FID_INPUT_DATE_2"])
        output = [{"stck_bsop_date": "20260103", "stck_clpr": "15"}]
        if source == "provider" and len(calls) == 1:
            output = [{
                "stck_bsop_date": row["date"],
                "stck_clpr": str(row["close"]),
                "stck_oprc": str(row.get("open", 10)),
            } for row in rows]
        return httpx.Response(200, json={"rt_cd": "0", "output2": output})

    async with httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
        market._http = client
        if source == "provider":
            assert await market.daily_history(instrument) == []
            traffic_store.set_json.assert_not_awaited()
        result = await market.daily_history(instrument)
        assert [row["close"] for row in result] == [15]
        traffic_store.set_json.assert_awaited_once_with(
            f"market:history:KR:KRX:005930:{calls[-1]}", result, 3600,
        )


async def test_shared_inflight_failure_has_distinct_web_and_internal_contracts(history):
    market, catalog = history
    instrument = catalog.get_cached("AAPL", "US", "NAS")
    entered, release = asyncio.Event(), asyncio.Event()
    calls = []

    async def provider(request):
        calls.append(request.url.path)
        entered.set()
        await release.wait()
        raise httpx.ReadTimeout("timeout")

    async with asyncio.timeout(2), httpx.AsyncClient(transport=httpx.MockTransport(provider)) as client:
        market._http = client
        internal = asyncio.create_task(market.daily_history(instrument))
        await entered.wait()
        asyncio.get_running_loop().call_soon(release.set)
        with pytest.raises(HTTPException) as error:
            await engagement.history(Response(), "AAPL", "US", "NAS")
        assert error.value.status_code == 503
        assert await internal == []
        assert len(calls) == 1
