"""Authenticated growth responses with isolated records and market data."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from uuid import uuid4

import pytest
from app.routes import engagement, growth


async def overview_for(
    monkeypatch,
    *,
    quote="125",
    catalog_missing=False,
    history_available=True,
    previous_attempt=False,
    snapshots=("1.5", "3.5"),
    cash="104500",
):
    owner = uuid4()
    now = datetime.now(UTC)
    day = now.astimezone(growth.SEOUL).date()
    order = SimpleNamespace(symbol="TEST", exchange="NAS", created_at=now)
    journal = SimpleNamespace(
        **vars(order),
        id=uuid4(),
        thesis="비공개 기록",
        horizon="WEEK",
        target_return=Decimal("5"),
        stop_loss=Decimal("-2"),
        confidence=3,
        reviewed_at=now,
        review="지난 판단을 다시 확인했어요.",
        outcome="OPEN",
    )
    position = SimpleNamespace(
        **vars(order), quantity=Decimal("2"), average_price=Decimal("70")
    )
    attempt = SimpleNamespace(choice="HOLD", score=100) if previous_attempt else None

    class Session:
        async def get(self, model, key):
            assert model is engagement.TradingAccount and key == owner
            return SimpleNamespace(cash_krw=Decimal("99000000"), cash=Decimal(cash))

        async def scalar(self, query):
            assert owner in query.compile().params.values()
            return {
                growth.DailyChallengeAttempt: attempt,
                growth.User: None,
                growth.ProtectionPlan: 0,
            }[query.column_descriptions[0]["entity"]]

        async def execute(self, query):
            columns = query.column_descriptions
            model = columns[0]["entity"]
            if model is growth.DailyChallengeAttempt and len(columns) == 2:
                return SimpleNamespace(all=lambda: [("HOLD", 1)] if attempt else [])
            if model is growth.MoneyEvent:
                assert quote is not None and not catalog_missing
                return [(owner, Decimal("-1000000"), Decimal("750"))]
            assert owner in query.compile().params.values()
            if model is growth.Position:
                return SimpleNamespace(scalars=lambda: SimpleNamespace(all=lambda: [position]))
            rows = {
                growth.DailyChallengeAttempt: [day] if attempt else [],
                growth.TradeJournal: [journal],
                growth.TradeOrder: [order] * 5,
                growth.PortfolioDailySnapshot: [
                    SimpleNamespace(return_rate=Decimal(value)) for value in snapshots
                ],
            }[model]
            return SimpleNamespace(scalars=lambda: rows)

    async def instrument(symbol, market="US", exchange="NAS"):
        if catalog_missing and symbol == order.symbol:
            return None
        return SimpleNamespace(
            name=symbol, symbol=symbol, exchange=exchange, market=market,
            currency="USD" if market == "US" else "KRW",
        )

    async def daily_history(_instrument):
        bar = {"open": 10, "high": 10, "low": 10, "close": 10, "volume": 1}
        return [bar] * 8 if history_available else []

    async def current_quote(_instrument):
        return {"price": quote} if quote is not None else None

    monkeypatch.setattr(growth.instrument_catalog, "get", instrument)
    monkeypatch.setattr(growth.kis_market, "daily_history", daily_history)
    monkeypatch.setattr(engagement, "_quote", current_quote)
    return await growth.overview(owner, Session())


@pytest.mark.parametrize(("cash", "rate", "score"), [("104500", 2, 58), ("100500", 0, 55)])
async def test_complete_overview_uses_adjusted_equity_and_original_scores(
    monkeypatch, cash, rate, score
):
    result = await overview_for(monkeypatch, cash=cash, previous_attempt=True)
    assert result["authenticated"] is True
    card = result["weeklyCard"]
    assert card["valuationComplete"] is True
    assert card["returnRate"] == rate
    assert card["skillScore"] == result["skill"]["overall"] == score
    assert card["grade"] == result["skill"]["grade"] == "성장형"
    assert result["skill"]["maxDrawdown"] == 2
    assert result["skill"]["risk"] == 84
    assert result["challenge"]["result"]["correctChoice"] == "HOLD"
    assert result["challenge"]["distribution"]["HOLD"] == 100


@pytest.mark.parametrize("missing", [{"quote": None}, {"catalog_missing": True}])
async def test_partial_valuation_keeps_activity_and_historical_risk(monkeypatch, missing):
    result = await overview_for(monkeypatch, **missing)
    card = result["weeklyCard"]
    assert card["valuationComplete"] is False
    assert result["skill"] is None
    assert card["returnRate"] is card["skillScore"] is card["grade"] is None
    assert card["tradeCount"] == 5 and card["journalCount"] == 1
    assert len(result["recentOrders"]) == 1
    assert result["journals"][0]["thesis"] == "비공개 기록"
    missions = {
        item["key"]: item for stage in result["license"]["stages"]
        for item in stage["missions"]
    }
    assert missions["risk-score"]["current"] == 84
    assert missions["risk-score"]["completed"]
    assert any(item["key"] == "risk-keeper" for item in result["badges"])
    assert result["financialSafety"]["score"] == 37


async def test_previous_attempt_without_history_stays_answered(monkeypatch):
    result = await overview_for(
        monkeypatch, previous_attempt=True, history_available=False,
        quote=None, snapshots=(),
    )
    assert result["challenge"]["available"] is False
    assert result["challenge"]["answered"] is True
    assert "result" not in result["challenge"]
    assert result["streak"] == result["weeklyCard"]["streak"] == 1
    assert {item["key"] for item in result["badges"]} == {"first-challenge"}
    assert not any(
        item["completed"] for stage in result["license"]["stages"]
        for item in stage["missions"] if item["key"] == "risk-score"
    )
