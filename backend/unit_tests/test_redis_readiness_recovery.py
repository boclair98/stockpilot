from unittest.mock import AsyncMock

from app.core.config import settings
from app.core.traffic import Redis, TrafficStore


async def test_configured_redis_can_recover_without_restarting_or_faking_health(monkeypatch):
    client = AsyncMock()
    client.ping.side_effect = [ConnectionError(), True, ConnectionError()]
    client.set.side_effect = ConnectionError()
    monkeypatch.setattr(settings, "redis_url", "redis://127.0.0.1:1/0")
    monkeypatch.setattr(Redis, "from_url", lambda *a, **kw: client)
    store = TrafficStore()
    await store.start()
    assert not store.available
    assert await store.acquire_lock("test-only", 5) is None
    client.aclose.assert_not_awaited()
    assert await store.check_available()
    assert not await store.check_available()
    await store.close()
    client.aclose.assert_awaited_once()
