"""Read-only asset analysis, with no account or market requests."""

from datetime import datetime, timedelta
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
import sqlalchemy as sa
from app.models import TradeOrder
from app.routes import growth
from app.routes.growth import SEOUL, _realized_by_currency, asset_history
from fastapi import HTTPException, Response
from sqlalchemy.dialects import postgresql


@pytest.mark.asyncio
async def test_benchmark_rebases_on_common_dates_and_ignores_unpaired_tail(monkeypatch):
    async def index():
        return {"points": [
            {"date": f"2026-10-{day}", "close": price}
            for day, price in [(12, 100), (13, 102), (14, 105), (15, 120)]
        ]}

    records = [
        SimpleNamespace(snapshot_date=datetime(2026, 10, day).date(), return_rate=Decimal(rate))
        for day, rate in [(16, 99), (14, 32), (12, 20)]
    ]

    class Session:
        async def execute(self, query):
            return SimpleNamespace(scalars=lambda: records)

    monkeypatch.setattr(growth.kis_market, "kospi_history", index)
    result = (await growth.benchmark(Response(), uuid4(), Session()))["comparison"]
    assert (result["startDate"], result["endDate"]) == ("2026-10-12", "2026-10-14")
    assert result["periodDays"] == 2
    assert result["portfolioReturn"] == 10
    assert result["benchmarkReturn"] == result["relativeReturn"] == 5
    records[-1].return_rate = Decimal(-100)
    for _ in range(2):
        unavailable = (await growth.benchmark(Response(), uuid4(), Session()))["comparison"]
        assert unavailable["status"] == "STARTING"
        assert unavailable["relativeReturn"] is unavailable["portfolioReturn"] is None
        records.pop()


@pytest.mark.asyncio
async def test_asset_history_rejects_stale_owner_before_any_query():
    with pytest.raises(HTTPException) as error:
        await asset_history(Response(), str(uuid4()), uuid4(), None)
    assert error.value.status_code == 409
    assert "no-store" in error.value.headers["Cache-Control"]


@pytest.mark.asyncio
async def test_history_reads_separate_equities_booked_fx_and_lifetime_sales():
    owner = uuid4()
    day = datetime.now(SEOUL).date() - timedelta(days=1)

    class Session:
        def check(self, query):
            assert isinstance(query, sa.sql.Select)
            compiled = query.compile(dialect=postgresql.dialect())
            assert owner in compiled.params.values()
            assert "owner_id =" in str(compiled) and "BETWEEN" in str(compiled)
            return compiled

        async def execute(self, query):
            if "trade_orders" in str(query):
                compiled = query.compile(dialect=postgresql.dialect())
                assert {owner, "FILLED", "SELL"} <= set(compiled.params.values())
                assert "BETWEEN" not in str(compiled) and "LIMIT" not in str(compiled)
                return [("KRX", 40, 40, Decimal("9007199254740993.0001"))]
            assert "ORDER BY portfolio_daily_snapshots.snapshot_date" in str(
                self.check(query)
            )
            return [(day, Decimal("123456.12"), Decimal("0.0123"))]

        async def scalars(self, query):
            compiled = self.check(query)
            assert {"Asia/Seoul", "BOOKED", "FX"} <= set(compiled.params.values())
            assert "personal_money_events.updated_at" in str(compiled)
            return [day]

    response = Response()
    result = await asset_history(response, str(owner), owner, Session())
    assert response.headers["cache-control"] == "private, no-store"
    assert str(owner) not in str(result)
    assert result["observations"] == [
        {"date": day.isoformat(), "KRW": 123456.12, "USD": 0.0123}
    ]
    assert result["fxDates"] == [day.isoformat()]
    assert result["realized"] == {"KRW": "9007199254740993.0001", "USD": None}


@pytest.mark.asyncio
async def test_all_filled_sales_by_owner_currency_and_completeness():
    owner = uuid4()
    engine = sa.create_engine("sqlite://")
    orders = TradeOrder.__table__
    orders.create(engine)
    with engine.begin() as connection:

        class Session:
            async def execute(self, query):
                return connection.execute(query)

        def sale(exchange, amount, **changes):
            return {
                "owner_id": owner,
                "symbol": "TEST",
                "exchange": exchange,
                "order_type": "MARKET",
                "side": "SELL",
                "status": "FILLED",
                "quantity": 1,
                "fill_price": 100,
                "fee": Decimal("0.4"),
                "tax": Decimal("0.2"),
                "realized_pnl": Decimal(amount) if amount is not None else None,
                "created_at": datetime.now(SEOUL) - timedelta(days=400),
                **changes,
            }

        session = Session()
        connection.execute(
            orders.insert(),
            [
                sale("KRX", "9", owner_id=uuid4()),
                sale("NXT", "9", side="BUY"),
                sale("NYS", "9", status="OPEN"),
                sale("AMS", "9", status="CANCELED"),
            ],
        )
        empty = {"KRW": None, "USD": None}
        assert await _realized_by_currency(session, owner) == empty
        connection.execute(
            orders.insert(),
            [
                *[sale("KRX", "1.0001") for _ in range(31)],
                sale("NXT", "-31.0031"),
                sale("NAS", "2.0001"),
                sale("NYS", "-5.0010"),
                sale("AMS", "1"),
            ],
        )
        assert await _realized_by_currency(session, owner) == {
            "KRW": "0.0000",
            "USD": "-2.0009",
        }
        connection.execute(orders.insert(), sale("KRX", None))
        assert await _realized_by_currency(session, owner) == {
            "KRW": None,
            "USD": "-2.0009",
        }
        connection.execute(orders.insert(), sale("UNKNOWN", "1"))
        assert await _realized_by_currency(session, owner) == empty
