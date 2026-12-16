"""Web receipts through the signed-session ASGI app and real PostgreSQL."""

import asyncio
from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from app.routes import trading

ORDERS = "/api/trading/orders"
ASSETS = "/api/growth/asset-history"
OWNER = "X-StockPilot-Owner"
KR = {"symbol": "005930", "market": "KR", "exchange": "KRX"}
US = {"symbol": "AAPL", "market": "US", "exchange": "NAS"}


@pytest.fixture
def accounts(signed_in_headers_for):
    def session():
        owner = uuid4()
        return {**signed_in_headers_for(owner), OWNER: str(owner)}

    return session(), session()


@pytest.fixture
def market(monkeypatch):
    async def catalog(symbol, market=None, exchange=None):
        return trading.instrument_catalog.get_cached(symbol, market, exchange)

    async def watch(item):
        pass

    def set_price(price, *, race=False):
        barrier = asyncio.Barrier(2) if race else None

        def quote(*args):
            return {
                "price": price,
                "marketState": "LIVE",
                "asOf": datetime.now(UTC).isoformat(),
                "volume": 1_000_000,
            }

        async def fetch_quote(item):
            # Both requests must miss the first replay lookup before either fills.
            if barrier:
                await asyncio.wait_for(barrier.wait(), timeout=10)
            return quote()

        monkeypatch.setattr(trading.kis_market, "fetch_quote", fetch_quote)
        monkeypatch.setattr(trading.kis_market, "quote", quote)

    monkeypatch.setattr(trading.instrument_catalog, "get", catalog)
    monkeypatch.setattr(trading.kis_market, "watch", watch)
    return set_price


def submit(client, headers, key, stock, side, price):
    # A crossing limit at the synthetic quote fixes the fill to an exact tick.
    return client.post(
        ORDERS,
        headers={**headers, "Idempotency-Key": key},
        json={
            **stock,
            "side": side,
            "quantity": 2,
            "orderType": "LIMIT",
            "limitPrice": price,
        },
    )


async def read(client, url, headers, status=200):
    response = await client.get(url, headers=headers)
    assert response.status_code == status, response.text
    assert "no-store" in response.headers["cache-control"]
    return response.json()


async def test_concurrent_retries_fill_once_and_recover_by_key(
    client, accounts, market
):
    owner, _ = accounts
    ids = []
    for side, price in [("BUY", 100_000), ("SELL", 110_000)]:
        key = str(uuid4())
        market(price, race=True)
        responses = await asyncio.gather(
            submit(client, owner, key, KR, side, price),
            submit(client, owner, key, KR, side, price),
        )
        replay, created = sorted(responses, key=lambda r: r.status_code)
        assert (replay.status_code, created.status_code) == (200, 201), [
            r.text for r in responses
        ]
        receipt = created.json()
        assert receipt["replayed"] is False
        ids.append(receipt["id"])
        recovered = await read(client, f"{ORDERS}/request/{key}", owner)
        assert recovered == replay.json()
        assert recovered["replayed"] is True
        for result in (receipt, recovered):
            assert result["id"] == ids[-1]
            assert result["status"] == "FILLED" and result["side"] == side
            assert result["quantity"] == 2 and result["fillPrice"] == price
            assert result["currency"] == "KRW"
            assert isinstance(result["executionGross"], str)
            assert Decimal(result["executionGross"]) == 2 * price

        conflict = await submit(client, owner, key, KR, side, price + 1)
        assert conflict.status_code == 409, conflict.text

    history = await read(client, f"{ORDERS}/history", owner)
    assert sorted(row["id"] for row in history["items"]) == sorted(ids)
    portfolio = await client.get("/api/trading/portfolio", headers=owner)
    assert portfolio.status_code == 200, portfolio.text
    assert portfolio.json()["webOwner"] == owner[OWNER]
    assert "no-store" in portfolio.headers["cache-control"]
    assert portfolio.json()["positions"] == []
    # 220,000 - 33 fee - 440 tax - (200,000 + 30 fee).
    assert portfolio.json()["cash"] == {"KRW": 100_019_497, "USD": 100_000}


async def test_two_web_accounts_keep_receipts_and_realized_amounts_private(
    client, accounts, market
):
    shared_key = str(uuid4())
    first, second = accounts
    buys = []
    for owner, other, stock, buy, sell, currency, pnl in [
        (first, second, KR, 100_000, 110_000, "KRW", "19497.0000"),
        (second, first, US, 200, 100, "USD", "-200.0900"),
    ]:
        market(buy)
        bought = await submit(client, owner, shared_key, stock, "BUY", buy)
        assert bought.status_code == 201, bought.text
        assert bought.json()["status"] == "FILLED"
        buys.append(bought.json()["id"])
        before = await read(client, ASSETS, owner)
        assert before["realized"] == {"KRW": None, "USD": None}

        market(sell)
        sale_key = str(uuid4())
        sold = await submit(client, owner, sale_key, stock, "SELL", sell)
        assert sold.status_code == 201, sold.text
        assert sold.json()["status"] == "FILLED"
        sale_id = sold.json()["id"]
        lookup = f"{ORDERS}/request/{sale_key}"
        assert (await read(client, lookup, owner))["id"] == sale_id
        assert sale_id not in str(await read(client, lookup, other, 404))

        # Ask for the earlier buy after selling: the latest row is not a fallback.
        net = {}
        for order_id, side in [(buys[-1], "BUY"), (sale_id, "SELL")]:
            detail = f"{ORDERS}/history?orderId={order_id}&limit=1"
            page = await read(client, detail, owner)
            assert page["hasMore"] is False and page["nextCursor"] is None
            (row,) = page["items"]
            assert row["id"] == order_id and row["side"] == side
            assert row["symbol"] == stock["symbol"] and row["currency"] == currency
            assert row["status"] == "FILLED" and row["executionAt"]
            assert row["executionTimeEstimated"] is False
            amounts = row["executionAmounts"]
            gross = Decimal(amounts["gross"])
            costs = Decimal(amounts["costs"])
            net[side] = Decimal(amounts["net"])
            assert gross == 2 * (buy if side == "BUY" else sell)
            assert costs == Decimal(str(row["fee"])) + Decimal(str(row["tax"]))
            assert net[side] == (gross + costs if side == "BUY" else gross - costs)
            assert amounts["realized"] == (pnl if side == "SELL" else None)
            assert (await read(client, detail, other))["items"] == []

        assert net["SELL"] - net["BUY"] == Decimal(pnl)
        assets = await read(client, ASSETS, owner)
        expected = {"KRW": None, "USD": None}
        expected[currency] = pnl
        assert assets["realized"] == expected

    assert buys[0] != buys[1]
    for owner, buy_id in zip(accounts, buys, strict=True):
        recovered = await read(client, f"{ORDERS}/request/{shared_key}", owner)
        assert recovered["id"] == buy_id


async def test_changed_web_session_cannot_submit_or_read_receipts(
    client, accounts, market
):
    original, current = accounts
    stale = {**current, OWNER: original[OWNER]}
    key = str(uuid4())
    market(100_000)
    rejected = await submit(client, stale, key, KR, "BUY", 100_000)
    assert rejected.status_code == 412, rejected.text
    assert "no-store" in rejected.headers["cache-control"]
    lookup = f"{ORDERS}/request/{key}"
    for owner in accounts:
        await read(client, lookup, owner, 404)

    accepted = await submit(client, original, key, KR, "BUY", 100_000)
    assert accepted.status_code == 201, accepted.text
    order_id = accepted.json()["id"]
    await read(client, lookup, stale, 412)
    await read(client, f"{ORDERS}/history?orderId={order_id}", stale, 412)
    await read(client, "/api/trading/portfolio", stale, 412)
    await read(client, "/api/trading/statement", stale, 412)
    await read(client, "/api/trading/activity?month=2026-10", stale, 412)
    await read(client, "/api/growth/overview", stale, 412)
    await read(client, "/api/growth/analytics", stale, 412)
    await read(client, "/api/growth/benchmark", stale, 412)
    journal = await client.post(
        "/api/growth/journals",
        headers=stale,
        json={
            "symbol": "005930",
            "exchange": "KRX",
            "thesis": "격리 테스트 전용 기록",
            "horizon": "DAY",
            "confidence": 3,
        },
    )
    assert journal.status_code == 412
    await read(client, ASSETS, stale, 409)
