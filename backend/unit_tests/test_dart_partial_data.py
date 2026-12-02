"""Exercise the public FastAPI contract against provider-shaped HTTP responses."""

import io
import logging
import zipfile

import httpx
import pytest
from app.core.config import settings
from app.routes import company as routes
from app.services.dart_company import DartCompanyService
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
        if isinstance(answer, Exception):
            raise answer
        return httpx.Response(200, **({"content": answer} if isinstance(answer, bytes) else {"json": answer}))

    monkeypatch.setattr(settings, "dart_api_key", "private-test-marker")
    monkeypatch.setattr(routes, "dart_company", DartCompanyService(transport=httpx.MockTransport(handle)))
    app = FastAPI()
    app.include_router(routes.router)
    return responses, calls, httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://test")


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
