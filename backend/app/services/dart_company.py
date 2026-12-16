"""Cached OpenDART company profiles, financial highlights, and disclosures."""

from __future__ import annotations

import asyncio
import io
import logging
import math
import re
import time
import zipfile
from collections.abc import Awaitable
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal, InvalidOperation
from urllib.parse import urlparse
from xml.etree import ElementTree

import httpx

from app.core.config import settings
from app.core.traffic import traffic_store

DART_API = "https://opendart.fss.or.kr/api"
logger = logging.getLogger(__name__)


class _OmitDartCredentialUrls(logging.Filter):
    """HTTPX's INFO request line otherwise includes DART's required query key."""

    def filter(self, record: logging.LogRecord) -> bool:
        return "crtfc_key=" not in record.getMessage().lower()


# Keep all other HTTPX request diagnostics unchanged.
logging.getLogger("httpx").addFilter(_OmitDartCredentialUrls())
CORP_CODE_TTL = timedelta(hours=24)
CORP_CODE_KEY = "dart:v1:listed-codes"
DIRECTORY_WAIT_SECONDS = 1.5
DIRECTORY_DOWNLOAD_SECONDS = 80  # Leave room for Redis I/O inside the 90s warmup lease.
DIRECTORY_RETRY_SECONDS = 60
COMPANY_WAIT_SECONDS = 12  # Includes the directory wait; the web client stops at 15s.
COMPANY_TTL = timedelta(minutes=15)
REPORT_NAMES = {
    "11013": "1분기보고서",
    "11012": "반기보고서",
    "11014": "3분기보고서",
    "11011": "사업보고서",
}
ACCOUNT_ALIASES = {
    "revenue": ("매출액", "영업수익", "수익(매출액)"),
    "operatingIncome": ("영업이익", "영업이익(손실)"),
    "netIncome": ("당기순이익(손실)", "당기순이익"),
    "assets": ("자산총계",),
    "liabilities": ("부채총계",),
    "equity": ("자본총계",),
}
ACCOUNT_LABELS = {
    "revenue": "매출액",
    "operatingIncome": "영업이익",
    "netIncome": "당기순이익",
    "assets": "자산총계",
    "liabilities": "부채총계",
    "equity": "자본총계",
}


class DartAPIError(RuntimeError):
    def __init__(self, stage: str, reason: str = "invalid") -> None:
        self.stage = stage
        self.reason = reason
        super().__init__(f"{stage}: {reason}")


class DartDirectoryPending(RuntimeError):
    """The shared directory is still loading, not a failed provider response."""


async def _section(deadline: float, endpoint: str, request: Awaitable[dict | None]) -> dict | None:
    # Time out each unfinished section independently, including all financial periods.
    try:
        async with asyncio.timeout_at(deadline):
            return await request
    except TimeoutError:
        raise DartAPIError(endpoint, "deadline") from None


def provider_code(value: object) -> str:
    """Log only the provider's known three-digit status shape; never its URL/key."""
    return value if isinstance(value, str) and re.fullmatch(r"[0-9]{3}", value) else "invalid"


def parse_amount(value: str | None) -> Decimal | None:
    if not isinstance(value, str) or not value:
        return None
    normalized = re.sub(r"[,\s]", "", value)
    if normalized in {"", "-"}:
        return None
    if normalized.startswith("(") and normalized.endswith(")"):
        normalized = f"-{normalized[1:-1]}"
    try:
        return Decimal(normalized)
    except InvalidOperation:
        return None


def safe_http_url(value: str | None) -> str | None:
    normalized = value.strip() if isinstance(value, str) else ""
    if not normalized:
        return None
    parsed = urlparse(normalized)
    if parsed.scheme and parsed.scheme not in {"http", "https"}:
        return None
    if not parsed.scheme:
        normalized = f"https://{normalized}"
    parsed = urlparse(normalized)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return normalized


def valid_disclosure(row: dict) -> bool:
    receipt, title, published = (row.get(k) for k in ("rcept_no", "report_nm", "rcept_dt"))
    if not (
        isinstance(receipt, str) and re.fullmatch(r"[0-9]{14}", receipt)
        and isinstance(title, str) and title.strip()
        and isinstance(published, str) and re.fullmatch(r"[0-9]{8}", published)
        and (row.get("flr_nm") is None or isinstance(row["flr_nm"], str))
    ):
        return False
    try:
        date.fromisoformat(published)
    except ValueError:
        return False
    return True


def parse_corp_codes(content: bytes) -> dict[str, str]:
    # DART may return an XML error document instead of the directory ZIP.
    stream = io.BytesIO(content)
    if not zipfile.is_zipfile(stream):
        code = "invalid"
        if len(content) <= 8192:
            try:
                code = provider_code(ElementTree.fromstring(content).findtext("status"))
            except ElementTree.ParseError:
                pass
        raise DartAPIError("corpCode.xml", code)
    codes: dict[str, str] = {}
    with zipfile.ZipFile(stream) as archive:
        member = next((m for m in archive.infolist() if m.filename.lower() == "corpcode.xml"), None)
        if not member or member.file_size > 128 * 1024 * 1024:
            raise DartAPIError("corpCode.xml", "invalid_directory")
        with archive.open(member) as xml:
            # Do not retain the full national company XML tree on small replicas.
            events = ElementTree.iterparse(xml, events=("start", "end"))
            _, root = next(events)
            for event, item in events:
                if event != "end" or item.tag != "list":
                    continue
                stock_code = (item.findtext("stock_code") or "").strip()
                corp_code = (item.findtext("corp_code") or "").strip()
                if re.fullmatch(r"[0-9A-Z]{6}", stock_code) and re.fullmatch(r"[0-9]{8}", corp_code):
                    codes[stock_code] = corp_code
                root.clear()
    if not codes:
        raise DartAPIError("corpCode.xml", "empty_directory")
    return codes


def financial_highlights(rows: list[dict], year: int, report_code: str) -> dict:
    scope = "CFS" if any(row.get("fs_div") == "CFS" for row in rows) else "OFS"
    scoped = [row for row in rows if row.get("fs_div") == scope]
    metrics = []
    for key, aliases in ACCOUNT_ALIASES.items():
        row = next(
            (item for item in scoped if item.get("account_nm") in aliases),
            None,
        )
        if not row:
            continue
        amount_field = (
            "thstrm_add_amount"
            if key in {"revenue", "operatingIncome", "netIncome"}
            and row.get("thstrm_add_amount")
            else "thstrm_amount"
        )
        amount = parse_amount(row.get(amount_field))
        if amount is None or not amount.is_finite() or not math.isfinite(float(amount)):
            continue
        metrics.append(
            {
                "key": key,
                "label": ACCOUNT_LABELS[key],
                "value": float(amount),
                "currency": row.get("currency") or "KRW",
            }
        )
    return {
        "year": year,
        "reportCode": report_code,
        "reportName": REPORT_NAMES[report_code],
        "scope": "연결" if scope == "CFS" else "별도",
        "metrics": metrics,
    }


def report_candidates(today: date) -> list[tuple[int, str]]:
    candidates: list[tuple[int, str]] = []
    if today.month >= 11:
        candidates.append((today.year, "11014"))
    if today.month >= 8:
        candidates.append((today.year, "11012"))
    if today.month >= 5:
        candidates.append((today.year, "11013"))
    candidates.append((today.year - 1, "11011"))
    return candidates


class DartCompanyService:
    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._transport = transport
        self._corp_codes: dict[str, str] = {}
        self._corp_codes_at: datetime | None = None
        self._directory_retry: tuple[float, str] | None = None
        self._company_cache: dict[str, tuple[datetime, dict]] = {}
        self._directory_task: asyncio.Task[None] | None = None
        self._company_tasks: dict[str, asyncio.Task[dict]] = {}

    @property
    def configured(self) -> bool:
        return bool(settings.dart_api_key)

    async def warm_directory(self) -> None:
        """Only one healthy replica should proactively fetch the national ZIP."""
        if not (self.configured and settings.redis_url and traffic_store.available):
            return
        token = await traffic_store.acquire_lock(CORP_CODE_KEY, ttl_seconds=90)
        if not token:
            return
        try:
            await self._ensure_corp_codes(wait_seconds=None)
        except (DartAPIError, TimeoutError) as exc:
            logger.warning("OpenDART directory warmup failed: %s", type(exc).__name__)
        finally:
            await traffic_store.release_lock(CORP_CODE_KEY, token)

    async def _restore_codes(self, now: datetime) -> bool:
        if not settings.redis_url:
            return False
        try:
            async with asyncio.timeout(1):
                shared = await traffic_store.get_json(CORP_CODE_KEY)
            if not isinstance(shared, dict):
                return False
            loaded_at = datetime.fromisoformat(shared["loadedAt"])
            codes = shared["codes"]
            if not timedelta(0) <= now - loaded_at < CORP_CODE_TTL:
                return False
            if not isinstance(codes, dict) or not codes or not all(
                isinstance(symbol, str) and re.fullmatch(r"[0-9A-Z]{6}", symbol)
                and isinstance(code, str) and re.fullmatch(r"[0-9]{8}", code)
                for symbol, code in codes.items()
            ):
                return False
        except (KeyError, ValueError, TypeError, TimeoutError):
            return False
        self._corp_codes = codes
        self._corp_codes_at = loaded_at
        self._directory_retry = None
        return True

    async def _json(
        self, client: httpx.AsyncClient, endpoint: str, params: dict
    ) -> dict:
        try:
            response = await client.get(
                f"{DART_API}/{endpoint}",
                params={"crtfc_key": settings.dart_api_key, **params},
            )
            response.raise_for_status()
            payload = response.json()
        except httpx.HTTPStatusError as exc:
            raise DartAPIError(endpoint, f"http_{exc.response.status_code}") from None
        except (httpx.HTTPError, ValueError) as exc:
            raise DartAPIError(endpoint, type(exc).__name__) from None
        status = provider_code(payload.get("status") if isinstance(payload, dict) else None)
        if status == "013":
            return {"status": "013"}
        if status != "000":
            raise DartAPIError(endpoint, status)
        if endpoint == "company.json" and not isinstance(payload.get("corp_name"), str):
            raise DartAPIError(endpoint, "invalid_profile")
        if endpoint != "company.json":
            rows = payload.get("list")
            if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
                raise DartAPIError(endpoint, "invalid_list")
            if endpoint == "list.json" and not all(valid_disclosure(row) for row in rows):
                raise DartAPIError(endpoint, "invalid_receipt")
        return payload

    async def _ensure_corp_codes(self, *, wait_seconds: float | None) -> None:
        now = datetime.now(UTC)
        if (
            self._corp_codes
            and self._corp_codes_at
            and now - self._corp_codes_at < CORP_CODE_TTL
        ):
            return
        if self._directory_retry and time.monotonic() < self._directory_retry[0]:
            raise DartAPIError("corpCode.xml", self._directory_retry[1])

        # No suspension between checking and publishing the shared task. asyncio.wait
        # detaches a timed-out or cancelled reader without cancelling the download.
        task = self._directory_task
        if task is None or task.done():
            task = asyncio.create_task(self._load_directory(), name="dart-directory")
            self._directory_task = task
            task.add_done_callback(self._directory_done)
        done, _ = await asyncio.wait({task}, timeout=wait_seconds)
        if not done:
            raise DartDirectoryPending
        task.result()

    def _directory_done(self, task: asyncio.Task[None]) -> None:
        if self._directory_task is task:
            self._directory_task = None
        # The last reader may have left before the provider failed.
        if not task.cancelled() and (error := task.exception()) is not None:
            logger.warning("OpenDART directory load failed: %s", type(error).__name__)

    async def _load_directory(self) -> None:
        now = datetime.now(UTC)
        if await self._restore_codes(now):
            return
        try:
            self._corp_codes = await self._download_codes()
        except DartAPIError as exc:
            # Never cache an empty map or repeat a failed request per symbol.
            self._directory_retry = (time.monotonic() + DIRECTORY_RETRY_SECONDS, exc.reason)
            raise
        self._directory_retry = None
        self._corp_codes_at = now
        # Share only validated public identifiers. A new process inherits
        # the original observation time, not a fresh 24-hour lifetime.
        if settings.redis_url:
            try:
                async with asyncio.timeout(1):
                    await traffic_store.set_json(
                        CORP_CODE_KEY,
                        {"loadedAt": now.isoformat(), "codes": self._corp_codes},
                        int(CORP_CODE_TTL.total_seconds()),
                    )
            except TimeoutError:
                logger.info("OpenDART directory cache write timed out")

    async def _download_codes(self) -> dict[str, str]:
        try:
            async with asyncio.timeout(DIRECTORY_DOWNLOAD_SECONDS), httpx.AsyncClient(
                timeout=httpx.Timeout(DIRECTORY_DOWNLOAD_SECONDS, connect=8), transport=self._transport
            ) as client:
                response = await client.get(
                    f"{DART_API}/corpCode.xml",
                    params={"crtfc_key": settings.dart_api_key},
                )
                response.raise_for_status()
                return await asyncio.to_thread(parse_corp_codes, response.content)
        except TimeoutError:
            raise DartAPIError("corpCode.xml", "deadline") from None
        except httpx.HTTPStatusError as exc:
            raise DartAPIError("corpCode.xml", f"http_{exc.response.status_code}") from None
        except (httpx.HTTPError, zipfile.BadZipFile, ElementTree.ParseError, EOFError) as exc:
            raise DartAPIError("corpCode.xml", type(exc).__name__) from None

    async def _find_financials(
        self, client: httpx.AsyncClient, corp_code: str
    ) -> dict | None:
        for year, report_code in report_candidates(datetime.now(UTC).date()):
            payload = await self._json(
                client,
                "fnlttSinglAcnt.json",
                {
                    "corp_code": corp_code,
                    "bsns_year": str(year),
                    "reprt_code": report_code,
                },
            )
            rows = payload.get("list") or []
            if rows:
                result = financial_highlights(rows, year, report_code)
                if result["metrics"]:
                    return result
        return None

    async def company(self, symbol: str) -> dict:
        symbol = symbol.strip().upper()
        if not self.configured:
            return {"configured": False, "available": False, "symbol": symbol}
        if len(symbol) != 6 or not symbol.isascii() or not symbol.isalnum():
            return {"configured": True, "available": False, "symbol": symbol}

        cached = self._company_cache.get(symbol)
        now = datetime.now(UTC)
        if cached and now - cached[0] < COMPANY_TTL:
            return cached[1]

        deadline = asyncio.get_running_loop().time() + COMPANY_WAIT_SECONDS
        await self._ensure_corp_codes(wait_seconds=DIRECTORY_WAIT_SECONDS)
        corp_code = self._corp_codes.get(symbol)
        if not corp_code:
            return {"configured": True, "available": False, "symbol": symbol}

        # Share in-flight partial results too. Queuing another fetch after a slow
        # partial response would exceed the caller's budget; later retries start fresh.
        task = self._company_tasks.get(symbol)
        if task is None or task.done():
            task = asyncio.create_task(self._load_company(symbol, corp_code, deadline))
            self._company_tasks[symbol] = task
            task.add_done_callback(lambda done: self._company_done(symbol, done))
        return await asyncio.shield(task)

    def _company_done(self, symbol: str, task: asyncio.Task[dict]) -> None:
        if self._company_tasks.get(symbol) is task:
            del self._company_tasks[symbol]
        if not task.cancelled():
            task.exception()  # All readers may have disconnected.

    async def _load_company(self, symbol: str, corp_code: str, deadline: float) -> dict:
        # A faster reader may have populated the cache during the directory wait.
        now = datetime.now(UTC)
        cached = self._company_cache.get(symbol)
        if cached and now - cached[0] < COMPANY_TTL:
            return cached[1]

        timeout = httpx.Timeout(COMPANY_WAIT_SECONDS, connect=8)
        async with httpx.AsyncClient(timeout=timeout, transport=self._transport) as client:
            year_ago = (now - timedelta(days=365)).strftime("%Y%m%d")
            profile_task = self._json(client, "company.json", {"corp_code": corp_code})
            disclosures_task = self._json(
                client,
                "list.json",
                {
                    "corp_code": corp_code,
                    "bgn_de": year_ago,
                    "page_no": "1",
                    "page_count": "8",
                    "sort": "date",
                    "sort_mth": "desc",
                },
            )
            profile, disclosures, financials = await asyncio.gather(
                _section(deadline, "company.json", profile_task),
                _section(deadline, "list.json", disclosures_task),
                _section(deadline, "fnlttSinglAcnt.json", self._find_financials(client, corp_code)),
                return_exceptions=True,
            )

            outcomes = {"profile": profile, "disclosures": disclosures, "financials": financials}
            section_status = {}
            for section, value in outcomes.items():
                if isinstance(value, DartAPIError):
                    logger.warning("OpenDART %s unavailable: %s", section, value)
                    section_status[section] = "unavailable"
                elif isinstance(value, BaseException):
                    raise value
            if len(section_status) == len(outcomes):
                raise DartAPIError("company", "all_sections_unavailable")
            if "profile" in section_status:
                profile = {}
            if "disclosures" in section_status:
                disclosures = {}
            if "financials" in section_status:
                financials = None
            section_status.setdefault("profile", "ready" if profile.get("corp_name") else "empty")
            section_status.setdefault("disclosures", "ready" if disclosures.get("list") else "empty")
            section_status.setdefault("financials", "ready" if financials else "empty")

            result = {
                "configured": True,
                "available": True,
                "symbol": symbol,
                "sectionStatus": section_status,
                "profile": {
                    "name": profile.get("corp_name"),
                    "englishName": profile.get("corp_name_eng"),
                    "ceo": profile.get("ceo_nm"),
                    "market": profile.get("corp_cls"),
                    "establishedAt": profile.get("est_dt"),
                    "fiscalMonth": profile.get("acc_mt"),
                    "homepage": safe_http_url(profile.get("hm_url")),
                    "address": profile.get("adres"),
                },
                "financials": financials,
                "disclosures": [
                    {
                        "receiptNo": item.get("rcept_no"),
                        "title": item.get("report_nm"),
                        "date": item.get("rcept_dt"),
                        "submitter": item.get("flr_nm"),
                        "url": (
                            "https://dart.fss.or.kr/dsaf001/main.do"
                            f"?rcpNo={item.get('rcept_no')}"
                        ),
                    }
                    for item in disclosures.get("list") or []
                ],
                "source": "금융감독원 OpenDART",
                "asOf": now.isoformat(),
            }
            if "unavailable" not in section_status.values():
                self._company_cache[symbol] = (now, result)
            return result


dart_company = DartCompanyService()
