"use client";

import {
  ArrowLeft,
  ArrowRight,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  Minus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Target,
} from "lucide-react";
import Link from "next/link";
import WorkspaceControls, { useDisplay } from "@/components/WorkspaceControls";
import { PilotMark } from "@/components/StockPilotShellParts";
import { useEffect, useRef, useState } from "react";
import { requestJson } from "@/lib/reliable-request";
import { chartPrice, parseStockHistory, type StockHistoryPoint } from "@/lib/stock-chart";
import { practiceQuantity } from "@/lib/practice-validation";
import { directionOf, summarizePredictions, type Direction } from "@/lib/practice-prediction";
import {
  practiceAmount, practiceCash, practiceStart, rateTone, receiptMoney, signedPercent, tradeAmounts,
  type Currency, type PracticeSide,
} from "@/lib/replay-calculations";

type Preset = {
  symbol: string;
  name: string;
  market: "KR" | "US";
  currency: Currency;
  exchange: string;
};
type Candle = StockHistoryPoint;
type Trade = {
  side: PracticeSide;
  date: string;
  price: number;
  quantity: number;
  gross: bigint;
  fee: bigint;
  tax: bigint;
  net: bigint;
  before: bigint;
  after: bigint;
};

type Reflection = {
  date: string; nextDate: string; close: number; nextClose: number;
  bought: number; sold: number; note: string; prediction: Direction | null;
};

const directions = {
  up: { label: "상승", icon: ArrowUpRight },
  flat: { label: "보합", icon: Minus },
  down: { label: "하락", icon: ArrowDownRight },
};

function RevealedPrices({ points, currency }: { points: Candle[]; currency: Currency }) {
  const values = points.map(point => point.close);
  const direction = directionOf(values[0], values[values.length - 1]);
  return (
    <details className="replay-prices">
      <summary>
        공개 종가 {points.length}일
        {direction && points.length > 1 && <span>첫날 대비 {directions[direction].label}</span>}
      </summary>
      <p>최저 {chartPrice(Math.min(...values), currency)} · 최고 {chartPrice(Math.max(...values), currency)}</p>
      <div role="region" aria-label="공개된 거래일별 종가" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">거래일</th><th scope="col">종가</th></tr></thead>
          <tbody>{points.slice().reverse().map(point => (
            <tr key={point.date}>
              <th scope="row">{point.date}</th><td>{chartPrice(point.close, currency)}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  );
}

function outcome(record: Reflection) {
  const actual = directionOf(record.close, record.nextClose);
  if (!actual) return "비교 불가";
  if (!record.prediction) return "건너뜀";
  return actual === record.prediction ? "적중" : "빗나감";
}

function PredictionResult({ record }: { record: Reflection }) {
  const actual = directionOf(record.close, record.nextClose);
  return (
    <span className="prediction-outcome">
      <strong>{outcome(record)}</strong>
      {record.prediction && <span>예상 {directions[record.prediction].label}</span>}
      {actual && <span data-direction={actual}>실제 {directions[actual].label}</span>}
    </span>
  );
}

// Keep some context, but always leave an unrevealed observation when possible.
const startingIndex = (length: number) => Math.max(0, Math.min(9, length - 2));

const presets: Preset[] = [
  { symbol: "005930", name: "삼성전자", market: "KR", currency: "KRW", exchange: "KRX" },
  { symbol: "000660", name: "SK하이닉스", market: "KR", currency: "KRW", exchange: "KRX" },
  { symbol: "AAPL", name: "Apple", market: "US", currency: "USD", exchange: "NAS" },
  { symbol: "TSLA", name: "Tesla", market: "US", currency: "USD", exchange: "NAS" },
];

const money = (value: number, currency: Currency) =>
  new Intl.NumberFormat("ko-KR", {
    style: "currency",
    currency,
    maximumFractionDigits: currency === "KRW" ? 0 : 2,
  }).format(value);

type PracticeSession = {
  items: Candle[];
  index: number;
  cash: bigint;
  position: number;
  averagePrice: number;
  quantity: string;
  trades: Trade[];
  note: string;
  prediction: Direction | null;
  missesOnly: boolean;
  reflections: Reflection[];
};

function openSession(items: Candle[], currency: Currency): PracticeSession {
  return {
    items, index: startingIndex(items.length), cash: practiceCash(currency),
    position: 0, averagePrice: 0, quantity: "1", trades: [],
    note: "", prediction: null, missesOnly: false, reflections: [],
  };
}

function chartCoordinates(visible: Candle[]) {
  if (!visible.length) return "";
  const values = visible.map(item => item.close);
  const min = Math.min(...values);
  const spread = Math.max(...values) - min || 1;
  return values.map((value, index) => {
    const x = values.length === 1 ? 0 : index / (values.length - 1) * 100;
    const y = 88 - (value - min) / spread * 72;
    return `${x},${y}`;
  }).join(" ");
}

function Receipt({ trade, currency, latest }: { trade: Trade; currency: Currency; latest: boolean }) {
  const buy = trade.side === "BUY";
  const exact = (value: bigint) => receiptMoney(value, currency);
  return (
    <details open={latest || undefined}>
      <summary>
        {trade.date} · {buy ? "매수" : "매도"} {trade.quantity}주
        <b>{buy ? "출금" : "입금"} {exact(trade.net)}</b>
      </summary>
      <dl className="practice-costs">
        <div><dt>거래 전 잔액</dt><dd>{exact(trade.before)}</dd></div>
        <div><dt>{chartPrice(trade.price, currency)} × {trade.quantity}주</dt><dd>{exact(trade.gross)}</dd></div>
        <div><dt>수수료 0.015%</dt><dd>{exact(trade.fee)}</dd></div>
        {!buy && <div><dt>{currency === "KRW" ? "국내 매도세 0.2%" : "매도세 없음"}</dt><dd>{exact(trade.tax)}</dd></div>}
        <div><dt>{buy ? "거래 대금 + 비용" : "거래 대금 − 비용"}</dt><dd>{exact(trade.net)}</dd></div>
        <div><dt>거래 후 잔액</dt><dd>{exact(trade.after)}</dd></div>
      </dl>
    </details>
  );
}

export default function PracticeLab() {
  const { privateMode, save } = useDisplay();
  const [preset, setPreset] = useState(presets[0]);
  const entryPending = useRef(true);
  const [sessions, setSessions] = useState<Record<string, PracticeSession>>({});
  const [undoReset, setUndoReset] = useState<PracticeSession | null>(null);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [empty, setEmpty] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const resultRef = useRef<HTMLDivElement>(null);
  const marketRef = useRef<HTMLDivElement>(null);
  const presetId = `${preset.market}:${preset.exchange}:${preset.symbol}`;
  const session = sessions[presetId];
  const { items, index, cash, position, averagePrice, quantity, trades, note, prediction, missesOnly, reflections }
    = session ?? openSession([], preset.currency);
  const marketHref = preset.market === "US" ? "/?browse=cap&browseMarket=US#market-rankings" : "/#market-rankings";

  function update(changes: Partial<PracticeSession>) {
    setUndoReset(null);
    setSessions(previous => ({
      ...previous,
      [presetId]: { ...previous[presetId], ...changes },
    }));
  }

  function switchPreset(next: Preset) {
    entryPending.current = false;
    if (next === preset) return;
    setEmpty(false);
    setLoadError("");
    setNotice("");
    setUndoReset(null);
    setPreset(next);
  }

  useEffect(() => {
    if (session) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      // Resolve only known presets before the first history read. Later selections
      // belong to this practice session, even when the entry URL has a symbol.
      if (entryPending.current) {
        entryPending.current = false;
        const symbol = new URLSearchParams(location.search).get("symbol");
        const entry = presets.find(item => item.symbol === symbol);
        if (entry && entry !== preset) {
          setPreset(entry);
          return;
        }
      }
      try {
        const params = new URLSearchParams({
          symbol: preset.symbol,
          market: preset.market,
          exchange: preset.exchange,
        });
        const body = await requestJson<unknown>(`/api/features/history?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const history = parseStockHistory(body, preset);
        if (controller.signal.aborted) return;
        if (history.points.length) {
          const fresh = openSession(history.points, preset.currency);
          setSessions(previous => ({ ...previous, [presetId]: fresh }));
        } else {
          setEmpty(true);
        }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setLoadError(reason instanceof Error ? reason.message : "과거 시세를 불러오지 못했어요.");
        }
      }
    }, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [preset, presetId, session, attempt]);

  const pending = !session && !loadError && !empty;
  const current = pending ? undefined : items[index];
  const visible = items.slice(0, index + 1);
  const chartPoints = chartCoordinates(visible);
  const initialCash = practiceStart(preset.currency);
  const equity = practiceAmount(cash) + position * (current?.close || 0);
  const returnRate = (equity / initialCash - 1) * 100;
  const count = practiceQuantity(quantity);
  const amounts = current && count !== null ? tradeAmounts(current.close, count, preset.currency) : null;
  const quantityError = count === null ? "수량은 1주부터 10,000주까지 정수로 입력해 주세요."
    : amounts ? "" : "종가의 자릿수를 확인할 수 없어 거래할 수 없어요.";
  const finished = Boolean(items.length && index >= items.length - 1);
  const rounds = items.length - startingIndex(items.length) - 1;
  const summary = summarizePredictions(reflections);
  const records = missesOnly ? reflections.filter(record => outcome(record) === "빗나감") : reflections;
  const latest = reflections[0];

  function trade(side: PracticeSide) {
    if (!current || pending || finished || privateMode) return;
    if (!amounts || count === null) return;
    if (side === "BUY" && cash < amounts.debit) {
      setNotice("연습 예수금이 부족해요. 수량을 줄여 주세요.");
      return;
    }
    if (side === "SELL" && position < count) {
      setNotice("보유 수량보다 많이 팔 수 없어요. 보유 수량을 확인해 주세요.");
      return;
    }
    const buy = side === "BUY";
    const net = buy ? amounts.debit : amounts.credit;
    const after = buy ? cash - net : cash + net;
    const nextPosition = buy ? position + count : position - count;
    const receipt: Trade = {
      side, date: current.date, price: current.close, quantity: count,
      gross: amounts.gross, fee: amounts.fee, tax: buy ? 0n : amounts.saleTax, net, before: cash, after,
    };
    update({
      cash: after, position: nextPosition,
      averagePrice: buy
        ? (position * averagePrice + practiceAmount(net)) / nextPosition
        : nextPosition ? averagePrice : 0,
      trades: [receipt, ...trades],
    });
    setNotice(`${buy ? "매수" : "매도"} 연습 주문이 체결됐어요. 아래에서 비용과 잔액을 확인하세요.`);
  }

  function nextDay() {
    const next = items[index + 1];
    if (!current || !next || finished) return;
    const today = trades.filter(t => t.date === current.date);
    const snapshot: Reflection = {
      date: current.date, nextDate: next.date, close: current.close, nextClose: next.close,
      bought: today.reduce((n,t) => n + (t.side === "BUY" ? t.quantity : 0), 0),
      sold: today.reduce((n,t) => n + (t.side === "SELL" ? t.quantity : 0), 0),
      note: note.trim(),
      prediction,
    };
    update({
      reflections: [snapshot, ...reflections], index: index + 1,
      prediction: null, missesOnly: false, note: "",
    });
    setNotice("");
    requestAnimationFrame(() => {
      resultRef.current?.focus({ preventScroll: true });
      resultRef.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }

  function reset() {
    setUndoReset(session);
    setSessions(previous => ({ ...previous, [presetId]: openSession(items, preset.currency) }));
    setNotice("");
    requestAnimationFrame(() => {
      marketRef.current?.focus({ preventScroll: true });
      marketRef.current?.scrollIntoView({ block: "start", behavior: "instant" });
    });
  }

  return (
    <main className="practice-app">
      <header className="practice-topbar">
        <Link className="practice-brand" href="/"><PilotMark />StockPilot</Link>
        <Link className="practice-market-link" href={marketHref}><ArrowLeft size={16} aria-hidden="true" /> 시장으로</Link>
        <WorkspaceControls />
      </header>

      <section className="practice-hero">
        <div>
          <h1>과거 시세로 판단 연습</h1>
          <span>매매하거나 기다린 뒤 다음 종가를 열어 보세요.</span>
          <span className="practice-session-note">로그인 없이 종목별로 이어서 연습해요. 이 화면을 나가거나 새로고침하면 기록은 저장되지 않아요.</span>
          <details className="practice-rules">
            <summary>세 가지 연습의 자금과 기록</summary>
            <dl>
              <div><dt>과거 종가 매매 · 지금 화면</dt><dd>종목마다 1천만 원 또는 1만 달러로 시작해요. 다시 시작하면 선택한 종목의 거래와 판단만 초기화돼요.</dd></div>
              <div><dt>시장 타임머신 · 종목 상세</dt><dd>비교할 자금을 정하고 10거래일의 전략을 비교해요. 다른 시점을 고르면 결과가 초기화되고 탭을 떠나면 기록이 사라져요.</dd></div>
              <div><dt>로그인 모의계좌 · 내 자산</dt><dd>처음 받은 1억 원과 10만 달러에서 주문과 체결에 따라 잔액이 달라져요. 주문은 계정에 저장되고 이 연습을 다시 시작해도 유지돼요.</dd></div>
            </dl>
          </details>
        </div>
        <div className="replay-flight" aria-hidden="true">
          <svg viewBox="0 0 340 140" fill="none">
            <path d="M3 97c69 12 102-40 78-46-30-7-32 87 80 51l61-22" stroke="currentColor" strokeWidth="2" strokeDasharray="5 6" strokeLinecap="round" />
            <path d="m169 62 127-43-51 107-23-46z" fill="#5369ed" />
            <path d="m169 62 127-43-91 55z" fill="#aabfff" />
            <path d="m205 74 91-55-74 61-16 28z" fill="#5ee5d1" />
            <path d="m206 108 16-28 9 18z" fill="#3441bc" />
            <path d="m128 16 3 10 10 3-10 3-3 10-3-10-10-3 10-3zm168 69 2 7 7 2-7 2-2 7-2-7-7-2 7-2z" fill="currentColor" />
          </svg>
        </div>
      </section>

      <section className="practice-presets" aria-label="연습 종목 선택">
        {presets.map((item) => <button type="button" className={preset.symbol === item.symbol ? "active" : ""} aria-pressed={preset.symbol === item.symbol} key={item.symbol} onClick={() => switchPreset(item)}><b>{item.name}</b><small>{item.symbol} · {item.market}</small></button>)}
      </section>

      {pending ? (
        <div className="practice-loading" role="status"><RefreshCw className="spin" size={20} aria-hidden="true" /> 과거 시세를 준비하고 있어요</div>
      ) : !current ? (
        <div className="practice-loading">
          <p role={loadError ? "alert" : "status"}>{loadError || "이 종목의 과거 시세가 아직 없어요."}</p>
          <div className="practice-recovery-actions">
            <button type="button" className="reset-replay" onClick={() => { setEmpty(false); setLoadError(""); setAttempt(value => value + 1); }}>다시 불러오기</button>
            <Link href={marketHref}>시장으로 돌아가기</Link>
          </div>
        </div>
      ) : (
        <section className="practice-grid" onFocusCapture={event => {
          // Browser focus scrolling does not account for the fixed mobile navigation.
          const target = event.target;
          if (!target.matches(":focus-visible") || target.tabIndex < 0) return;
          requestAnimationFrame(() => {
            if (target === document.activeElement) target.scrollIntoView({ block: "nearest", behavior: "instant" });
          });
        }}>
          <div className="replay-market">
            {rounds > 0 ? <div className="replay-progress">
              <b>{finished ? "연습 완료" : "거래일 공개"}</b>
              <progress value={reflections.length} max={rounds} aria-label="다음 거래일 공개 횟수" />
              <span>{reflections.length} / {rounds}회</span>
            </div> : null}
            <div className="replay-head" id="practice-market" ref={marketRef} tabIndex={-1}>
              <span><small>현재 공개된 날짜</small><b><time dateTime={current.date} aria-live="polite">{current.date.replaceAll("-", ".")}</time></b></span>
              <span><small>종가</small><strong>{money(current.close, preset.currency)}</strong></span>
            </div>
            {undoReset && (
              <div className="practice-undo">
                <span role="status">{preset.name} 연습을 다시 시작했어요.</span>
                <button type="button" onClick={() => { update(undoReset); marketRef.current?.focus(); }}>이전 연습 복구</button>
              </div>
            )}
            <div className="replay-chart">
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <linearGradient id="replay-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop stopColor="currentColor" stopOpacity=".28" />
                    <stop offset="1" stopColor="currentColor" stopOpacity="0" />
                  </linearGradient>
                </defs>
                {visible.length > 1 && <polygon points={`0,100 ${chartPoints} 100,100`} fill="url(#replay-fill)" />}
                <polyline points={chartPoints} />
              </svg>
              <span>{finished ? "마지막 거래일까지 확인했어요" : "이후 가격은 아직 공개되지 않았어요"}</span>
            </div>
            <RevealedPrices points={visible} currency={preset.currency} />
            <div className="ohlc">
              <span>시가 <b>{current.open === null ? "—" : money(current.open, preset.currency)}</b></span>
              <span>고가 <b>{current.high === null ? "—" : money(current.high, preset.currency)}</b></span>
              <span>저가 <b>{current.low === null ? "—" : money(current.low, preset.currency)}</b></span>
              <span>거래량 <b>{current.volume === null ? "—" : new Intl.NumberFormat("ko-KR", { notation: "compact" }).format(current.volume)}</b></span>
            </div>
            {!finished && <nav className="replay-jumps" aria-label="이번 연습 바로가기"><a href="#replay-review-title">판단 노트로</a><a href="#practice-account-title">연습 주문으로</a></nav>}
            {latest && (
              <div className="prediction-report" ref={resultRef} tabIndex={-1} role="group" aria-labelledby="prediction-title" aria-describedby="prediction-details prediction-stats">
                <div className="prediction-report-head">
                  <h2 id="prediction-title"><Target size={18} aria-hidden="true" /> {finished ? "이번 연습 결과" : "방금 공개한 결과"}</h2>
                  <a href="#practice-log">복기 보기 <ArrowRight size={15} aria-hidden="true" /></a>
                </div>
                <div id="prediction-details">
                  <PredictionResult record={latest} />
                  <p>{latest.nextDate} 종가 <b>{money(latest.nextClose, preset.currency)}</b></p>
                </div>
                <div className="prediction-score" id="prediction-stats">
                  <span>방향 적중률 <b>{summary.accuracy === null ? "—" : `${summary.accuracy}%`}</b></span>
                  <span>예측 {summary.attempted}회 중 {summary.correct}회 적중 · 건너뜀 {summary.skipped}회</span>
                </div>
                <p>예측한 날만 집계해요. 계좌 수익률과는 달라요.</p>
              </div>
            )}
            {!finished ? (
              <section className="practice-advance" aria-labelledby="replay-review-title">
                <h2 id="replay-review-title" tabIndex={-1}>다음 종가는 어떻게 될까요?</h2>
                <p>현재 종가 {money(current.close, preset.currency)} 기준 · 선택 사항</p>
                <div className="replay-prediction" role="group" aria-label="다음 종가 방향 예상">
                  {(["up", "flat", "down"] as const).map(key => {
                    const { label, icon: Icon } = directions[key];
                    const selected = prediction === key;
                    return <button type="button" key={key} aria-pressed={selected}
                      onClick={() => update({ prediction: selected ? null : key })}>
                      {selected ? <Check size={18} aria-hidden="true" /> : <Icon size={18} aria-hidden="true" />}
                      {label}
                    </button>;
                  })}
                </div>
                {privateMode
                  ? <p>금액 가리기 중에는 판단 메모를 숨겨요.</p>
                  : <>
                    <label htmlFor="practice-note">판단 메모 <small>선택</small></label>
                    <textarea id="practice-note" maxLength={200} rows={2} value={note} onChange={event => update({ note: event.target.value })} placeholder="어떤 흐름을 보고 판단했나요?" />
                  </>}
                <p>{prediction ? "같은 방향을 다시 누르면 선택이 취소돼요." : "선택하지 않으면 예측을 건너뛰어요."}</p>
                <button type="button" className="next-day" onClick={nextDay}>다음 거래일 공개 <ArrowRight size={16} aria-hidden="true" /></button>
              </section>
            ) : <p role="status">{items.length === 1 ? "종가가 하루치뿐이라 다음 가격과 비교할 수 없어요. 다른 종목을 선택해 주세요." : "마지막 거래일이에요. 남긴 판단을 돌아보세요."}</p>}
          </div>

          <aside className="replay-account">
            <h2 className="replay-panel-title" id="practice-account-title" tabIndex={-1}>연습 계좌</h2>
            {privateMode ? (
              <div className="practice-private">
                <p>금액 가리기 중에는 연습 잔액, 수량, 체결 내역과 메모를 숨겨요. 연습 주문을 하려면 금액을 다시 표시하세요.</p>
                <button type="button" onClick={() => save({ privateMode: false })}>금액 가리기 해제</button>
              </div>
            ) : (
              <>
                <div className="replay-result">
                  <small>시작 자금 {money(initialCash, preset.currency)} 대비</small>
                  <strong className={rateTone(returnRate)}>{signedPercent(returnRate)}</strong>
                  <span>총자산 {money(equity, preset.currency)}</span>
                </div>
                <div className="replay-balance">
                  <span><small>남은 연습 자금</small><b>{money(practiceAmount(cash), preset.currency)}</b></span>
                  <span><small>보유 수량</small><b>{position}주</b></span>
                  <span><small>평균 단가 · 매수 비용 포함</small><b>{position ? money(averagePrice, preset.currency) : "—"}</b></span>
                  <span><small>보유 주식 평가액</small><b>{money(position * current.close, preset.currency)}</b></span>
                </div>
                <p className="replay-model-note">총자산은 남은 자금과 보유 주식 평가액을 더한 값이에요. 공개된 종가에 즉시 체결하며 모의계좌에는 반영되지 않아요.</p>
                <label>연습 주문 수량
                  <input type="number" min="1" max="10000" step="1" inputMode="numeric" disabled={finished}
                    aria-invalid={!finished && Boolean(quantityError)} aria-describedby={!finished && quantityError ? "practice-order-error" : undefined}
                    value={quantity} onChange={event => { update({ quantity: event.target.value }); setNotice(""); }} />
                </label>
                {!finished && quantityError && <p id="practice-order-error" role="alert">{quantityError}</p>}
                {!finished && (
                  <div className="practice-estimate">
                    <p>수수료 0.015%{preset.currency === "KRW" && " · 매도세 0.2%"} 반영</p>
                    <dl className="practice-costs">
                      <div><dt>매수 시 출금</dt><dd>{amounts ? receiptMoney(amounts.debit, preset.currency) : "—"}</dd></div>
                      <div><dt>매도 시 입금</dt><dd>{amounts ? receiptMoney(amounts.credit, preset.currency) : "—"}</dd></div>
                    </dl>
                  </div>
                )}
                <div className="replay-actions">
                  <button type="button" disabled={finished || !amounts} onClick={() => trade("BUY")}>연습 매수</button>
                  <button type="button" disabled={finished || !amounts} onClick={() => trade("SELL")}>연습 매도</button>
                </div>
                {finished && <p className="replay-model-note">다음 가격이 없어 주문 연습을 마쳤어요.</p>}
                {notice && <p className="replay-notice" role="status">{notice}</p>}
                {!finished && <div className="replay-jumps"><a href="#replay-review-title">예측하고 다음 날 열기</a></div>}
                <div className="replay-trades">
                  <b>연습 거래 기록 · {trades.length}건</b>
                  {trades.length > 0
                    ? <p>비용은 중간에 반올림하지 않아요. 계좌 요약만 {preset.currency === "KRW" ? "원" : "센트"} 단위로 반올림해요.</p>
                    : <p>아직 거래 기록이 없어요.</p>}
                  {trades.map((item, tradeIndex) => (
                    <Receipt key={trades.length - tradeIndex} trade={item} currency={preset.currency} latest={tradeIndex === 0} />
                  ))}
                </div>
              </>
            )}
          </aside>
          <section className="replay-review" aria-labelledby="practice-log">
            <header><p>연습 노트 · {preset.name}</p><h2 id="practice-log" tabIndex={-1}>판단 복기</h2></header>
            {latest && <div className="prediction-filters" role="group" aria-label="복기 기록 필터">
              <button type="button" aria-pressed={!missesOnly} onClick={() => update({ missesOnly: false })}>전체 {reflections.length}건</button>
              <button type="button" aria-pressed={missesOnly} onClick={() => update({ missesOnly: true })}>빗나감 {summary.incorrect}건</button>
            </div>}
            {!records.length ? (missesOnly ? <p role="status">빗나간 예측이 없어요.</p> : !finished && <p>다음 가격을 열면 이곳에 첫 기록이 생겨요.</p>) : <ol>{records.map((r, i) => <li key={r.date}>
              <details open={i === 0 ? true : undefined}>
                <summary>
                  <span>{r.date.replaceAll("-", ".")} <b>{privateMode ? "거래 내역 가림" : [r.bought && `매수 ${r.bought}주`, r.sold && `매도 ${r.sold}주`].filter(Boolean).join(" · ") || "거래 없이 관망"}</b></span>
                  <PredictionResult record={r} />
                </summary>
                {privateMode ? <p>금액 가리기 · 판단 메모를 숨겼어요.</p> : <p className="replay-memo">{r.note || "남긴 메모가 없어요."}</p>}
                <dl><div><dt>판단한 날 · {r.date}</dt><dd>{money(r.close, preset.currency)}</dd></div>
                  <div><dt>다음 자료 · {r.nextDate}</dt><dd>{money(r.nextClose, preset.currency)}</dd></div>
                  <div><dt>종가 등락률</dt><dd className={r.nextClose > r.close ? "price-rise" : r.nextClose < r.close ? "price-fall" : ""}>{signedPercent((r.nextClose - r.close) / r.close * 100)}</dd></div></dl>
              </details>
            </li>)}</ol>}
            {records.length > 0 && <p>두 날짜의 종가 차이예요. 내 계좌 수익률과는 달라요.</p>}
            {latest && !finished && <a className="replay-back" href="#practice-market">차트로 돌아가기</a>}
            <p id="practice-reset-note">{preset.name}의 거래와 판단만 초기화해요. 다른 종목의 기록은 그대로 남아요.</p>
            <button type="button" className="reset-replay" aria-describedby="practice-reset-note" onClick={reset}><RotateCcw size={15} aria-hidden="true" /> 처음부터 다시</button>
            {latest && (
              <div className="replay-journal">
                <p id="practice-exit-note">화면을 나가면 모든 종목의 연습 기록과 메모가 사라져요. 모의계좌나 투자일지에 저장되지 않아요.</p>
                <p>투자일지는 로그인 후 모의계좌에서 체결한 종목을 골라 직접 작성해요.</p>
                <Link href="/growth#license-journal" aria-describedby="practice-exit-note">
                  연습을 마치고 투자일지 보기 <ArrowRight size={16} aria-hidden="true" />
                </Link>
              </div>
            )}
          </section>
        </section>
      )}

      <footer className="practice-footer"><ShieldCheck size={15} /> 과거 시세를 사용하는 학습 기능이며 실제 주문이나 투자 권유가 아닙니다.</footer>
    </main>
  );
}
