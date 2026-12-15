import asyncio
import time
from contextlib import asynccontextmanager
from urllib.parse import urlsplit
from uuid import uuid4

from fastapi import Depends, FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.core.config import settings
from app.core.database import AsyncSessionLocal, engine
from app.core.identity import (
    SESSION_COOKIE,
    SESSION_MAX_AGE,
    Identity,
    decode_session,
    decode_signed,
    require_operator,
)
from app.core.security import apply_security_headers
from app.core.traffic import request_metrics, traffic_store
from app.routes.auth import router as auth_router
from app.routes.billing import router as billing_router
from app.routes.company import router as company_router
from app.routes.engagement import router as engagement_router
from app.routes.growth import router as growth_router
from app.routes.league import router as league_router
from app.routes.market_directory import router as market_directory_router
from app.routes.operations import router as operations_router
from app.routes.personal import router as personal_router
from app.routes.posts import router as posts_router
from app.routes.practice import router as practice_router
from app.routes.toss_game import router as toss_game_router
from app.routes.toss_market import router as toss_market_router
from app.routes.trade_activity import router as trade_activity_router
from app.routes.trading import router as trading_router
from app.routes.users import router as users_router
from app.services.dart_company import dart_company
from app.services.instrument_catalog import instrument_catalog
from app.services.kis_market import kis_market
from app.services.price_alert_notifier import price_alert_notifier
from app.services.protection_matcher import protection_matcher


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Make the pool usable immediately. An initial PING should not block
    # /live, and /ready always runs its own dependency checks.
    traffic_store.configure()
    cache_task = asyncio.create_task(
        traffic_store.check_available(), name="initial-cache-check"
    )
    background_started = settings.run_background_workers
    if background_started:
        kis_market.start()
        price_alert_notifier.start()
        protection_matcher.start()

    async def warm_market_directories() -> None:
        # Give the above-the-fold bootstrap priority, then prepare first search.
        await asyncio.sleep(3)
        await instrument_catalog.ensure_loaded()
        await dart_company.warm_directory()

    catalog_task = asyncio.create_task(
        warm_market_directories(), name="market-directory-warmup"
    )
    try:
        yield
    finally:
        cache_task.cancel()
        catalog_task.cancel()
        await asyncio.gather(cache_task, catalog_task, return_exceptions=True)
        if background_started:
            await price_alert_notifier.stop()
            await protection_matcher.stop()
            await kis_market.stop()
        await traffic_store.close()
        await engine.dispose()


app = FastAPI(
    title="StockPilot API",
    version="1.0.0",
    lifespan=lifespan,
    docs_url="/api/docs" if settings.enable_api_docs else None,
    openapi_url="/api/openapi.json" if settings.enable_api_docs else None,
)
app.add_middleware(GZipMiddleware, minimum_size=1000, compresslevel=5)


@app.exception_handler(RequestValidationError)
async def safe_auth_validation(request: Request, error: RequestValidationError):
    # FastAPI's default validation JSON includes rejected input. One-use
    # native authentication codes must not be reflected in responses/logs.
    if request.url.path == "/api/auth/toss/exchange":
        return JSONResponse(
            status_code=422,
            content={"detail": "앱 계정 연결 요청을 다시 확인해 주세요."},
            headers={"Cache-Control": "no-store"},
        )
    return await request_validation_exception_handler(request, error)


def _toss_origins() -> list[str]:
    return [
        item.strip().rstrip("/")
        for item in settings.toss_allowed_origins.split(",")
        if item.strip()
    ]


app.add_middleware(
    CORSMiddleware,
    allow_origins=_toss_origins(),
    allow_credentials=False,
    allow_methods=["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "Idempotency-Key",
        "X-Request-ID",
        "X-Stockpilot-Practice",
    ],
    expose_headers=["Content-Disposition", "X-Request-ID", "X-Response-Time"],
    max_age=3600,
)


def _traffic_identity(request: Request) -> str:
    session_cookie = request.cookies.get(SESSION_COOKIE)
    identity = decode_session(session_cookie)
    if not identity:
        authorization = request.headers.get("authorization", "")
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() == "bearer":
            payload = decode_signed(token, "toss-access", SESSION_MAX_AGE)
            if payload and payload.get("id"):
                return f"session:{payload['id']}"
    if identity:
        return f"session:{identity.id}"
    forwarded = request.headers.get("cf-connecting-ip")
    client = forwarded or (request.client.host if request.client else "unknown")
    return f"ip:{client}"


def _same_site_origin(request: Request) -> bool:
    """Reject cross-site state changes while allowing normal GET navigation."""

    origin = request.headers.get("origin")
    if not origin:
        return True
    parsed = urlsplit(origin)
    forwarded_host = request.headers.get("x-forwarded-host", "").split(",")[0].strip()
    expected_hosts = {
        host.split(":", 1)[0].lower()
        for host in (forwarded_host, request.url.hostname or "")
        if host
    }
    redirect_host = urlsplit(settings.google_redirect_uri).hostname
    if redirect_host:
        expected_hosts.add(redirect_host.lower())
    if parsed.hostname and parsed.hostname.lower() in expected_hosts:
        return True
    normalized_origin = f"{parsed.scheme}://{parsed.netloc}".rstrip("/")
    return normalized_origin in _toss_origins()


@app.middleware("http")
async def traffic_middleware(request: Request, call_next):
    request_id = request.headers.get("x-request-id", "")
    if not request_id.isascii() or not 8 <= len(request_id) <= 64:
        request_id = str(uuid4())
    request.state.request_id = request_id
    started = time.perf_counter()
    status = 500
    await request_metrics.begin()
    try:
        content_length = request.headers.get("content-length")
        if request.url.path.startswith("/api/") and content_length:
            try:
                oversized = int(content_length) > settings.max_request_body_bytes
            except ValueError:
                oversized = False
            if oversized:
                status = 413
                response = JSONResponse(
                    status_code=413,
                    content={
                        "detail": "요청 본문이 너무 큽니다.",
                        "requestId": request_id,
                    },
                    headers={
                        "Cache-Control": "no-store",
                        "X-Request-ID": request_id,
                    },
                )
                apply_security_headers(response.headers)
                return response
        if (
            request.url.path.startswith("/api/")
            and request.method in {"POST", "PUT", "PATCH", "DELETE"}
            and not _same_site_origin(request)
        ):
            status = 403
            response = JSONResponse(
                status_code=403,
                content={
                    "detail": "허용되지 않은 요청 출처입니다.",
                    "requestId": request_id,
                },
                headers={"X-Request-ID": request_id},
            )
            apply_security_headers(response.headers)
            return response
        if request.url.path.startswith("/api/") and not request.url.path.startswith(
            "/api/health"
        ):
            is_write = request.method not in {"GET", "HEAD", "OPTIONS"}
            limit = (
                settings.rate_limit_write_per_minute
                if is_write
                else settings.rate_limit_read_per_minute
            )
            bucket = int(time.time() // 60)
            allowed = await traffic_store.allow(
                f"ratelimit:{_traffic_identity(request)}:{'w' if is_write else 'r'}:{bucket}",
                limit,
            )
            if not allowed:
                status = 429
                response = JSONResponse(
                    status_code=429,
                    content={
                        "detail": "요청이 잠시 많습니다. 잠시 후 다시 시도해 주세요.",
                        "requestId": request_id,
                    },
                    headers={"Retry-After": "60", "X-Request-ID": request_id},
                )
                apply_security_headers(response.headers)
                return response
        response = await call_next(request)
        status = response.status_code
        response.headers["X-Request-ID"] = request_id
        response.headers["X-Response-Time"] = (
            f"{(time.perf_counter() - started) * 1000:.1f}ms"
        )
        apply_security_headers(response.headers)
        return response
    finally:
        await request_metrics.finish(status, (time.perf_counter() - started) * 1000)


app.include_router(users_router)
app.include_router(personal_router)
app.include_router(auth_router)
app.include_router(billing_router)
app.include_router(company_router)
app.include_router(engagement_router)
app.include_router(growth_router)
app.include_router(league_router)
app.include_router(market_directory_router)
app.include_router(operations_router)
app.include_router(posts_router)
app.include_router(trading_router)
app.include_router(trade_activity_router)
app.include_router(toss_market_router)
app.include_router(practice_router)
app.include_router(toss_game_router)


@app.get("/api/health")
async def health() -> JSONResponse:
    try:
        async with AsyncSessionLocal() as session:
            await session.execute(text("SELECT 1"))
    except Exception:
        return JSONResponse(
            status_code=503, content={"status": "error", "detail": "database"}
        )
    return JSONResponse(content={"status": "ok"})


@app.get("/api/health/personal-tools")
async def personal_schema_readiness():
    try:
        async with AsyncSessionLocal() as session:
            ready = await session.scalar(text("SELECT to_regclass('public.personal_saved_items') IS NOT NULL AND to_regclass('public.personal_inbox_reads') IS NOT NULL AND to_regclass('public.personal_support_tickets') IS NOT NULL AND to_regclass('public.personal_service_notices') IS NOT NULL AND to_regclass('public.personal_recurring_plans') IS NOT NULL AND to_regclass('public.personal_recurring_runs') IS NOT NULL AND to_regclass('public.personal_money_events') IS NOT NULL AND to_regclass('public.personal_corporate_actions') IS NOT NULL AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='trade_orders' AND column_name='processed_at')"))
    except Exception:
        ready = False
    return JSONResponse({"ready": bool(ready)}, status_code=200 if ready else 503, headers={"Cache-Control":"no-store"})


@app.get("/api/health/live")
async def liveness() -> JSONResponse:
    """Liveness probe — answers the instant this process can serve a request,
    touching NOTHING (no DB, no I/O). The frontend's warming banner
    (frontend/lib/warming.ts) hits this to tell a real cold start apart from a
    merely slow request: when the api KSvc is scaled to zero, Knative's
    activator buffers this until a pod is up, so the probe is slow ⇔ the server
    is genuinely waking. When warm it returns in ~1ms even while a heavy
    endpoint is still in flight — so the banner stays off for ordinary slowness.
    Keep it dependency-free; adding a DB hit here would reintroduce false
    'warming' whenever the DB (not the pod) is the slow part."""
    return JSONResponse(content={"status": "ok"}, headers={"Cache-Control": "no-store"})


READINESS_DB_TIMEOUT_SECONDS = 6


async def _database_ready() -> bool:
    try:
        # Include pool checkout and pre-ping, not just the SELECT itself.
        async with asyncio.timeout(READINESS_DB_TIMEOUT_SECONDS):
            async with AsyncSessionLocal() as session:
                await session.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


@app.get("/api/health/ready")
async def readiness() -> JSONResponse:
    """Dependency-aware probe used before routing traffic to a new instance."""

    redis_required = bool(settings.redis_url)
    timings = {}

    async def measure(name, probe):
        started = time.perf_counter()
        result = await probe()
        timings[name] = (time.perf_counter() - started) * 1000
        return result

    if redis_required:
        database_ready, redis_ready = await asyncio.gather(
            measure("db", _database_ready),
            measure("cache", traffic_store.check_available),
        )
    else:
        database_ready = await measure("db", _database_ready)
        redis_ready = False
    ready = database_ready and (redis_ready or not redis_required)
    return JSONResponse(
        status_code=200 if ready else 503,
        content={
            "status": "ready" if ready else "not-ready",
            "components": {
                "database": "ok" if database_ready else "error",
                "sharedCache": "ok" if redis_ready else "degraded",
                "marketData": kis_market.status(),
            },
        },
        headers={
            "Cache-Control": "no-store",
            "Server-Timing": ", ".join(
                f"{name};dur={ms:.1f}" for name, ms in timings.items()
            ),
        },
    )


@app.get("/api/health/traffic")
async def traffic_health(_: Identity = Depends(require_operator)) -> JSONResponse:
    """Aggregated process health for dashboards; contains no user data."""

    return JSONResponse(
        content={"status": "ok", **(await request_metrics.snapshot())},
        headers={"Cache-Control": "no-store"},
    )

