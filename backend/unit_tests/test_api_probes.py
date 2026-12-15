import asyncio
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock

import httpx
import pytest
from app import main
from app.core.traffic import Redis, TrafficStore


@pytest.fixture
def probes(monkeypatch):
    store = TrafficStore()
    monkeypatch.setattr(main, "traffic_store", store)
    monkeypatch.setattr(main.settings, "run_background_workers", False)
    monkeypatch.setattr(main.settings, "redis_url", "redis://127.0.0.1:1")
    session = AsyncMock()

    @asynccontextmanager
    async def database():
        yield session

    monkeypatch.setattr(main, "AsyncSessionLocal", database)
    client = httpx.AsyncClient(transport=httpx.ASGITransport(main.app), base_url="http://test")
    return store, session, client


async def test_live_serves_during_initial_ping_and_drains_it_at_shutdown(probes, monkeypatch):
    store, session, client = probes
    redis = AsyncMock()
    started = asyncio.Event()
    cancelled = asyncio.Event()

    async def stalled():
        started.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    redis.ping.side_effect = stalled
    monkeypatch.setattr(Redis, "from_url", lambda *a, **kw: redis)
    async with asyncio.timeout(1), client, main.lifespan(main.app):
        await started.wait()
        response = await client.get("/api/health/live")
        assert response.status_code == 200 and response.json() == {"status": "ok"}
        assert response.headers["cache-control"] == "no-store"
        assert not store.available and not cancelled.is_set()
        session.execute.assert_not_awaited()
    assert cancelled.is_set()
    redis.aclose.assert_awaited_once()


async def test_readiness_checks_overlap_and_require_both_dependencies(probes, monkeypatch):
    store, session, client = probes
    started = asyncio.Barrier(2)

    async def select(statement):
        assert str(statement) == "SELECT 1"
        await started.wait()

    async def cache():
        await started.wait()
        return False

    session.execute.side_effect = select
    monkeypatch.setattr(store, "check_available", cache)
    async with asyncio.timeout(1), client:
        response = await client.get("/api/health/ready")
        assert response.status_code == 503
        assert response.json()["components"]["database"] == "ok"
        assert response.json()["components"]["sharedCache"] == "degraded"
        assert response.headers["cache-control"] == "no-store"
        assert "db;dur=" in response.headers["server-timing"]
        assert "cache;dur=" in response.headers["server-timing"]

        async def stalled(statement):
            await asyncio.Future()

        session.execute.side_effect = stalled
        monkeypatch.setattr(main, "READINESS_DB_TIMEOUT_SECONDS", 0.02)
        monkeypatch.setattr(store, "check_available", AsyncMock(return_value=True))
        failed = await client.get("/api/health/ready")
        assert failed.status_code == 503 and failed.json()["status"] == "not-ready"
        assert failed.json()["components"]["database"] == "error"
        assert failed.json()["components"]["sharedCache"] == "ok"
        session.execute.side_effect = None
        assert (await client.get("/api/health/ready")).status_code == 200


async def test_readiness_does_not_require_unconfigured_redis(probes, monkeypatch):
    store, _, client = probes
    monkeypatch.setattr(main.settings, "redis_url", None)
    monkeypatch.setattr(store, "check_available", AsyncMock())
    async with client:
        response = await client.get("/api/health/ready")
    assert response.status_code == 200
    assert response.json()["components"]["sharedCache"] == "degraded"
    store.check_available.assert_not_awaited()
