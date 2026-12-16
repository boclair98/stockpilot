import logging

from fastapi import APIRouter, HTTPException, Path, Query, Response

from app.services.dart_company import DartAPIError, DartDirectoryPending, dart_company
from app.services.sec_company import SecAPIError, sec_company

router = APIRouter(prefix="/api/company", tags=["company"])
logger = logging.getLogger(__name__)


@router.get("/us/{symbol}")
async def us_company(
    response: Response,
    symbol: str = Path(pattern=r"^[A-Za-z][A-Za-z0-9.\-]{0,11}$"),
) -> dict:
    try:
        result = await sec_company.company(symbol)
        response.headers["Cache-Control"] = (
            "public, max-age=60, s-maxage=900, stale-while-revalidate=3600"
            if result.get("configured") and result.get("available")
            else "no-store"
        )
        return result
    except SecAPIError as exc:
        raise HTTPException(
            status_code=502,
            detail="미국 기업 공시를 잠시 불러오지 못했습니다.",
            headers={"Cache-Control": "no-store", "Retry-After": "60"},
        ) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail="미국 기업정보 서비스에 일시적으로 연결할 수 없습니다.",
            headers={"Cache-Control": "no-store", "Retry-After": "60"},
        ) from exc


@router.get("/us-lookup")
async def us_company_lookup(
    response: Response,
    symbol: str = Query(pattern=r"^[A-Z0-9][A-Z0-9./\-]{0,11}$"),
) -> dict:
    # KIS class/preferred tickers contain '/'. Keep the public identity intact
    # and use a query parameter, not an ambiguous extra URL path segment.
    return await us_company(response, symbol)


@router.get("/{symbol}")
async def company(
    response: Response,
    symbol: str = Path(pattern=r"^[0-9A-Z]{6}$"),
) -> dict:
    try:
        result = await dart_company.company(symbol)
        # DART company metadata changes slowly. A bounded shared cache keeps
        # repeated profile opens from consuming the public API quota. Only
        # successful responses receive a public cache policy.
        response.headers["Cache-Control"] = (
            "public, max-age=60, s-maxage=900, stale-while-revalidate=3600"
            if result.get("configured") and result.get("available")
            and "unavailable" not in result.get("sectionStatus", {}).values()
            else "no-store"
        )
        return result
    except DartDirectoryPending:
        raise HTTPException(
            status_code=503,
            detail="DART 기업 목록을 불러오고 있습니다. 10초 후 다시 조회해 주세요.",
            headers={"Cache-Control": "no-store", "Retry-After": "10"},
        ) from None
    except DartAPIError as exc:
        # stage/reason are generated internally; provider request URLs contain a key.
        logger.warning("OpenDART lookup failed: stage=%s reason=%s", exc.stage, exc.reason)
        raise HTTPException(
            status_code=502,
            detail="기업 공시 정보를 잠시 불러오지 못했습니다.",
            headers={"Cache-Control": "no-store", "Retry-After": "60"},
        ) from None
    except Exception as exc:
        logger.warning("OpenDART lookup failed: unexpected=%s", type(exc).__name__)
        raise HTTPException(
            status_code=503,
            detail="기업정보 서비스에 일시적으로 연결할 수 없습니다.",
            headers={"Cache-Control": "no-store", "Retry-After": "60"},
        ) from None
