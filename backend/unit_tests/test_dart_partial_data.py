"""Exercise the public FastAPI contract against provider-shaped HTTP responses."""

import asyncio
import io
import logging
import zipfile
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import httpx
import pytest
from app.core.config import settings
from app.routes import company as routes
from app.services import dart_company as dart
from app.services.dart_company import CORP_CODE_KEY, DartCompanyService, traffic_store
from fastapi import FastAPI


def directory_zip():
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("CORPCODE.xml", """<result><list><corp_code>00126380</corp_code>
        <stock_code>005930</stock_code></list></result>""")
    return data.getvalue()


@pytest.fixture
def upstream(monkeypatch):
    calls = []
    responses = {
        "corpCode.xml": directory_zip(),
        "company.json": {"status": "000", "corp_name": "검증 회사"},
        "list.json": {"status": "000", "list": [{
            "report_nm": "검증용 보고서", "rcept_no": "20261123000001", "rcept_dt": "20261123",
        }]},
        "fnlttSinglAcnt.json": {"status": "013"},
    }

    async def handle(request):
        endpoint = request.url.path.rsplit("/", 1)[1]
        calls.append(endpoint)
        answer = responses[endpoint]
        if callable(answer):
            answer = await answer()
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(200, **({"content": answer} if isinstance(answer, bytes) else {"json": answer}))

    monkeypatch.setattr(settings, "dart_api_key", "private-test-marker")
    monkeypatch.setattr(settings, "redis_url", None)
    monkeypatch.setattr(routes, "dart_company", DartCompanyService(transport=httpx.MockTransport(handle)))
    app = FastAPI()
    app.include_router(routes.router)
    return responses, calls, httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test")


@pytest.fixture
def shared_directory(monkeypatch):
    monkeypatch.setattr(settings, "redis_url", "redis://127.0.0.1:1")
    monkeypatch.setattr(traffic_store, "available", True)
    monkeypatch.setattr(traffic_store, "acquire_lock", AsyncMock(return_value="lease"))
    monkeypatch.setattr(traffic_store, "release_lock", AsyncMock())
    monkeypatch.setattr(traffic_store, "get_json", AsyncMock(return_value=None))
    monkeypatch.setattr(traffic_store, "set_json", AsyncMock())
    return traffic_store


@pytest.fixture
def blocked_directory(upstream):
    responses, _, _ = upstream
    started, release = asyncio.Event(), asyncio.Event()

    async def slow_directory():
        started.set()
        await release.wait()
        return directory_zip()

    responses["corpCode.xml"] = slow_directory
    return started, release


async def test_cancelled_and_timed_out_readers_share_one_directory_until_retry(
    upstream, blocked_directory, monkeypatch
):
    _, calls, client = upstream
    started, release = blocked_directory
    async with client, asyncio.timeout(3):
        first = asyncio.create_task(client.get("/api/company/005930"))
        await started.wait()
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first

        # All readers, even for one symbol, must time out concurrently.
        with monkeypatch.context() as limits:
            limits.setattr(dart, "DIRECTORY_WAIT_SECONDS", 0.05)
            symbols = ["005930"] * 15 + ["000000"]
            async with asyncio.timeout(0.5):
                pending = await asyncio.gather(*(client.get(f"/api/company/{s}") for s in symbols))
        for reply in pending:
            assert reply.status_code == 503
            assert reply.headers["retry-after"] == "10"
            assert reply.headers["cache-control"] == "no-store"
            assert reply.json() == {"detail": "DART 기업 목록을 불러오고 있습니다. 10초 후 다시 조회해 주세요."}
        assert calls == ["corpCode.xml"]

        release.set()
        results = await asyncio.gather(*(client.get("/api/company/005930") for _ in range(3)))
    for result in results:
        assert result.status_code == 200
        assert result.json()["sectionStatus"] == {
            "profile": "ready", "disclosures": "ready", "financials": "empty",
        }
    assert calls.count("corpCode.xml") == calls.count("list.json") == 1


async def test_slow_warmup_retains_lease_after_lookup_times_out(
    upstream, blocked_directory, shared_directory, monkeypatch
):
    _, calls, client = upstream
    started, release = blocked_directory
    monkeypatch.setattr(dart, "DIRECTORY_WAIT_SECONDS", 0.01)
    async with client, asyncio.timeout(3):
        warmup = asyncio.create_task(routes.dart_company.warm_directory())
        await started.wait()
        assert (await client.get("/api/company/005930")).status_code == 503
        shared_directory.release_lock.assert_not_awaited()
        release.set()
        await warmup
        assert (await client.get("/api/company/005930")).status_code == 200
    assert calls.count("corpCode.xml") == 1
    shared_directory.set_json.assert_awaited_once()
    shared_directory.release_lock.assert_awaited_once_with(CORP_CODE_KEY, "lease")


async def test_background_deadline_is_failure_then_recovers(upstream, shared_directory, monkeypatch):
    responses, calls, client = upstream
    responses["corpCode.xml"] = asyncio.Event().wait
    service = routes.dart_company
    async with client, asyncio.timeout(3):
        with monkeypatch.context() as limits:
            limits.setattr(dart, "DIRECTORY_WAIT_SECONDS", 0.01)
            limits.setattr(dart, "DIRECTORY_DOWNLOAD_SECONDS", 0.15)
            assert (await client.get("/api/company/005930")).status_code == 503
            await asyncio.wait({service._directory_task})
        assert service._directory_task is None
        shared_directory.set_json.assert_not_awaited()
        failed = await client.get("/api/company/000000")
        assert failed.status_code == 502
        assert failed.headers["retry-after"] == "60"
        assert calls == ["corpCode.xml"]
        responses["corpCode.xml"] = directory_zip()
        service._directory_retry = (0, "deadline")
        recovered = await client.get("/api/company/005930")
    assert recovered.json()["sectionStatus"]["disclosures"] == "ready"
    assert calls.count("corpCode.xml") == 2
    shared_directory.set_json.assert_awaited_once()


async def test_warmup_shares_only_public_identifiers_across_cold_replicas(
    upstream, shared_directory, monkeypatch
):
    _, calls, client = upstream
    service = routes.dart_company
    await service.warm_directory()
    assert calls == ["corpCode.xml"]
    shared_directory.release_lock.assert_awaited_once_with(CORP_CODE_KEY, "lease")
    key, stored, ttl = shared_directory.set_json.await_args.args
    assert key == CORP_CODE_KEY and ttl == 86400
    assert stored == {"loadedAt": service._corp_codes_at.isoformat(), "codes": {"005930": "00126380"}}

    shared_directory.get_json.return_value = stored
    replica = DartCompanyService(transport=service._transport)
    monkeypatch.setattr(routes, "dart_company", replica)
    async with client:
        result = await client.get("/api/company/005930")
    assert result.json()["sectionStatus"]["disclosures"] == "ready"
    assert replica._corp_codes_at == service._corp_codes_at
    assert calls.count("corpCode.xml") == 1
    shared_directory.set_json.assert_awaited_once()


@pytest.mark.parametrize("invalid", ["expired", "malformed", "empty"])
async def test_invalid_shared_directory_refetches_and_failure_is_not_shared(
    upstream, shared_directory, invalid
):
    responses, calls, client = upstream
    timestamp = datetime.now(UTC) - timedelta(hours=25 if invalid == "expired" else 1)
    codes = {"005930": "invalid" if invalid == "malformed" else "00126380"}
    shared_directory.get_json.return_value = {
        "loadedAt": timestamp.isoformat(), "codes": {} if invalid == "empty" else codes,
    }
    responses["corpCode.xml"] = b"not a ZIP"
    async with client:
        result = await client.get("/api/company/005930")
    assert calls == ["corpCode.xml"] and result.status_code == 502
    shared_directory.set_json.assert_not_awaited()


async def test_directory_warmup_skips_unhealthy_or_busy_cache(upstream, shared_directory):
    _, calls, client = upstream
    async with client:
        shared_directory.available = False
        await routes.dart_company.warm_directory()
        shared_directory.acquire_lock.assert_not_awaited()
        shared_directory.available = True
        shared_directory.acquire_lock.return_value = None
        await routes.dart_company.warm_directory()
    shared_directory.release_lock.assert_not_awaited()
    assert not calls


@pytest.mark.parametrize(("endpoint", "section"), [
    ("company.json", "profile"),
    ("list.json", "disclosures"),
    ("fnlttSinglAcnt.json", "financials"),
])
async def test_section_deadline_preserves_completed_data_and_allows_retry(
    upstream, monkeypatch, endpoint, section
):
    responses, calls, client = upstream
    good = responses[endpoint]
    cancelled = asyncio.Event()

    async def stalled():
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.set()

    responses[endpoint] = stalled
    ready = {"profile": "ready", "disclosures": "ready", "financials": "empty"}
    async with client, asyncio.timeout(2):
        monkeypatch.setattr(dart, "COMPANY_WAIT_SECONDS", 0.1)
        replies = await asyncio.gather(*(client.get("/api/company/005930") for _ in range(3)))
        assert cancelled.is_set()
        assert calls.count(endpoint) == 1
        for reply in replies:
            assert reply.status_code == 200
            assert reply.headers["cache-control"] == "no-store"
            data = reply.json()
            assert data["sectionStatus"] == {**ready, section: "unavailable"}
            if section != "disclosures":
                assert data["disclosures"][0]["receiptNo"] == "20261123000001"
            if section != "profile":
                assert data["profile"]["name"] == "검증 회사"

        responses[endpoint] = good
        recovered = await client.get("/api/company/005930")
        assert recovered.json()["sectionStatus"] == ready
        assert "public" in recovered.headers["cache-control"]
        await client.get("/api/company/005930")
    assert calls.count("corpCode.xml") == 1
    assert calls.count("company.json") == calls.count("list.json") == 2


async def test_all_sections_stalled_is_not_an_empty_company(upstream, monkeypatch):
    responses, _, client = upstream
    healthy = responses.copy()
    for endpoint in ("company.json", "list.json", "fnlttSinglAcnt.json"):
        responses[endpoint] = asyncio.Event().wait
    monkeypatch.setattr(dart, "COMPANY_WAIT_SECONDS", 0.1)
    async with client, asyncio.timeout(2):
        failed = await client.get("/api/company/005930")
        assert failed.status_code == 502
        assert failed.headers["cache-control"] == "no-store"
        responses.update(healthy)
        recovered = await client.get("/api/company/005930")
        assert recovered.json()["sectionStatus"]["disclosures"] == "ready"


async def test_financial_failure_keeps_official_filings_and_recovers_without_restart(upstream):
    responses, calls, client = upstream
    responses["fnlttSinglAcnt.json"] = httpx.ReadTimeout("do not log request data")
    async with client:
        partial = await client.get("/api/company/005930")
        assert partial.status_code == 200
        assert partial.headers["cache-control"] == "no-store"
        data = partial.json()
        assert data["financials"] is None
        assert data["sectionStatus"] == {"profile": "ready", "disclosures": "ready", "financials": "unavailable"}
        assert data["disclosures"][0]["url"] == "https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20261123000001"
        responses["fnlttSinglAcnt.json"] = {"status": "013"}
        restored = await client.get("/api/company/005930")
        assert restored.json()["sectionStatus"]["financials"] == "empty"
        assert "public" in restored.headers["cache-control"]
        await client.get("/api/company/005930")
    assert calls.count("corpCode.xml") == 1
    assert calls.count("list.json") == 2


@pytest.mark.parametrize("answer", [
    {"status": "020", "message": "private-test-marker"},
    {"status": "000", "list": [{}]},
    {"status": "000", "list": [{"rcept_no": "20260301000001", "report_nm": "검증", "rcept_dt": "20260231"}]},
    {"status": "000", "list": "bad list"},
])
async def test_filings_failure_is_not_no_filings(upstream, answer, caplog):
    responses, _, client = upstream
    responses["list.json"] = answer
    async with client:
        partial = await client.get("/api/company/005930")
        assert partial.json()["sectionStatus"]["disclosures"] == "unavailable"
        assert partial.json()["profile"]["name"] == "검증 회사"
        responses["list.json"] = {"status": "013"}
        empty = await client.get("/api/company/005930")
    assert empty.json()["sectionStatus"]["disclosures"] == "empty"
    assert empty.json()["disclosures"] == []
    assert "private-test-marker" not in caplog.text


@pytest.mark.parametrize("failure", ["directory", "all_sections"])
async def test_uncertain_upstream_is_not_shared_or_mistaken_for_a_company_result(upstream, failure, caplog):
    caplog.set_level(logging.INFO, logger="httpx")
    responses, _, client = upstream
    if failure == "directory":
        responses["corpCode.xml"] = b"<result><status>020</status><message>private-test-marker</message></result>"
    else:
        for endpoint in ("company.json", "list.json", "fnlttSinglAcnt.json"):
            responses[endpoint] = {"status": "020"}
    async with client:
        failed = await client.get("/api/company/005930")
    assert failed.status_code == 502
    assert failed.headers["cache-control"] == "no-store"
    assert int(failed.headers["retry-after"]) > 0
    assert "020" in caplog.text
    assert "private-test-marker" not in caplog.text + failed.text


async def test_absent_mapping_and_missing_configuration_not_shared(upstream, monkeypatch):
    _, calls, client = upstream
    async with client:
        missing = await client.get("/api/company/000000")
        assert missing.json() == {"configured": True, "available": False, "symbol": "000000"}
        assert missing.headers["cache-control"] == "no-store"
        monkeypatch.setattr(settings, "dart_api_key", "")
        disabled = await client.get("/api/company/005930")
    assert disabled.json()["configured"] is False
    assert disabled.headers["cache-control"] == "no-store"
    assert calls == ["corpCode.xml"]


async def test_directory_failure_is_shared_by_symbols_then_recovers(upstream):
    responses, calls, client = upstream
    good = responses["corpCode.xml"]
    responses["corpCode.xml"] = b"<result><status>012</status></result>"
    async with client:
        assert (await client.get("/api/company/005930")).status_code == 502
        responses["corpCode.xml"] = good
        assert (await client.get("/api/company/000000")).status_code == 502
        assert calls == ["corpCode.xml"]
        # Expire the monotonic retry deadline; no sleeping, no new process.
        routes.dart_company._directory_retry = (0, "012")
        recovered = await client.get("/api/company/005930")
    assert calls.count("corpCode.xml") == 2
    assert recovered.status_code == 200
    assert recovered.json()["sectionStatus"]["disclosures"] == "ready"
