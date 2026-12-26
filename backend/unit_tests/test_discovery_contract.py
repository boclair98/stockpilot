"""Public listing selection, SEC titles and index denominators."""

from datetime import UTC, datetime

import pytest
from app.services.instrument_catalog import MASTER_URLS, Instrument, InstrumentCatalog
from app.services.sec_company import parse_recent_filings
from app.services.us_market_index import parse_dow_index

pytestmark = pytest.mark.no_db


@pytest.fixture
def catalog():
    instance = InstrumentCatalog()
    instance._loaded_exchanges = set(MASTER_URLS)
    instance._add(Instrument("ABCD", "Apple Tools", "US", "USD", "NAS", "DNASABCD"))
    instance._add(Instrument("APPLE1", "Other", "US", "USD", "NAS", "DNASAPPLE1"))
    instance._add(Instrument("005930", "삼성전자", "KR", "KRW", "NXT", "005930"))
    return instance


@pytest.mark.asyncio
async def test_search_scope_and_partial_match_count(catalog, monkeypatch):
    async def offline():
        pass

    monkeypatch.setattr(catalog, "ensure_loaded", offline)
    catalog._loaded_exchanges.discard("NYS")
    result = await catalog.search_page("apple", "US", 1)
    assert result["partial"] and result["total"] >= 2 and len(result["items"]) == 1
    assert (await catalog.search_page("none-none-none"))["partial"]
    kr = await catalog.search_page("삼전", "KR")
    listing = await catalog.directory("KR", "ALL", "삼전", 0, 20)
    assert not kr["partial"] and kr["total"] == listing["total"] == 1
    assert kr["universeTotal"] == listing["universeTotal"]


@pytest.mark.parametrize(
    "query,market,first",
    [
        ("삼 전", "KR", "005930"),
        ("005930", "KR", "005930"),
        ("삼성 전자", "KR", "005930"),
        ("sk hynix", "KR", "000660"),
        ("네이버", "KR", "035420"),
        ("애플", "US", "AAPL"),
        ("aApL", "US", "AAPL"),
        ("Apple", "US", "AAPL"),
        ("엔비디아", "US", "NVDA"),
        ("구글", "US", "GOOGL"),
    ],
)
async def test_search_and_directory_use_one_priority(catalog, query, market, first):
    quick = await catalog.search(query, market)
    page = await catalog.directory(market, "ALL", query, 0, 20)
    assert quick[0]["symbol"] == page["items"][0]["symbol"] == first
    assert quick == page["items"]
    assert page["total"] == len(quick) <= page["universeTotal"]
    assert not page["partial"]


async def test_scope_does_not_change_trading_identity(catalog):
    assert not await catalog.search("애플", "KR")
    assert not await catalog.search("삼전", "US")
    assert not await catalog.get("애플", "US", "NAS")
    assert not (await catalog.directory("US", "NYS", "Apple", 0, 20))["items"]
    assert ("NAS", "AAPL") in catalog.matching_names_cached("애 플")
    assert (await catalog.get("005930", "KR", "NXT")).exchange == "NXT"


def test_index_is_sorted_and_uses_last_two_sessions():
    rows = [
        {"stck_bsop_date": "20261102", "ovrs_nmix_prpr": "104.50"},
        {"stck_bsop_date": "20261030", "ovrs_nmix_prpr": "100"},
        {"stck_bsop_date": "", "ovrs_nmix_prpr": "0"},
    ]
    payload = {"output1": {"stck_shrn_iscd": ".DJI"}, "output2": rows}
    result = parse_dow_index(payload, datetime.now(UTC))
    assert result["name"] == "다우존스"
    assert result["value"] == result["points"][-1]["close"] == 104.50
    assert result["previousClose"] == 100
    assert result["changePercent"] == 4.5
    for invalid in [
        {**payload, "rt_cd": "1"},
        {**payload, "output1": {"stck_shrn_iscd": "AAPL"}},
        {"output2": [rows[0], rows[0]]},
    ]:
        with pytest.raises(ValueError):
            parse_dow_index(invalid, datetime.now(UTC))


def test_sec_filing_collapses_only_a_repeated_form_name():
    recent = {
        "form": ["10-Q", "8-K/A"],
        "accessionNumber": ["0000000001-26-000001", "0000000001-26-000002"],
        "filingDate": ["2026-10-13", "2026-10-12"],
        "primaryDocument": ["quarter.htm", "event.htm"],
        "primaryDocDescription": [" 10-q ", "Amendment"],
    }
    rows = parse_recent_filings({"cik": 1, "filings": {"recent": recent}})
    assert [row["title"] for row in rows] == ["10-Q", "8-K/A · Amendment"]
