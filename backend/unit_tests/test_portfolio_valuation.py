"""Portfolio metadata checks with no database, account writes or quote requests."""

from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
import sqlalchemy as sa
from app.routes import trading
from fastapi import Request


class ReadOnlySession:
    def __init__(self, positions):
        self.rows = [[(row, Decimal("0"), Decimal("0")) for row in positions], [], []]

    async def execute(self, statement):
        assert isinstance(statement, sa.sql.Select)
        rows = self.rows.pop(0)
        return SimpleNamespace(
            all=lambda: rows, scalars=lambda: SimpleNamespace(all=lambda: rows)
        )


async def isolated_portfolio(monkeypatch, positions, quotes, *, missing_symbols=()):
    """Stub every existing mutating or external boundary; verify the pure response."""
    owner = uuid4()
    snapshots = []
    watched = []
    wallet = SimpleNamespace(cash_krw=Decimal("1000"), cash=Decimal("100"))

    async def no_processing(*args):
        pass

    async def read_wallet(*args):
        return wallet

    async def record_snapshot(session, actual_owner, krw, usd):
        assert actual_owner == owner
        snapshots.append((krw, usd))

    async def instrument(symbol, exchange):
        if symbol in missing_symbols:
            return None
        currency = "KRW" if exchange == "KRX" else "USD"
        return SimpleNamespace(
            name=symbol,
            market="KR" if currency == "KRW" else "US",
            currency=currency,
            public=lambda: {"logoUrl": None},
        )

    async def watch(item):
        watched.append(item)

    monkeypatch.setattr(trading, "process_open_orders", no_processing)
    monkeypatch.setattr(trading, "account", read_wallet)
    monkeypatch.setattr(trading, "record_daily_snapshot", record_snapshot)
    monkeypatch.setattr(trading, "current_identity", lambda request: None)
    monkeypatch.setattr(trading.instrument_catalog, "get", instrument)
    monkeypatch.setattr(trading.kis_market, "watch", watch)
    monkeypatch.setattr(
        trading.kis_market, "quote", lambda symbol, market, exchange: quotes.get(symbol)
    )
    session = ReadOnlySession(positions)
    request = Request({"type": "http", "headers": []})
    body = await trading.portfolio(request, owner, session)
    assert not session.rows
    assert len(watched) == sum(
        pos.quantity != 0 and pos.symbol not in missing_symbols for pos in positions
    )
    return body, snapshots


def position(symbol="AAPL", exchange="NAS", quantity="2", average="10"):
    return SimpleNamespace(
        symbol=symbol,
        exchange=exchange,
        quantity=Decimal(quantity),
        average_price=Decimal(average),
    )


@pytest.mark.asyncio
async def test_cached_quote_is_labeled_without_refreshing_or_changing_math(monkeypatch):
    # Even an old cached quote retains its real timestamp, not the account read time.
    timestamp = "2024-01-02T03:04:05+00:00"
    body, snapshots = await isolated_portfolio(
        monkeypatch,
        [position()],
        {"AAPL": {"price": "12.5", "asOf": timestamp}},
    )
    row = body["positions"][0]
    assert row["valuationBasis"] == "QUOTE" and row["quoteAsOf"] == timestamp
    assert body["positionCoverageComplete"] is True
    assert row["sellCapacity"] == {
        "pendingOrderQuantity": 0,
        "protectionQuantity": 0,
        "availableQuantity": 2,
    }
    assert body["estimatedPositions"] == 0
    assert (row["currentPrice"], row["costBasis"], row["marketValue"]) == (12.5, 20, 25)
    assert (row["profit"], row["returnRate"]) == (5, 25)
    assert row["profitExact"] == "5.0"
    assert snapshots == [(Decimal("1000"), Decimal("125"))]


@pytest.mark.asyncio
async def test_profit_exact_retains_price_times_quantity_precision(monkeypatch):
    body, snapshots = await isolated_portfolio(
        monkeypatch,
        [position(quantity="10000000.000001", average="10.0000")],
        {"AAPL": {"price": "11.0001"}},
    )
    row = body["positions"][0]
    assert row["profitExact"] == "10001000.0000010001"
    assert row["profit"] == float(row["profitExact"])
    assert snapshots == [(Decimal("1000"), Decimal("110001100.0000110001"))]


@pytest.mark.asyncio
@pytest.mark.parametrize("quote", [None, {}])
async def test_cost_fallback_is_explicit_and_preserves_existing_numbers(monkeypatch, quote):
    body, snapshots = await isolated_portfolio(
        monkeypatch, [position()], {"AAPL": quote}
    )
    row = body["positions"][0]
    assert row["valuationBasis"] == "COST" and row["quoteAsOf"] is None
    assert body["estimatedPositions"] == 1
    assert (row["currentPrice"], row["costBasis"], row["marketValue"]) == (10, 20, 20)
    assert (row["profit"], row["returnRate"]) == (0, 0)
    assert row["profitExact"] == "0"
    assert snapshots == []


@pytest.mark.asyncio
async def test_mixed_currencies_count_only_cost_fallbacks(monkeypatch):
    body, snapshots = await isolated_portfolio(
        monkeypatch,
        [position("005930", "KRX", "3", "20"), position()],
        {"005930": {"price": "15"}},
    )
    assert body["estimatedPositions"] == 1
    quoted, cost = body["positions"]
    assert quoted["valuationBasis"] == "QUOTE" and quoted["quoteAsOf"] is None
    assert (quoted["profit"], quoted["returnRate"]) == (-15, -25)
    assert quoted["profitExact"] == "-15"
    assert cost["valuationBasis"] == "COST"
    assert [quoted["marketValue"], cost["marketValue"]] == [45, 20]
    assert snapshots == []


@pytest.mark.asyncio
async def test_incomplete_catalog_does_not_mask_exact_visible_capacity(monkeypatch):
    body, snapshots = await isolated_portfolio(
        monkeypatch,
        [position(), position("UNKNOWN", "NAS")],
        {"AAPL": {"price": "12.5"}},
        missing_symbols={"UNKNOWN"},
    )
    assert body["positionCoverageComplete"] is False
    assert body["estimatedPositions"] == 0
    assert snapshots == []
    assert [row["symbol"] for row in body["positions"]] == ["AAPL"]
    assert body["positions"][0]["sellCapacity"]["availableQuantity"] == 2


@pytest.mark.asyncio
async def test_no_positive_ledger_positions_is_complete(monkeypatch):
    body, snapshots = await isolated_portfolio(
        monkeypatch,
        [position("EMPTY", "NAS", quantity="0")],
        {},
        missing_symbols={"EMPTY"},
    )
    assert body["positionCoverageComplete"] is True
    assert body["positions"] == []
    assert snapshots == [(Decimal("1000"), Decimal("100"))]


@pytest.mark.asyncio
async def test_guest_response_requires_no_account_or_session():
    body = await trading.portfolio(Request({"type": "http", "headers": []}), None, None)
    assert body["authenticated"] is False
    assert body["positions"] == [] and body["estimatedPositions"] == 0
    assert "positionCoverageComplete" not in body
