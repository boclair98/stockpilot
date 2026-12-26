from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID

import sqlalchemy as sa
from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Query,
    Request,
    Response,
    WebSocket,
    WebSocketDisconnect,
)
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_session
from app.core.identity import (
    SESSION_COOKIE,
    current_identity,
    decode_session,
    verify_web_owner,
)
from app.core.order_integrity import normalize_idempotency_key, request_fingerprint
from app.core.practice import optional_practice_identity, require_practice_identity
from app.core.traffic import traffic_store
from app.models import Position, ProtectionPlan, TradeOrder, TradingAccount
from app.routes.order_history import execution_amounts
from app.routes.order_history import router as order_history_router
from app.services.audit import record_audit
from app.services.execution_quality import fill_tick, simulated_fill
from app.services.instrument_catalog import Instrument, instrument_catalog
from app.services.kis_market import kis_market
from app.services.portfolio_snapshots import record_daily_snapshot
from app.services.risk_engine import assess_pretrade, load_control, quote_age_seconds
from app.services.statement_totals import holding_totals, order_totals

router = APIRouter(
    prefix="/api/trading", tags=["trading"], dependencies=[Depends(verify_web_owner)]
)
router.include_router(order_history_router)


class QuoteFanout:
    """Serialize each market tick once, then fan it out to every connected client."""

    def __init__(self) -> None:
        self._subscribers: set[asyncio.Queue[str]] = set()
        self._task: asyncio.Task | None = None

    def subscribe(self) -> asyncio.Queue[str]:
        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=1)
        self._subscribers.add(queue)
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._run(), name="quote-websocket-fanout")
        return queue

    def unsubscribe(self, queue: asyncio.Queue[str]) -> None:
        self._subscribers.discard(queue)

    async def _run(self) -> None:
        while True:
            if not self._subscribers:
                await asyncio.sleep(0.5)
                continue
            try:
                rows = await kis_market.shared_snapshot()
            except Exception:
                rows = kis_market.snapshot()
            payload = json.dumps(
                {"type": "quotes", "data": rows, "status": kis_market.status()},
                ensure_ascii=False,
                separators=(",", ":"),
            )
            for queue in tuple(self._subscribers):
                if queue.full():
                    try:
                        queue.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                queue.put_nowait(payload)
            await asyncio.sleep(1)


quote_fanout = QuoteFanout()


def _websocket_scope(websocket: WebSocket) -> tuple[str, int]:
    """Return the distributed connection bucket for a quote socket."""

    session_cookie = websocket.cookies.get(SESSION_COOKIE)
    identity = decode_session(session_cookie)
    if identity:
        return (
            f"user:{identity.id}",
            settings.websocket_authenticated_limit,
        )
    forwarded = websocket.headers.get("cf-connecting-ip")
    client = forwarded or (websocket.client.host if websocket.client else "unknown")
    return f"ip:{client}", settings.websocket_anonymous_limit


async def _renew_websocket_slot(scope: str, token: str) -> None:
    """Keep a live socket counted while cleaning up abandoned connections."""

    interval = max(15, settings.websocket_lease_seconds // 3)
    while True:
        await asyncio.sleep(interval)
        if not await traffic_store.renew_connection_slot(
            scope, token, settings.websocket_lease_seconds
        ):
            return


def order_fees() -> dict[str, float]:
    """Percentage points for both the rules page and the current ticket."""
    return {
        "commissionRate": float(settings.simulation_fee_rate * 100),
        "krSellTaxRate": float(settings.simulation_kr_sell_tax_rate * 100),
    }


def simulation_charges(
    total: Decimal, currency: str, side: str
) -> tuple[Decimal, Decimal]:
    fee = total * settings.simulation_fee_rate
    tax = (
        total * settings.simulation_kr_sell_tax_rate
        if currency == "KRW" and side == "SELL"
        else Decimal("0")
    )
    return fee, tax


def order_state(
    order_type: str,
    status: str,
    side: str,
    price: Decimal,
    limit_price: Decimal | None,
    trigger_price: Decimal | None,
) -> tuple[str, bool]:
    if order_type == "MARKET":
        return status, True
    if order_type == "LIMIT":
        crosses = bool(
            limit_price is not None
            and (
                (side == "BUY" and price <= limit_price)
                or (side == "SELL" and price >= limit_price)
            )
        )
        return status, crosses

    triggered = status == "TRIGGERED" or bool(
        trigger_price is not None
        and (
            (side == "BUY" and price >= trigger_price)
            or (side == "SELL" and price <= trigger_price)
        )
    )
    if not triggered:
        return "OPEN", False
    if order_type == "STOP":
        return "TRIGGERED", True

    crosses = bool(
        limit_price is not None
        and (
            (side == "BUY" and price <= limit_price)
            or (side == "SELL" and price >= limit_price)
        )
    )
    return "TRIGGERED", crosses


async def account(
    session: AsyncSession, owner: UUID, *, lock: bool = False
) -> TradingAccount:
    query = sa.select(TradingAccount).where(TradingAccount.owner_id == owner)
    if lock:
        query = query.with_for_update()
    row = (await session.execute(query)).scalar_one_or_none()
    if not row:
        await session.execute(
            pg_insert(TradingAccount)
            .values(
                owner_id=owner,
                cash=Decimal("100000"),
                cash_krw=Decimal("100000000"),
            )
            .on_conflict_do_nothing(index_elements=[TradingAccount.owner_id])
        )
        row = (await session.execute(query)).scalar_one()
    return row


def quantity_text(value: Decimal) -> str:
    text = format(value, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text


def _available_sell_quantity(held: Decimal, reserved: Decimal) -> Decimal:
    return max(Decimal("0"), held - reserved)


def sell_quantity_error(
    held: Decimal, reserved: Decimal, requested: Decimal
) -> tuple[Decimal, str | None]:
    available = _available_sell_quantity(held, reserved)
    if held <= 0:
        return available, "보유하지 않은 종목은 매도할 수 없습니다."
    if requested > available:
        if reserved > 0:
            return (
                available,
                f"매도 가능 수량은 {quantity_text(available)}주입니다. "
                f"대기 중인 매도 주문 {quantity_text(reserved)}주를 확인해 주세요.",
            )
        return available, (
            "보유 수량보다 많이 매도할 수 없습니다. "
            f"최대 {quantity_text(available)}주까지 가능합니다."
        )
    return available, None


def _pending_sell_filters(owner: UUID):
    return (
        TradeOrder.owner_id == owner,
        TradeOrder.side == "SELL",
        TradeOrder.status.in_(("OPEN", "TRIGGERED")),
    )


def _active_protection_filters(owner: UUID):
    return (ProtectionPlan.owner_id == owner, ProtectionPlan.status == "ACTIVE")


def _positions_with_sell_capacity(owner: UUID):
    """Take a single statement snapshot; recent history is not a reservation ledger."""
    pending = (
        sa.select(
            TradeOrder.symbol,
            TradeOrder.exchange,
            sa.func.sum(TradeOrder.quantity).label("total"),
        )
        .where(*_pending_sell_filters(owner))
        .group_by(TradeOrder.symbol, TradeOrder.exchange)
        .subquery()
    )
    protected = (
        sa.select(
            ProtectionPlan.symbol,
            ProtectionPlan.exchange,
            sa.func.sum(ProtectionPlan.quantity).label("total"),
        )
        .where(*_active_protection_filters(owner))
        .group_by(ProtectionPlan.symbol, ProtectionPlan.exchange)
        .subquery()
    )
    return (
        sa.select(
            Position,
            sa.func.coalesce(pending.c.total, 0),
            sa.func.coalesce(protected.c.total, 0),
        )
        .select_from(Position)
        .outerjoin(
            pending,
            sa.and_(
                Position.symbol == pending.c.symbol,
                Position.exchange == pending.c.exchange,
            ),
        )
        .outerjoin(
            protected,
            sa.and_(
                Position.symbol == protected.c.symbol,
                Position.exchange == protected.c.exchange,
            ),
        )
        .where(Position.owner_id == owner)
    )


async def sell_capacity(
    session: AsyncSession,
    owner: UUID,
    symbol: str,
    exchange: str,
) -> tuple[Decimal, Decimal]:
    position = (
        await session.execute(
            sa.select(Position)
            .where(
                Position.owner_id == owner,
                Position.symbol == symbol,
                Position.exchange == exchange,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    pending_orders = (
        (
            await session.execute(
                sa.select(TradeOrder)
                .where(
                    *_pending_sell_filters(owner),
                    TradeOrder.symbol == symbol,
                    TradeOrder.exchange == exchange,
                )
                .with_for_update()
            )
        )
        .scalars()
        .all()
    )
    protection_quantity = (
        await session.execute(
            sa.select(sa.func.coalesce(sa.func.sum(ProtectionPlan.quantity), 0)).where(
                *_active_protection_filters(owner),
                ProtectionPlan.symbol == symbol,
                ProtectionPlan.exchange == exchange,
            )
        )
    ).scalar_one()
    held = Decimal(position.quantity) if position else Decimal("0")
    reserved = sum((Decimal(item.quantity) for item in pending_orders), Decimal("0"))
    reserved += Decimal(protection_quantity)
    return held, reserved


async def execute(
    session: AsyncSession,
    order: TradeOrder,
    instrument: Instrument,
    price: Decimal,
    quote: dict | None = None,
) -> None:
    wallet = await account(session, order.owner_id, lock=True)
    from app.services.personal_ledger import split_pending
    order.processed_at = datetime.now(UTC)
    quantity = Decimal(order.quantity)
    if quantity <= 0:
        # Older requests could be rounded to zero on storage. No such order
        # can create a position or participate in the average-cost calculation.
        order.status = "REJECTED"
        order.risk_code = "INVALID_FILL_QUANTITY"
        order.reject_reason = "저장된 수량이 0주여서 체결할 수 없어요."
        return
    if await split_pending(session, order.owner_id, order.symbol, order.exchange):
        order.status = "REJECTED"
        order.risk_code = "CORPORATE_ACTION_PENDING"
        order.reject_reason = "주식 분할 반영을 확인하고 있어요. 계좌 관리에서 상태를 확인해 주세요."
        return
    position = (
        await session.execute(
            sa.select(Position)
            .where(
                Position.owner_id == order.owner_id,
                Position.symbol == order.symbol,
                Position.exchange == order.exchange,
            )
            .with_for_update()
        )
    ).scalar_one_or_none()
    quality = simulated_fill(
        reference_price=price,
        side=order.side,
        quantity=quantity,
        currency=instrument.currency,
        quote=quote or {"price": price},
        limit_price=(
            Decimal(order.limit_price)
            if order.order_type in {"LIMIT", "STOP_LIMIT"}
            and order.limit_price is not None
            else None
        ),
    )
    price = quality.price
    if price <= 0:
        # A legacy buy limit below one tick has no positive executable price.
        # Do not let one such order mutate a balance or abort the matcher batch.
        order.status = "REJECTED"
        order.risk_code = "INVALID_FILL_PRICE"
        order.reject_reason = "최소 가격 단위로 체결할 수 없어요. 주문 가격을 확인해 주세요."
        return
    order.reference_price = quality.reference_price
    order.spread_bps = quality.spread_bps
    order.slippage_bps = quality.slippage_bps
    order.participation_rate = quality.participation_rate
    total = quantity * price
    fee, tax = simulation_charges(total, instrument.currency, order.side)
    cash_field = "cash_krw" if instrument.currency == "KRW" else "cash"
    available = Decimal(getattr(wallet, cash_field))

    if order.side == "BUY":
        debit = total + fee
        if available < debit:
            order.status = "REJECTED"
            return
        setattr(wallet, cash_field, available - debit)
        if not position:
            position = Position(
                owner_id=order.owner_id,
                symbol=order.symbol,
                exchange=order.exchange,
                quantity=0,
                average_price=0,
            )
            session.add(position)
        old_value = Decimal(position.quantity) * Decimal(position.average_price)
        position.quantity = Decimal(position.quantity) + quantity
        position.average_price = (old_value + debit) / Decimal(position.quantity)
    else:
        if not position or Decimal(position.quantity) < quantity:
            order.status = "REJECTED"
            return
        average_price = Decimal(position.average_price)
        position.quantity = Decimal(position.quantity) - quantity
        setattr(wallet, cash_field, available + total - fee - tax)
        order.realized_pnl = (price - average_price) * quantity - fee - tax

    order.status = "FILLED"
    order.fill_price = price
    order.fee = fee
    order.tax = tax


async def process_open_orders(session: AsyncSession, owner: UUID | None = None) -> None:
    control = await load_control(session)
    if control.halted or settings.trading_mode.upper() != "SIMULATION":
        return
    if owner is not None:
        await account(session, owner, lock=True)
    query = sa.select(TradeOrder).where(TradeOrder.status.in_(("OPEN", "TRIGGERED")))
    if owner:
        query = query.where(TradeOrder.owner_id == owner)
    orders = (await session.execute(query.with_for_update())).scalars().all()
    for order in orders:
        instrument = await instrument_catalog.get(order.symbol, exchange=order.exchange)
        quote = kis_market.quote(order.symbol, exchange=order.exchange)
        if not instrument or not quote:
            continue
        age = quote_age_seconds(quote)
        if age is None or age > settings.market_data_max_age_seconds:
            continue
        price = Decimal(str(quote["price"]))
        next_status, should_execute = order_state(
            order.order_type,
            order.status,
            order.side,
            price,
            Decimal(order.limit_price) if order.limit_price is not None else None,
            Decimal(order.trigger_price) if order.trigger_price is not None else None,
        )
        previous_status = order.status
        order.status = next_status
        if previous_status != next_status:
            record_audit(
                session,
                actor_id=order.owner_id,
                event_type="ORDER_TRIGGERED",
                entity_id=order.id,
                request_id=f"matcher:{order.id}",
                details={"from": previous_status, "status": next_status},
            )
        if should_execute:
            await execute(session, order, instrument, price, quote)
            record_audit(
                session,
                actor_id=order.owner_id,
                event_type=(
                    "ORDER_FILLED" if order.status == "FILLED" else "ORDER_REJECTED"
                ),
                entity_id=order.id,
                request_id=f"matcher:{order.id}",
                details={"fillPrice": str(order.fill_price), "status": order.status},
            )


class OrderIn(BaseModel):
    symbol: str
    market: str
    exchange: str
    side: str
    orderType: str = "MARKET"
    quantity: Decimal = Field(gt=0, le=10000)
    limitPrice: Decimal | None = Field(default=None, gt=0)
    triggerPrice: Decimal | None = Field(default=None, gt=0)


class ProtectionIn(BaseModel):
    symbol: str
    market: str
    exchange: str
    quantity: Decimal = Field(gt=0, le=10000)
    takeProfitPrice: Decimal = Field(gt=0)
    stopLossPrice: Decimal = Field(gt=0)


def _check_storage_precision(quantity: Decimal, *prices: Decimal | None) -> None:
    # Positions and orders store six quantity and four price decimal places.
    # Never calculate cash using a quantity different from the one persisted.
    if quantity != quantity.quantize(Decimal("0.000001")):
        raise HTTPException(422, "수량은 소수점 이하 6자리까지 입력하세요.")
    for price in prices:
        if price is not None and (
            price >= Decimal("1e14") or price != price.quantize(Decimal("0.0001"))
        ):
            raise HTTPException(422, "가격은 정수 14자리, 소수점 이하 4자리까지 입력하세요.")


def _check_price_tick(currency: str, label: str, price: Decimal | None) -> None:
    if price is not None and price != price.quantize(fill_tick(currency)):
        unit = "1원" if currency == "KRW" else "0.01달러"
        particle = "는" if label == "지정가" else "은"
        raise HTTPException(422, f"{label}{particle} {unit} 단위로 입력하세요.")


def _check_order_lot(quantity: Decimal, available: Decimal | None = None) -> None:
    # An older position or a stock split can leave a fractional balance.
    # Only closing the entire unreserved amount may use that fraction.
    if quantity != quantity.to_integral_value() and quantity != available:
        raise HTTPException(422, "수량은 1주 단위로 입력하세요. 소수 보유분은 매도 가능 수량 전부를 입력하세요.")


def order_receipt(
    row: TradeOrder, currency: str, *, replayed: bool = False
) -> dict:
    receipt = {
        "id": str(row.id),
        "symbol": row.symbol,
        "exchange": row.exchange,
        "status": row.status,
        "side": row.side,
        "quantity": float(row.quantity),
        "executionGross": format(row.fill_price * row.quantity, "f")
        if row.status == "FILLED" and row.fill_price is not None
        else None,
        "executionAmounts": execution_amounts(row),
        "fillPrice": float(row.fill_price) if row.fill_price else None,
        "currency": currency,
        "replayed": replayed,
        "riskCode": row.risk_code,
        "executionQuality": {
            "referencePrice": (
                float(row.reference_price) if row.reference_price is not None else None
            ),
            "spreadBps": float(row.spread_bps) if row.spread_bps is not None else None,
            "slippageBps": (
                float(row.slippage_bps) if row.slippage_bps is not None else None
            ),
            "participationRate": (
                float(row.participation_rate)
                if row.participation_rate is not None
                else None
            ),
        },
    }
    if row.reject_reason:
        receipt["detail"] = row.reject_reason
    return receipt


@router.get("/quotes")
async def quotes(response: Response) -> list[dict]:
    # Public quote reads and paper orders share the same bounded service cache.
    # A second stale-while-revalidate layer can revive a superseded quote.
    response.headers["Cache-Control"] = "no-store"
    return await kis_market.shared_snapshot(top_only=True)


@router.get("/bootstrap")
async def bootstrap(response: Response) -> dict:
    response.headers["Cache-Control"] = "public, max-age=2, s-maxage=5, stale-while-revalidate=60"
    snapshot, kospi = await asyncio.gather(
        kis_market.shared_snapshot(top_only=True),
        traffic_store.get_json("market:index:kospi"),
    )
    created_at = datetime.now(UTC)
    return {
        "quotes": snapshot,
        "status": kis_market.status(),
        "kospi": kospi,
        "asOf": created_at.isoformat(),
        "quoteSummary": summarize_bootstrap_quotes(snapshot, created_at),
    }


def summarize_bootstrap_quotes(snapshot: list[dict], created_at: datetime) -> dict:
    """Describe the returned sample, not market coverage or exchange tick latency."""
    counts = {"KR": 0, "US": 0}
    latest: dict[str, datetime | None] = {"KR": None, "US": None}
    for row in snapshot:
        market = row.get("market")
        price = row.get("price")
        if market not in ("KR", "US") or type(price) not in (int, float):
            continue
        if not 0 < price < float("inf"):
            continue
        counts[market] += 1
        raw_at = row.get("asOf")
        if not isinstance(raw_at, str):
            continue
        try:
            at = datetime.fromisoformat(raw_at)
            if at.utcoffset() is None:
                continue
            at = at.astimezone(UTC)
        except (ValueError, OverflowError):
            continue
        if at > created_at:
            continue
        previous = latest[market]
        if previous is None or at > previous:
            latest[market] = at
    return {
        market: {
            "count": counts[market],
            "latestAt": at.isoformat() if at is not None else None,
        }
        for market, at in latest.items()
    }


@router.get("/search")
async def search(
    response: Response,
    q: str = Query(min_length=1, max_length=60),
    market: str = Query(default="ALL", pattern="^(ALL|KR|US)$"),
    limit: int = Query(default=20, ge=1, le=30),
) -> dict:
    response.headers["Cache-Control"] = "no-store"
    return await instrument_catalog.search_page(q, market, limit)


@router.get("/quote")
async def quote(
    response: Response,
    symbol: str = Query(min_length=1, max_length=12),
    market: str = Query(pattern="^(KR|US)$"),
    exchange: str = Query(min_length=3, max_length=8),
) -> dict:
    # The order endpoint shares fetch_quote's cache. An HTTP cache would
    # extend its lifetime for detail and comparison reads only.
    response.headers["Cache-Control"] = "no-store"
    instrument = await instrument_catalog.get(symbol, market, exchange)
    if not instrument:
        raise HTTPException(
            404, "종목을 찾을 수 없습니다.", headers={"Cache-Control": "no-store"},
        )
    current = await kis_market.fetch_quote(instrument)
    if not current:
        raise HTTPException(
            503,
            "KIS 시세를 아직 불러오지 못했습니다.",
            headers={"Cache-Control": "no-store", "Retry-After": "5"},
        )
    return current


@router.get("/quote-details")
async def quote_details(
    response: Response,
    symbol: str = Query(min_length=1, max_length=12),
    market: str = Query(pattern="^US$"),
    exchange: str = Query(pattern="^(NAS|NYS|AMS)$"),
) -> dict:
    instrument = await instrument_catalog.get(symbol, market, exchange)
    if not instrument:
        raise HTTPException(404, "종목을 찾을 수 없습니다.")
    details = await kis_market.us_quote_details(instrument)
    if not details:
        raise HTTPException(503, "추가 종목 정보를 아직 불러오지 못했습니다.", headers={"Cache-Control": "no-store", "Retry-After": "30"})
    response.headers["Cache-Control"] = "public, max-age=30, s-maxage=60"
    return details


@router.get("/market-status")
async def market_status(response: Response) -> dict:
    response.headers["Cache-Control"] = "public, max-age=2, s-maxage=5, stale-while-revalidate=30"
    return kis_market.status()


@router.get("/rules")
async def simulation_rules(response: Response) -> dict:
    """Expose the simulation contract so the UI never hides important assumptions."""

    response.headers["Cache-Control"] = "public, max-age=60, s-maxage=300, stale-while-revalidate=3600"
    return {
        "mode": settings.trading_mode.upper(),
        "isSimulation": settings.trading_mode.upper() == "SIMULATION",
        "initialCash": {"KRW": 100_000_000, "USD": 100_000},
        "fees": {
            **order_fees(),
            "slippage": "실제 호가 스프레드·수량·시장별 변동성을 반영한 결정적 시뮬레이션",
        },
        "orderTypes": [
            {"key": "MARKET", "label": "시장가", "description": "현재 시세 기준으로 즉시 가상 체결"},
            {"key": "LIMIT", "label": "지정가", "description": "희망 가격에 도달할 때만 체결"},
            {"key": "STOP", "label": "손절·돌파", "description": "감시 가격을 넘으면 시장가로 전환"},
            {"key": "STOP_LIMIT", "label": "조건부 지정가", "description": "감시 가격 도달 후 지정가 주문으로 전환"},
        ],
        "sessions": [
            {"market": "KR", "label": "KRX 정규장", "time": "09:00–15:30", "timezone": "Asia/Seoul"},
            {"market": "KR", "label": "NXT 프리마켓", "time": "08:00–08:50", "timezone": "Asia/Seoul"},
            {"market": "KR", "label": "NXT 메인마켓", "time": "09:00–15:20", "timezone": "Asia/Seoul"},
            {"market": "KR", "label": "NXT 애프터마켓", "time": "15:40–20:00", "timezone": "Asia/Seoul"},
            {"market": "US", "label": "미국 정규장", "time": "09:30–16:00 현지시간", "timezone": "America/New_York"},
        ],
        "calendar": {
            "krxSource": "https://global.krx.co.kr/contents/GLB/06/0602/0602020204/GLB0602020204T1.jsp",
            "nxtSource": "https://nextrade.co.kr/marketOverview/content.do",
            "usSource": "https://www.nasdaq.com/market-activity/stock-market-holiday-calendar",
            "policy": "거래소 휴장일과 서머타임은 공식 캘린더 기준으로 운영 점검하며, 가상주문은 시세 최신성·서비스 위험한도를 함께 검증합니다.",
        },
        "dataPolicy": {
            "maxQuoteAgeSeconds": settings.market_data_max_age_seconds,
            "staleOrderPolicy": "오래된 시세에서는 조건부 주문을 체결하지 않음",
            "source": "한국투자증권 KIS Open API",
        },
        "disclaimer": "실제 증권계좌와 연결되지 않는 교육용 가상투자 서비스입니다.",
    }


@router.get("/statement")
async def account_statement(
    response: Response,
    owner: UUID | None = Depends(optional_practice_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Return an explainable account statement without exposing private holdings publicly."""

    response.headers["Cache-Control"] = "private, no-store"
    rules = await simulation_rules(Response())
    if not owner:
        return {
            "authenticated": False,
            "asOf": datetime.now(UTC).isoformat(),
            "rules": rules,
            "cash": {"KRW": 100_000_000, "USD": 100_000},
            "equity": {"KRW": 100_000_000, "USD": 100_000},
            "positions": [],
            "orders": [],
            "summary": {"marketValue": {"KRW": 0, "USD": 0}, "realizedPnl": {"KRW": 0, "USD": 0}, "costs": {"KRW": 0, "USD": 0}},
        }

    await process_open_orders(session, owner)
    wallet = await account(session, owner)
    market_value, unrealized, position_rows, position_count, estimated_count = (
        await holding_totals(session, owner)
    )
    orders = (
        await session.execute(
            sa.select(TradeOrder)
            .where(TradeOrder.owner_id == owner)
            .order_by(TradeOrder.created_at.desc(), TradeOrder.id.desc())
            .limit(100)
        )
    ).scalars().all()
    realized, costs, order_counts = await order_totals(session, owner)
    order_rows: list[dict] = []
    for order in orders:
        order_rows.append({
            "id": str(order.id),
            "symbol": order.symbol,
            "exchange": order.exchange,
            "side": order.side,
            "orderType": order.order_type,
            "quantity": float(order.quantity),
            "status": order.status,
            "fillPrice": float(order.fill_price) if order.fill_price is not None else None,
            "fee": float(order.fee or 0),
            "tax": float(order.tax or 0),
            "rejectReason": order.reject_reason,
            "createdAt": order.created_at.isoformat() if order.created_at else None,
        })

    cash = {"KRW": Decimal(wallet.cash_krw), "USD": Decimal(wallet.cash)}
    open_orders = order_counts.get("OPEN", 0) + order_counts.get("TRIGGERED", 0)
    control = await load_control(session)
    return {
        "authenticated": True,
        "asOf": datetime.now(UTC).isoformat(),
        "rules": rules,
        "cash": {key: float(value) for key, value in cash.items()},
        "equity": {key: float(cash[key] + market_value[key]) for key in cash},
        "positions": position_rows,
        "positionsCount": position_count,
        "positionsHasMore": position_count > len(position_rows),
        "estimatedPositions": estimated_count,
        "orders": order_rows,
        "ordersCount": sum(order_counts.values()),
        "ordersHasMore": sum(order_counts.values()) > len(order_rows),
        "summary": {
            "marketValue": {key: float(value) for key, value in market_value.items()},
            "unrealizedPnl": {key: float(value) for key, value in unrealized.items()},
            "realizedPnl": {key: float(value) for key, value in realized.items()},
            "costs": {key: float(value) for key, value in costs.items()},
            "filledOrders": order_counts.get("FILLED", 0),
            "openOrders": open_orders,
            "rejectedOrders": order_counts.get("REJECTED", 0),
        },
        "riskLimits": {
            "maxOpenOrders": control.max_open_orders,
            "maxDailyOrders": control.max_daily_orders,
            "maxOrderNotionalKRW": float(control.max_order_notional_krw),
            "maxOrderNotionalUSD": float(control.max_order_notional_usd),
            "tradingHalted": bool(control.halted),
        },
    }


@router.get("/kospi")
async def kospi(response: Response) -> dict:
    response.headers["Cache-Control"] = "public, max-age=60, s-maxage=300, stale-while-revalidate=3600"
    return await kis_market.kospi_history()


@router.get("/dow")
async def dow(response: Response) -> dict:
    result = await kis_market.dow_history()
    if not result:
        raise HTTPException(503, "다우 지수 조회가 지연되고 있어요.", headers={"Cache-Control": "no-store"})
    response.headers["Cache-Control"] = "public, max-age=60, s-maxage=120"
    return result


@router.get("/portfolio")
async def portfolio(
    request: Request,
    owner: UUID | None = Depends(optional_practice_identity),
    session: AsyncSession = Depends(get_session),
    response: Response = None,
) -> dict:
    if response is not None:
        response.headers["Cache-Control"] = "private, no-store"
    if not owner:
        return {
            "authenticated": False,
            "cash": {"KRW": 100_000_000, "USD": 100_000},
            "orderFees": order_fees(),
            "positions": [],
            "orders": [],
            "protections": [],
            "estimatedPositions": 0,
        }

    await process_open_orders(session, owner)
    wallet = await account(session, owner)
    positions = (await session.execute(_positions_with_sell_capacity(owner))).all()
    orders = (
        (
            await session.execute(
                sa.select(TradeOrder)
                .where(TradeOrder.owner_id == owner)
                .order_by(TradeOrder.created_at.desc())
                .limit(30)
            )
        )
        .scalars()
        .all()
    )
    protections = (
        (
            await session.execute(
                sa.select(ProtectionPlan)
                .where(ProtectionPlan.owner_id == owner)
                .order_by(ProtectionPlan.created_at.desc())
                .limit(30)
            )
        )
        .scalars()
        .all()
    )

    position_rows = []
    position_coverage_complete = True
    estimated_positions = 0
    equity_krw = Decimal(wallet.cash_krw)
    equity_usd = Decimal(wallet.cash)
    for position, pending_sell, protected_sell in positions:
        if not position.quantity:
            continue
        instrument = await instrument_catalog.get(
            position.symbol, exchange=position.exchange
        )
        if not instrument:
            position_coverage_complete = False
            continue
        await kis_market.watch(instrument)
        current = kis_market.quote(
            position.symbol, instrument.market, position.exchange
        )
        current_price = (
            Decimal(str(current["price"]))
            if current
            else Decimal(position.average_price)
        )
        # Preserve valuation arithmetic, but distinguish a cost fallback from
        # an observed quote. A cached quote is not a promise of live pricing.
        valuation_basis = "QUOTE" if current else "COST"
        if valuation_basis == "COST":
            estimated_positions += 1
        quantity = Decimal(position.quantity)
        pending_quantity = Decimal(pending_sell)
        protection_quantity = Decimal(protected_sell)
        average_price = Decimal(position.average_price)
        cost_basis = quantity * average_price
        market_value = quantity * current_price
        profit = market_value - cost_basis
        if instrument.currency == "KRW":
            equity_krw += market_value
        else:
            equity_usd += market_value
        position_rows.append(
            {
                "symbol": position.symbol,
                "name": instrument.name,
                "market": instrument.market,
                "currency": instrument.currency,
                "exchange": position.exchange,
                "logoUrl": instrument.public().get("logoUrl"),
                "quantity": float(quantity),
                "sellCapacity": {
                    "pendingOrderQuantity": float(pending_quantity),
                    "protectionQuantity": float(protection_quantity),
                    "availableQuantity": float(
                        _available_sell_quantity(
                            quantity, pending_quantity + protection_quantity
                        )
                    ),
                },
                "averagePrice": float(average_price),
                "currentPrice": float(current_price),
                "valuationBasis": valuation_basis,
                "quoteAsOf": current.get("asOf") if current else None,
                "costBasis": float(cost_basis),
                "marketValue": float(market_value),
                "profit": float(profit),
                "profitExact": format(profit, "f"),
                "returnRate": float(
                    (profit / cost_basis * Decimal("100"))
                    if cost_basis
                    else Decimal("0")
                ),
            }
        )

    if position_coverage_complete and not estimated_positions:
        await record_daily_snapshot(session, owner, equity_krw, equity_usd)

    return {
        "accountScope": "practice" if current_identity(request) and current_identity(request).id != owner else "original",
        **({"webOwner": str(owner)} if not request.headers.get("x-stockpilot-practice") else {}),
        "authenticated": True,
        "cash": {"KRW": float(wallet.cash_krw), "USD": float(wallet.cash)},
        "orderFees": order_fees(),
        "positions": position_rows,
        "positionCoverageComplete": position_coverage_complete,
        "estimatedPositions": estimated_positions,
        "orders": [
            {
                "id": str(order.id),
                "symbol": order.symbol,
                "exchange": order.exchange,
                "side": order.side,
                "orderType": order.order_type,
                "quantity": float(order.quantity),
                "limitPrice": float(order.limit_price) if order.limit_price else None,
                "triggerPrice": (
                    float(order.trigger_price) if order.trigger_price else None
                ),
                "fillPrice": float(order.fill_price) if order.fill_price else None,
                "fee": float(order.fee),
                "tax": float(order.tax),
                "realizedPnl": (
                    float(order.realized_pnl)
                    if order.realized_pnl is not None
                    else None
                ),
                "referencePrice": (
                    float(order.reference_price)
                    if order.reference_price is not None
                    else None
                ),
                "spreadBps": (
                    float(order.spread_bps) if order.spread_bps is not None else None
                ),
                "slippageBps": (
                    float(order.slippage_bps)
                    if order.slippage_bps is not None
                    else None
                ),
                "participationRate": (
                    float(order.participation_rate)
                    if order.participation_rate is not None
                    else None
                ),
                "status": order.status,
                "createdAt": order.created_at.isoformat(),
            }
            for order in orders
        ],
        "protections": [
            {
                "id": str(plan.id),
                "symbol": plan.symbol,
                "exchange": plan.exchange,
                "quantity": float(plan.quantity),
                "takeProfitPrice": float(plan.take_profit_price),
                "stopLossPrice": float(plan.stop_loss_price),
                "status": plan.status,
                "triggerReason": plan.trigger_reason,
                "exitOrderId": str(plan.exit_order_id) if plan.exit_order_id else None,
                "triggeredAt": (
                    plan.triggered_at.isoformat() if plan.triggered_at else None
                ),
                "createdAt": plan.created_at.isoformat(),
            }
            for plan in protections
        ],
    }


@router.get("/orders/request/{request_key}")
async def lookup_order_request(
    request_key: str,
    response: Response,
    owner: UUID = Depends(require_practice_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    """Read an uncertain submission without placing or replaying an order."""
    response.headers["Cache-Control"] = "no-store"
    try:
        key = normalize_idempotency_key(request_key)
    except ValueError as error:
        raise HTTPException(400, "주문 요청 번호가 올바르지 않아요.", headers={"Cache-Control": "no-store"}) from error
    row = (await session.execute(sa.select(TradeOrder).where(
        TradeOrder.owner_id == owner, TradeOrder.idempotency_key == key
    ))).scalar_one_or_none()
    if row is None:
        # A 404 is not proof that an in-flight transaction will never commit.
        raise HTTPException(404, "아직 저장된 주문 결과를 확인하지 못했어요. 잠시 후 다시 조회해 주세요.", headers={"Cache-Control": "no-store"})
    currency = "KRW" if row.exchange in {"KRX", "NXT"} else "USD"
    return order_receipt(row, currency, replayed=True)


@router.post("/orders", status_code=201, response_model=None)
async def order(
    payload: OrderIn,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    owner: UUID = Depends(require_practice_identity),
    session: AsyncSession = Depends(get_session),
):
    try:
        replay_key = normalize_idempotency_key(idempotency_key)
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    symbol = payload.symbol.upper()
    side = payload.side.upper()
    order_type = payload.orderType.upper()
    instrument = await instrument_catalog.get(
        symbol, payload.market.upper(), payload.exchange.upper()
    )
    valid_order_types = {"MARKET", "LIMIT", "STOP", "STOP_LIMIT"}
    if (
        not instrument
        or side not in {"BUY", "SELL"}
        or order_type not in valid_order_types
    ):
        raise HTTPException(422, "주문 값이 올바르지 않습니다.")
    if order_type in {"LIMIT", "STOP_LIMIT"} and payload.limitPrice is None:
        raise HTTPException(422, "지정가를 입력하세요.")
    if order_type in {"STOP", "STOP_LIMIT"} and payload.triggerPrice is None:
        raise HTTPException(422, "감시 가격을 입력하세요.")

    fingerprint = request_fingerprint(
        {
            "symbol": symbol,
            "exchange": instrument.exchange,
            "side": side,
            "orderType": order_type,
            "quantity": payload.quantity,
            "limitPrice": payload.limitPrice,
            "triggerPrice": payload.triggerPrice,
        }
    )
    replay_query = sa.select(TradeOrder).where(
        TradeOrder.owner_id == owner, TradeOrder.idempotency_key == replay_key
    )

    async def replay_response() -> JSONResponse | None:
        existing = (await session.execute(replay_query)).scalar_one_or_none()
        if existing is None:
            return None
        if existing.request_fingerprint != fingerprint:
            raise HTTPException(409, "같은 요청 키를 다른 주문에 다시 사용할 수 없습니다.")
        receipt = order_receipt(existing, instrument.currency, replayed=True)
        if existing.status == "REJECTED":
            receipt["detail"] = existing.reject_reason or "이 주문은 이미 거절 처리되었습니다."
            return JSONResponse(status_code=409, content=receipt)
        return JSONResponse(status_code=200, content=receipt)

    if (replay := await replay_response()) is not None:
        return replay
    # Replays of orders accepted before the precision checks keep their receipt.
    _check_storage_precision(payload.quantity, payload.limitPrice, payload.triggerPrice)
    if side == "BUY":
        _check_order_lot(payload.quantity)
    _check_price_tick(instrument.currency, "지정가", payload.limitPrice)
    _check_price_tick(instrument.currency, "감시 가격", payload.triggerPrice)
    quote = await kis_market.fetch_quote(instrument)
    if not quote:
        raise HTTPException(503, "KIS 시세를 아직 수신하지 못했습니다.")
    await account(session, owner, lock=True)
    if side == "SELL":
        # A matching sell may have consumed or reserved the last shares while
        # this request waited for the wallet lock. Its receipt takes precedence.
        if (replay := await replay_response()) is not None:
            return replay
        held, reserved = await sell_capacity(session, owner, symbol, instrument.exchange)
        _check_order_lot(payload.quantity, _available_sell_quantity(held, reserved))
        _, error = sell_quantity_error(held, reserved, payload.quantity)
        if error:
            raise HTTPException(409, error)
    price = Decimal(str(quote["price"]))
    limit_price = (
        Decimal(payload.limitPrice) if payload.limitPrice is not None else None
    )
    trigger_price = (
        Decimal(payload.triggerPrice) if payload.triggerPrice is not None else None
    )
    risk = await assess_pretrade(
        session,
        owner=owner,
        side=side,
        order_type=order_type,
        quantity=payload.quantity,
        currency=instrument.currency,
        quote=quote,
        limit_price=limit_price,
        trigger_price=trigger_price,
    )
    row = TradeOrder(
        owner_id=owner,
        idempotency_key=replay_key,
        request_fingerprint=fingerprint,
        symbol=symbol,
        exchange=instrument.exchange,
        side=side,
        order_type=order_type,
        quantity=payload.quantity,
        limit_price=payload.limitPrice,
        trigger_price=payload.triggerPrice,
        status="OPEN" if risk.allowed else "REJECTED",
        risk_code=None if risk.allowed else risk.code,
        reject_reason=None if risk.allowed else risk.message,
    )
    try:
        async with session.begin_nested():
            session.add(row)
            await session.flush()
    except IntegrityError as error:
        # A concurrent retry can race the optimistic lookup. The unique key
        # resolves that race; return the winner rather than executing twice.
        if (replay := await replay_response()) is not None:
            return replay
        raise HTTPException(
            409, "동일 주문이 처리 중입니다. 잠시 후 확인하세요.",
            headers={"Retry-After": "2", "Cache-Control": "no-store"},
        ) from error

    request_id = request.state.request_id
    if not risk.allowed:
        record_audit(
            session,
            actor_id=owner,
            event_type="ORDER_RISK_REJECTED",
            entity_id=row.id,
            request_id=request_id,
            details={
                "code": risk.code,
                "reason": risk.message,
                "notional": str(risk.notional),
                "currency": instrument.currency,
            },
        )
        return JSONResponse(
            status_code=409,
            content=order_receipt(row, instrument.currency),
        )
    record_audit(
        session,
        actor_id=owner,
        event_type="ORDER_ACCEPTED",
        entity_id=row.id,
        request_id=request_id,
        details={
            "symbol": symbol,
            "exchange": instrument.exchange,
            "side": side,
            "orderType": order_type,
            "quantity": str(payload.quantity),
        },
    )

    row.status, should_execute = order_state(
        order_type,
        row.status,
        side,
        price,
        limit_price,
        trigger_price,
    )
    if should_execute:
        await execute(session, row, instrument, price, quote)
        if row.status == "REJECTED":
            detail = row.reject_reason or (
                "가상 예수금이 부족해 주문을 체결할 수 없습니다."
                if side == "BUY"
                else "보유 수량이 부족해 주문을 체결할 수 없습니다."
            )
            row.risk_code = row.risk_code or (
                "INSUFFICIENT_CASH" if side == "BUY" else "INSUFFICIENT_POSITION"
            )
            row.reject_reason = detail
            record_audit(
                session,
                actor_id=owner,
                event_type="ORDER_REJECTED",
                entity_id=row.id,
                request_id=request_id,
                details={"reason": detail, "status": row.status},
            )
            receipt = order_receipt(row, instrument.currency)
            receipt["detail"] = detail
            # Returning (instead of raising) lets the transaction commit the
            # rejected order and its audit evidence while preserving HTTP 409.
            return JSONResponse(status_code=409, content=receipt)
        record_audit(
            session,
            actor_id=owner,
            event_type="ORDER_FILLED",
            entity_id=row.id,
            request_id=request_id,
            details={"fillPrice": str(row.fill_price), "status": row.status},
        )

    return order_receipt(row, instrument.currency)


@router.post("/protections", status_code=201)
async def create_protection(
    payload: ProtectionIn,
    request: Request,
    owner: UUID = Depends(require_practice_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    _check_storage_precision(payload.quantity, payload.takeProfitPrice, payload.stopLossPrice)
    symbol = payload.symbol.upper()
    instrument = await instrument_catalog.get(
        symbol, payload.market.upper(), payload.exchange.upper()
    )
    if not instrument:
        raise HTTPException(404, "종목을 찾을 수 없습니다.")
    _check_order_lot(payload.quantity)
    _check_price_tick(instrument.currency, "익절 가격", payload.takeProfitPrice)
    _check_price_tick(instrument.currency, "손절 가격", payload.stopLossPrice)
    if payload.takeProfitPrice <= payload.stopLossPrice:
        raise HTTPException(422, "익절 가격은 손절 가격보다 높아야 합니다.")
    quote = await kis_market.fetch_quote(instrument)
    if not quote:
        raise HTTPException(503, "KIS 시세를 아직 수신하지 못했습니다.")
    current = Decimal(str(quote["price"]))
    if payload.takeProfitPrice <= current:
        raise HTTPException(422, "익절 가격은 현재가보다 높게 입력하세요.")
    if payload.stopLossPrice >= current:
        raise HTTPException(422, "손절 가격은 현재가보다 낮게 입력하세요.")
    await account(session, owner, lock=True)
    held, reserved = await sell_capacity(
        session, owner, symbol, instrument.exchange
    )
    _, error = sell_quantity_error(held, reserved, payload.quantity)
    if error:
        raise HTTPException(409, error)
    plan = ProtectionPlan(
        owner_id=owner,
        symbol=symbol,
        exchange=instrument.exchange,
        quantity=payload.quantity,
        take_profit_price=payload.takeProfitPrice,
        stop_loss_price=payload.stopLossPrice,
        status="ACTIVE",
    )
    session.add(plan)
    await session.flush()
    record_audit(
        session,
        actor_id=owner,
        event_type="PROTECTION_CREATED",
        entity_id=plan.id,
        request_id=request.state.request_id,
        details={
            "symbol": symbol,
            "exchange": instrument.exchange,
            "quantity": str(payload.quantity),
            "takeProfitPrice": str(payload.takeProfitPrice),
            "stopLossPrice": str(payload.stopLossPrice),
        },
    )
    return {
        "id": str(plan.id),
        "status": plan.status,
        "symbol": symbol,
        "quantity": float(plan.quantity),
    }


@router.delete("/protections/{plan_id}")
async def cancel_protection(
    plan_id: UUID,
    request: Request,
    owner: UUID = Depends(require_practice_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    plan = (
        await session.execute(
            sa.select(ProtectionPlan)
            .where(ProtectionPlan.id == plan_id, ProtectionPlan.owner_id == owner)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if not plan:
        raise HTTPException(404, "익절·손절 보호 설정을 찾을 수 없습니다.")
    if plan.status != "ACTIVE":
        raise HTTPException(409, "활성 상태인 보호 설정만 취소할 수 있습니다.")
    plan.status = "CANCELED"
    record_audit(
        session,
        actor_id=owner,
        event_type="PROTECTION_CANCELED",
        entity_id=plan.id,
        request_id=request.state.request_id,
        details={"status": plan.status},
    )
    return {"id": str(plan.id), "status": plan.status}


@router.delete("/orders/{order_id}")
async def cancel_order(
    order_id: UUID,
    request: Request,
    owner: UUID = Depends(require_practice_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    row = (
        await session.execute(
            sa.select(TradeOrder)
            .where(TradeOrder.id == order_id, TradeOrder.owner_id == owner)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if not row:
        raise HTTPException(404, "가상주문을 찾을 수 없습니다.")
    if row.status not in {"OPEN", "TRIGGERED"}:
        raise HTTPException(409, "대기 중인 주문만 취소할 수 있습니다.")
    row.status = "CANCELED"
    row.processed_at = datetime.now(UTC)
    record_audit(
        session,
        actor_id=owner,
        event_type="ORDER_CANCELED",
        entity_id=row.id,
        request_id=request.state.request_id,
        details={"previousStatus": "OPEN_OR_TRIGGERED", "status": row.status},
    )
    return {"id": str(row.id), "status": row.status}


@router.websocket("/ws")
async def websocket_quotes(websocket: WebSocket) -> None:
    scope, limit = _websocket_scope(websocket)
    slot = await traffic_store.acquire_connection_slot(
        scope, limit, settings.websocket_lease_seconds
    )
    if not slot:
        # 1013 tells browsers to retry later; the client applies exponential
        # backoff so a burst of tabs cannot create a reconnect storm.
        await websocket.close(code=1013, reason="실시간 시세 연결이 많습니다.")
        return
    try:
        await websocket.accept()
    except Exception:
        # A browser can navigate away during the handshake. Release the lease
        # immediately so an abandoned handshake cannot occupy a slot until TTL.
        await traffic_store.release_connection_slot(scope, slot)
        raise
    queue = quote_fanout.subscribe()
    renew_task = asyncio.create_task(
        _renew_websocket_slot(scope, slot), name="quote-websocket-lease"
    )
    try:
        while True:
            try:
                payload = await asyncio.wait_for(queue.get(), timeout=25)
            except TimeoutError:
                # Even when a market is closed, a small heartbeat keeps the
                # browser and edge aware that the socket is still healthy.
                await websocket.send_json(
                    {"type": "heartbeat", "at": datetime.now(UTC).isoformat()}
                )
                continue
            await websocket.send_text(payload)
    except WebSocketDisconnect:
        pass
    finally:
        renew_task.cancel()
        await asyncio.gather(renew_task, return_exceptions=True)
        quote_fanout.unsubscribe(queue)
        await traffic_store.release_connection_slot(scope, slot)

