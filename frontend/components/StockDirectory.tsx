"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, ChartNoAxesColumnIncreasing, ChevronDown, ChevronLeft, ChevronRight, ChevronsRight, GitCompareArrows, Check, ListFilter, RefreshCw, Search, X } from "lucide-react";
import WorkspaceControls from "./WorkspaceControls";
import StockLogo from "./StockLogo";
import DirectoryPresets from "./DirectoryPresets";
import type { InstrumentIdentity } from "@/lib/instrument-identity";
import { ApiRequestError, requestJson } from "@/lib/reliable-request";
import { DIRECTORY_EXCHANGES, directoryRequest, directorySearch, embeddedDirectoryCriteria, embeddedDirectoryHref, instrumentDetailHref, parseDirectoryCriteria, validateDirectoryPage, type DirectoryCriteria, type DirectoryPage } from "@/lib/stock-directory";
import { MARKET_BROWSE_EVENT, followInstrumentDetailLink, navigateMarketBrowse, readMarketBrowse, takeDirectoryReturnPosition } from "@/lib/market-browse";

const NAV_EVENT = "stockpilot:directory-navigation";
const subscribe = (callback: () => void) => {
  window.addEventListener("popstate", callback);
  window.addEventListener(NAV_EVENT, callback);
  window.addEventListener(MARKET_BROWSE_EVENT, callback);
  window.addEventListener("hashchange", callback);
  return () => { window.removeEventListener("popstate", callback); window.removeEventListener(NAV_EVENT, callback); window.removeEventListener(MARKET_BROWSE_EVENT, callback); window.removeEventListener("hashchange", callback); };
};
const readSearch = () => location.search;
const serverSearch = () => "";
const number = (value: number) => value.toLocaleString("ko-KR");
const receivedTime = new Intl.DateTimeFormat("ko-KR", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Seoul" });
const exchangeName = (market: DirectoryCriteria["market"], exchange: string) =>
  DIRECTORY_EXCHANGES[market].find(([key]) => key === exchange)?.[1] ?? exchange;

class DirectorySnapshotChanged extends Error {
  constructor() { super("상장 목록이 갱신됐어요. 첫 페이지부터 다시 조회해 주세요."); }
}

export default function StockDirectory({ embedded = false, comparison = [], onCompare, recentInstruments, extraSettings, renderSearchHeader, beforeResults }: {
  embedded?: boolean;
  comparison?: InstrumentIdentity[];
  onCompare?: (item: InstrumentIdentity) => void;
  recentInstruments?: ReactNode;
  extraSettings?: ReactNode;
  renderSearchHeader?: (search: ReactNode) => ReactNode;
  beforeResults?: ReactNode;
} = {}) {
  const search = useSyncExternalStore(subscribe, embedded ? readMarketBrowse : readSearch, serverSearch);
  const criteria = embedded ? embeddedDirectoryCriteria(search) : parseDirectoryCriteria(search);
  const key = directorySearch(criteria);
  const [result, setResult] = useState<{ key: string; data: DirectoryPage } | null>(null);
  const [error, setError] = useState<{ key: string; message: string; expired: boolean } | null>(null);
  const [continuation, setContinuation] = useState<{ base: DirectoryPage; batches: DirectoryPage["items"][] } | null>(null);
  const [nextFailure, setNextFailure] = useState<{ base: DirectoryPage; message: string; expired: boolean } | null>(null);
  const [nextPending, setNextPending] = useState<{ base: DirectoryPage; controller: AbortController } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pendingKey, setPendingKey] = useState("");
  const panelId = useId();
  const [panel, setPanel] = useState<"settings" | "coverage" | null>(null);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const coverageTrigger = useRef<HTMLButtonElement>(null);
  const version = useRef<{ group: string; snapshot: string } | null>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const nextButton = useRef<HTMLButtonElement>(null);
  const nextRequest = useRef<AbortController | null>(null);
  const focusAppended = useRef<string | null>(null);
  const focusResultKey = useRef<string | null>(null);
  const composing = useRef(false);
  const page = result?.key === key ? result.data : null;
  const failure = error?.key === key ? error : null;
  const loading = !page && !failure;
  const appended = page && continuation?.base === page ? continuation.batches : null;
  const visibleItems = page ? appended ? [...page.items, ...appended.flat()] : page.items : [];
  const continuationError = page && nextFailure?.base === page ? nextFailure : null;
  const nextBusy = Boolean(page && nextPending?.base === page);
  const lastVisiblePage = criteria.page + (appended?.length ?? 0);
  const nextCount = embedded && page && visibleItems.length
    ? Math.max(0, Math.min(criteria.limit, page.total - page.offset - visibleItems.length))
    : 0;

  useEffect(() => {
    const controller = new AbortController();
    const current = parseDirectoryCriteria(key);
    const group = `${current.market}:${current.exchange}`;
    const snapshot = version.current?.group === group ? version.current.snapshot : "";
    void requestJson<unknown>(directoryRequest(current, snapshot), { signal: controller.signal, cache: "no-store" }, 20000)
      .then(value => {
        if (controller.signal.aborted) return;
        const data = validateDirectoryPage(value, current);
        version.current = {group, snapshot: data.snapshot};
        setResult({key, data}); setError(null); setPendingKey("");
      }).catch(cause => {
        if (controller.signal.aborted) return;
        setError({key, message: cause instanceof Error ? cause.message : "종목 목록을 불러오지 못했어요.", expired: cause instanceof ApiRequestError && cause.status === 409});
        setPendingKey("");
      });
    return () => {
      controller.abort();
      nextRequest.current?.abort();
      nextRequest.current = null;
    };
  }, [key, attempt]);

  useEffect(() => {
    const id = focusAppended.current;
    if (!id || !continuation) return;
    focusAppended.current = null;
    const row = listRef.current?.querySelector<HTMLAnchorElement>(`[data-catalog-instrument="${CSS.escape(id)}"]`);
    row?.focus({preventScroll: true});
    row?.scrollIntoView({block: "nearest", behavior: "instant"});
  }, [continuation]);

  useEffect(() => {
    if (focusResultKey.current === key && (result?.key === key || error?.key === key)) {
      statusRef.current?.focus({preventScroll: true});
      statusRef.current?.scrollIntoView({block: "nearest", behavior: "instant"});
      focusResultKey.current = null;
    }
  }, [result, error, key]);

  useEffect(() => {
    if (!embedded || (!page && !failure) || !history.state?.stockpilotDirectoryPosition) return;
    const frame = requestAnimationFrame(() => {
      const workspace = document.querySelector(".view-market .market-directory");
      if (!workspace) return;
      const position = takeDirectoryReturnPosition();
      if (!position) return;
      const row = workspace.querySelector<HTMLAnchorElement>(`[data-catalog-instrument="${CSS.escape(position.instrumentId)}"]`);
      if (row) {
        window.scrollTo({top: position.scrollTop, behavior: "instant"});
        row.focus({preventScroll: true});
        row.scrollIntoView({block: "nearest", behavior: "instant"});
      } else {
        statusRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [embedded, search, page, failure]);

  function navigate(patch: Partial<DirectoryCriteria>, focusAfterLoad = false) {
    const next = {...criteria, ...patch};
    const nextKey = directorySearch(next);
    if (nextKey === key) return;
    focusResultKey.current = focusAfterLoad || (Object.keys(patch).length === 1 && patch.page !== undefined) ? nextKey : null;
    if (embedded) navigateMarketBrowse(embeddedDirectoryHref(next));
    else {
      history.pushState(null, "", `/stocks?${nextKey}`);
      window.dispatchEvent(new Event(NAV_EVENT));
    }
  }
  function retry(focusAfterLoad = false) {
    nextRequest.current?.abort();
    nextRequest.current = null;
    version.current = null;
    setError(null); setResult(null); setPendingKey(key);
    if (failure?.expired && criteria.page !== 1) navigate({page: 1}, focusAfterLoad);
    else {
      if (focusAfterLoad) focusResultKey.current = key;
      setAttempt(value => value + 1);
    }
  }
  function collapseAppended() {
    if (!appended && !nextBusy && !continuationError) return;
    nextRequest.current?.abort();
    nextRequest.current = null;
    setContinuation(null);
    setNextFailure(null);
    statusRef.current?.focus({preventScroll: true});
    statusRef.current?.scrollIntoView({block: "nearest", behavior: "instant"});
  }
  async function loadNext() {
    if (!page || !nextCount || nextRequest.current || failure || pendingKey === key) return;
    if (continuationError?.expired) {
      version.current = null;
      if (criteria.page === 1) retry(true);
      else navigate({page: 1}, true);
      return;
    }
    const controller = new AbortController();
    nextRequest.current = controller;
    setNextPending({base: page, controller});
    setNextFailure(null);
    const nextCriteria = {...criteria, page: lastVisiblePage + 1};
    try {
      const value = await requestJson<unknown>(directoryRequest(nextCriteria, page.snapshot), {signal: controller.signal, cache: "no-store"}, 20000);
      if (controller.signal.aborted) return;
      const next = validateDirectoryPage(value, nextCriteria);
      const shownIds = new Set(visibleItems.map(item => item.id));
      if (next.snapshot !== page.snapshot || next.total !== page.total || next.partial !== page.partial ||
          next.offset !== page.offset + visibleItems.length || !next.items.length || next.items.some(item => shownIds.has(item.id))) {
        throw new DirectorySnapshotChanged();
      }
      if (document.activeElement === nextButton.current) focusAppended.current = next.items[0].id;
      setContinuation({base: page, batches: [...(appended ?? []), next.items]});
    } catch (cause) {
      if (!controller.signal.aborted) {
        const expired = cause instanceof DirectorySnapshotChanged || cause instanceof ApiRequestError && cause.status === 409;
        setNextFailure({base: page, expired, message: expired ? "상장 목록이 갱신됐어요. 불러온 종목은 그대로 두었어요." : "다음 종목을 불러오지 못했어요. 불러온 목록은 그대로 두었어요."});
      }
    } finally {
      if (nextRequest.current === controller) nextRequest.current = null;
      setNextPending(current => current?.controller === controller ? null : current);
    }
  }
  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (composing.current) return;
    const q = String(new FormData(event.currentTarget).get("q") || "").trim().slice(0,80);
    if (criteria.q === q && criteria.page === 1 && failure) {
      retry();
      return;
    }
    navigate({q, page: 1}, true);
  }
  const pages = page ? Math.max(1, Math.ceil(page.total / criteria.limit)) : 1;
  const refreshing = pendingKey === key;
  const marketName = criteria.market === "KR" ? "한국 주식" : "미국 주식";
  const scopeName = `${marketName} · ${criteria.exchange === "ALL" ? "전체 거래소" : exchangeName(criteria.market, criteria.exchange)}`;
  const missingExchanges = page?.coverage.filter(({available}) => !available) ?? [];
  const incompleteEmpty = page?.partial && page.total === 0;
  const positionLabel = page && visibleItems.length
    ? `${number(page.offset + 1)}–${number(page.offset + visibleItems.length)}번째`
    : "";
  const orderLabel = criteria.q ? "일치도순" : "종목코드순";
  const standaloneSummary = positionLabel ? `${scopeName} · ${positionLabel} · ${orderLabel}` : scopeName;
  const resultTitle = !page
    ? failure ? "목록을 확인해 주세요" : refreshing ? "다시 조회하는 중" : "종목 목록을 불러오는 중"
    : incompleteEmpty ? "수신 범위에 결과 없음"
    : page.partial ? `수신 범위 ${number(page.total)}개`
    : criteria.q ? `검색 결과 ${number(page.total)}개`
    : `전체 ${number(page.total)}개`;

  const Root = embedded ? "div" : "main";
  const filters = <>
    <div className="directory-filters">
      <div className="directory-exchanges" aria-label="거래소 선택">{DIRECTORY_EXCHANGES[criteria.market].map(([exchange, label]) => <button key={exchange} type="button" aria-pressed={criteria.exchange === exchange} onClick={() => navigate({exchange, page: 1})}>{label}</button>)}</div>
      <label className="directory-size"><ListFilter size={16} aria-hidden="true" /><span>표시</span><select aria-label="한 페이지 종목 수" value={criteria.limit} onChange={event => navigate({limit: Number(event.target.value), page: 1})}>{[20,50,100].map(limit => <option key={limit} value={limit}>{limit}개씩</option>)}</select></label>
    </div>
    <DirectoryPresets criteria={criteria} onApply={navigate}/>
    {extraSettings ? <div className="directory-extra-settings">{extraSettings}</div> : null}
  </>;
  const partialNotice = page?.partial ? <p className="directory-partial-note"><strong>일부 자료 미수신</strong> <span>{missingExchanges.length > 0 ? `${missingExchanges.map(item => exchangeName(criteria.market, item.exchange)).join(", ")} 자료를 받지 못했어요.` : "선택한 범위의 자료를 모두 받지 못했어요."} 받은 종목만 표시해요.</span></p> : null;
  const resultSummary = <div className="directory-result-summary" role="status" aria-atomic="true" ref={statusRef} tabIndex={-1}>
    <div className="directory-result-title"><strong>{resultTitle}</strong>{embedded && page?.partial ? <span className="sr-only">일부 거래소 자료가 누락됐어요.</span> : null}</div>
    {embedded && positionLabel ? <p className="directory-result-meta"><span>{positionLabel}</span>{" "}<span>{orderLabel}</span></p> : null}
    {!embedded ? <p>{standaloneSummary}</p> : null}
    {!embedded ? partialNotice : null}
  </div>;
  const coverageCount = page ? `${page.coverage.filter(source => source.available).length}/${page.coverage.length}개 거래소 수신` : "";
  const coverageDetails = page ? <>
    <p>선택한 범위에서 받았던 종목은 {number(page.universeTotal)}개예요. 목록 수신 시각은 시세 기준 시간이 아니며, 가격은 종목 상세에서 조회할 수 있어요.</p>
    <ul>{page.coverage.map(source => <li key={source.exchange}><b>{exchangeName(criteria.market, source.exchange)}</b><span>{source.available ? "수신 완료" : "미수신"}</span>{source.available && source.loadedAt ? <time dateTime={source.loadedAt}>{receivedTime.format(new Date(source.loadedAt))} (한국 시간)</time> : null}</li>)}</ul>
    <p>코스피·코스닥·나스닥·뉴욕·아멕스의 제공 목록을 사용해요. 선물·옵션·장외주식 등 모든 금융상품을 포함하지 않으며, 시세가 없거나 거래가 제한된 종목은 모의주문이 어려울 수 있어요.</p>
  </> : null;
  const searchToolbar = (
      <div className="directory-toolbar" id={embedded ? "search-card" : undefined}>
        {!embedded ? <div className="directory-markets" aria-label="국가 선택">{(["KR", "US"] as const).map(market => <button key={market} type="button" aria-pressed={criteria.market === market} onClick={() => navigate({market, exchange: "ALL", page: 1})}>{market === "KR" ? "한국 주식" : "미국 주식"}</button>)}</div> : null}
        {embedded ? <div className="discovery-search-meta">
          <label htmlFor="directory-query">상장 종목 검색</label>
          <span id="directory-search-scope">{scopeName}</span>
        </div> : null}
        <form className="directory-search" key={`${criteria.market}:${criteria.q}`} onSubmit={submitSearch} role="search" aria-label="전체 상장 종목 검색">
          {!embedded ? <label className="sr-only" htmlFor="directory-query">회사명·종목코드·티커</label> : null}<Search size={19} aria-hidden="true" />
          <input id="directory-query" data-market-search={embedded || undefined} aria-describedby={embedded ? "directory-search-scope" : undefined} name="q" type="search" defaultValue={criteria.q} maxLength={80} placeholder={criteria.market === "US" ? "이름·티커" : "이름·코드"} autoComplete="off" onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onBlur={() => { composing.current = false; }} onKeyDown={event => { if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }} />
          <button type="submit">검색</button>
        </form>
      </div>
  );
  return <Root className={`stock-directory${embedded ? " market-directory" : ""}`}>
    {!embedded ? <><header className="directory-topbar">
      <Link className="directory-brand" href="/"><span><ChartNoAxesColumnIncreasing size={19} aria-hidden="true" /></span>StockPilot</Link>
      <nav aria-label="시장 탐색"><Link href="/#market-rankings"><ArrowLeft size={16} />시장 순위</Link><span aria-current="page">전체 종목</span></nav>
      <WorkspaceControls themeOnly />
    </header>
    <section className="directory-intro">
      <div><p className="directory-eyebrow">STOCK EXPLORER</p><h1>전체 종목</h1><p>한국·미국 상장 종목을 회사명·코드·티커로 찾아보세요.</p></div>
      <Link href="/compare">종목 비교<ArrowUpRight size={17} /></Link>
    </section></> : null}
    <section className="directory-workspace" aria-label="전체 종목 탐색">
      {renderSearchHeader ? renderSearchHeader(searchToolbar) : searchToolbar}
      {!criteria.q && recentInstruments ? <div className="search-card directory-recents">{recentInstruments}</div> : null}
      {beforeResults}
      {embedded ? <div className="directory-result-tools" onKeyDown={event => {
        if (event.key !== "Escape" || !panel || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        (panel === "settings" ? settingsTrigger : coverageTrigger).current?.focus();
        setPanel(null);
      }}>
        <div className="directory-list-status">
          {resultSummary}
          {partialNotice}
          <div className="directory-result-actions">
            <button className="directory-control directory-refresh" type="button" aria-label="전체 종목 새로 조회" title="전체 종목 새로 조회" aria-disabled={loading || refreshing} onClick={() => { if (!loading && !refreshing) retry(); }}><RefreshCw size={17} aria-hidden="true" /></button>
            <button className="directory-control" type="button" ref={coverageTrigger} aria-expanded={panel === "coverage"} aria-controls={`${panelId}-coverage`} onClick={() => setPanel(panel === "coverage" ? null : "coverage")}>자료 범위<ChevronDown size={14} aria-hidden="true" /></button>
            <button className="directory-control" type="button" ref={settingsTrigger} aria-expanded={panel === "settings"} aria-controls={`${panelId}-settings`} onClick={() => setPanel(panel === "settings" ? null : "settings")}><ListFilter size={16} aria-hidden="true" />조건<ChevronDown size={14} aria-hidden="true" /></button>
          </div>
        </div>
        <div className="directory-coverage directory-tool-panel" id={`${panelId}-coverage`} hidden={panel !== "coverage"}>
          {page ? <><strong>{coverageCount}</strong>{coverageDetails}</> : <p>{failure ? "목록을 다시 조회하면 자료 범위를 확인할 수 있어요." : "자료 범위를 확인하는 중이에요."}</p>}
        </div>
        <div className="directory-settings directory-tool-panel" id={`${panelId}-settings`} hidden={panel !== "settings"}>
          {filters}
        </div>
      </div> : <>
        {filters}
        <div className="directory-list-status">
          {resultSummary}
          <button className="directory-refresh" type="button" aria-label="전체 종목 새로 조회" disabled={loading || refreshing} onClick={() => retry()}><RefreshCw size={17} aria-hidden="true" /></button>
        </div>
      </>}
      {criteria.q ? <div className="directory-query-chip"><span>검색어: ‘{criteria.q}’</span><button aria-label="종목 검색 해제" type="button" onClick={() => navigate({q: "", page: 1})}><X size={16}/></button></div> : null}
      {failure ? <div className="directory-state" role="alert"><h2>목록을 불러오지 못했어요</h2><p>{failure.message}</p><button type="button" onClick={() => retry(true)}>{failure.expired ? "첫 페이지 다시 조회" : "다시 조회"}</button></div> : null}
      {loading ? <div className="directory-skeleton" aria-label="종목 목록 불러오는 중" aria-busy="true">{Array.from({length: 8}, (_, i) => <div key={i}><span/><i/><b/></div>)}</div> : null}
      {page ? <>
        {!embedded ? <details className="directory-coverage" key={scopeName}>
          <summary>자료 범위 <span>{coverageCount}</span></summary>
          {coverageDetails}
        </details> : null}
        {page.items.length > 0 ? <>
        <div className={`directory-columns${onCompare ? " has-comparison" : ""}`} aria-hidden="true"><span>종목 / 티커</span><span>거래소</span><span>시세 · 차트</span>{onCompare ? <span>비교</span> : null}</div>
        <ul ref={listRef} className={`directory-list${onCompare ? " has-comparison" : ""}`}>{visibleItems.map(item => <li key={item.id}><Link className="directory-instrument" data-catalog-instrument={item.id} href={instrumentDetailHref(item, embedded ? criteria : undefined)} prefetch={false} onClick={embedded ? followInstrumentDetailLink : undefined}>
          <StockLogo name={item.name} symbol={item.symbol} logoUrl={item.logoUrl} color="#5262db" />
          <span className="directory-identity"><strong>{item.name}</strong><span><b>{item.symbol}</b>{item.englishName && item.englishName !== item.name ? <small>{item.englishName}</small> : null}{embedded ? <span className="directory-compact-meta"><span>{item.listingMarket || item.exchange}</span><span>{item.currency}</span></span> : null}</span></span>
          <span className="directory-exchange">{item.listingMarket || item.exchange}<small>{item.currency}</small></span>
          <span className="directory-open">시세 보기<ArrowUpRight size={17} aria-hidden="true" /></span>
        </Link>{onCompare ? <button className="directory-compare" type="button" aria-label={`${item.name} 비교 ${comparison.some(entry => entry.id === item.id) ? "선택 해제" : "추가"}`} aria-pressed={comparison.some(entry => entry.id === item.id)} onClick={() => onCompare(item)}>{comparison.some(entry => entry.id === item.id) ? <Check size={17} aria-hidden="true"/> : <GitCompareArrows size={17} aria-hidden="true"/>}<span>비교</span></button> : null}</li>)}</ul>
        </> : <div className="directory-state"><Search size={26} aria-hidden="true" />
          <h2>{page.total > 0 ? "이 페이지에는 종목이 없어요" : incompleteEmpty ? "종목 전체를 확인하지 못했어요" : "찾는 종목이 없어요"}</h2>
          <p>{page.total > 0 ? "목록 범위 안의 페이지로 돌아가 주세요." : incompleteEmpty ? "받지 못한 거래소 자료에 찾는 종목이 있을 수 있어요." : "검색어를 줄이거나 다른 거래소를 선택해 보세요."}</p>
          {incompleteEmpty ? <button type="button" onClick={() => retry(true)}>같은 조건 다시 조회</button>
            : page.total > 0 || criteria.q || criteria.exchange !== "ALL" ? <button type="button" onClick={() => navigate({page: 1, ...(page.total === 0 ? {q: "", exchange: "ALL"} : {})})}>목록 다시 보기</button> : null}
        </div>}
        {embedded && nextCount > 0 ? <div className="directory-continuation">
          {continuationError ? <p role="alert">{continuationError.message}</p> : null}
          <button className="directory-more" type="button" ref={nextButton} aria-disabled={nextBusy} onClick={() => void loadNext()}>
            <ChevronDown size={16} aria-hidden="true" />
            {nextBusy ? "다음 종목 확인 중…" : continuationError?.expired ? "첫 페이지 다시 조회" : continuationError ? "다음 종목 다시 조회" : `${number(nextCount)}개 더 보기`}
          </button>
        </div> : null}
        {embedded && !nextCount && appended ? <p className="directory-continuation-end" role="status">받은 목록을 끝까지 봤어요.</p> : null}
        {page.total > 0 ? (
        <nav className="directory-pagination" aria-label="종목 목록 페이지">
          <div className="directory-page-actions"><button type="button" disabled={criteria.page <= 1 && !appended} onClick={() => criteria.page === 1 ? collapseAppended() : navigate({page: 1})}>처음</button><button type="button" aria-label="이전 종목 페이지" disabled={criteria.page <= 1} onClick={() => navigate({page: criteria.page - 1})}><ChevronLeft size={18}/></button><span><b>{appended ? `${number(criteria.page)}–${number(lastVisiblePage)}` : number(criteria.page)}</b> / {number(pages)}</span><button type="button" aria-label="다음 종목 페이지" disabled={lastVisiblePage >= pages} onClick={() => navigate({page: lastVisiblePage + 1})}><ChevronRight size={18}/></button><button type="button" aria-label="마지막 종목 페이지" disabled={criteria.page >= pages} onClick={() => navigate({page: pages})}><ChevronsRight size={18}/></button></div>
          <form key={`${criteria.page}:${pages}`} onSubmit={event => {event.preventDefault(); const value = Number(new FormData(event.currentTarget).get("page")); if (!Number.isInteger(value) || value < 1 || value > pages) return; if (value === criteria.page) collapseAppended(); else navigate({page: value});}}><label htmlFor="directory-page">페이지 이동</label><input id="directory-page" name="page" type="number" inputMode="numeric" min={1} max={pages} defaultValue={Math.min(criteria.page,pages)} required/><button type="submit">이동</button></form>
        </nav>) : null}
      </> : null}
    </section>
    {!embedded ? <p className="directory-disclaimer">실제 시세로 살펴보고, 연습용 자금으로 투자해요. 실제 돈으로 거래하지 않습니다.</p> : null}
  </Root>;
}
