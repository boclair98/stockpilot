"use client";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { RefreshCw, ChevronDown, X, ArrowUpRight, Search, SlidersHorizontal, Info } from "lucide-react";
import StockRow from "./StockRow";
import MarketLens, { RankingPulse } from "./MarketLens";
import CompanyQuoteBoard from "./CompanyQuoteBoard";
import { BROKER_COMPANIES, type BoardQuote } from "@/lib/company-quotes";
import StockDirectory from "./StockDirectory";
import { BROWSE_METRICS, followMarketBrowseLink, marketBrowseHref, navigateMarketBrowse, parseMarketBrowse, readMarketBrowse, serverMarketBrowse, subscribeMarketBrowse } from "@/lib/market-browse";
import { EMPTY_MARKET_LENS, filterRankedStocks, marketLensActive, type MarketLensValue } from "@/lib/market-lens";
import { type InstrumentIdentity } from "@/lib/instrument-identity";
import { ApiRequestError, requestJson } from "@/lib/reliable-request";
import { normalizeRankingPage, rankingComparisonHref, toggleComparison, type RankedStock, type RankingPage } from "@/lib/ranking-comparison";
import { embeddedDirectoryHref } from "@/lib/stock-directory";

const rankTime = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const rankingGuide = {
  CAP: "상장 주식 수에 주가를 곱한 금액이 큰 순서예요.",
  VOLUME: "거래된 주식 수가 많은 순서예요. 거래 금액과는 달라요.",
  UP: "전일 종가보다 주가가 많이 오른 순서예요. 가격 차이를 백분율로 비교해요.",
  DOWN: "전일 종가보다 주가가 많이 내린 순서예요. 가격 차이를 백분율로 비교해요.",
};
type Stock = RankedStock;
type Page = RankingPage;
class RankingSnapshotChanged extends Error {
  constructor() {
    super("순위가 갱신됐어요. 첫 목록부터 다시 조회해 주세요.");
  }
}
async function load(
  market: "KR" | "US",
  metric: string,
  exchange: string,
  offset: number,
  snapshot: string | undefined,
  signal: AbortSignal,
): Promise<Page> {
  const params = new URLSearchParams({
    market,
    metric,
    exchange,
    limit: "20",
    offset: String(offset),
  });
  if (snapshot) params.set("snapshot", snapshot);
  try {
    const payload = await requestJson<unknown>(`/api/toss-market/browse-rankings?${params}`, { signal, cache: "no-store" }, 15_000);
    return normalizeRankingPage(payload, market, offset);
  } catch (cause) {
    if (cause instanceof ApiRequestError && cause.status === 409) throw new RankingSnapshotChanged();
    throw cause;
  }
}
export default function RankedMarketBrowser({
  visible = true,
  selectedId,
  onSelect,
  savedIds,
  savePending,
  saveError,
  onBrokerQuote,
  onSave,
  children,
  recentInstruments,
}: {
  visible?: boolean;
  selectedId: string;
  onSelect: (item: InstrumentIdentity & { englishName: string }) => Promise<void>;
  savedIds: Set<string>;
  savePending?: boolean;
  saveError?: boolean;
  onBrokerQuote?: (quote: BoardQuote) => void;
  onSave: (item: InstrumentIdentity & { englishName: string }) => void;
  children?: ReactNode;
  recentInstruments?: ReactNode;
}) {
  const browseLocation = useSyncExternalStore(subscribeMarketBrowse, readMarketBrowse, serverMarketBrowse);
  const {market, metric, exchange} = parseMarketBrowse(browseLocation);
  const queryKey = `${market}:${metric}:${exchange}`;
  const [loadedData, setData] = useState<(Page & {queryKey: string; attempt: number}) | null>(null),
    [busy, setBusy] = useState(true),
    [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [comparison, setComparison] = useState<InstrumentIdentity[]>([]);
  const [comparisonMode, setComparisonMode] = useState(false);
  const [selectionNotice, setSelectionNotice] = useState("");
  const data = loadedData?.queryKey === queryKey ? loadedData : null;
  const loaded = data?.attempt === attempt;
  const [lensState, setLensState] = useState<{market: "KR" | "US"; value: MarketLensValue}>({market: "KR", value: {...EMPTY_MARKET_LENS}});
  const lens = lensState.market === market ? lensState.value : EMPTY_MARKET_LENS;
  const setLens = (value: MarketLensValue) => setLensState({market, value});
  const [failedPage, setFailedPage] = useState<"first" | "more" | "snapshot" | null>(null);
  const request = useRef<AbortController | null>(null);
  const rankedList = useRef<HTMLOListElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const directoryLink = useRef<HTMLAnchorElement>(null);
  const focusNewRanks = useRef<string[] | null>(null);
  const browseModeGroup = useRef<HTMLDivElement>(null);
  const restoreModeFocus = useRef(false);
  const comparisonHref = rankingComparisonHref(comparison);
  const [explaining, setExplaining] = useState(false);
  const metricLabel = BROWSE_METRICS.find(([value]) => value === metric)?.[1] ?? "종목";
  const exchangeLabel = ({ KOSPI: "코스피", KOSDAQ: "코스닥", NAS: "나스닥", NYS: "뉴욕", AMS: "아멕스" } as Record<string, string>)[exchange];
  const filtered = filterRankedStocks(data?.items ?? [], lens, savedIds, market === "KR" ? "KRW" : "USD");
  const activeListFilter = data && marketLensActive(lens);
  const directoryHref = embeddedDirectoryHref({market, exchange, q: "", page: 1, limit: 20});
  function focusBrowseMode() {
    browseModeGroup.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus({preventScroll: true});
  }
  function selectForComparison(item: Stock | InstrumentIdentity) {
    const next = toggleComparison(comparison, item);
    setComparison(next.items);
    setSelectionNotice(next.message);
  }
  function clearComparison() {
    focusBrowseMode();
    setComparison([]);
    setSelectionNotice("비교 선택을 모두 해제했어요.");
  }
  function toggleComparisonMode() {
    if (comparisonMode) {
      setComparison([]);
      setSelectionNotice("비교 선택을 끝냈어요.");
    } else {
      setSelectionNotice("목록에서 비교할 종목을 2~3개 골라 주세요.");
    }
    setComparisonMode(!comparisonMode);
  }
  useEffect(() => {
    if (!restoreModeFocus.current) return;
    restoreModeFocus.current = false;
    focusBrowseMode();
  }, [metric]);
  useEffect(() => {
    const ids = focusNewRanks.current;
    if (!ids || !data) return;
    focusNewRanks.current = null;
    const nextRow = ids.map(id => rankedList.current?.querySelector<HTMLButtonElement>(
      `[data-rank-id="${CSS.escape(id)}"] .stock-row-open`,
    )).find(Boolean);
    const target = nextRow ?? moreButton.current ?? directoryLink.current;
    target?.focus({preventScroll: true});
    if (target !== moreButton.current) target?.scrollIntoView({block: "nearest", behavior: "instant"});
  }, [data]);
  // Pagination may still be in flight after the first page has been loaded.
  useEffect(() => () => request.current?.abort(), [visible, queryKey]);
  useEffect(() => {
    const active = parseMarketBrowse(readMarketBrowse());
    // On hydration a bookmarked market/exchange can briefly differ from the
    // static default. Do not start a provider request for that discarded view.
    if (!visible || loaded || metric === "ALL" || metric === "BROKERS" || market !== active.market || metric !== active.metric || exchange !== active.exchange) return;
    const c = new AbortController();
    request.current?.abort();
    request.current = c;
    // Synchronize the pending state with this external, abortable ranking query.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBusy(true);
    setError("");
    setFailedPage(null);
    void load(market, metric, exchange, 0, undefined, c.signal)
      .then((d) => {
        if (!c.signal.aborted) setData({...d, queryKey, attempt});
      })
      .catch((e) => {
        if (!c.signal.aborted) { setError(e instanceof Error ? e.message : "목록을 확인하지 못했어요."); setFailedPage("first"); }
      })
      .finally(() => {
        if (request.current === c) {
          request.current = null;
          setBusy(false);
        }
      });
    return () => c.abort();
  }, [visible, loaded, market, metric, exchange, attempt, queryKey]);
  async function more() {
    if (metric === "ALL" || metric === "BROKERS" || !data?.hasMore || data.nextOffset === null || request.current) return;
    const c = new AbortController();
    request.current = c;
    setBusy(true);
    setError("");
    setFailedPage(null);
    try {
      const next = await load(
        market,
        metric,
        exchange,
        data.nextOffset,
        data.asOf,
        c.signal,
      );
      if (c.signal.aborted) return;
      const seen = new Set(data.items.map(item => item.id));
      if (next.asOf !== data.asOf || next.items.some(item => seen.has(item.id)) || (next.partial && !next.items.length)) throw new RankingSnapshotChanged();
      if (document.activeElement === moreButton.current) focusNewRanks.current = next.items.map(item => item.id);
      setData({ ...next, items: [...data.items, ...next.items], queryKey, attempt });
    } catch (e) {
      if (!c.signal.aborted) {
        setError(e instanceof Error ? e.message : "다시 시도해 주세요.");
        setFailedPage(e instanceof RankingSnapshotChanged ? "snapshot" : "more");
      }
    } finally {
      if (request.current === c) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  const comparisonControl = (
    <button className="start-comparison" type="button" aria-pressed={comparisonMode} onClick={toggleComparisonMode}>
      {comparisonMode ? "비교 선택 끝내기" : "목록에서 비교 종목 고르기"}
    </button>
  );
  const renderDiscoveryHeader = (search: ReactNode) => (
      <header className="market-toolbar-grid min-w-0">
        <div className="market-rankings-topline min-w-0">
          <span className="market-scope-caption" aria-hidden="true">시장 선택</span>
          <div className="ranked-market-switch" role="group" aria-label="시장 선택">
            {(["KR", "US"] as const).map((v) => (
              <button
                type="button"
                key={v}
                aria-pressed={market === v}
                onClick={() => {
                  if (market === v) return;
                  setData(null);
                  setError("");
                  setBusy(true);
                  navigateMarketBrowse(marketBrowseHref(browseLocation, {market: v, exchange: "ALL"}));
                  setLens({ ...EMPTY_MARKET_LENS });
                }}
              >
                {v === "KR" ? "국내" : "미국"}
              </button>
            ))}
          </div>
        </div>
        {search}
        <div className="market-rankings-controls min-w-0">
          <div className="ranked-metric-tabs" ref={browseModeGroup} role="group" aria-label="종목 탐색 방식">
            {BROWSE_METRICS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={metric === value}
                onClick={() => {
                  if (metric === value) return;
                  // Only switching between the catalogue and rankings replaces this header.
                  restoreModeFocus.current = metric === "ALL" || value === "ALL";
                  setData(null);
                  setError("");
                  setBusy(true);
                  navigateMarketBrowse(marketBrowseHref(browseLocation, {metric: value}));
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>
  );
  const comparisonSelection = <>
      {comparisonMode ? <section className="ranking-comparison has-selection" aria-labelledby="ranking-comparison-title">
        <div className="ranking-comparison-heading"><div><h3 id="ranking-comparison-title">함께 비교하기 <span>{comparison.length}/3</span></h3><p>종목 옆 비교 버튼으로 2~3개를 골라보세요.</p></div>
          <div className="comparison-mode-actions">
            {comparison.length ? <button className="ranking-comparison-clear" type="button" onClick={clearComparison}>선택 초기화</button> : null}
            <button className="ranking-comparison-clear" type="button" onClick={() => { toggleComparisonMode(); focusBrowseMode(); }}>비교 선택 끝내기</button>
          </div>
        </div>
        {comparison.length ? <ul className="ranking-comparison-items">{comparison.map(item => <li key={item.id}><span><b>{item.name}</b><small>{item.symbol} · {item.exchange}</small></span><button type="button" aria-label={`${item.name} 비교 선택 해제`} onClick={() => { focusBrowseMode(); selectForComparison(item); }}><X size={16} aria-hidden="true" /></button></li>)}</ul> : null}
        {comparison.length ? <div className="ranking-comparison-action">{comparisonHref ? <Link href={comparisonHref}>선택한 {comparison.length}개 비교 <ArrowUpRight size={16} aria-hidden="true" /></Link> : <button type="button" disabled>2개부터 비교할 수 있어요</button>}<small>계좌·보유 정보는 전달하지 않아요.</small></div> : null}
      </section> : null}
      <p className="ranking-selection-status" role="status">{selectionNotice}</p>
  </>;
  return (
    <section className={`ranked-browser broker-rankings${metric === "ALL" ? " is-directory" : ""}`} aria-label="시장 종목 탐색">
      {metric === "ALL" ? (
        <StockDirectory embedded comparison={comparison} onCompare={comparisonMode ? selectForComparison : undefined}
          recentInstruments={recentInstruments} extraSettings={comparisonControl}
          renderSearchHeader={renderDiscoveryHeader} beforeResults={comparisonSelection} />
      ) : <>
      {renderDiscoveryHeader(children)}
      {metric === "BROKERS" ? visible && (
        <>
          <CompanyQuoteBoard
            key={market}
            items={BROKER_COMPANIES[market]}
            brokers={{market, savedIds, saveError, onQuote: onBrokerQuote, comparing: comparisonMode, comparison, toggleMode: toggleComparisonMode, toggleItem: selectForComparison}}
            onOpen={item => void onSelect({ ...item, englishName: "" })}
            onSave={item => onSave({ ...item, englishName: "" })}
            savePending={savePending}
          />
          {/* The selection grows below the short list so it cannot move the focused row. */}
          {comparisonSelection}
        </>
      ) : <>
      {comparisonSelection}
      <div className="ranked-list-tools">
        <div className="ranked-basis">
          <button type="button" className="rank-explain" aria-expanded={explaining} aria-controls="rank-guide"
            aria-label={`${metricLabel} 순위 설명`} onClick={() => setExplaining(value => !value)}>
            {exchangeLabel ? `${exchangeLabel} · ` : ""}{metricLabel}<Info size={15} aria-hidden="true" />
          </button>
          {data?.asOf && <time dateTime={data.asOf} title="한국시간 기준">{rankTime.format(new Date(data.asOf))}</time>}
          {data?.partial && <span className="ranking-basis-note">일부 자료 지연</span>}
        </div>
        {data?.items.length ? <RankingPulse key={queryKey} items={data.items} movement={lens.movement}
          onChange={movement => setLens({ ...lens, movement })} /> : null}
        <details className="ranked-settings">
          <summary><SlidersHorizontal size={15} aria-hidden="true" /> 조건
            {activeListFilter ? <small className="ranked-filter-active">{filtered.error ? "가격 확인 필요" : `불러온 ${data.items.length}개 중 ${filtered.items.length}개`}</small> : null}
            <ChevronDown size={13} aria-hidden="true" />
          </summary>
          <div className="ranked-settings-body">
              <div className="market-rankings-actions">
                <div className="record-filters ranking-exchange-filter">
                  <label><span>거래소</span><select aria-label="순위 거래소 필터" value={exchange} onChange={e => { setData(null); navigateMarketBrowse(marketBrowseHref(browseLocation, {exchange: e.target.value})); }}>
                    <option value="ALL">전체 거래소</option>
                    {market === "KR" ? <><option value="KOSPI">코스피</option><option value="KOSDAQ">코스닥</option></> : <><option value="NAS">나스닥</option><option value="NYS">뉴욕</option><option value="AMS">아멕스</option></>}
                  </select></label>
                </div>
                <button className="ranked-refresh" type="button" aria-label="순위 새로고침" disabled={busy} onClick={() => { setBusy(true); setError(""); setAttempt(v => v + 1); }}>
                  <RefreshCw size={16} aria-hidden="true" /> 다시 조회
                </button>
              </div>
              {data ? <MarketLens items={data.items} value={lens} currency={market === "KR" ? "KRW" : "USD"} matched={filtered.items.length} error={filtered.error} onChange={setLens}/> : null}
              {comparisonControl}
          </div>
        </details>
      </div>
      <div className="rank-guide" id="rank-guide" hidden={!explaining}>
        <strong>{metricLabel}</strong> {rankingGuide[metric]}
        <p>표시 시각은 순위를 조회한 한국시간이에요. 등락과 조건은 불러온 종목에만 적용돼요.</p>
      </div>
      {Boolean(data?.items.length) ? <div
        className={`stock-list-heading${metric === "CAP" || metric === "VOLUME" ? " with-metric" : ""}`}
      >
        <span>종목</span>
        <span className="rank-price-heading"><span>현재가</span> <span>전일 대비</span></span>
        {metric === "CAP" || metric === "VOLUME" ? (
          <span className="stock-metric-heading">
            {metric === "CAP" ? "시가총액" : "거래량"}
          </span>
        ) : null}
      </div> : null}
      <ol className="ranked-list" ref={rankedList}>
        {filtered.items.map(({ stock: s, rank }) => (
          <li key={s.id} data-rank-id={s.id}>
            <StockRow
              stock={s}
              rank={rank}
              metric={
                metric === "VOLUME"
                  ? s.volume !== null ? `${s.volume.toLocaleString("ko-KR")}주` : "—"
                  : metric === "CAP"
                    ? s.currency === "KRW" &&
                      typeof s.marketCapEok === "number" &&
                      Number.isFinite(s.marketCapEok)
                      ? `${s.marketCapEok.toLocaleString("ko-KR", { maximumFractionDigits: 0 })}억원`
                      : s.currency === "USD" &&
                          typeof s.marketCapUsd === "number" &&
                          Number.isFinite(s.marketCapUsd)
                        ? new Intl.NumberFormat("ko-KR", {
                            style: "currency",
                            currency: "USD",
                            notation: "compact",
                            maximumFractionDigits: 1,
                          }).format(s.marketCapUsd)
                        : "—"
                    : undefined
              }
              active={selectedId === s.id}
              saved={savedIds.has(s.id)}
              metricLabel={metric === "CAP" ? "시가총액" : metric === "VOLUME" ? "거래량" : undefined}
              compared={comparison.some(item => item.id === s.id)}
              onCompare={comparisonMode ? () => selectForComparison(s) : undefined}
              onOpen={() => void onSelect(s)}
              onSave={() => onSave(s)}
            />
          </li>
        ))}
      </ol>
      {busy ? (
        data?.items.length ? <p className="ranked-state" role="status">다음 자료 확인 중…</p> :
          <div className="ranked-pending" role="status">
            <span>{market === "US" ? "미국" : "국내"} {metricLabel} 순위를 확인하고 있어요…</span>
            {Array.from({ length: 6 }, (_, i) => <div key={i} aria-hidden="true"><i/><i/><i/></div>)}
          </div>
      ) : null}
      {error ? (
        <div className={`ranked-state ranked-recovery${data?.items.length ? " has-previous" : ""}`} role="alert">
          <b>{data?.items.length ? "불러온 목록은 그대로 두었어요." : `${metricLabel} 순위를 불러오지 못했어요.`}</b>
          <p>{failedPage === "first" && !data?.items.length && error.includes("다음 자료")
            ? "시세 제공이 늦어지고 있어요. 다시 조회하거나 전체 종목에서 찾아보세요."
            : error}</p>
          <div className="ranked-recovery-actions">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              failedPage === "more" && data?.hasMore
                ? void more()
                : setAttempt((v) => v + 1)
            }
          >
            {failedPage === "snapshot" ? "첫 순위 다시 조회" : failedPage === "more" ? "다음 순위 다시 조회" : "다시 조회"}
          </button>
          {!data?.items.length ? <a href={directoryHref} onClick={followMarketBrowseLink}>전체 종목에서 찾기 <ArrowUpRight size={15} aria-hidden="true" /></a> : null}
          </div>
        </div>
      ) : null}
      {!busy && data?.items.length === 0 && !error ? (
        <p className="ranked-state">이 조건의 자료가 없어요.</p>
      ) : null}
      {!busy && Boolean(data?.items.length) && filtered.items.length === 0 && !error ? <div className="ranked-state lens-empty"><Search size={24} aria-hidden="true"/><b>{filtered.error ? "가격 조건을 확인해 주세요" : "현재 목록에서 찾지 못했어요"}</b><p>{data?.hasMore ? "조건을 바꾸거나 다음 20개를 불러와 더 살펴보세요." : "다른 조건이나 전체 종목 검색으로 찾아보세요."}</p><button type="button" onClick={() => setLens({ ...EMPTY_MARKET_LENS })}>조건 초기화</button></div> : null}
      {data?.hasMore && !error ? (
        <button
          className="ranked-more"
          type="button"
          ref={moreButton}
          aria-disabled={busy}
          onClick={() => void more()}
        >
          <ChevronDown size={15} aria-hidden="true" />
          <span>20개 더 보기</span><small>{` · ${data.items.length.toLocaleString("ko-KR")}개 조회`}</small>
        </button>
      ) : null}
      {data && !data.hasMore && !busy && !error ? <div className="ranked-list-end">
        <div><strong>받은 순위는 여기까지예요</strong><p>상장 종목 목록에서 더 찾아볼 수 있어요.</p></div>
        <a href={directoryHref} onClick={followMarketBrowseLink} ref={directoryLink}>전체 종목 이어 보기 <ArrowUpRight size={16} aria-hidden="true" /></a>
      </div> : null}
      {data ? (
        <p className="ranked-basis">
          {new Date(data.asOf).toLocaleTimeString("ko-KR", {
            hour: "2-digit",
            minute: "2-digit",
          })}{" "}
          조회 · {data.items.length.toLocaleString("ko-KR")}개{data.partial ? " · 일부 자료 지연" : ""}
        </p>
      ) : null}
      </>}
      </>}
      {comparisonHref && metric !== "BROKERS" ? <div className="ranking-comparison-bottom"><span>{comparison.length}개 종목 선택</span><Link href={comparisonHref}>나란히 비교하기 <ArrowUpRight size={16} aria-hidden="true" /></Link><button type="button" aria-label="비교 선택 모두 해제" onClick={clearComparison}><X size={17} aria-hidden="true"/></button></div> : null}
    </section>
  );
}
