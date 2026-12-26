from __future__ import annotations

import asyncio
import json
import logging
import math
import re
from collections import OrderedDict
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from enum import Enum, auto

import httpx
import websockets

from app.core.config import settings
from app.core.traffic import traffic_store
from app.services.instrument_catalog import (
    TOP_INSTRUMENTS,
    Instrument,
    instrument_catalog,
)
from app.services.quote_basis import daily_basis, newer_quote, number, provider_clock
from app.services.us_market_index import parse_dow_index
from app.services.us_quote_details import normalize_us_details

logger = logging.getLogger(__name__)
TOP_IDS = {item.id for item in TOP_INSTRUMENTS}
MAX_DYNAMIC_SUBSCRIPTIONS = 20
REST_LOCK_TIMEOUT_SECONDS = 3.0
FEATURED_SNAPSHOT_TTL_SECONDS = 86400 * 7
DOMESTIC_REST_MARKET = "UN"
DOMESTIC_STREAM_TR_ID = "H0UNCNT0"
SEOUL = timezone(timedelta(hours=9))

# KIS H0UNCNT0 and HDFSCNT0 record sizes. A frame can contain multiple trades.
STREAM_RECORD_SIZE = {DOMESTIC_STREAM_TR_ID: 47, "HDFSCNT0": 26}


def _number(value: object, default: Decimal = Decimal("0")) -> Decimal:
    try:
        return Decimal(str(value or "0").replace(",", ""))
    except (InvalidOperation, ValueError):
        return default


class HistoryFailure(Enum):
    UNAVAILABLE = auto()
    BAD_RESPONSE = auto()


def _history_end(instrument: Instrument, now: datetime) -> date | None:
    # Domestic requests exclude the trading day still in progress. A blank
    # overseas BYMD already selects the provider's latest completed session.
    if instrument.market == "KR":
        return now.astimezone(SEOUL).date() - timedelta(days=1)
    return None


HISTORY_FIELDS = ("date", "open", "high", "low", "close", "volume")
HISTORY_SOURCE_FIELDS = {
    "KR": ("stck_bsop_date", "stck_oprc", "stck_hgpr", "stck_lwpr", "stck_clpr", "acml_vol"),
    "US": ("xymd", "open", "high", "low", "clos", "tvol"),
}


def _history_rows(rows: object, today: date, *, market: str | None = None) -> list[dict]:
    """Validate the complete series before publishing any part of it."""
    if not isinstance(rows, list):
        raise ValueError("Missing history list")
    fields = HISTORY_SOURCE_FIELDS[market] if market else HISTORY_FIELDS
    days = set()
    result = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("Invalid history row")
        day = row.get(fields[0])
        if (
            not isinstance(day, str) or not re.fullmatch(r"[0-9]{8}", day)
            or date.fromisoformat(day) > today or day in days
        ):
            raise ValueError("Invalid or duplicate history date")
        days.add(day)
        candle = {"date": day}
        for key, source in zip(HISTORY_FIELDS[1:], fields[1:], strict=True):
            value = row.get(source)
            if key == "volume" and (value is None or isinstance(value, str) and not value.strip()):
                # Absence of a volume observation is different from zero traded.
                candle[key] = None
                continue
            if source not in row:
                value = 0
            if market and isinstance(value, str):
                value = value.strip() or "0"
                if not re.fullmatch(r"\+?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(?:\.[0-9]+)?", value):
                    raise ValueError("Invalid history number format")
                value = value.replace(",", "")
            elif type(value) not in (int, float):
                raise ValueError("Invalid history value")
            number = float(value)
            if not math.isfinite(number) or number < 0 or (key == "close" and number == 0):
                raise ValueError("Invalid history value")
            candle[key] = number
        result.append(candle)
    result.sort(key=lambda item: item["date"])
    return result[-80:]


def parse_kospi_payload(payload: dict, now: datetime | None = None) -> dict:
    """Normalize KIS daily index output for the public chart API."""
    output = payload.get("output1") or {}
    rows = payload.get("output2") or []
    points = [
        {
            "date": (
                f"{date[0:4]}-{date[4:6]}-{date[6:8]}"
                if len(date := str(row.get("stck_bsop_date") or "")) == 8
                else date
            ),
            "open": float(_number(row.get("bstp_nmix_oprc"))),
            "high": float(_number(row.get("bstp_nmix_hgpr"))),
            "low": float(_number(row.get("bstp_nmix_lwpr"))),
            "close": float(_number(row.get("bstp_nmix_prpr"))),
            "volume": float(_number(row.get("acml_vol"))),
        }
        for row in rows
        if row.get("stck_bsop_date") and _number(row.get("bstp_nmix_prpr")) > 0
    ]
    points.sort(key=lambda item: item["date"])
    points = points[-30:]
    value = float(_number(output.get("bstp_nmix_prpr")))
    if value <= 0 and points:
        value = points[-1]["close"]
    return {
        "name": "KOSPI",
        "marketName": output.get("hts_kor_isnm") or "코스피",
        "value": value,
        "change": float(_number(output.get("bstp_nmix_prdy_vrss"))),
        "changePercent": float(_number(output.get("bstp_nmix_prdy_ctrt"))),
        "previousClose": float(_number(output.get("prdy_nmix"))),
        "asOf": (now or datetime.now(UTC)).isoformat(),
        "source": "한국투자증권 KIS Open API",
        "points": points,
    }


class KISMarket:
    def __init__(self) -> None:
        self._quotes: dict[str, dict] = {}
        self._watched: OrderedDict[str, Instrument] = OrderedDict(
            (item.id, item) for item in TOP_INSTRUMENTS
        )
        self._dynamic: OrderedDict[str, Instrument] = OrderedDict()
        self._access_token: str | None = None
        self._access_expires_at = 0.0
        self._stop = asyncio.Event()
        self._task: asyncio.Task | None = None
        self._snapshot_task: asyncio.Task | None = None
        self._featured_refresh_task: asyncio.Task | None = None
        self._next_featured_refresh_at = 0.0
        self._collector_token: str | None = None
        self._collector_renew_task: asyncio.Task | None = None
        self._http: httpx.AsyncClient | None = None
        self._socket = None
        self._send_lock = asyncio.Lock()
        self._rest_lock = asyncio.Lock()
        self._history_lock = asyncio.Lock()
        self._token_lock = asyncio.Lock()
        self._last_rest_call = 0.0
        self._news_cache: dict[str, tuple[datetime, list[dict]]] = {}
        self._history_cache: dict[str, tuple[datetime, list[dict]]] = {}
        self._history_loads: dict[
            str, tuple[date | None, asyncio.Task[list[dict] | HistoryFailure]]
        ] = {}
        self._index_cache: tuple[datetime, dict] | None = None
        self._dow_cache: tuple[datetime, dict] | None = None
        self._dow_lock = asyncio.Lock()
        self.connected = False
        self.last_error: str | None = None

    @property
    def configured(self) -> bool:
        return bool(settings.kis_app_key and settings.kis_app_secret)

    @property
    def rest_base(self) -> str:
        return (
            "https://openapi.koreainvestment.com:9443"
            if settings.kis_env == "real"
            else "https://openapivts.koreainvestment.com:29443"
        )

    @property
    def ws_url(self) -> str:
        return (
            "ws://ops.koreainvestment.com:21000"
            if settings.kis_env == "real"
            else "ws://ops.koreainvestment.com:31000"
        )

    def start(self) -> None:
        if self.configured and (self._task is None or self._task.done()):
            self._stop.clear()
            if self._http is None:
                self._http = httpx.AsyncClient(
                    timeout=httpx.Timeout(15, connect=5),
                    limits=httpx.Limits(max_connections=30, max_keepalive_connections=15),
                )
            self._task = asyncio.create_task(self._run(), name="kis-market-stream")
            self._snapshot_task = asyncio.create_task(
                self._persist_snapshots(), name="kis-market-snapshot"
            )

    async def stop(self) -> None:
        self._stop.set()
        if self._task:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        if self._snapshot_task:
            self._snapshot_task.cancel()
            await asyncio.gather(self._snapshot_task, return_exceptions=True)
        if self._featured_refresh_task:
            self._featured_refresh_task.cancel()
            await asyncio.gather(self._featured_refresh_task, return_exceptions=True)
            self._featured_refresh_task = None
        if self._collector_renew_task:
            self._collector_renew_task.cancel()
            await asyncio.gather(self._collector_renew_task, return_exceptions=True)
            self._collector_renew_task = None
        if self._collector_token:
            await traffic_store.release_lock("market:collector", self._collector_token)
            self._collector_token = None
        self._task = None
        self._snapshot_task = None
        if self._http:
            await self._http.aclose()
            self._http = None

    def snapshot(self, *, top_only: bool = False) -> list[dict]:
        instruments = TOP_INSTRUMENTS if top_only else self._watched.values()
        return [
            self._quotes[item.id].copy()
            for item in instruments
            if item.id in self._quotes
        ]

    async def shared_snapshot(self, *, top_only: bool = False) -> list[dict]:
        """Return local ticks or restore the last healthy snapshot from Redis."""
        local = self.snapshot(top_only=top_only)
        if local and self.connected and self._socket is not None:
            return local
        cached = await traffic_store.get_json("market:quotes:top")
        if not isinstance(cached, list):
            self.schedule_featured_refresh()
            return local
        for row in cached:
            if not isinstance(row, dict) or not isinstance(row.get("id"), str):
                continue
            key = row["id"]
            if key in self._watched and newer_quote(row, self._quotes.get(key)):
                self._quotes[key] = {**row, "quoteCache": "FEATURED"}
        # API replicas may intentionally not run the collector process. Use
        # the worker's fresh Redis snapshot as the connection signal so the
        # browser does not show a false "connecting" state after scale-out.
        fresh_rows = []
        for row in cached:
            try:
                age = datetime.now(UTC) - datetime.fromisoformat(row["asOf"])
                if 0 <= age.total_seconds() <= settings.market_data_max_age_seconds * 2:
                    fresh_rows.append(row)
            except (KeyError, TypeError, ValueError):
                continue
        self.connected = bool(fresh_rows)
        if self.connected:
            self.last_error = None
        result = self.snapshot(top_only=top_only)
        if len(cached) < len(TOP_INSTRUMENTS) or not fresh_rows:
            self.schedule_featured_refresh()
        return result

    def schedule_featured_refresh(self) -> None:
        """Warm a missing featured snapshot even when the worker is scaled to zero."""
        if not self.configured or self._stop.is_set():
            return
        now = asyncio.get_running_loop().time()
        if now < self._next_featured_refresh_at:
            return
        self._next_featured_refresh_at = now + 60
        if self._featured_refresh_task and not self._featured_refresh_task.done():
            return
        self._featured_refresh_task = asyncio.create_task(
            self._refresh_featured_on_demand(), name="kis-featured-on-demand"
        )

    async def _refresh_featured_on_demand(self) -> None:
        token = await traffic_store.acquire_lock("market:featured:refresh", 120)
        if not token:
            return
        try:
            if await traffic_store.get_json("market:featured:refresh:cooldown"):
                return
            await traffic_store.set_json("market:featured:refresh:cooldown", True, 300)
            for instrument in TOP_INSTRUMENTS:
                if self._stop.is_set():
                    return
                try:
                    await self._fetch_rest(instrument)
                except Exception as exc:
                    logger.info("KIS featured refresh failed for %s: %s", instrument.id, exc)
                rows = self.snapshot(top_only=True)
                if rows:
                    await traffic_store.set_json(
                        "market:quotes:top", rows, FEATURED_SNAPSHOT_TTL_SECONDS
                    )
        finally:
            await traffic_store.release_lock("market:featured:refresh", token)

    def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            self._http = httpx.AsyncClient(
                timeout=httpx.Timeout(15, connect=5),
                limits=httpx.Limits(max_connections=30, max_keepalive_connections=15),
            )
        return self._http

    @asynccontextmanager
    async def _rest_slot(self):
        """Acquire the shared REST slot without queueing a request forever."""

        try:
            await asyncio.wait_for(
                self._rest_lock.acquire(), timeout=REST_LOCK_TIMEOUT_SECONDS
            )
        except TimeoutError as exc:
            raise TimeoutError("KIS REST slot is busy") from exc
        try:
            yield
        finally:
            self._rest_lock.release()

    async def _persist_snapshots(self) -> None:
        while not self._stop.is_set():
            rows = self.snapshot(top_only=True)
            if rows and self._collector_token:
                await traffic_store.set_json(
                    "market:quotes:top", rows, FEATURED_SNAPSHOT_TTL_SECONDS
                )
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=2)
            except TimeoutError:
                pass

    def quote(
        self, symbol: str, market: str | None = None, exchange: str | None = None
    ) -> dict | None:
        instrument = instrument_catalog.get_cached(symbol, market, exchange)
        if not instrument:
            return None
        quote = self._quotes.get(instrument.id)
        return quote.copy() if quote else None

    def status(self) -> dict:
        return {
            "configured": self.configured,
            "connected": self.connected,
            "source": "한국투자증권 KIS Open API",
            "domesticVenue": "KRX+NXT 통합",
            "domesticMarketCode": DOMESTIC_REST_MARKET,
            "quoteCount": len(self._quotes),
            "catalogCount": instrument_catalog.count,
            "lastError": self.last_error or instrument_catalog.last_error,
            "collectorLeader": self._collector_token is not None,
        }

    async def fetch_quote(self, instrument: Instrument) -> dict | None:
        await self.watch(instrument)
        cached = self._quotes.get(instrument.id)
        if cached:
            try:
                age = datetime.now(UTC) - datetime.fromisoformat(cached["asOf"])
                if 0 <= age.total_seconds() < 5:
                    return {**cached, "quoteCache": "MEMORY"}
            except (KeyError, ValueError, TypeError):
                pass
        cache_key = f"market:quote:{instrument.id}"

        async def refresh() -> dict | None:
            before = self._quotes.get(instrument.id)
            await self._fetch_rest(instrument)
            fresh = self._quotes.get(instrument.id)
            # A failed REST response must not re-cache the expired quote as fresh.
            return fresh.copy() if fresh and fresh is not before else None

        try:
            shared = await asyncio.wait_for(
                traffic_store.get_or_set(
                    cache_key, 5, refresh
                ),
                timeout=max(1.0, settings.market_data_request_timeout_seconds),
            )
        except TimeoutError:
            # A saturated or unavailable KIS upstream should become a fast
            # 503 at the route boundary, not a request that consumes a worker
            # until the proxy times out. Existing cached ticks remain visible
            # through shared_snapshot and the next request can retry.
            self.last_error = "KIS 시세 응답 지연"
            logger.info("KIS quote request timed out for %s", instrument.id)
            return None
        current = self._quotes.get(instrument.id)
        if isinstance(shared, dict) and shared.get("id") == instrument.id:
            if newer_quote(shared, current):
                self._quotes[instrument.id] = {**shared, "quoteCache": "SHARED"}
                return self._quotes[instrument.id].copy()
        if current and current is not cached:
            return current.copy()
        return None

    async def us_quote_details(self, instrument: Instrument) -> dict | None:
        if instrument.market != "US" or not self.configured:
            return None

        async def fetch_details() -> dict:
            async with self._rest_slot():
                await self._rate_limit_rest()
                token = await self._token()
                response = await self._client().get(
                    f"{self.rest_base}/uapi/overseas-price/v1/quotations/price-detail",
                    headers=self._headers(token, "HHDFS76200200"),
                    params={"AUTH": "", "EXCD": instrument.exchange, "SYMB": instrument.symbol},
                )
                data = response.json()
                if not response.is_success or not isinstance(data, dict) or data.get("rt_cd") != "0" or not isinstance(data.get("output"), dict):
                    raise ValueError("KIS US detail unavailable")
                return normalize_us_details(data["output"], instrument.symbol, instrument.exchange)

        try:
            return await asyncio.wait_for(
                traffic_store.get_or_set(f"market:us-details:v1:{instrument.id}", 120, fetch_details),
                timeout=6,
            )
        except (TimeoutError, ValueError, httpx.HTTPError):
            # Optional data never prevents the existing quote/order path.
            logger.info("US detail unavailable for %s", instrument.id)
            return None

    async def watch(self, instrument: Instrument) -> None:
        if instrument.id in self._watched:
            if instrument.id in self._dynamic:
                self._dynamic.move_to_end(instrument.id)
            return
        if len(self._dynamic) >= MAX_DYNAMIC_SUBSCRIPTIONS:
            old_id, old = self._dynamic.popitem(last=False)
            self._watched.pop(old_id, None)
            if self._socket:
                await self._send_subscription(old, "2")
        self._dynamic[instrument.id] = instrument
        self._watched[instrument.id] = instrument
        if self._socket:
            await self._send_subscription(instrument, "1")

    async def news_titles(self, instrument: Instrument) -> list[dict]:
        cached = self._news_cache.get(instrument.id)
        now = datetime.now(UTC)
        if cached and (now - cached[0]).total_seconds() < 300:
            return [item.copy() for item in cached[1]]
        shared = await traffic_store.get_json(f"market:news:{instrument.id}")
        if shared:
            self._news_cache[instrument.id] = (now, shared)
            return [item.copy() for item in shared]
        if not self.configured:
            return []

        try:
            async with self._rest_slot():
                await self._rate_limit_rest()
                token = await self._token()
                # Reuse the long-lived KIS client so a burst of public news
                # requests does not create and tear down a TCP pool per call.
                client = self._client()
                if instrument.market == "KR":
                    response = await client.get(
                        (
                            f"{self.rest_base}/uapi/domestic-stock/v1/"
                            "quotations/news-title"
                        ),
                        headers=self._headers(token, "FHKST01011800"),
                        params={
                            "FID_NEWS_OFER_ENTP_CODE": "",
                            "FID_COND_MRKT_CLS_CODE": "",
                            "FID_INPUT_ISCD": instrument.symbol,
                            "FID_TITL_CNTT": "",
                            "FID_INPUT_DATE_1": "",
                            "FID_INPUT_HOUR_1": "",
                            "FID_RANK_SORT_CLS_CODE": "",
                            "FID_INPUT_SRNO": "",
                        },
                    )
                    payload = response.json()
                    rows = payload.get("output") or payload.get("output1") or []
                    result = [
                        {
                            "id": (
                                row.get("cntt_usiq_srno")
                                or f"{row.get('data_dt')}:{row.get('data_tm')}"
                            ),
                            "title": row.get("hts_pbnt_titl_cntt"),
                            "source": row.get("dorg") or "KIS",
                            "date": row.get("data_dt"),
                            "time": row.get("data_tm"),
                        }
                        for row in rows
                        if row.get("hts_pbnt_titl_cntt")
                    ]
                else:
                    response = await client.get(
                        (
                            f"{self.rest_base}/uapi/overseas-price/v1/"
                            "quotations/news-title"
                        ),
                        headers=self._headers(token, "HHPSTH60100C1"),
                        params={
                            "INFO_GB": "",
                            "CLASS_CD": "",
                            "NATION_CD": "US",
                            "EXCHANGE_CD": instrument.exchange,
                            "SYMB": instrument.symbol,
                            "DATA_DT": "",
                            "DATA_TM": "",
                            "CTS": "",
                        },
                    )
                    payload = response.json()
                    rows = payload.get("outblock1") or []
                    result = [
                        {
                            "id": (
                                row.get("news_key")
                                or f"{row.get('data_dt')}:{row.get('data_tm')}"
                            ),
                            "title": row.get("title"),
                            "source": row.get("source") or "KIS",
                            "date": row.get("data_dt"),
                            "time": row.get("data_tm"),
                        }
                        for row in rows
                        if row.get("title")
                        and (
                            not row.get("symb")
                            or row.get("symb") == instrument.symbol
                        )
                    ]
            self._news_cache[instrument.id] = (now, result[:12])
            await traffic_store.set_json(
                f"market:news:{instrument.id}", result[:12], 300
            )
            return [item.copy() for item in result[:12]]
        except Exception as exc:
            logger.info("KIS news unavailable for %s: %s", instrument.id, exc)
            return []

    async def daily_history(self, instrument: Instrument) -> list[dict]:
        """Existing internal consumers treat unavailable history as an empty list."""
        result = await self.daily_history_result(instrument)
        return [] if isinstance(result, HistoryFailure) else result

    async def daily_history_result(self, instrument: Instrument) -> list[dict] | HistoryFailure:
        cached = self._history_cache.get(instrument.id)
        now = datetime.now(UTC)
        end = _history_end(instrument, now)
        if (
            cached and 0 <= (now - cached[0]).total_seconds() < 3600
            and _history_end(instrument, cached[0]) == end
        ):
            return [item.copy() for item in cached[1]]
        # A burst of chart opens must not queue identical calls in the single
        # REST slot. A cancelled caller cannot cancel another reader's load.
        for _ in range(2):
            pending = self._history_loads.get(instrument.id)
            if pending is None:
                pending = end, asyncio.create_task(self._load_history(instrument, now))
                self._history_loads[instrument.id] = pending
            requested_end, load = pending
            result = await asyncio.shield(load)
            # Readers on either side of midnight can share one in-flight call.
            # Retry once in the new window before publishing to the client.
            now = datetime.now(UTC)
            end = _history_end(instrument, now)
            if requested_end == end:
                return result if isinstance(result, HistoryFailure) else [item.copy() for item in result]
        return HistoryFailure.UNAVAILABLE

    async def _load_history(self, instrument: Instrument, now: datetime) -> list[dict] | HistoryFailure:
        previous = self._history_cache.get(instrument.id)
        try:
            async with asyncio.timeout(settings.market_data_request_timeout_seconds):
                return await self._read_history(instrument, now)
        except (TimeoutError, httpx.TimeoutException):
            # If publishing to Redis used the remaining budget, the provider
            # result is already usable. Never substitute an expired entry.
            current = self._history_cache.get(instrument.id)
            if current is not None and current is not previous:
                return current[1]
            logger.info("KIS history request timed out for %s", instrument.id)
            return HistoryFailure.UNAVAILABLE
        except Exception as exc:
            logger.info("KIS history unavailable for %s: %s", instrument.id, type(exc).__name__)
            return HistoryFailure.BAD_RESPONSE
        finally:
            self._history_loads.pop(instrument.id, None)

    async def _read_history(self, instrument: Instrument, now: datetime) -> list[dict] | HistoryFailure:
        end = _history_end(instrument, now)
        cache_key = f"market:history:{instrument.id}"
        if end is not None:
            cache_key += f":{end:%Y%m%d}"
        shared = await traffic_store.get_json(cache_key)
        if shared:
            try:
                result = _history_rows(shared, end or now.date())
            except (ValueError, OverflowError):
                # A damaged or old-format shared entry is a miss, never a chart.
                logger.info("Invalid cached history for %s", instrument.id)
            else:
                self._history_cache[instrument.id] = (now, result)
                return result
        if not self.configured:
            return HistoryFailure.UNAVAILABLE

        # One bulk request in flight, outside the interactive REST slot. The
        # global KIS quota still applies, including across API replicas.
        async with self._history_lock:
            token = await self._token()
            await self._rate_limit_rest(bulk=True)
            client = self._client()
            if end is not None:
                start = end - timedelta(days=150)
                response = await client.get(
                    f"{self.rest_base}/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice",
                    headers=self._headers(token, "FHKST03010100"),
                    params={
                        "FID_COND_MRKT_DIV_CODE": DOMESTIC_REST_MARKET,
                        "FID_INPUT_ISCD": instrument.symbol,
                        "FID_INPUT_DATE_1": start.strftime("%Y%m%d"),
                        "FID_INPUT_DATE_2": end.strftime("%Y%m%d"),
                        "FID_PERIOD_DIV_CODE": "D",
                        "FID_ORG_ADJ_PRC": "0",
                    },
                )
            else:
                response = await client.get(
                    f"{self.rest_base}/uapi/overseas-price/v1/quotations/dailyprice",
                    headers=self._headers(token, "HHDFS76240000"),
                    params={
                        "AUTH": "",
                        "EXCD": instrument.exchange,
                        "SYMB": instrument.symbol,
                        "GUBN": "0",
                        # Blank means the latest completed US trading day.
                        "BYMD": "",
                        "MODP": "1",
                    },
                )
        response.raise_for_status()
        payload = response.json()
        if not isinstance(payload, dict) or payload.get("rt_cd") != "0":
            return HistoryFailure.BAD_RESPONSE
        result = _history_rows(payload.get("output2"), end or now.date(), market=instrument.market)
        if result:
            self._history_cache[instrument.id] = (now, result)
            await traffic_store.set_json(cache_key, result, 3600)
        return result

    async def dow_history(self) -> dict | None:
        async with self._dow_lock:
            now = datetime.now(UTC)
            if self._dow_cache and (now - self._dow_cache[0]).total_seconds() < 300:
                return self._dow_cache[1]
            key = "market:index:dji"
            shared = await traffic_store.get_json(key)
            if shared and shared.get("name") == "다우존스":
                self._dow_cache = (datetime.fromisoformat(shared["asOf"]), shared)
                return shared
            if not self.configured:
                return None
            try:
                async with self._rest_slot():
                    await self._rate_limit_rest()
                    token = await self._token()
                    response = await self._client().get(
                        f"{self.rest_base}/uapi/overseas-price/v1/quotations/inquire-daily-chartprice",
                        headers=self._headers(token, "FHKST03030100"),
                        params={
                            "FID_COND_MRKT_DIV_CODE": "N",
                            "FID_INPUT_ISCD": ".DJI",
                            "FID_INPUT_DATE_1": (now - timedelta(days=55)).strftime("%Y%m%d"),
                            "FID_INPUT_DATE_2": now.strftime("%Y%m%d"),
                            "FID_PERIOD_DIV_CODE": "D",
                        },
                    )
                    response.raise_for_status()
                    result = parse_dow_index(response.json(), now)
                self._dow_cache = (now, result)
                await traffic_store.set_json(key, result, 300)
                return result
            except Exception as exc:
                logger.info("US daily index unavailable (%s)", type(exc).__name__)
                if self._dow_cache and now - self._dow_cache[0] < timedelta(days=7):
                    return {**self._dow_cache[1], "stale": True}
                return None

    async def kospi_history(self) -> dict:
        now = datetime.now(UTC)
        if self._index_cache and (now - self._index_cache[0]).total_seconds() < 300:
            return self._index_cache[1]
        shared = await traffic_store.get_json("market:index:kospi")
        if shared:
            self._index_cache = (now, shared)
            return shared

        empty = parse_kospi_payload({}, now)
        if not self.configured:
            return empty

        start = now.date() - timedelta(days=60)
        try:
            async with self._rest_slot():
                await self._rate_limit_rest()
                token = await self._token()
                client = self._client()
                response = await client.get(
                    (
                        f"{self.rest_base}/uapi/domestic-stock/v1/"
                        "quotations/inquire-daily-indexchartprice"
                    ),
                    headers=self._headers(token, "FHKUP03500100"),
                    params={
                        "FID_COND_MRKT_DIV_CODE": "U",
                        "FID_INPUT_ISCD": "0001",
                        "FID_INPUT_DATE_1": start.strftime("%Y%m%d"),
                        "FID_INPUT_DATE_2": now.strftime("%Y%m%d"),
                        "FID_PERIOD_DIV_CODE": "D",
                    },
                )
                response.raise_for_status()
                payload = response.json()
            if payload.get("rt_cd") not in {None, "0"}:
                raise RuntimeError(payload.get("msg1") or "KIS index request failed")
            result = parse_kospi_payload(payload, now)
            if not result["points"]:
                raise RuntimeError("KIS returned no KOSPI history")
            self._index_cache = (now, result)
            await traffic_store.set_json("market:index:kospi", result, 300)
            return result
        except Exception as exc:
            logger.info("KIS KOSPI index unavailable: %s", exc)
            if self._index_cache:
                return {**self._index_cache[1], "stale": True}
            return empty

    async def _renew_collector_lease(self) -> None:
        while not self._stop.is_set() and self._collector_token:
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=30)
            except TimeoutError:
                pass
            token = self._collector_token
            if not token:
                return
            if not await traffic_store.renew_lock("market:collector", token, 120):
                logger.warning("Lost distributed KIS collector lease")
                self.connected = False
                if self._socket:
                    await self._socket.close()
                return

    async def _run(self) -> None:
        retry = 2
        while not self._stop.is_set():
            token = await traffic_store.acquire_lock("market:collector", 120)
            if not token:
                self.connected = False
                try:
                    await asyncio.wait_for(self._stop.wait(), timeout=5)
                except TimeoutError:
                    pass
                continue
            self._collector_token = token
            self._collector_renew_task = asyncio.create_task(
                self._renew_collector_lease(), name="kis-collector-lease"
            )
            seed_task = None
            try:
                seed_task = asyncio.create_task(self._seed_quotes())
                await self._stream()
                retry = 2
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                self.connected = False
                self.last_error = str(exc)[:240]
                logger.warning("KIS stream disconnected: %s", self.last_error)
                try:
                    await asyncio.wait_for(self._stop.wait(), timeout=retry)
                except TimeoutError:
                    pass
                retry = min(retry * 2, 30)
            finally:
                if seed_task:
                    # A websocket reconnect can happen while the initial REST
                    # seed is still filling the TOP instruments.  Cancelling
                    # the seed here leaves the public snapshot with whichever
                    # few symbols happened to finish first (usually only the
                    # first domestic rows), which makes the US TOP 10 card look
                    # like an endless loading skeleton. Let the bounded REST
                    # seed finish so the distributed snapshot is complete
                    # before the collector lease is released.
                    try:
                        await asyncio.wait_for(seed_task, timeout=30)
                    except TimeoutError:
                        seed_task.cancel()
                        await asyncio.gather(seed_task, return_exceptions=True)
                    except asyncio.CancelledError:
                        pass
                if self._collector_renew_task:
                    self._collector_renew_task.cancel()
                    await asyncio.gather(
                        self._collector_renew_task, return_exceptions=True
                    )
                    self._collector_renew_task = None
                if self._collector_token:
                    await traffic_store.release_lock(
                        "market:collector", self._collector_token
                    )
                    self._collector_token = None

    async def _token(self) -> str:
        # History and interactive requests may now overlap on a cold process.
        # Only one of them should request a new KIS access token.
        async with self._token_lock:
            return await self._get_or_refresh_token()

    async def _get_or_refresh_token(self) -> str:
        now = datetime.now(UTC).timestamp()
        if self._access_token and now < self._access_expires_at - 60:
            return self._access_token
        payload = {
            "grant_type": "client_credentials",
            "appkey": settings.kis_app_key,
            "appsecret": settings.kis_app_secret,
        }
        response = await self._client().post(
            f"{self.rest_base}/oauth2/tokenP", json=payload
        )
        response.raise_for_status()
        data = response.json()
        self._access_token = data["access_token"]
        self._access_expires_at = now + int(data.get("expires_in", 86400))
        return self._access_token

    async def _approval_key(self) -> str:
        payload = {
            "grant_type": "client_credentials",
            "appkey": settings.kis_app_key,
            "secretkey": settings.kis_app_secret,
        }
        response = await self._client().post(
            f"{self.rest_base}/oauth2/Approval", json=payload
        )
        response.raise_for_status()
        return response.json()["approval_key"]

    def _headers(self, token: str, tr_id: str) -> dict[str, str]:
        return {
            "authorization": f"Bearer {token}",
            "appkey": settings.kis_app_key or "",
            "appsecret": settings.kis_app_secret or "",
            "tr_id": tr_id,
            "custtype": "P",
        }

    async def _rate_limit_rest(self, *, bulk: bool = False) -> None:
        loop = asyncio.get_running_loop()
        limit = max(1, settings.kis_rest_calls_per_second)
        while True:
            # Recheck after each sleep: the other lane may have claimed this
            # interval. Bulk history yields while an interactive caller waits.
            wait = 1 / limit - (loop.time() - self._last_rest_call)
            if wait > 0:
                await asyncio.sleep(wait)
                continue
            if bulk and self._rest_lock.locked():
                await asyncio.sleep(0.05)
                continue
            previous = self._last_rest_call
            reservation = self._last_rest_call = loop.time()
            if await traffic_store.allow("kis:rest:global", limit, 1):
                return
            # A denied reservation didn't send a request. Keep the previous
            # retry cadence unless the other lane has since taken its slot.
            if self._last_rest_call == reservation:
                self._last_rest_call = previous
            await asyncio.sleep(0.1)

    async def _fetch_rest(self, instrument: Instrument) -> None:
        async with self._rest_slot():
            await self._rate_limit_rest()
            token = await self._token()
            client = self._client()
            if instrument.market == "KR":
                response = await client.get(
                    f"{self.rest_base}/uapi/domestic-stock/v1/quotations/inquire-price",
                    headers=self._headers(token, "FHKST01010100"),
                    params={
                        "FID_COND_MRKT_DIV_CODE": DOMESTIC_REST_MARKET,
                        "FID_INPUT_ISCD": instrument.symbol,
                    },
                )
                data = response.json()
                if response.is_success and data.get("rt_cd") == "0":
                    output = data["output"]
                    self._store(
                        instrument,
                        output.get("stck_prpr"),
                        output.get("prdy_vrss"),
                        output.get("prdy_ctrt"),
                        "REST",
                        sign=output.get("prdy_vrss_sign"),
                        base=output.get("stck_sdpr"),
                        day=output.get("stck_bsop_date"),
                        clock=output.get("stck_cntg_hour"),
                        session=output.get("hour_cls_code"),
                        volume=output.get("acml_vol"),
                        market_cap_eok=output.get("hts_avls"),
                    )
            else:
                response = await client.get(
                    f"{self.rest_base}/uapi/overseas-price/v1/quotations/price",
                    headers=self._headers(token, "HHDFS00000300"),
                    params={
                        "AUTH": "",
                        "EXCD": instrument.exchange,
                        "SYMB": instrument.symbol,
                    },
                )
                data = response.json()
                if response.is_success and data.get("rt_cd") == "0":
                    output = data["output"]
                    self._store(
                        instrument,
                        output.get("last"),
                        output.get("diff"),
                        output.get("rate"),
                        "REST",
                        sign=output.get("sign"),
                        base=output.get("base"),
                        day=output.get("tymd") or output.get("xymd"),
                        clock=output.get("xhms"),
                        session=output.get("mtyp"),
                        volume=output.get("tvol"),
                    )

    async def _seed_quotes(self) -> None:
        for instrument in TOP_INSTRUMENTS:
            if self._stop.is_set():
                return
            try:
                await self._fetch_rest(instrument)
            except Exception as exc:
                logger.info("KIS seed failed for %s: %s", instrument.symbol, exc)

    async def _send_subscription(self, instrument: Instrument, tr_type: str) -> None:
        if not self._socket:
            return
        tr_id = DOMESTIC_STREAM_TR_ID if instrument.market == "KR" else "HDFSCNT0"
        message = {
            "header": {
                "approval_key": self._approval,
                "custtype": "P",
                "tr_type": tr_type,
                "content-type": "utf-8",
            },
            "body": {"input": {"tr_id": tr_id, "tr_key": instrument.ws_key}},
        }
        async with self._send_lock:
            await self._socket.send(json.dumps(message))
            await asyncio.sleep(0.5 if settings.kis_env != "real" else 0.1)

    async def _stream(self) -> None:
        self._approval = await self._approval_key()
        async with websockets.connect(
            self.ws_url, ping_interval=20, ping_timeout=20, close_timeout=5
        ) as socket:
            self._socket = socket
            try:
                for instrument in tuple(self._watched.values()):
                    await self._send_subscription(instrument, "1")
                self.connected = True
                self.last_error = None
                async for raw in socket:
                    if self._stop.is_set():
                        return
                    if raw.startswith(("0|", "1|")):
                        self._consume_tick(raw)
                        continue
                    try:
                        system = json.loads(raw)
                        if system.get("header", {}).get("tr_id") == "PINGPONG":
                            await socket.pong(raw.encode())
                        elif system.get("body", {}).get("rt_cd") not in (None, "0"):
                            logger.info("KIS subscription message: %s", system["body"])
                    except json.JSONDecodeError:
                        logger.debug("Ignored malformed KIS message")
            finally:
                self._socket = None
                self.connected = False

    def _consume_tick(self, raw: str) -> None:
        parts = raw.split("|", 3)
        if len(parts) != 4:
            return
        tr_id = parts[1]
        width = STREAM_RECORD_SIZE.get(tr_id)
        # Only the subscribed consolidated feed can update a domestic order quote.
        if not width or not re.fullmatch(r"[0-9]{1,4}", parts[2]):
            return
        count = int(parts[2])
        fields = parts[3].split("^")
        if len(fields) == count * width + 1 and not fields[-1]:
            fields.pop()
        if count == 0 or len(fields) != count * width:
            return
        for offset in range(0, len(fields), width):
            values = fields[offset:offset + width]
            instrument = next((i for i in self._watched.values() if i.ws_key == values[0]), None)
            if not instrument:
                continue
            if tr_id == DOMESTIC_STREAM_TR_ID and instrument.market == "KR":
                self._store(
                    instrument, values[2], values[4], values[5], "WebSocket",
                    sign=values[3], day=values[33], clock=values[1], session=values[43],
                )
            elif instrument.market == "US" and tr_id == "HDFSCNT0" and instrument.symbol == values[1]:
                # RSYM includes the market. LAST follows LOW, not HIGH.
                self._store(
                    instrument, values[11], values[13], values[14], "WebSocket",
                    sign=values[12], day=values[3] or values[4], clock=values[5], session=values[25],
                )

    def _store(
        self,
        instrument: Instrument,
        price_value: object,
        change_value: object,
        percent_value: object,
        transport: str,
        *,
        sign: object = None,
        base: object = None,
        day: object = None,
        clock: object = None,
        session: object = None,
        volume: object | None = None,
        market_cap_eok: object | None = None,
    ) -> None:
        price = number(price_value, positive=True)
        if price is None:
            return
        venue = "KRX+NXT 통합" if instrument.market == "KR" else "미국 현지시장"
        previous = self._quotes.get(instrument.id, {})
        basis = daily_basis(price, change_value, percent_value, sign, base)
        row = {
            **instrument.public(),
            **provider_clock(day, clock, session),
            **basis,
            "price": float(price),
            # Retain the legacy numeric fields and distinguish unavailable changes.
            "change": basis["change"] or 0.0,
            "changePercent": basis["changePercent"] or 0.0,
            "changeAvailable": basis["change"] is not None,
            "rateAvailable": basis["changePercent"] is not None,
            "marketState": "LIVE" if transport == "WebSocket" else "SNAPSHOT",
            "asOf": datetime.now(UTC).isoformat(),
            "quoteCache": "DIRECT",
            "venue": venue,
            "source": f"KIS {venue} · {transport}",
            "volume": float(_number(volume)) if volume is not None else previous.get("volume"),
            "marketCapEok": (
                float(_number(market_cap_eok))
                if market_cap_eok is not None
                else previous.get("marketCapEok")
            ),
        }
        if newer_quote(row, previous, direct=True):
            self._quotes[instrument.id] = row


kis_market = KISMarket()
