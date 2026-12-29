"""Test fixtures.

Wires up:
- a real Postgres (see TEST_DATABASE_URL) — we don't mock the DB because
  the app uses Postgres-specific things (ON CONFLICT, server-side UUIDs).
- an httpx AsyncClient against the FastAPI app via ASGITransport (no
  network round-trip).
- a `signed_in_headers` fixture with a test session cookie.

Integration tests truncate tables. Set TEST_DATABASE_URL and DATABASE_URL
to the same disposable PostgreSQL database. Never use a working database.
"""

from __future__ import annotations

import os
from collections.abc import AsyncIterator, Callable
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from app.core.config import settings
from app.core.database import Base
from app.core.database import engine as app_engine
from app.core.identity import SESSION_COOKIE, encode_session
from app.main import app
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine


@pytest_asyncio.fixture
async def _engine():
    # ASGI requests use the app engine while table resets use this fixture.
    # Check before either path opens a connection, including for create_all.
    test_url = os.getenv("TEST_DATABASE_URL")
    if not test_url or not test_url.strip() or test_url != settings.database_url:
        pytest.exit(
            "Integration tests truncate tables. Set TEST_DATABASE_URL and "
            "DATABASE_URL to the same disposable PostgreSQL database.",
            returncode=pytest.ExitCode.USAGE_ERROR,
        )
    engine = create_async_engine(test_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield engine
    await engine.dispose()


@pytest_asyncio.fixture
async def _truncate(_engine) -> AsyncIterator[None]:
    """Wipe tables before every test so order doesn't matter."""
    async with _engine.begin() as conn:
        await conn.execute(text("TRUNCATE TABLE posts, users RESTART IDENTITY CASCADE"))
    yield
    # The production engine is module-global. Tests run on function-scoped
    # event loops, so never carry asyncpg pooled connections into the next loop.
    await app_engine.dispose()


@pytest_asyncio.fixture
async def client(_truncate) -> AsyncIterator[AsyncClient]:
    """ASGI client — no real network."""
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


@pytest.fixture
def fake_user_id() -> UUID:
    """A UUID we use as `X-Coders-User` in signed-in tests."""
    return uuid4()


@pytest.fixture
def signed_in_headers_for() -> Callable[[UUID], dict[str, str]]:
    """Build the signed Google-session cookie used by production auth."""

    settings.auth_session_secret = "test-only-session-secret-at-least-32-bytes"

    def build(user_id: UUID) -> dict[str, str]:
        token = encode_session(
            {"id": str(user_id), "sub": f"test-google-{user_id}", "name": None}
        )
        return {"Cookie": f"{SESSION_COOKIE}={token}"}

    return build


@pytest.fixture
def signed_in_headers(
    fake_user_id: UUID,
    signed_in_headers_for: Callable[[UUID], dict[str, str]],
) -> dict[str, str]:
    return signed_in_headers_for(fake_user_id)
