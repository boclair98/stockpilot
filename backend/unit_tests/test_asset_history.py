"""Read-only asset analysis, with no account or market requests."""

from datetime import datetime, timedelta
from decimal import Decimal
from uuid import uuid4

import pytest
import sqlalchemy as sa
from app.routes.growth import SEOUL, asset_history
from fastapi import HTTPException, Response
from sqlalchemy.dialects import postgresql


@pytest.mark.asyncio
async def test_asset_history_rejects_stale_owner_before_any_query():
    with pytest.raises(HTTPException) as error:
        await asset_history(Response(), str(uuid4()), uuid4(), None)
    assert error.value.status_code == 409
    assert "no-store" in error.value.headers["Cache-Control"]


@pytest.mark.asyncio
async def test_history_reads_only_separate_equities_and_booked_fx_dates():
    owner = uuid4()
    day = datetime.now(SEOUL).date() - timedelta(days=1)

    class Session:
        def check(self, query):
            assert isinstance(query, sa.sql.Select)
            compiled = query.compile(dialect=postgresql.dialect())
            assert owner in compiled.params.values()
            assert "owner_id =" in str(compiled) and "BETWEEN" in str(compiled)
            return compiled

        async def execute(self, query):
            assert "ORDER BY portfolio_daily_snapshots.snapshot_date" in str(
                self.check(query)
            )
            return [(day, Decimal("123456.12"), Decimal("0.0123"))]

        async def scalars(self, query):
            compiled = self.check(query)
            assert {"Asia/Seoul", "BOOKED", "FX"} <= set(compiled.params.values())
            assert "personal_money_events.updated_at" in str(compiled)
            return [day]

    response = Response()
    result = await asset_history(response, str(owner), owner, Session())
    assert response.headers["cache-control"] == "private, no-store"
    assert str(owner) not in str(result)
    assert result["observations"] == [
        {"date": day.isoformat(), "KRW": 123456.12, "USD": 0.0123}
    ]
    assert result["fxDates"] == [day.isoformat()]
