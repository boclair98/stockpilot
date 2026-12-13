"""Simulate a competing order becoming visible while waiting for the wallet lock."""

import json
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
import sqlalchemy as sa
from app.core.order_integrity import request_fingerprint
from app.models import TradeOrder
from app.routes import trading
from fastapi import HTTPException
from sqlalchemy.orm import Session


@pytest.mark.parametrize("outcome", ["FILLED", "REJECTED", "DIFFERENT_REQUEST"])
async def test_sell_retry_after_wallet_lock(monkeypatch, outcome):
    owner, key = uuid4(), str(uuid4())
    payload = trading.OrderIn(
        symbol="005930", exchange="KRX", market="KR", side="SELL", quantity=3
    )
    submitted = payload.model_dump(exclude={"market"})
    if outcome == "DIFFERENT_REQUEST":
        submitted["quantity"] = Decimal("2")
    winner = TradeOrder(
        id=uuid4(),
        owner_id=owner,
        idempotency_key=key,
        request_fingerprint=request_fingerprint(submitted),
        symbol="005930",
        exchange="KRX",
        side="SELL",
        order_type="MARKET",
        quantity=submitted["quantity"],
        status="REJECTED" if outcome == "REJECTED" else "FILLED",
        fill_price=None if outcome == "REJECTED" else Decimal("71986"),
        reject_reason="시세 지연" if outcome == "REJECTED" else None,
    )
    instrument = SimpleNamespace(exchange="KRX", currency="KRW")
    monkeypatch.setattr(
        trading.instrument_catalog, "get", AsyncMock(return_value=instrument)
    )
    monkeypatch.setattr(
        trading.kis_market, "fetch_quote", AsyncMock(return_value={"price": 72000})
    )
    capacity = AsyncMock(return_value=(Decimal("0"), Decimal("0")))
    monkeypatch.setattr(trading, "sell_capacity", capacity)
    engine = sa.create_engine("sqlite://")
    try:
        TradeOrder.__table__.create(engine)
        with Session(engine) as db:

            async def acquire(_session, user, *, lock):
                assert lock and user == owner
                # A competing transaction has just settled the last shares.
                db.add(winner)
                db.flush()

            monkeypatch.setattr(trading, "account", acquire)
            session = SimpleNamespace(execute=AsyncMock(side_effect=db.execute))
            if outcome == "DIFFERENT_REQUEST":
                with pytest.raises(HTTPException) as error:
                    await trading.order(payload, None, key, owner, session)
                assert error.value.status_code == 409
            else:
                result = await trading.order(payload, None, key, owner, session)
                assert result.status_code == (409 if outcome == "REJECTED" else 200)
                receipt = json.loads(result.body)
                assert receipt["id"] == str(winner.id)
                assert receipt["status"] == outcome
                assert receipt["replayed"] is True
                if outcome == "REJECTED":
                    assert receipt["detail"] == winner.reject_reason
            capacity.assert_not_awaited()
    finally:
        engine.dispose()
