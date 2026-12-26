"""Watchlists, price alerts, portfolio insights, and learning missions."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

import sqlalchemy as sa
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.identity import optional_identity, require_identity
from app.models import (
    PortfolioDailySnapshot,
    Position,
    PriceAlert,
    PushDevice,
    TradeOrder,
    TradingAccount,
    WatchlistItem,
)
from app.services.firebase_push import firebase_push
from app.services.instrument_catalog import Instrument, instrument_catalog
from app.services.kis_market import HistoryFailure, kis_market
from app.services.personal_ledger import performance_equity
from app.services.portfolio_snapshots import (
    INITIAL_KRW,
    INITIAL_USD,
    combined_return_rate,
    record_daily_snapshot,
)
from app.services.price_alerts import current_alert_price

router = APIRouter(prefix="/api/features", tags=["features"])

SEOUL = timezone(timedelta(hours=9))
ACTIVE_ALERT_LIMIT = 20
RECENT_TRIGGERED_ALERT_LIMIT = 30


class InstrumentIn(BaseModel):
    symbol: str = Field(min_length=1, max_length=12)
    market: str = Field(pattern="^(KR|US)$")
    exchange: str = Field(min_length=3, max_length=8)


class AlertIn(InstrumentIn):
    direction: str = Field(pattern="^(ABOVE|BELOW)$")
    targetPrice: Decimal = Field(gt=0, max_digits=18, decimal_places=4, allow_inf_nan=False)


class PushDeviceIn(BaseModel):
    token: str = Field(min_length=20, max_length=4096)


def return_rate(equity: Decimal, initial: Decimal) -> Decimal:
    return (equity / initial - Decimal("1")) * Decimal("100")


def alert_triggered(direction: str, current: Decimal, target: Decimal) -> bool:
    return (direction == "ABOVE" and current >= target) or (
        direction == "BELOW" and current <= target
    )


def mission_rows(
    filled_orders: int,
    limit_orders: int,
    position_count: int,
    watchlist_count: int,
    alert_count: int,
    league_joined: bool,
) -> list[dict]:
    return [
        {
            "key": "first-trade",
            "title": "첫 가상투자",
            "description": "첫 주문을 체결해 보세요",
            "progress": min(filled_orders, 1),
            "goal": 1,
        },
        {
            "key": "watchlist",
            "title": "관심종목 수집가",
            "description": "관심종목 3개를 모아보세요",
            "progress": min(watchlist_count, 3),
            "goal": 3,
        },
        {
            "key": "price-alert",
            "title": "가격 감시 시작",
            "description": "가격 알림을 만들어 보세요",
            "progress": min(alert_count, 1),
            "goal": 1,
        },
        {
            "key": "limit-order",
            "title": "계획적인 투자자",
            "description": "지정가·손절 주문을 사용해 보세요",
            "progress": min(limit_orders, 1),
            "goal": 1,
        },
        {
            "key": "diversified",
            "title": "분산투자 입문",
            "description": "서로 다른 종목 3개를 보유해 보세요",
            "progress": min(position_count, 3),
            "goal": 3,
        },
        {
            "key": "league",
            "title": "리그 데뷔",
            "description": "수익률 리그에 참여해 보세요",
            "progress": 1 if league_joined else 0,
            "goal": 1,
        },
    ]


async def _instrument(payload: InstrumentIn) -> Instrument:
    instrument = await instrument_catalog.get(
        payload.symbol.upper(),
        payload.market.upper(),
        payload.exchange.upper(),
    )
    if not instrument:
        raise HTTPException(404, "종목을 찾을 수 없습니다.")
    return instrument


async def _quote(instrument: Instrument) -> dict | None:
    cached = kis_market.quote(instrument.symbol, instrument.market, instrument.exchange)
    if cached:
        return cached
    await kis_market.watch(instrument)
    return None


async def _equity(
    session: AsyncSession, owner: UUID
) -> tuple[Decimal, Decimal, list[dict], dict]:
    wallet = await session.get(TradingAccount, owner)
    equity = {
        "KRW": Decimal(wallet.cash_krw) if wallet else INITIAL_KRW,
        "USD": Decimal(wallet.cash) if wallet else INITIAL_USD,
    }
    positions = (
        (
            await session.execute(
                sa.select(Position).where(
                    Position.owner_id == owner,
                    Position.quantity > 0,
                )
            )
        )
        .scalars()
        .all()
    )
    allocations = []
    estimated_positions = 0
    unavailable_positions = 0
    for position in positions:
        instrument = await instrument_catalog.get(
            position.symbol, exchange=position.exchange
        )
        if not instrument:
            unavailable_positions += 1
            continue
        quote = await _quote(instrument)
        has_quote = bool(quote and quote.get("price") is not None)
        if not has_quote:
            estimated_positions += 1
        price = (
            Decimal(str(quote["price"]))
            if has_quote
            else Decimal(position.average_price)
        )
        value = Decimal(position.quantity) * price
        equity[instrument.currency] += value
        allocations.append(
            {
                "symbol": position.symbol,
                "name": instrument.name,
                "market": instrument.market,
                "currency": instrument.currency,
                "value": float(value),
                "valuationBasis": "QUOTE" if has_quote else "COST",
            }
        )
    return equity["KRW"], equity["USD"], allocations, {
        "valuationComplete": estimated_positions == 0 and unavailable_positions == 0,
        "estimatedPositions": estimated_positions,
        "unavailablePositions": unavailable_positions,
    }


async def _evaluate_alerts(session: AsyncSession, owner: UUID) -> list[PriceAlert]:
    # Old active alerts must not disappear behind newer reached-price history.
    alerts = (
        (
            await session.execute(
                sa.select(PriceAlert)
                .where(PriceAlert.owner_id == owner, PriceAlert.status == "ACTIVE")
                .order_by(PriceAlert.created_at.desc(), PriceAlert.id.desc())
                .limit(ACTIVE_ALERT_LIMIT)
            )
        )
        .scalars()
        .all()
    )
    for alert in alerts:
        if alert.status != "ACTIVE":
            continue
        instrument = await instrument_catalog.get(alert.symbol, exchange=alert.exchange)
        if not instrument:
            continue
        quote = await _quote(instrument)
        current = current_alert_price(quote)
        if current is not None and alert_triggered(
            alert.direction,
            current,
            Decimal(alert.target_price),
        ):
            alert.status = "TRIGGERED"
            alert.triggered_at = datetime.now(UTC)
    recent_triggered = (
        (
            await session.execute(
                sa.select(PriceAlert)
                .where(PriceAlert.owner_id == owner, PriceAlert.status == "TRIGGERED")
                .order_by(PriceAlert.triggered_at.desc(), PriceAlert.id.desc())
                .limit(RECENT_TRIGGERED_ALERT_LIMIT)
            )
        )
        .scalars()
        .all()
    )
    return [item for item in alerts if item.status == "ACTIVE"] + recent_triggered


async def _alert_scope(session: AsyncSession, owner: UUID, alerts: list[PriceAlert]):
    counts = dict(
        (
            await session.execute(
                sa.select(PriceAlert.status, sa.func.count())
                .where(PriceAlert.owner_id == owner)
                .group_by(PriceAlert.status)
            )
        ).all()
    )
    unread = await session.scalar(
        sa.select(sa.func.count()).where(
            PriceAlert.owner_id == owner,
            PriceAlert.status == "TRIGGERED",
            PriceAlert.read_at.is_(None),
        )
    )
    active_count = counts.get("ACTIVE", 0)
    triggered_count = counts.get("TRIGGERED", 0)
    return {
        "activeLimit": ACTIVE_ALERT_LIMIT,
        "recentTriggeredLimit": RECENT_TRIGGERED_ALERT_LIMIT,
        "activeCount": active_count,
        "triggeredCount": triggered_count,
        "activeHasMore": active_count > sum(item.status == "ACTIVE" for item in alerts),
        "triggeredHasMore": triggered_count > sum(item.status == "TRIGGERED" for item in alerts),
    }, int(unread or 0)


def _alert_view(item: PriceAlert, instrument: Instrument | None, quote: dict | None):
    # A delisted/missing catalog item must remain identifiable and removable.
    market = instrument.market if instrument else (
        "KR" if item.exchange in {"KRX", "NXT"}
        else "US" if item.exchange in {"NAS", "NYS", "AMS"} else None
    )
    return {
        "id": str(item.id),
        "symbol": item.symbol,
        "name": instrument.name if instrument else item.symbol,
        "market": market,
        "exchange": item.exchange,
        "currency": instrument.currency if instrument else (
            "KRW" if market == "KR" else "USD" if market == "US" else None
        ),
        "direction": item.direction,
        "targetPrice": float(item.target_price),
        "currentPrice": quote.get("price") if quote else None,
        "status": item.status,
        "read": item.read_at is not None,
        "triggeredAt": item.triggered_at.isoformat() if item.triggered_at else None,
    }


@router.get("/dashboard")
async def dashboard(
    owner: UUID | None = Depends(optional_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    if not owner:
        return {
            "authenticated": False,
            "watchlist": [],
            "alerts": [],
            "unreadAlerts": 0,
            "push": {"configured": firebase_push.configured, "deviceCount": 0},
            "report": None,
            "missions": [],
        }

    watchlist = (
        (
            await session.execute(
                sa.select(WatchlistItem)
                .where(WatchlistItem.owner_id == owner)
                .order_by(WatchlistItem.created_at.desc())
                .limit(30)
            )
        )
        .scalars()
        .all()
    )
    watchlist_rows = []
    for item in watchlist:
        instrument = await instrument_catalog.get(item.symbol, exchange=item.exchange)
        if not instrument:
            continue
        quote = await _quote(instrument)
        watchlist_rows.append(
            {
                "id": str(item.id),
                "symbol": item.symbol,
                "name": instrument.name,
                "market": instrument.market,
                "currency": instrument.currency,
                "exchange": item.exchange,
                "price": quote.get("price") if quote else None,
                "changePercent": quote.get("changePercent") if quote else None,
            }
        )

    alerts = await _evaluate_alerts(session, owner)
    alert_scope, unread_alerts = await _alert_scope(session, owner, alerts)
    alert_rows = []
    for item in alerts:
        instrument = await instrument_catalog.get(item.symbol, exchange=item.exchange)
        quote = await _quote(instrument) if instrument else None
        alert_rows.append(_alert_view(item, instrument, quote))

    equity_krw, equity_usd, allocations, valuation = await _equity(session, owner)
    orders = (
        (
            await session.execute(
                sa.select(TradeOrder).where(TradeOrder.owner_id == owner)
            )
        )
        .scalars()
        .all()
    )
    filled = [order for order in orders if order.status == "FILLED"]
    realized_values = [
        Decimal(order.realized_pnl)
        for order in filled
        if order.realized_pnl is not None
    ]
    realized = {"KRW": Decimal("0"), "USD": Decimal("0")}
    total_costs = {"KRW": Decimal("0"), "USD": Decimal("0")}
    for order in filled:
        instrument = await instrument_catalog.get(order.symbol, exchange=order.exchange)
        if not instrument:
            continue
        currency = instrument.currency
        total_costs[currency] += Decimal(order.fee) + Decimal(order.tax)
        if order.realized_pnl is not None:
            realized[currency] += Decimal(order.realized_pnl)
    performance_krw, performance_usd = await performance_equity(session, owner, equity_krw, equity_usd)
    combined = combined_return_rate(performance_krw, performance_usd)
    if valuation["valuationComplete"]:
        await record_daily_snapshot(session, owner, equity_krw, equity_usd)
    history = (
        (
            await session.execute(
                sa.select(PortfolioDailySnapshot)
                .where(PortfolioDailySnapshot.owner_id == owner)
                .order_by(PortfolioDailySnapshot.snapshot_date.desc())
                .limit(30)
            )
        )
        .scalars()
        .all()
    )
    history.reverse()

    from app.models import LeagueParticipant

    league_joined = bool(
        await session.scalar(
            sa.select(LeagueParticipant.id).where(
                LeagueParticipant.owner_id == owner,
                LeagueParticipant.active.is_(True),
            )
        )
    )
    active_positions = sum(1 for item in allocations if item["value"] > 0)
    missions = mission_rows(
        len(filled),
        sum(
            1 for order in orders if order.order_type in {"LIMIT", "STOP", "STOP_LIMIT"}
        ),
        active_positions,
        len(watchlist_rows),
        len(alert_rows),
        league_joined,
    )

    return {
        "authenticated": True,
        "watchlist": watchlist_rows,
        "alerts": alert_rows,
        "alertScope": alert_scope,
        "unreadAlerts": unread_alerts,
        "push": {
            "configured": firebase_push.configured,
            "deviceCount": int(
                await session.scalar(
                    sa.select(sa.func.count()).where(
                        PushDevice.owner_id == owner,
                        PushDevice.enabled.is_(True),
                    )
                )
                or 0
            ),
        },
        "report": {
            **valuation,
            "equity": {"KRW": float(equity_krw), "USD": float(equity_usd)},
            "returnRate": {
                "KRW": float(return_rate(performance_krw, INITIAL_KRW)),
                "USD": float(return_rate(performance_usd, INITIAL_USD)),
                "basis": "통화별 최초 지급 금액 기준 · 가상 환전의 통화 이동 금액 제외",
                "combined": float(combined),
            },
            "tradeCount": len(filled),
            "realizedPnl": {
                "KRW": float(realized["KRW"]),
                "USD": float(realized["USD"]),
            },
            "winRate": (
                sum(1 for value in realized_values if value > 0)
                / len(realized_values)
                * 100
                if realized_values
                else 0
            ),
            "totalCosts": {
                "KRW": float(total_costs["KRW"]),
                "USD": float(total_costs["USD"]),
            },
            "allocations": allocations,
            "history": [
                {
                    "date": row.snapshot_date.isoformat(),
                    "returnRate": float(row.return_rate),
                }
                for row in history
            ],
        },
        "missions": [
            {
                **mission,
                "completed": mission["progress"] >= mission["goal"],
            }
            for mission in missions
        ],
    }


@router.get("/news")
async def news(
    response: Response,
    symbol: str = Query(min_length=1, max_length=12),
    market: str = Query(pattern="^(KR|US)$"),
    exchange: str = Query(min_length=3, max_length=8),
) -> dict:
    instrument = await instrument_catalog.get(
        symbol.upper(), market.upper(), exchange.upper()
    )
    if not instrument:
        raise HTTPException(404, "종목을 찾을 수 없습니다.")
    items = await kis_market.news_titles(instrument)
    # News is public and refreshed every five minutes by KIS. Let the edge
    # serve a short-lived response while stale requests revalidate in the
    # background instead of making every visitor wait on the same upstream.
    response.headers["Cache-Control"] = (
        "public, max-age=30, s-maxage=300, stale-while-revalidate=600"
    )
    return {
        "symbol": instrument.symbol,
        "name": instrument.name,
        "source": "한국투자증권 KIS Open API",
        "refreshedAt": datetime.now(UTC).isoformat(),
        "items": items,
    }


@router.get("/history")
async def history(
    response: Response,
    symbol: str = Query(min_length=1, max_length=12),
    market: str = Query(pattern="^(KR|US)$"),
    exchange: str = Query(min_length=3, max_length=8),
) -> dict:
    # An exact known ID (including the built-in featured list) needs no
    # download of other exchanges' masters to display its daily candles.
    instrument = instrument_catalog.get_cached(symbol, market, exchange)
    if not instrument:
        instrument = await instrument_catalog.get(
            symbol.upper(), market.upper(), exchange.upper()
        )
    if not instrument:
        raise HTTPException(404, "종목을 찾을 수 없습니다.")
    items = await kis_market.daily_history_result(instrument)
    if isinstance(items, HistoryFailure):
        raise HTTPException(
            status_code=503 if items is HistoryFailure.UNAVAILABLE else 502,
            detail="일별 시세를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.",
            headers={"Cache-Control": "no-store", "Retry-After": "5"},
        )
    # A domestic range advances at Seoul midnight, even when an edge cache
    # received the previous response only seconds earlier.
    if not items:
        cache = "no-store"
    elif instrument.market == "KR":
        now = datetime.now(SEOUL)
        midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        ttl = min(3600, int((midnight - now).total_seconds()))
        cache = f"public, max-age={min(300, ttl)}, s-maxage={ttl}, must-revalidate" if ttl else "no-store"
    else:
        cache = "public, max-age=300, s-maxage=3600, stale-while-revalidate=3600"
    response.headers["Cache-Control"] = cache
    return {
        "symbol": instrument.symbol,
        "name": instrument.name,
        "market": instrument.market,
        "currency": instrument.currency,
        "exchange": instrument.exchange,
        "source": "한국투자증권 KIS Open API",
        "items": items,
    }


@router.post("/watchlist", status_code=201)
async def add_watchlist(
    payload: InstrumentIn,
    owner: UUID = Depends(require_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    instrument = await _instrument(payload)
    from app.personal_models import SavedItem
    from app.routes.trading import account
    await account(session, owner, lock=True)
    saved = await session.get(SavedItem, (owner, "FAVORITE", instrument.id))
    if saved:
        saved.data, saved.deleted, saved.version, saved.updated_at = instrument.public(), False, saved.version + 1, datetime.now(UTC)
    existing = await session.scalar(
        sa.select(WatchlistItem).where(
            WatchlistItem.owner_id == owner,
            WatchlistItem.symbol == instrument.symbol,
            WatchlistItem.exchange == instrument.exchange,
        )
    )
    if existing:
        return {"id": str(existing.id), "added": False}
    count = await session.scalar(
        sa.select(sa.func.count()).where(WatchlistItem.owner_id == owner)
    )
    if (count or 0) >= 50:
        raise HTTPException(409, "관심종목은 최대 50개까지 저장할 수 있습니다.")
    row = WatchlistItem(
        owner_id=owner,
        symbol=instrument.symbol,
        exchange=instrument.exchange,
    )
    session.add(row)
    await session.flush()
    await kis_market.watch(instrument)
    return {"id": str(row.id), "added": True}


@router.delete("/watchlist/{item_id}")
async def remove_watchlist(
    item_id: UUID,
    owner: UUID = Depends(require_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    from app.personal_models import SavedItem
    from app.routes.trading import account
    await account(session, owner, lock=True)
    row = await session.scalar(
        sa.select(WatchlistItem).where(
            WatchlistItem.id == item_id,
            WatchlistItem.owner_id == owner,
        )
    )
    if not row:
        raise HTTPException(404, "관심종목을 찾을 수 없습니다.")
    instrument = await instrument_catalog.get(row.symbol, exchange=row.exchange)
    if instrument:
        saved = await session.get(SavedItem, (owner, "FAVORITE", instrument.id))
        if saved:
            saved.deleted, saved.version, saved.updated_at = True, saved.version + 1, datetime.now(UTC)
    await session.delete(row)
    return {"removed": True}


@router.post("/alerts", status_code=201)
async def create_alert(
    payload: AlertIn,
    owner: UUID = Depends(require_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    from app.routes.trading import account

    instrument = await _instrument(payload)
    # Serialize this owner's create/count/dedup, including uncertain client retries.
    await account(session, owner, lock=True)
    existing = await session.scalar(
        sa.select(PriceAlert).where(
            PriceAlert.owner_id == owner,
            PriceAlert.symbol == instrument.symbol,
            PriceAlert.exchange == instrument.exchange,
            PriceAlert.direction == payload.direction,
            PriceAlert.target_price == payload.targetPrice,
            PriceAlert.status == "ACTIVE",
        )
    )
    if existing:
        return {"id": str(existing.id), "status": existing.status}
    count = await session.scalar(
        sa.select(sa.func.count()).where(
            PriceAlert.owner_id == owner,
            PriceAlert.status == "ACTIVE",
        )
    )
    if (count or 0) >= 20:
        raise HTTPException(409, "활성 가격 알림은 최대 20개까지 만들 수 있습니다.")
    row = PriceAlert(
        owner_id=owner,
        symbol=instrument.symbol,
        exchange=instrument.exchange,
        direction=payload.direction,
        target_price=payload.targetPrice,
    )
    session.add(row)
    await session.flush()
    await kis_market.watch(instrument)
    return {"id": str(row.id), "status": row.status}


@router.post("/alerts/read")
async def read_alerts(
    owner: UUID = Depends(require_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    result = await session.execute(
        sa.update(PriceAlert)
        .where(
            PriceAlert.owner_id == owner,
            PriceAlert.status == "TRIGGERED",
            PriceAlert.read_at.is_(None),
        )
        .values(read_at=datetime.now(UTC))
    )
    return {"read": result.rowcount or 0}


@router.delete("/alerts/{alert_id}")
async def delete_alert(
    alert_id: UUID,
    owner: UUID = Depends(require_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    row = await session.scalar(
        sa.select(PriceAlert).where(
            PriceAlert.id == alert_id,
            PriceAlert.owner_id == owner,
        )
    )
    if not row:
        raise HTTPException(404, "가격 알림을 찾을 수 없습니다.")
    await session.delete(row)
    return {"removed": True}


@router.post("/push/devices")
async def register_push_device(
    payload: PushDeviceIn,
    request: Request,
    owner: UUID = Depends(require_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    if not firebase_push.configured:
        raise HTTPException(503, "푸시 알림 설정을 준비하고 있습니다.")
    now = datetime.now(UTC)
    row = await session.scalar(
        sa.select(PushDevice).where(PushDevice.token == payload.token)
    )
    if row:
        row.owner_id = owner
        row.enabled = True
        row.last_seen_at = now
        row.user_agent = (request.headers.get("user-agent") or "")[:255] or None
        return {"registered": True}

    device_count = await session.scalar(
        sa.select(sa.func.count()).where(
            PushDevice.owner_id == owner,
            PushDevice.enabled.is_(True),
        )
    )
    if (device_count or 0) >= 10:
        raise HTTPException(409, "푸시 알림 기기는 최대 10개까지 등록할 수 있습니다.")
    session.add(
        PushDevice(
            owner_id=owner,
            token=payload.token,
            user_agent=(request.headers.get("user-agent") or "")[:255] or None,
            last_seen_at=now,
        )
    )
    return {"registered": True}


@router.post("/push/devices/remove")
async def remove_push_device(
    payload: PushDeviceIn,
    owner: UUID = Depends(require_identity),
    session: AsyncSession = Depends(get_session),
) -> dict:
    result = await session.execute(
        sa.delete(PushDevice).where(
            PushDevice.owner_id == owner,
            PushDevice.token == payload.token,
        )
    )
    return {"removed": bool(result.rowcount)}

