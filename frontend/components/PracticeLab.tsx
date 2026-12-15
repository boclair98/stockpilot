"use client";

import {
  ArrowLeft,
  ArrowRight,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import WorkspaceControls from "@/components/WorkspaceControls";
import { PilotMark } from "@/components/StockPilotShellParts";
import { useEffect, useMemo, useState } from "react";
import { requestJson } from "@/lib/reliable-request";
import { parseStockHistory, type StockHistoryPoint } from "@/lib/stock-chart";
import { practiceQuantity } from "@/lib/practice-validation";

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
  bought: number; sold: number; note: string;
};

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
  const [reflections, setReflections] = useState<Reflection[]>([]);
  const presetId = `${preset.market}:${preset.exchange}:${preset.symbol}`;

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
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
    };
    setReflections(previous => previous[0]?.date === snapshot.date ? previous : [snapshot, ...previous]);
    setIndex(index + 1);
    setNote("");
    setNotice("");
  }

  function reset() {
    setIndex(startingIndex(items.length));
    setCash(initialCash);
    setPosition(0);
    setAveragePrice(0);
    setTrades([]);
    setNote("");
    setQuantity("1");
    setReflections([]);
    setNotice("");
  }

  return (
    <main className="practice-app">
      <header className="practice-topbar">
        <Link className="practice-brand" href="/"><PilotMark />StockPilot</Link>
        <Link className="practice-market-link" href="/#market-rankings"><ArrowLeft size={16} aria-hidden="true" /> 시장으로</Link>
        <WorkspaceControls />
      </header>

      <section className="practice-hero">
        <div>
          <p>모의투자 · 과거 시세</p>
          <h1>과거 시세로 판단 연습</h1>
          <span>매수·매도하거나 기다려 보세요. 다음 거래일을 열면 내 판단과 종가를 비교할 수 있어요.</span>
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
        {presets.map((item) => <button type="button" className={preset.symbol === item.symbol ? "active" : ""} aria-pressed={preset.symbol === item.symbol} key={item.symbol} onClick={() => setPreset(item)}><b>{item.name}</b><small>{item.symbol} · {item.market}</small></button>)}
      </section>

      {pending ? (
        <div className="practice-loading" role="status"><RefreshCw className="spin" size={20} aria-hidden="true" /> 과거 시세를 준비하고 있어요</div>
      ) : !current ? (
        <div className="practice-loading">
          <p role={loadError ? "alert" : "status"}>{loadError || "이 종목의 과거 시세가 아직 없어요."}</p>
          <div className="practice-recovery-actions">
            <button type="button" className="reset-replay" onClick={() => setAttempt(value => value + 1)}>다시 불러오기</button>
            <Link href="/#market-rankings">시장으로 돌아가기</Link>
          </div>
        </div>
      ) : (
        <section className="practice-grid">
          <div className="replay-market">
            {rounds > 0 ? <div className="replay-progress">
              <b>{finished ? "연습 완료" : "거래일 공개"}</b>
              <progress value={reflections.length} max={rounds} aria-label="다음 거래일 공개 횟수" />
              <span>{reflections.length} / {rounds}회</span>
            </div> : null}
            <div className="replay-head">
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
            <div className="ohlc">
              <span>시가 <b>{current.open === null ? "—" : money(current.open, preset.currency)}</b></span>
              <span>고가 <b>{current.high === null ? "—" : money(current.high, preset.currency)}</b></span>
              <span>저가 <b>{current.low === null ? "—" : money(current.low, preset.currency)}</b></span>
              <span>거래량 <b>{current.volume === null ? "—" : new Intl.NumberFormat("ko-KR", { notation: "compact" }).format(current.volume)}</b></span>
            </div>
            <nav className="replay-jumps" aria-label="이번 연습 바로가기"><a href="#replay-review-title">판단 노트로</a><a href="#practice-account-title">연습 주문으로</a></nav>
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
            <div className="replay-trades">
              <b>연습 거래 기록</b>
              {trades.slice(0, 6).map((item, tradeIndex) => <span key={`${item.date}:${tradeIndex}`}><em>{item.side === "BUY" ? "매수" : "매도"}</em>{item.quantity}주<small>{money(item.price, preset.currency)}</small></span>)}
              {!trades.length && <p>아직 거래 기록이 없어요.</p>}
            </div>
          </aside>
          <section className="replay-review" aria-labelledby="replay-review-title">
            <header><p>연습 노트</p><h2 id="replay-review-title" tabIndex={-1}>{finished ? "이번 연습 복기" : "다음 가격을 열기 전에"}</h2></header>
            {!finished && <div className="practice-advance">
              <label htmlFor="practice-note">판단 메모 <small>선택</small></label>
              <textarea id="practice-note" maxLength={200} rows={2} value={note} onChange={event => setNote(event.target.value)} placeholder="오늘 사거나 팔거나, 기다리기로 한 이유는?" />
              <p>메모를 비워도, 거래하지 않아도 괜찮아요.</p>
              <button type="button" className="next-day" onClick={nextDay}>다음 거래일 공개 <ArrowRight size={16} aria-hidden="true" /></button>
            </div>}
            {finished && <p role="status">{items.length === 1 ? "종가가 하루치뿐이라 다음 가격과 비교할 수 없어요. 다른 종목을 선택해 주세요." : "마지막 거래일이에요. 남긴 판단을 돌아보세요."}</p>}
            <h3>판단 복기 <span>{reflections.length}건</span></h3>
            {!reflections.length ? (!finished && <p>다음 가격을 열면 이곳에 첫 기록이 생겨요.</p>) : <ol>{reflections.map((r, i) => <li key={r.date}>
              <details open={i === 0 ? true : undefined}>
                <summary><span>{r.date.replaceAll("-", ".")} <b>{[r.bought && `매수 ${r.bought}주`, r.sold && `매도 ${r.sold}주`].filter(Boolean).join(" · ") || "거래 없이 관망"}</b></span></summary>
                <p className="replay-memo">{r.note || "남긴 메모가 없어요."}</p>
                <dl><div><dt>판단한 날 · {r.date}</dt><dd>{money(r.close, preset.currency)}</dd></div>
                  <div><dt>다음 자료 · {r.nextDate}</dt><dd>{money(r.nextClose, preset.currency)}</dd></div>
                  <div><dt>종가 등락률</dt><dd className={r.nextClose > r.close ? "price-rise" : r.nextClose < r.close ? "price-fall" : ""}>{r.nextClose > r.close ? "+" : ""}{((r.nextClose - r.close) / r.close * 100).toFixed(2)}%</dd></div></dl>
              </details>
            </li>)}</ol>}
            {reflections.length > 0 && <p>두 날짜의 종가 차이예요. 내 계좌 수익률과는 달라요.</p>}
            <button type="button" className="reset-replay" onClick={reset}><RotateCcw size={15} aria-hidden="true" /> 처음부터 다시</button>
          </section>
        </section>
      )}

      <footer className="practice-footer"><ShieldCheck size={15} /> 과거 시세를 사용하는 학습 기능이며 실제 주문이나 투자 권유가 아닙니다.</footer>
    </main>
  );
}
