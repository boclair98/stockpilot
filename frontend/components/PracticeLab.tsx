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
import WorkspaceControls from "@/components/WorkspaceControls";
import { PilotMark } from "@/components/StockPilotShellParts";
import { useEffect, useMemo, useRef, useState } from "react";
import { requestJson } from "@/lib/reliable-request";
import { chartPrice, parseStockHistory, type StockHistoryPoint } from "@/lib/stock-chart";
import { practiceQuantity } from "@/lib/practice-validation";
import { directionOf, summarizePredictions, type Direction } from "@/lib/practice-prediction";

type Currency = "KRW" | "USD";
type Preset = {
  symbol: string;
  name: string;
  market: "KR" | "US";
  currency: Currency;
  exchange: string;
};
type Candle = StockHistoryPoint;
type Trade = {
  side: "BUY" | "SELL";
  date: string;
  price: number;
  quantity: number;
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

export default function PracticeLab() {
  const [preset, setPreset] = useState(presets[0]);
  const entryPending = useRef(true);
  const [items, setItems] = useState<Candle[]>([]);
  const [index, setIndex] = useState(9);
  const [cash, setCash] = useState(10_000_000);
  const [position, setPosition] = useState(0);
  const [averagePrice, setAveragePrice] = useState(0);
  const [quantity, setQuantity] = useState("1");
  const [trades, setTrades] = useState<Trade[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loadedPreset, setLoadedPreset] = useState("");
  const [note, setNote] = useState("");
  const [prediction, setPrediction] = useState<Direction | null>(null);
  const [missesOnly, setMissesOnly] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);
  const marketRef = useRef<HTMLDivElement>(null);
  const [reflections, setReflections] = useState<Reflection[]>([]);
  const presetId = `${preset.market}:${preset.exchange}:${preset.symbol}`;
  const marketHref = preset.market === "US" ? "/?browse=cap&browseMarket=US#market-rankings" : "/#market-rankings";

  useEffect(() => {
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
      setLoading(true);
      setLoadError("");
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
        setItems(history.points);
        setIndex(startingIndex(history.points.length));
        setCash(preset.currency === "KRW" ? 10_000_000 : 10_000);
        setPosition(0);
        setAveragePrice(0);
        setTrades([]);
        setReflections([]);
        setPrediction(null);
        setMissesOnly(false);
        setNote("");
        setQuantity("1");
        setNotice("");
      } catch (reason) {
        if (!controller.signal.aborted) {
          setItems([]);
          setLoadError(reason instanceof Error ? reason.message : "과거 시세를 불러오지 못했어요.");
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadedPreset(presetId);
          setLoading(false);
        }
      }
    }, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [preset, presetId, attempt]);

  const pending = loading || loadedPreset !== presetId;
  const current = pending ? undefined : items[index];
  const visible = useMemo(() => items.slice(0, index + 1), [items, index]);
  const chartPoints = useMemo(() => {
    if (!visible.length) return "";
    const values = visible.map((item) => item.close);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const spread = max - min || 1;
    return values.map((value, pointIndex) => {
      const x = values.length === 1 ? 0 : (pointIndex / (values.length - 1)) * 100;
      const y = 88 - ((value - min) / spread) * 72;
      return `${x},${y}`;
    }).join(" ");
  }, [visible]);
  const initialCash = preset.currency === "KRW" ? 10_000_000 : 10_000;
  const equity = cash + position * (current?.close || 0);
  const returnRate = (equity / initialCash - 1) * 100;
  const displayedReturn = Number(returnRate.toFixed(2));
  const finished = Boolean(items.length && index >= items.length - 1);
  const rounds = items.length - startingIndex(items.length) - 1;
  const summary = summarizePredictions(reflections);
  const records = missesOnly ? reflections.filter(record => outcome(record) === "빗나감") : reflections;
  const latest = reflections[0];

  function trade(side: "BUY" | "SELL") {
    if (!current || pending || finished) return;
    const count = practiceQuantity(quantity);
    if (count === null) {
      setNotice("수량은 1주부터 10,000주까지 정수로 입력해 주세요.");
      return;
    }
    const total = current.close * count;
    const fee = total * 0.00015;
    const tax = side === "SELL" && preset.currency === "KRW" ? total * 0.002 : 0;
    if (side === "BUY") {
      if (cash < total + fee) {
        setNotice("연습 예수금이 부족해요.");
        return;
      }
      const oldValue = position * averagePrice;
      setCash(cash - total - fee);
      setPosition(position + count);
      setAveragePrice((oldValue + total + fee) / (position + count));
    } else {
      if (position < count) {
        setNotice("보유 수량보다 많이 팔 수 없어요.");
        return;
      }
      setCash(cash + total - fee - tax);
      setPosition(position - count);
      if (position === count) setAveragePrice(0);
    }
    setTrades((currentTrades) => [
      { side, date: current.date, price: current.close, quantity: count },
      ...currentTrades,
    ]);
    setNotice(`${side === "BUY" ? "매수" : "매도"} 연습 주문이 체결됐어요.`);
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
    setReflections(previous => previous[0]?.date === snapshot.date ? previous : [snapshot, ...previous]);
    setIndex(index + 1);
    setPrediction(null);
    setMissesOnly(false);
    setNote("");
    setNotice("");
    requestAnimationFrame(() => {
      resultRef.current?.focus({ preventScroll: true });
      resultRef.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    });
  }

  function reset() {
    setIndex(startingIndex(items.length));
    setCash(initialCash);
    setPosition(0);
    setAveragePrice(0);
    setTrades([]);
    setPrediction(null);
    setMissesOnly(false);
    setNote("");
    setQuantity("1");
    setReflections([]);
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
          <p>모의투자 · 과거 시세</p>
          <h1>과거 시세로 판단 연습</h1>
          <span>다음 종가의 방향을 예상해 보세요. 주문 없이도 결과를 확인하고 빗나간 날만 다시 볼 수 있어요.</span>
          <span className="practice-session-note">로그인 없이 모의계좌와 별도로 연습해요. 종목을 바꾸거나 다시 시작하거나 화면을 나가면 기록은 저장되지 않아요.</span>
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
        {presets.map((item) => <button type="button" className={preset.symbol === item.symbol ? "active" : ""} aria-pressed={preset.symbol === item.symbol} key={item.symbol} onClick={() => { entryPending.current = false; setPreset(item); }}><b>{item.name}</b><small>{item.symbol} · {item.market}</small></button>)}
      </section>

      {pending ? (
        <div className="practice-loading" role="status"><RefreshCw className="spin" size={20} aria-hidden="true" /> 과거 시세를 준비하고 있어요</div>
      ) : !current ? (
        <div className="practice-loading">
          <p role={loadError ? "alert" : "status"}>{loadError || "이 종목의 과거 시세가 아직 없어요."}</p>
          <div className="practice-recovery-actions">
            <button type="button" className="reset-replay" onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button>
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
                      onClick={() => setPrediction(selected ? null : key)}>
                      {selected ? <Check size={18} aria-hidden="true" /> : <Icon size={18} aria-hidden="true" />}
                      {label}
                    </button>;
                  })}
                </div>
                <label htmlFor="practice-note">판단 메모 <small>선택</small></label>
                <textarea id="practice-note" maxLength={200} rows={2} value={note} onChange={event => setNote(event.target.value)} placeholder="어떤 흐름을 보고 판단했나요?" />
                <p>{prediction ? "같은 방향을 다시 누르면 선택이 취소돼요." : "선택하지 않으면 예측을 건너뛰어요."}</p>
                <button type="button" className="next-day" onClick={nextDay}>다음 거래일 공개 <ArrowRight size={16} aria-hidden="true" /></button>
              </section>
            ) : <p role="status">{items.length === 1 ? "종가가 하루치뿐이라 다음 가격과 비교할 수 없어요. 다른 종목을 선택해 주세요." : "마지막 거래일이에요. 남긴 판단을 돌아보세요."}</p>}
          </div>

          <aside className="replay-account">
            <h2 className="replay-panel-title" id="practice-account-title" tabIndex={-1}>연습 계좌</h2>
            <div className="replay-result">
              <small>이번 연습의 수익률</small>
              <strong className={displayedReturn > 0 ? "positive" : displayedReturn < 0 ? "negative" : "flat"}>{displayedReturn > 0 ? "+" : ""}{displayedReturn.toFixed(2)}%</strong>
              <span>총자산 {money(equity, preset.currency)}</span>
            </div>
            <div className="replay-balance">
              <span><small>남은 연습 자금</small><b>{money(cash, preset.currency)}</b></span>
              <span><small>보유 수량</small><b>{position}주</b></span>
              <span><small>평균 단가</small><b>{position ? money(averagePrice, preset.currency) : "—"}</b></span>
            </div>
            <p className="replay-model-note">공개된 종가에 즉시 체결하는 연습이에요. 호가와 체결 대기는 반영하지 않아요.</p>
            <label>연습 주문 수량<input type="number" min="1" max="10000" step="1" inputMode="numeric" disabled={finished} value={quantity} onChange={(event) => setQuantity(event.target.value)} /></label>
            <div className="replay-actions"><button type="button" disabled={finished} onClick={() => trade("BUY")}>연습 매수</button><button type="button" disabled={finished} onClick={() => trade("SELL")}>연습 매도</button></div>
            {finished && <p className="replay-model-note">다음 가격이 없어 주문 연습을 마쳤어요.</p>}
            {notice && <p className="replay-notice" role="status">{notice}</p>}
            {!finished && <div className="replay-jumps"><a href="#replay-review-title">예측하고 다음 날 열기</a></div>}
            <div className="replay-trades">
              <b>연습 거래 기록</b>
              {trades.slice(0, 6).map((item, tradeIndex) => <span key={`${item.date}:${tradeIndex}`}><em>{item.side === "BUY" ? "매수" : "매도"}</em>{item.quantity}주<small>{money(item.price, preset.currency)}</small></span>)}
              {!trades.length && <p>아직 거래 기록이 없어요.</p>}
            </div>
          </aside>
          <section className="replay-review" aria-labelledby="practice-log">
            <header><p>연습 노트 · {preset.name}</p><h2 id="practice-log" tabIndex={-1}>판단 복기</h2></header>
            {latest && <div className="prediction-filters" role="group" aria-label="복기 기록 필터">
              <button type="button" aria-pressed={!missesOnly} onClick={() => setMissesOnly(false)}>전체 {reflections.length}건</button>
              <button type="button" aria-pressed={missesOnly} onClick={() => setMissesOnly(true)}>빗나감 {summary.incorrect}건</button>
            </div>}
            {!records.length ? (missesOnly ? <p role="status">빗나간 예측이 없어요.</p> : !finished && <p>다음 가격을 열면 이곳에 첫 기록이 생겨요.</p>) : <ol>{records.map((r, i) => <li key={r.date}>
              <details open={i === 0 ? true : undefined}>
                <summary>
                  <span>{r.date.replaceAll("-", ".")} <b>{[r.bought && `매수 ${r.bought}주`, r.sold && `매도 ${r.sold}주`].filter(Boolean).join(" · ") || "거래 없이 관망"}</b></span>
                  <PredictionResult record={r} />
                </summary>
                <p className="replay-memo">{r.note || "남긴 메모가 없어요."}</p>
                <p className="replay-memo-hidden">금액 가리기 · 판단 메모를 숨겼어요.</p>
                <dl><div><dt>판단한 날 · {r.date}</dt><dd>{money(r.close, preset.currency)}</dd></div>
                  <div><dt>다음 자료 · {r.nextDate}</dt><dd>{money(r.nextClose, preset.currency)}</dd></div>
                  <div><dt>종가 등락률</dt><dd className={r.nextClose > r.close ? "price-rise" : r.nextClose < r.close ? "price-fall" : ""}>{r.nextClose > r.close ? "+" : ""}{((r.nextClose - r.close) / r.close * 100).toFixed(2)}%</dd></div></dl>
              </details>
            </li>)}</ol>}
            {records.length > 0 && <p>두 날짜의 종가 차이예요. 내 계좌 수익률과는 달라요.</p>}
            {latest && !finished && <a className="replay-back" href="#practice-market">차트로 돌아가기</a>}
            <button type="button" className="reset-replay" onClick={reset}><RotateCcw size={15} aria-hidden="true" /> 처음부터 다시</button>
            {latest && (
              <div className="replay-journal">
                <p id="practice-exit-note">화면을 나가면 연습 기록과 메모가 사라져요. 모의계좌나 투자일지에 저장되지 않아요.</p>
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
