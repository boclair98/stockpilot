"use client";

import { useEffect, useId, useState } from "react";
import { ArrowUpDown, Check, Columns2, Plus, RefreshCw, Star } from "lucide-react";
import { latestBoardQuote, QUOTE_BATCH, readCompanyQuotes, type BoardItem, type BoardQuote } from "@/lib/company-quotes";
import { quoteTrace, quoteVenue } from "@/lib/quote-basis";
import type { InstrumentIdentity } from "@/lib/instrument-identity";
import { marketDistribution } from "@/lib/market-lens";
import { rankingComparisonHref } from "@/lib/ranking-comparison";
import StockLogo from "./StockLogo";

type Props = {
  items: BoardItem[];
  onOpen: (item: InstrumentIdentity) => void;
  onSave: (item: InstrumentIdentity) => void;
  savePending?: boolean;
  watchSort?: string;
  onQuote?: (quote: BoardQuote) => void;
  watchComparison?: { comparison: InstrumentIdentity[]; toggleItem: (item: InstrumentIdentity) => void };
  brokers?: {
    market: "KR" | "US";
    savedIds: Set<string>;
    onQuote?: (quote: BoardQuote) => void;
    saveError?: boolean;
    comparing: boolean;
    comparison: InstrumentIdentity[];
    toggleMode: () => void;
    toggleItem: (item: InstrumentIdentity) => void;
  };
};
type Reading = { quote?: BoardQuote; failed: boolean; round: number };
const moment = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const money = {
  KRW: new Intl.NumberFormat("ko-KR", { style: "currency", currency: "KRW" }),
  USD: new Intl.NumberFormat("ko-KR", { style: "currency", currency: "USD", maximumFractionDigits: 6 }),
};
const sign = (n: number) => n > 0 ? "+" : "";

function useBoardReadings(items: BoardItem[], onQuote?: (quote: BoardQuote) => void) {
  const [readings, setReadings] = useState<Record<string, Reading>>({});
  const [round, setRound] = useState(1);
  // Search, sorting, and incoming stream ticks must not start a fresh batch.
  const [batch, setBatch] = useState<BoardItem[]>(() => items.slice(0, QUOTE_BATCH));
  const hidden = batch.some(entry => !items.some(item => entry.id === item.id));
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!batch.length) return;
    const controller = new AbortController();
    // Filtering or removing a row cancels the old queue. Let the user request
    // the new subset once, rather than issuing five reads for each keystroke.
    void readCompanyQuotes(hidden ? [] : batch, controller.signal, (id, quote) => {
      if (quote) onQuote?.(quote);
      setNow(Date.now());
      setReadings(previous => {
        const last = previous[id]?.quote;
        const older = last && quote && Date.parse(quote.asOf) < Date.parse(last.asOf);
        return { ...previous, [id]: { quote: older || !quote ? last : quote, failed: !quote || Boolean(older), round } };
      });
    }).then(() => {
      if (!controller.signal.aborted) setBatch([]);
    });
    return () => controller.abort();
  }, [batch, round, hidden, onQuote]);

  const rows = items.map(item => {
    const read = readings[item.id];
    const quote = latestBoardQuote(read?.quote, item.snapshot);
    const pending = !hidden && batch.some(entry => entry.id === item.id) && read?.round !== round;
    const old = quote && (read?.failed || quote.marketState === "CACHED" || /cache|백업/i.test(quote.source ?? "") || now - Date.parse(quote.asOf) >= 60_000);
    return { item, quote, old, pending, failed: read?.failed, changePercent: read?.failed || quote?.rateAvailable === false ? undefined : quote?.changePercent };
  });
  const unread = items.filter(item => readings[item.id]?.round !== round);
  const failed = items.filter(item => readings[item.id]?.failed);
  function refresh() {
    if (!unread.length) setRound(round + 1);
    setBatch((unread.length ? unread : items).slice(0, QUOTE_BATCH));
  }
  return { rows, busy: batch.length > 0, unread, failed, refresh, retry: () => setBatch(failed.slice(0, QUOTE_BATCH)) };
}

export default function CompanyQuoteBoard({ items, onOpen, onSave, savePending, brokers, watchSort, watchComparison, onQuote }: Props) {
  const { rows, busy, unread, failed, refresh, retry } = useBoardReadings(items, brokers?.onQuote ?? onQuote);
  const [brokerSort, setBrokerSort] = useState("name");
  const sort = watchSort ?? brokerSort;
  const id = useId();
  if (!items.length) return <p className="board-empty" role="status">조건에 맞는 관심종목이 없어요. 검색어나 시장을 바꿔보세요.</p>;
  if (sort === "change" || sort === "decline") {
    rows.sort((a, b) => {
      if (!a.quote || !b.quote) return Number(!!b.quote) - Number(!!a.quote);
      return (sort === "change" ? -1 : 1) * (a.quote.changePercent - b.quote.changePercent);
    });
  }
  const dist = marketDistribution(rows);
  const compareHref = brokers?.comparing && rankingComparisonHref(brokers.comparison);
  const title = brokers ? (brokers.market === "KR" ? "국내 증권사" : "미국 증권사·금융그룹") : "관심종목 시세";
  const nextCount = Math.min(QUOTE_BATCH, unread.length);
  return (
    <section className="company-board" aria-label={title} onFocus={event => {
      if (event.target.matches(":focus-visible")) event.target.scrollIntoView({ block: "nearest", behavior: "instant" });
    }}>
      <div className="board-top">
        {brokers ? <h3>{title} <span>{items.length}곳</span></h3> : null}
        <div className="board-actions">
          {brokers ? <>
            <label>
              <ArrowUpDown size={15} aria-hidden="true" />
              <select aria-label="증권사 정렬" value={brokerSort} onChange={e => setBrokerSort(e.target.value)}>
                <option value="name">이름순</option>
                <option value="change">등락률 높은순</option>
                <option value="decline">등락률 낮은순</option>
              </select>
            </label>
            <button type="button" aria-pressed={brokers.comparing} onClick={brokers.toggleMode}>
              <Columns2 size={16} aria-hidden="true" />{brokers.comparing ? "비교 종료" : "종목 비교"}
            </button>
          </> : <span className="board-caption">관심종목 시세</span>}
          <button type="button" disabled={busy} onClick={refresh}>
            <RefreshCw size={15} aria-hidden="true" />
            {busy ? "시세 조회 중" : unread.length === items.length ? `${nextCount}개 시세 조회` : unread.length ? `다음 ${nextCount}개 조회` : items.length > QUOTE_BATCH ? "첫 5개 갱신" : "시세 갱신"}
          </button>
        </div>
      </div>
      {brokers?.comparing ? <div className="board-selection">
        <span>{brokers.comparison.length}/3 선택</span>
        {compareHref ? <a href={compareHref}>선택한 {brokers.comparison.length}개 비교</a> : <span>비교할 종목을 2~3개 골라주세요.</span>}
      </div> : null}
      <div className="board-breadth">
        <div role="status">
          <span className="board-up">상승 <b>{dist.up}</b></span>
          <span>보합 <b>{dist.flat}</b></span>
          <span className="board-down">하락 <b>{dist.down}</b></span>
          {dist.unknown > 0 ? <span>미확인 <b>{dist.unknown}</b></span> : null}
        </div>
        <div className="board-track" aria-hidden="true">
          {(["up", "flat", "down", "unknown"] as const).map(key =>
            dist[key] ? <i key={key} className={`board-${key}`} style={{ flexGrow: dist[key] }} /> : null)}
        </div>
      </div>
      {brokers?.saveError ? <p className="board-error" role="status">
        관심종목 저장 상태를 확인하지 못했어요. <a href="#favorite-board-title">관심종목에서 다시 조회</a>
      </p> : null}
      {failed.length ? <div className="board-error">
        <span role="alert">{failed.length === rows.length ? "시세를 불러오지 못했어요." : `${failed.length}개 종목의 시세를 확인하지 못했어요.`}</span>
        <button type="button" disabled={busy} onClick={retry}>실패 {Math.min(failed.length, QUOTE_BATCH)}개 재조회</button>
      </div> : null}
      <div className="board-heading" aria-hidden="true">
        <span>종목</span><span>현재가</span><span>전일 대비</span><span>조회 시각 · 한국시간</span><span>관심</span>
      </div>
      <ul className="company-rows" aria-busy={busy}>
        {rows.map(({ item, quote, old, pending, failed }, index) => {
          const saved = brokers?.savedIds.has(item.id) ?? true;
          const selection = brokers?.comparing ? brokers : watchComparison;
          const compared = selection?.comparison.some(entry => entry.id === item.id);
          const change = quote?.changePercent;
          const move = change ? change > 0 ? "board-up" : "board-down" : "";
          const price = money[item.currency];
          const rowId = `${id}-${index}`;
          return (
            <li key={item.id}>
              <button type="button" className="company-open" aria-label={`${item.name} 상세 보기`} aria-describedby={rowId} onClick={() => onOpen(item)}>
                <StockLogo name={item.name} symbol={item.symbol} color="var(--ws-brand)" logoUrl={quote?.logoUrl ?? item.logoUrl} />
                <span className="company-name"><b>{item.name}</b><small>{item.symbol} · {quote && item.market === "KR" ? quoteVenue(quote) : item.exchange}</small></span>
                <span id={rowId} className="company-values" title={quote && quoteTrace(quote)}>
                  <b>{quote ? price.format(quote.price) : "—"}</b>
                  <span className={`company-change ${move}`}>
                    {quote ? <>
                      <span>{quote.changeAvailable === false ? "—" : sign(quote.change) + price.format(quote.change)}</span>
                      <strong>{quote.rateAvailable === false ? "—" : sign(quote.changePercent) + quote.changePercent.toFixed(2) + "%"}</strong>
                    </> : failed ? "조회 실패" : pending ? "조회 중" : "미조회"}
                  </span>
                  <span className="company-time">
                    {quote ? <>{old ? "이전 " : ""}<time dateTime={quote.asOf}>{moment.format(Date.parse(quote.asOf))}</time></> : null}
                  </span>
                </span>
              </button>
              <button type="button" className="company-save" disabled={savePending} aria-pressed={saved}
                aria-label={`${item.name} 관심종목 ${saved ? "제거" : "추가"}`} onClick={() => onSave(item)}>
                <Star size={19} fill={saved ? "currentColor" : "none"} aria-hidden="true" />
              </button>
              {selection ? <button type="button" className="company-compare" aria-pressed={compared}
                aria-label={`${item.name} 비교 ${compared ? "제외" : "추가"}`} onClick={() => selection.toggleItem(item)}>
                {compared ? <Check size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}비교
              </button> : null}
            </li>
          );
        })}
      </ul>
      <p className="board-note">
        {brokers ? "증권업을 하는 상장사 일부를 모았어요. " : null}
        KIS · 한국시간 조회 기준. 모의주문은 국내 KRX·NXT 통합, 미국 현지 시세를 다시 확인해요.
      </p>
    </section>
  );
}
