"""Order input, replay and matcher boundaries without a data feed or real account."""

import json
from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from app.core.order_integrity import request_fingerprint
from app.models import TradeOrder
from app.routes import trading
from fastapi import HTTPException


def _order(currency="USD", **values):
    market, exchange = ("KR", "KRX") if currency == "KRW" else ("US", "NAS")
    return trading.OrderIn(
        symbol="ABC", exchange=exchange, market=market, side="BUY", **values
    )


@pytest.mark.parametrize(
    "kind,quantity,limit,trigger,currency",
    [
        ("MARKET", "0.0000004", None, None, "USD"),
        ("MARKET", "0.000001", None, None, "USD"),
        ("LIMIT", "1.5", "345.67", None, "USD"),
        ("STOP", "1", None, "100.001", "USD"),
        ("STOP_LIMIT", "1", "72000", "71500.5", "KRW"),
        ("LIMIT", "1", "100.009", None, "USD"),
        ("STOP_LIMIT", "1", "72000.9", "71500", "KRW"),
        ("STOP", "1", None, "1.00001", "USD"),
        ("LIMIT", "1", "100000000000000", None, "USD"),
    ],
)
async def test_invalid_precision_stops_before_quotes_or_writes(
    monkeypatch, kind, quantity, limit, trigger, currency
):
    payload = _order(
        currency,
        orderType=kind,
        quantity=quantity,
        limitPrice=limit,
        triggerPrice=trigger,
    )
    instrument = SimpleNamespace(exchange=payload.exchange, currency=currency)
    monkeypatch.setattr(
        trading.instrument_catalog, "get", AsyncMock(return_value=instrument)
    )
    fetch = AsyncMock()
    monkeypatch.setattr(trading.kis_market, "fetch_quote", fetch)
    session = SimpleNamespace(
        execute=AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: None))
    )
    with pytest.raises(HTTPException) as exc:
        await trading.order(payload, None, str(uuid4()), uuid4(), session)
    assert exc.value.status_code == 422
    fetch.assert_not_awaited()
    session.execute.assert_awaited_once()  # replay lookup only


@pytest.mark.parametrize("quantity", ["1.000000", "10000.0000000"])
async def test_whole_share_boundaries_reach_quote_lookup(monkeypatch, quantity):
    payload = _order(orderType="LIMIT", quantity=quantity, limitPrice="100.0100")
    instrument = SimpleNamespace(exchange="NAS", currency="USD")
    monkeypatch.setattr(
        trading.instrument_catalog, "get", AsyncMock(return_value=instrument)
    )
    fetch = AsyncMock(return_value=None)
    monkeypatch.setattr(trading.kis_market, "fetch_quote", fetch)
    session = SimpleNamespace(
        execute=AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: None))
    )
    with pytest.raises(HTTPException) as exc:
        await trading.order(payload, None, str(uuid4()), uuid4(), session)
    assert exc.value.status_code == 503
    fetch.assert_awaited_once()


async def test_protection_cannot_reserve_a_quantity_that_rounds_to_zero():
    payload = trading.ProtectionIn(
        symbol="ABC",
        exchange="NAS",
        market="US",
        quantity="0.0000004",
        takeProfitPrice=110,
        stopLossPrice=90,
    )
    with pytest.raises(HTTPException) as exc:
        await trading.create_protection(payload, None, uuid4(), None)
    assert exc.value.status_code == 422


async def test_legacy_request_replay_precedes_new_limit_validation(monkeypatch):
    payload = _order(orderType="LIMIT", quantity="1.000002", limitPrice="100.009")
    row = TradeOrder(
        id=uuid4(),
        side=payload.side,
        quantity=payload.quantity,
        status="OPEN",
        request_fingerprint=request_fingerprint(payload.model_dump(exclude={"market"})),
    )
    instrument = SimpleNamespace(exchange="NAS", currency="USD")
    monkeypatch.setattr(
        trading.instrument_catalog, "get", AsyncMock(return_value=instrument)
    )
    session = SimpleNamespace(
        execute=AsyncMock(return_value=SimpleNamespace(scalar_one_or_none=lambda: row))
    )
    response = await trading.order(payload, None, str(uuid4()), uuid4(), session)
    assert response.status_code == 200
    body = json.loads(response.body)
    assert body["replayed"] is True and body["id"] == str(row.id)
    assert body["side"] == "BUY" and body["quantity"] == 1.000002
    session.execute.assert_awaited_once()


async def test_zero_quantity_and_sub_tick_legacy_orders_do_not_abort_next_fill(monkeypatch):
    owner = uuid4()
    zero, invalid, valid = [
        TradeOrder(
            id=uuid4(),
            owner_id=owner,
            symbol=symbol,
            exchange="NAS",
            order_type="LIMIT",
            side="BUY",
            status="OPEN",
            limit_price=Decimal(limit),
            quantity=Decimal(quantity),
        )
        for symbol, limit, quantity in (
            ("ZERO", "100.00", "0"),
            ("SMALL", "0.0049", "1"),
            ("NORMAL", "100.00", "1"),
        )
    ]
    wallet = SimpleNamespace(cash=Decimal("1000"))
    results = Mock()
    results.scalars.return_value.all.return_value = [zero, invalid, valid]
    session = SimpleNamespace(
        execute=AsyncMock(
            side_effect=[
                results,
                Mock(scalar_one_or_none=lambda: None),
                Mock(scalar_one_or_none=lambda: None),
            ]
        ),
        add=Mock(),
    )
    monkeypatch.setattr(trading.settings, "trading_mode", "SIMULATION")
    monkeypatch.setattr(
        trading, "load_control", AsyncMock(return_value=SimpleNamespace(halted=False))
    )
    monkeypatch.setattr(trading, "account", AsyncMock(return_value=wallet))
    monkeypatch.setattr(
        "app.services.personal_ledger.split_pending", AsyncMock(return_value=False)
    )
    monkeypatch.setattr(trading, "record_audit", Mock())
    instrument = SimpleNamespace(currency="USD")
    monkeypatch.setattr(
        trading.instrument_catalog, "get", AsyncMock(return_value=instrument)
    )
    now = datetime.now(UTC).isoformat()
    monkeypatch.setattr(
        trading.kis_market,
        "quote",
        Mock(
            side_effect=[
                {"asOf": now, "price": "100.00"},
                {"asOf": now, "price": "0.0049"},
                {"asOf": now, "price": "100.00"},
            ]
        ),
    )
    await trading.process_open_orders(session, owner)
    assert zero.status == "REJECTED" and zero.fill_price is None
    assert zero.risk_code == "INVALID_FILL_QUANTITY"
    assert invalid.status == "REJECTED" and invalid.fill_price is None
    assert invalid.risk_code == "INVALID_FILL_PRICE"
    assert valid.status == "FILLED" and valid.fill_price == Decimal("100")
    assert wallet.cash == Decimal("900") - valid.fee
    session.add.assert_called_once()
    assert session.add.call_args.args[0].symbol == "NORMAL"
