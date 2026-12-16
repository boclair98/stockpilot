"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CandlestickChart, ChevronLeft, ChevronRight, LineChart, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import InteractiveChart from "./InteractiveChart";
import { chartPrice, type StockHistoryPoint, type StockChartMode } from "@/lib/stock-chart";
import { explorerSeriesData, type Oscillator } from "@/lib/chart-explorer";
import "./chart-explorer.css";

const periods = [[5, "1주"], [20, "1개월"], [60, "3개월"]] as const;

function volumeBasis(date: string, previousDate?: string) {
  if (!previousDate) return "직전 거래일 대비";
  const previous = new Date(previousDate);
  const interval = (Date.parse(date) - previous.getTime()) / 86_400_000;
  // Without an exchange calendar, a weekday gap may also be missing data.
  return interval === 1 || (interval === 3 && previous.getUTCDay() === 5)
    ? "직전 거래일 대비" : `${previousDate} 기록 대비`;
}

export default function ChartExplorer({ points, currency, symbol, name, initialDays, onDismiss }: {
  points: StockHistoryPoint[]; currency: "KRW" | "USD"; symbol: string; name: string; initialDays: number; onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), close = useRef<HTMLButtonElement>(null), title = useId();
  const slider = useRef<HTMLInputElement>(null);
  const [days, setDays] = useState(initialDays), [mode, setMode] = useState<StockChartMode>("line"), [average, setAverage] = useState(false);
  const [bands, setBands] = useState(false), [oscillator, setOscillator] = useState<Oscillator>(null);
  const [inspected, setInspected] = useState(points.at(-1)?.date ?? "");
  const [zoom, setZoom] = useState<{ revision: number; action: "in" | "out" | "fit" }>({ revision: 0, action: "fit" });
  const data = useMemo(() => explorerSeriesData(points, days), [points, days]);
  const selected = data?.points.find(point => point.date === inspected) ?? data?.points.at(-1);
  const index = selected && data ? data.points.indexOf(selected) : 0;
  const reading = selected && data?.readings.get(selected.date);
  const volume = selected?.volume == null ? "—" : `${selected.volume.toLocaleString("ko-KR")}주`;
  const basis = reading ? volumeBasis(reading.date, reading.previousDate) : "";
  const delta = reading?.volumeChange;
  const change = delta == null ? "—" : `${delta > 0 ? "+" : ""}${delta.toLocaleString("ko-KR")}주`;
  const comparison = delta != null ? change : reading?.previousDate ? "거래량 자료 부족" : "이전 기록 없음";
  const values: string[] = [];
  if (reading) {
    if (average || bands) values.push(`MA20 ${chartPrice(reading.average, currency)}`);
    if (bands) values.push(`상단 ${chartPrice(reading.upper, currency)}`, `하단 ${chartPrice(reading.lower, currency)}`);
    if (oscillator === "rsi") values.push(`RSI(14) ${reading.rsi?.toFixed(2) ?? "—"}`);
    if (oscillator === "macd") {
      values.push(`MACD(12, 26) ${chartPrice(reading.macd, currency)}`, `신호선(9) ${chartPrice(reading.signal, currency)}`, `차이 ${chartPrice(reading.histogram, currency)}`);
    }
  }
  const needed = [
    points.length < 15 && "RSI 15개",
    points.length < 20 && "MA20·밴드 20개",
    points.length < 26 && "MACD 26개",
    oscillator === "macd" && points.length < 34 && "신호선 34개",
  ].filter(Boolean);
  const minimum = Math.max(average || bands ? 20 : 0, oscillator === "rsi" ? 15 : oscillator === "macd" ? (points.length < 34 ? 26 : 34) : 0);
  const missing = reading && reading.count < minimum
    ? `이날까지 종가 ${reading.count}개 · ${minimum}개가 모이기 전에는 일부 지표가 비어 있어요.`
    : oscillator === "rsi" && reading?.rsi === null ? "종가 변화가 없어 RSI를 계산할 수 없어요." : "";
  useEffect(() => {
    const node = dialog.current, previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!node) return;
    const previousOverflow = document.body.style.overflow;
    node.showModal(); close.current?.focus(); document.body.style.overflow = "hidden";
    const orientation = window.matchMedia("(orientation: landscape)");
    let frame = 0;
    const revealChart = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const plot = node.querySelector(".interactive-chart-area");
        const header = node.querySelector(".explorer-heading");
        if (!plot || !header) return;
        const sticky = getComputedStyle(header).position === "sticky" ? header.clientHeight : 0;
        const top = plot.getBoundingClientRect().top - node.getBoundingClientRect().top;
        if (top < sticky || top + plot.clientHeight > node.clientHeight) {
          const toolbar = node.querySelector<HTMLElement>(".explorer-toolbar");
          const offset = Math.max(0, node.clientHeight - sticky - plot.clientHeight - 56);
          const target = node.scrollTop + top - sticky - offset;
          const toolbarEnd = toolbar ? toolbar.offsetTop + toolbar.clientHeight - sticky : 0;
          node.scrollTop = target < 4 ? 0 : Math.max(toolbarEnd, target);
        }
      });
    };
    orientation.addEventListener("change", revealChart);
    return () => {
      orientation.removeEventListener("change", revealChart);
      cancelAnimationFrame(frame);
      if (node.open) node.close();
      document.body.style.overflow = previousOverflow;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  function changePeriod(value: number) {
    if (days === value) return;
    setDays(value);
    // Don't resurrect an out-of-range inspection when expanding again.
    if (!points.slice(-value).some(point => point.date === inspected)) setInspected(points.at(-1)?.date ?? "");
  }
  function zoomChart(action: "in" | "out" | "fit") { setZoom(current => ({ revision: current.revision + 1, action })); }
  return <dialog className="chart-explorer" ref={dialog} aria-labelledby={title} onClose={() => { if (!dialog.current?.open) onDismiss(); }}>
    <header className="explorer-heading">
      <div className="explorer-identity"><span>확대 차트 · {symbol}</span><h2 id={title}>{name}</h2></div>
      {selected && <div className="explorer-close-price"><time dateTime={selected.date}>{selected.date} 종가</time><strong>{chartPrice(selected.close, currency)}</strong></div>}
      <button type="button" ref={close} aria-label="확대 차트 닫기" onClick={() => dialog.current?.close()}><X size={23} aria-hidden="true"/></button>
    </header>
    <div className="explorer-toolbar">
      <div className="explorer-periods" role="group" aria-label="확대 차트 기간">
        {periods.map(([value, label]) => <button type="button" key={value} aria-pressed={days === value} onClick={() => changePeriod(value)}>{label}</button>)}
      </div>
      <div className="explorer-modes" role="group" aria-label="확대 차트 형태">
        <button type="button" aria-pressed={mode === "line" || !data?.canCandle} onClick={() => setMode("line")}><LineChart size={16} aria-hidden="true"/>선</button>
        <button type="button" disabled={!data?.canCandle} aria-pressed={mode === "candle" && !!data?.canCandle} onClick={() => setMode("candle")}><CandlestickChart size={16} aria-hidden="true"/>일봉</button>
      </div>
      <div className="explorer-indicators" role="group" aria-label="가격 지표 · RSI와 MACD는 하나씩 보기">
        <button type="button" aria-pressed={average} disabled={points.length < 20} onClick={() => setAverage(value => !value)}>MA20</button>
        <button type="button" aria-pressed={bands} disabled={points.length < 20} onClick={() => setBands(value => !value)}>볼린저 밴드</button>
        <button type="button" aria-pressed={oscillator === "rsi"} disabled={points.length < 15} onClick={() => setOscillator(oscillator === "rsi" ? null : "rsi")}>RSI</button>
        <button type="button" aria-pressed={oscillator === "macd"} disabled={points.length < 26} onClick={() => setOscillator(oscillator === "macd" ? null : "macd")}>MACD</button>
      </div>
    </div>
    {data && selected ? <>
      <dl className="explorer-facts">
        <div><dt>시가</dt><dd>{chartPrice(selected.open, currency)}</dd></div>
        <div><dt>고가</dt><dd>{chartPrice(selected.high, currency)}</dd></div>
        <div><dt>저가</dt><dd>{chartPrice(selected.low, currency)}</dd></div>
        <div><dt>거래량</dt><dd>{volume}</dd></div>
        <div><dt>{basis}</dt><dd>{change}</dd></div>
      </dl>
      {values.length > 0 && <div className="explorer-values">{values.map(value => <span key={value}>{value}</span>)}</div>}
      {needed.length > 0 && <p className="explorer-note">종가 {points.length}개 확인 · {needed.join(", ")} 필요</p>}
      {missing && <p className="explorer-note">{missing}</p>}
      <InteractiveChart points={points} days={days} prepared={data} mode={mode} average={average} bands={bands} oscillator={oscillator} currency={currency} name={name} selectedDate={selected.date} onInspect={setInspected} zoom={zoom}/>
      <div className="explorer-date">
        <button type="button" aria-label="이전 거래일" disabled={index === 0} onClick={() => setInspected(data.points[index - 1].date)}><ChevronLeft size={18} aria-hidden="true"/></button>
        <input ref={slider} type="range" aria-label="확대 차트 날짜 선택" min={0} max={data.points.length-1} value={index} aria-valuetext={[selected.date, `종가 ${chartPrice(selected.close, currency)}`, `거래량 ${selected.volume === null ? "자료 없음" : volume}`, `${basis} ${comparison}`, ...values, missing].filter(Boolean).join(", ")} onChange={event => setInspected(data.points[Number(event.target.value)].date)}/>
        <button type="button" aria-label="다음 거래일" disabled={index === data.points.length-1} onClick={() => setInspected(data.points[index + 1].date)}><ChevronRight size={18} aria-hidden="true"/></button>
        <button type="button" className="explorer-latest" disabled={index === data.points.length-1} onClick={() => {
          setInspected(data.points[data.points.length - 1].date);
          slider.current?.focus({ preventScroll: true });
        }}>최신 거래일</button>
        <div className="explorer-zoom">
          <button type="button" aria-label="차트 확대" onClick={() => zoomChart("in")}><ZoomIn size={18} aria-hidden="true"/></button>
          <button type="button" aria-label="차트 축소" onClick={() => zoomChart("out")}><ZoomOut size={18} aria-hidden="true"/></button>
          <button type="button" aria-label="전체 기간" onClick={() => zoomChart("fit")}><RotateCcw size={16} aria-hidden="true"/><span>전체 기간</span></button>
        </div>
      </div>
    </> : <p role="status">이 기간은 기본 차트와 표에서 확인해 주세요.</p>}
    <footer className="explorer-footer">
      <span>
        {data && <span className="explorer-coverage">
          <time dateTime={data.points[0].date}>{data.points[0].date}</time>
          {data.points.length > 1 && <> ~ <time dateTime={data.points.at(-1)!.date}>{data.points.at(-1)!.date}</time></>}
          {" · 일별 기록 "}{data.points.length}개
        </span>}
        확대 후 드래그로 이동, 휠·두 손가락으로 확대, 좌우 키로 날짜 선택
        {bands && " · 밴드: MA20 ± 표준편차의 2배"}
        {oscillator === "macd" && " · 실선은 MACD, 점선은 신호선, 막대는 두 값의 차이예요."}
        <span className="explorer-rotate"> 휴대폰을 돌리면 가로 화면으로 볼 수 있어요.</span>
      </span>
      <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">Charts by TradingView</a>
      <a href="/licenses/lightweight-charts.txt" target="_blank" rel="noopener noreferrer">오픈소스 안내</a>
    </footer>
  </dialog>;
}
