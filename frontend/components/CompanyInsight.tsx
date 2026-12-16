"use client";

import {
  BadgeCheck,
  Building2,
  CalendarDays,
  ExternalLink,
  Globe2,
  Landmark,
  MapPin,
  RefreshCw,
  UserRound,
  WalletCards,
} from "lucide-react";
import { useEffect, useState } from "react";
import { companyPath, readDetail } from "@/lib/detail-reads";
import { ApiRequestError } from "@/lib/reliable-request";
import FilingReader, { type Filing } from "./FilingReader";

type Metric = {
  key: string;
  label: string;
  value: number;
  currency: string;
};

type CompanyData = {
  configured: boolean;
  available: boolean;
  symbol: string;
  profile?: {
    name: string | null;
    englishName: string | null;
    ceo: string | null;
    market: string | null;
    establishedAt: string | null;
    fiscalMonth: string | null;
    homepage: string | null;
    address: string | null;
  };
  financials?: {
    year: number;
    reportCode: string;
    reportName: string;
    scope: string;
    metrics: Metric[];
  } | null;
  disclosures?: Filing[];
  sectionStatus?: { profile: "ready" | "empty" | "unavailable"; disclosures: "ready" | "empty" | "unavailable"; financials: "ready" | "empty" | "unavailable" };
  source?: string;
  asOf?: string;
};

const marketName: Record<string, string> = {
  Y: "유가증권시장",
  K: "코스닥",
  N: "코넥스",
  E: "기타",
};

function compactMoney(value: number, currency: string) {
  return new Intl.NumberFormat("ko-KR", {
    style: "currency",
    currency: currency || "KRW",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
}

function dateText(value: string | null | undefined) {
  if (!value || value.length !== 8) return value || "—";
  return `${value.slice(0, 4)}.${value.slice(4, 6)}.${value.slice(6, 8)}`;
}


export default function CompanyInsight({
  symbol,
  market,
}: {
  symbol: string;
  market: "KR" | "US";
}) {
  const [snapshot, setSnapshot] = useState<{ identity: string; data: CompanyData } | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<"pending" | "error" | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [settledKey, setSettledKey] = useState("");
  const identity = market + ":" + symbol;
  const requestKey = identity + ":" + refreshKey;
  const data = snapshot?.identity === identity ? snapshot.data : null;
  const refreshing = loading || settledKey !== requestKey;
  const validSymbol = market === "KR" ? /^[0-9A-Z]{6}$/.test(symbol) : /^[A-Z0-9][A-Z0-9./-]{0,11}$/.test(symbol);
  const portal = market === "KR"
    ? "https://dart.fss.or.kr/dsab001/main.do?" + new URLSearchParams({ autoSearch: "Y", textCrpNm: symbol })
    : "https://www.sec.gov/edgar/search/#/" + new URLSearchParams({ q: symbol, dateRange: "all" });
  const sourceName = market === "KR" ? "DART" : "SEC EDGAR";
  const retry = () => setRefreshKey((key) => key + 1);

  useEffect(() => {
    if (!validSymbol) {
      return;
    }
    const controller = new AbortController();
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      setLoading(true);
      setFailed(null);
      readDetail<CompanyData>(companyPath(market, symbol), controller.signal)
        .then((body) => {
          if (
            !body ||
            body.symbol !== symbol ||
            typeof body.available !== "boolean" ||
            (body.financials &&
              (!Array.isArray(body.financials.metrics) ||
                !body.financials.metrics.every(
                  (metric) =>
                    metric &&
                    Number.isFinite(metric.value) &&
                    typeof metric.currency === "string" && /^[A-Z]{3}$/.test(metric.currency) &&
                    typeof metric.label === "string",
                ))) ||
            (body.disclosures &&
              (!Array.isArray(body.disclosures) ||
                !body.disclosures.every(
                  (item) =>
                    item &&
                    [item.title, item.date, item.receiptNo, item.url].every(
                      (field) => typeof field === "string",
                    ) &&
                    (item.submitter == null || typeof item.submitter === "string"),
                )))
          )
            throw new Error("company");
          if (!controller.signal.aborted) setSnapshot({ identity, data: body });
        })
        .catch(error => {
          if (!controller.signal.aborted) setFailed(market === "KR" && error instanceof ApiRequestError
            && error.status === 503 && error.message.startsWith("DART 기업 목록") ? "pending" : "error");
        })
        .finally(() => {
          if (!controller.signal.aborted) { setSettledKey(requestKey); setLoading(false); }
        });
    });
    return () => controller.abort();
  }, [identity, market, requestKey, symbol, validSymbol]);

  return (
    <section className="company-insight company-insight--readable">
      <div className="section-head">
        <div>
          <h2>{market === "US" ? "미국 기업공시" : "기업정보와 공시"}</h2>
        </div>
      </div>

      {!validSymbol ? <p className="company-state">종목을 선택하면 기업정보를 볼 수 있어요.</p> : !data?.available && refreshing ? (
        <div className="company-loading" role="status">
          <RefreshCw className="spin" size={18} /> 기업정보를 불러오고 있어요
        </div>
      ) : failed && !data?.available ? (
        <div className="company-state">
          <span className="company-state-icon">
            <Landmark size={22} />
          </span>
          <span>
            {failed === "pending" ? <>
              <b role="status">DART 기업 목록을 준비하고 있어요</b>
              <small>10초 후 다시 불러오거나 DART에서 공시를 확인하세요.</small>
            </> : <>
              <b role="alert">기업정보를 불러오지 못했어요</b>
              <small>잠시 후 다시 조회하거나 공식 공시 사이트에서 확인하세요.</small>
            </>}
          </span>
          <button type="button" onClick={retry}>
            다시 불러오기
          </button>
          <a className="filing-search-link" href={portal} target="_blank" rel="noopener noreferrer">{sourceName}에서 직접 찾기 <ExternalLink size={14} aria-hidden="true" /></a>
        </div>
      ) : !data?.available ? (
        <div className="company-state">
          <span className="company-state-icon">
            <Building2 size={22} />
          </span>
          <span>
            <b>
              {data?.configured === false ? "공시 조회가 아직 연결되지 않았어요" : market === "US"
                ? "SEC 기업공시가 아직 없어요"
                : "DART 기업정보가 아직 없어요"}
            </b>
            <small>
              {market === "US"
                ? "SEC EDGAR의 티커 검색 결과에서 확인할 수 있어요."
                : "DART에서 이 종목 코드로 검색할 수 있어요."}
            </small>
          </span>
          <a className="filing-search-link" href={portal} target="_blank" rel="noopener noreferrer">{sourceName}에서 직접 찾기 <ExternalLink size={14} aria-hidden="true" /></a>
        </div>
      ) : (
        <>
          {(refreshing || failed) && <p className="filing-reader__refresh" role="status">
            <RefreshCw size={15} aria-hidden="true" />
            {refreshing ? "다시 조회 중 · 이전 조회 결과를 표시하고 있어요." : "새 자료를 받지 못했어요. 이전 조회 결과를 표시하고 있어요."}
          </p>}
          <div className="company-profile">
            <span className="company-building">
              <Building2 size={23} />
            </span>
            <div className="company-profile-copy">
              <div className="company-name-row">
                <h3>{data.profile?.name || symbol}</h3>
                <span className="market-chip">
                  {marketName[data.profile?.market || ""] || (market === "KR" ? "국내 종목" : "미국 종목")}
                </span>
              </div>
              <p>{[symbol, data.profile?.englishName !== data.profile?.name && data.profile?.englishName !== symbol && data.profile?.englishName].filter(Boolean).join(" · ")}</p>
            </div>
          </div>

          {data.sectionStatus?.disclosures === "unavailable" || !Array.isArray(data.disclosures) ? <section className="filing-reader" aria-label="최근 공시">
            <h3>최근 공시</h3><div className="filing-reader__empty"><strong role="alert">공시 목록을 확인하지 못했어요</strong>
              <span>공시가 없다는 뜻은 아니에요. 다시 조회하거나 원문 사이트에서 확인하세요.</span>
              <div className="filing-reader__actions"><button type="button" disabled={refreshing} onClick={retry}>공시 다시 조회</button>
                <a className="filing-search-link" href={portal} target="_blank" rel="noopener noreferrer">{sourceName}에서 직접 찾기 <ExternalLink size={14} aria-hidden="true" /></a></div></div></section>
            : <FilingReader key={market + ":" + symbol} market={market} filings={data.disclosures ?? []} />}

          {market === "KR" && data.sectionStatus?.profile !== "unavailable" && data.sectionStatus?.profile !== "empty" && (
            <div className="company-facts">
              <article>
                <span>
                  <UserRound size={15} />
                </span>
                <div>
                  <small>대표자</small>
                  <b>{data.profile?.ceo || "—"}</b>
                </div>
              </article>
              <article>
                <span>
                  <CalendarDays size={15} />
                </span>
                <div>
                  <small>설립일</small>
                  <b>{dateText(data.profile?.establishedAt)}</b>
                </div>
              </article>
              <article>
                <span>
                  <WalletCards size={15} />
                </span>
                <div>
                  <small>결산월</small>
                  <b>
                    {data.profile?.fiscalMonth
                      ? `${Number(data.profile.fiscalMonth)}월`
                      : "—"}
                  </b>
                </div>
              </article>
              {data.profile?.homepage &&
                /^https?:\/\//i.test(data.profile.homepage) && (
                  <a
                    className="company-homepage"
                    href={data.profile.homepage}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Globe2 size={14} /> 공식 홈페이지{" "}
                    <ExternalLink size={12} />
                  </a>
                )}
            </div>
          )}

          {data.profile?.address && (
            <p className="company-address">
              <MapPin size={13} /> {data.profile.address}
            </p>
          )}

          {market === "KR" &&
            data.financials &&
            data.financials.metrics.length > 0 && (
              <div className="financial-block">
                <div className="financial-title">
                  <div>
                    <span className="insight-section-icon finance">
                      <WalletCards size={16} />
                    </span>
                    <span>
                      <b>핵심 재무정보</b>
                      <small>규모와 손익을 빠르게 비교해 보세요</small>
                    </span>
                  </div>
                  <span className="data-period">
                    {data.financials.year} {data.financials.reportName} ·{" "}
                    {data.financials.scope}
                  </span>
                </div>
                <div className="financial-grid">
                  {data.financials.metrics.map((metric, index) => (
                    <article key={metric.key} data-tone={index % 3}>
                      <small>{metric.label}</small>
                      <strong>
                        {compactMoney(metric.value, metric.currency)}
                      </strong>
                      <span>공시 기준</span>
                    </article>
                  ))}
                </div>
              </div>
            )}

          {data.sectionStatus && (data.sectionStatus.profile === "unavailable" || data.sectionStatus.financials === "unavailable") &&
            <div className="filing-reader__empty"><span>{[data.sectionStatus.profile === "unavailable" && "기업개황", data.sectionStatus.financials === "unavailable" && "재무정보"].filter(Boolean).join("·")}를 확인하지 못했어요.</span><button type="button" disabled={refreshing} onClick={retry}>기업정보 다시 조회</button></div>}
          <p className="dart-note">
            <BadgeCheck size={12} />{" "}
            {market === "US"
              ? "SEC EDGAR 제출 이력 기준"
              : "금융감독원 공시 보고서 기준"}{" "}
            · 투자 권유 자료가 아닙니다.
          </p>
        </>
      )}
    </section>
  );
}
