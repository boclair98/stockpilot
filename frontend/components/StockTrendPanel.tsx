"use client";

import { BarChart3, CandlestickChart, LineChart, RefreshCw, Maximize2 } from "lucide-react";
import ChartExplorer from "./ChartExplorer";
import { useEffect, useId, useMemo, useState } from "react";
import { historyPath, readDetail } from "@/lib/detail-reads";
import { buildStockChart, chartDate, chartPrice, nearestChartPoint, parseStockHistory, type ChartIdentity, type StockChartMode, type StockHistory } from "@/lib/stock-chart";

const PERIODS = [{ label: "1주", days: 5 }, { label: "1개월", days: 20 }, { label: "3개월", days: 60 }] as const;
export default function StockTrendPanel({ symbol, name, market, exchange, currency }: ChartIdentity & { name: string }) {
  const unique = useId(), titleId = `${unique}-title`, helpId = `${unique}-help`;
  const identityKey = `${market}:${exchange}:${symbol}:${currency}`;
  const [state, setState] = useState<{ key: string; history: StockHistory | null; error: string; pending: boolean }>({ key: "", history: null, error: "", pending: true });
  const [days, setDays] = useState<number>(20);
  const [mode, setMode] = useState<StockChartMode>("line");
  const [inspected, setInspected] = useState<{ key: string; date: string } | null>(null);
  const [showAverage, setShowAverage] = useState(false);
  const [revision, setRevision] = useState(0);
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    // Reset the read state for this exact instrument; never show another symbol's chart.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState({ key: identityKey, history: null, error: "", pending: true });
    void readDetail<unknown>(historyPath({ symbol, market, exchange }), controller.signal)
      .then(body => {
        const history = parseStockHistory(body, { symbol, market, exchange, currency });
        if (!controller.signal.aborted) setState({ key: identityKey, history, error: "", pending: false });
      }).catch(reason => {
        if (!controller.signal.aborted) setState({ key: identityKey, history: null, error: reason instanceof Error ? reason.message : "가격 흐름을 불러오지 못했어요.", pending: false });
      });
    return () => controller.abort();
  }, [identityKey, symbol, market, exchange, currency, revision]);
  const history = state.key === identityKey ? state.history : null;
  const chart = useMemo(() => buildStockChart(history?.points ?? [], days, mode, showAverage), [history, days, mode, showAverage]);
  const selectedIndex = chart?.points.findIndex(point => inspected?.key === identityKey && point.date === inspected.date) ?? -1;
  const activeIndex = selectedIndex >= 0 ? selectedIndex : (chart?.points.length ?? 1) - 1;
  const position = chart?.coords[activeIndex] ?? { x: 0, y: 0 };
  const cursor = {
    ...position,
    left: `${100 * position.x / (chart?.width ?? 1)}%`,
    top: `${100 * position.y / (chart?.height ?? 1)}%`,
  };
  const change = chart?.changePercent;
  const sign = !change ? "flat" : change > 0 ? "up" : "down";
  const active = chart?.points[activeIndex];
  const pending = state.key !== identityKey || state.pending;
  const retry = () => setRevision(value => value + 1);
  function inspect(index: number) {
    if (!chart) return;
    const date = chart.points[Math.max(0, Math.min(chart.points.length - 1, index))].date;
    setInspected(previous => previous?.key === identityKey && previous.date === date ? previous : { key: identityKey, date });
  }
  function inspectAt(event: React.MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (chart && rect.width) inspect(nearestChartPoint(chart.coords, (event.clientX - rect.left) / rect.width * chart.width));
  }
  return <section className="stock-trend-panel broker-chart" aria-labelledby={titleId}>
    <div className="stock-trend-head"><div><h2 id={titleId}><BarChart3 size={17} aria-hidden="true"/>가격 흐름</h2><p>수정주가 · {currency === "USD" ? "미국 달러" : "원화"}</p></div>
      <div className="trend-periods" aria-label="차트 조회 기간">{PERIODS.map(period => <button key={period.days} type="button" className={days === period.days ? "active" : ""} aria-pressed={days === period.days} onClick={() => { setDays(period.days); setInspected(null); }}>{period.label}</button>)}</div>
    </div>
    {pending ? <div className="broker-chart-state" role="status"><RefreshCw size={19} aria-hidden="true"/><p>가격 흐름을 불러오고 있어요.</p></div> : state.error ? <div className="broker-chart-state" role="alert"><p>{state.error}</p><button type="button" onClick={retry}><RefreshCw size={16} aria-hidden="true"/>다시 조회</button></div> : !chart || !active ? <div className="broker-chart-state"><p>아직 표시할 일별 시세가 없어요.</p><button type="button" onClick={retry}>다시 조회</button></div> : <div className="stock-trend-body">
      <div className="chart-summary">
        <div>
          <span>{chart.mode === "line" ? "종가 변동폭" : "장중 포함 변동폭"}</span>
          <strong>{chartPrice(chart.range?.spread ?? null, currency)}</strong>
        </div>
        <div>
          <span>기간 수익률</span>
          <strong data-sign={sign}>{chart.changePercent === null ? "—" : `${chart.changePercent > 0 ? "+" : ""}${chart.changePercent.toFixed(2)}%`}</strong>
        </div>
      </div>
      <p className="chart-return-basis">
        <span>첫날 {chartDate(chart.points[0].date)} 종가 <b>{chartPrice(chart.points[0].close, currency)}</b></span>
        <span>마지막 {chartDate(chart.points.at(-1)!.date)} 종가 <b>{chartPrice(chart.points.at(-1)!.close, currency)}</b></span>
      </p>
      <div className="broker-chart-canvas">
        <div className="chart-plot">
          <svg className="broker-chart-svg" viewBox={`0 0 ${chart.width} ${chart.height}`} preserveAspectRatio="none" role="img" aria-label={`${name} ${chart.mode === "candle" ? "일봉" : "종가 선"}과 거래량 그래프. ${chart.points[0].date}부터 ${chart.points.at(-1)!.date}까지.`} aria-describedby={helpId}
            onPointerMove={event => { if (event.pointerType === "mouse") inspectAt(event); }}
            onClick={inspectAt}>
            {[0, .5, 1].map(ratio => {
              const y = chart.priceTop + (chart.priceBottom - chart.priceTop) * ratio;
              return <line key={ratio} x1={0} x2={chart.width} y1={y} y2={y} className="broker-chart-grid"/>;
            })}
            {chart.mode === "line" ? <g data-sign={sign}>
              <defs>
                <linearGradient id={`${unique}-area`} x1="0" x2="0" y1="0" y2="1">
                  <stop stopColor="currentColor" stopOpacity={0.22}/>
                  <stop offset="1" stopColor="currentColor" stopOpacity={0.01}/>
                </linearGradient>
              </defs>
              <path d={`${chart.line} V${chart.priceBottom} H${chart.coords[0].x} Z`} fill={`url(#${unique}-area)`}/>
              <path d={chart.line} className="broker-chart-line"/>
            </g> : chart.candles.map((candle,index) => candle &&
              <g key={chart.points[index].date} data-sign={candle.sign} className="broker-chart-candle">
                <line x1={candle.x} x2={candle.x} y1={candle.high} y2={candle.low}/>
                <rect x={candle.x-chart.barWidth/2} y={candle.top} width={chart.barWidth} height={Math.max(1,candle.bottom-candle.top)}/>
              </g>)}
            {showAverage && chart.averageAvailable && <path d={chart.averagePath} className="broker-chart-average"/>}
            <line x1={0} x2={chart.width} y1={chart.volumeTop-8} y2={chart.volumeTop-8} className="broker-chart-grid"/>
            {chart.points.map((point,index) => {
              if (!point.volume) return null;
              const height = point.volume / chart.maxVolume * (chart.volumeBottom - chart.volumeTop);
              return <rect key={point.date} className="broker-chart-volume" data-selected={index === activeIndex} x={chart.coords[index].x-chart.barWidth/2} y={chart.volumeBottom-height} width={chart.barWidth} height={height} rx={1.5}/>;
            })}
            <line x1={cursor.x} x2={cursor.x} y1={chart.priceTop} y2={chart.volumeBottom} className="broker-chart-crosshair"/>
            <line x1={0} x2={chart.width} y1={cursor.y} y2={cursor.y} className="broker-chart-crosshair"/>
          </svg>
          <span className="chart-cursor" style={{ left: cursor.left, top: cursor.top }} aria-hidden="true"/>
        </div>
        <div className="chart-ordinates" aria-hidden="true">
          <small className="chart-price-sizer">{chartPrice(chart.scaleMax, currency)}</small>
          {Math.abs(cursor.y - chart.priceTop) > 0.16 * chart.height && <small style={{ top: `${100 * chart.priceTop / chart.height}%` }}>{chartPrice(chart.scaleMax,currency)}</small>}
          {Math.abs(cursor.y - chart.priceBottom) > 0.16 * chart.height && <small style={{ top: `${100 * chart.priceBottom / chart.height}%` }}>{chartPrice(chart.scaleMin,currency)}</small>}
          <span style={{ top: cursor.top }}>{chartPrice(active.close, currency)}</span>
          <small style={{ top: "89%" }}>거래량</small>
        </div>
        <div className="broker-chart-axis" aria-hidden="true">
          <span>{cursor.x > chart.width * .32 && chartDate(chart.points[0].date)}</span>
          <span>{cursor.x < chart.width * .68 && chartDate(chart.points.at(-1)!.date)}</span>
          <b style={{ left: cursor.left, transform: `translateX(-${cursor.left})` }}>{chartDate(active.date)}</b>
        </div>
      </div>
      {chart.range ? <div className="chart-bounds" role="group" aria-label={chart.mode === "line" ? "기간 내 종가 범위" : "기간 내 저가와 고가"}>
        {(["low","high"] as const).map(side => {
          const { price, index } = chart.range![side];
          const label = side === "low" ? "최저" : "최고";
          const date = chart.points[index].date;
          return <button type="button" key={side} data-bound={side}
            aria-label={`${label} ${chartPrice(price, currency)}, ${date} 시세 보기`}
            onClick={() => inspect(index)}>
            <span>{label} <time dateTime={date}>{chartDate(date)}</time></span>
            <strong>{chartPrice(price, currency)}</strong>
          </button>;
        })}
        {chart.range.spread > 0 && <div className="chart-track" aria-hidden="true">
          <i style={{ left: `${100 * ((active.close - chart.range.low.price) / chart.range.spread)}%` }}/>
        </div>}
      </div> : <p className="broker-chart-note">종가가 하루치뿐이라 기간을 비교할 수 없어요.</p>}
      <div className="broker-chart-toolbar"><div className="broker-chart-modes" aria-label="차트 형태">
        <button type="button" aria-pressed={chart.mode === "line"} onClick={() => setMode("line")}><LineChart size={16} aria-hidden="true"/>선</button>
        <button type="button" aria-pressed={chart.mode === "candle"} disabled={!chart.canCandle} onClick={() => setMode("candle")}><CandlestickChart size={16} aria-hidden="true"/>일봉</button>
        <button type="button" aria-pressed={showAverage} disabled={!chart.averageAvailable} onClick={() => setShowAverage(value => !value)}>MA20</button>
      </div><div className="broker-chart-actions"><button type="button" className="chart-expand" onClick={() => setExpandedFor(identityKey)}><Maximize2 size={16} aria-hidden="true"/>넓게 보기</button><button type="button" className="broker-chart-reload" aria-label="일별 시세 새로고침" onClick={retry}><RefreshCw size={17} aria-hidden="true"/></button></div></div>
      {!chart.canCandle && <p className="broker-chart-note">일부 시가·고가·저가를 확인할 수 없어 종가 선으로 표시해요.</p>}
      {chart.points.some(point => point.volume === null) && <p className="broker-chart-note">거래량 자료가 없는 날은 막대를 그리지 않아요. 확인된 거래량 0과는 달라요.</p>}
      <div className="broker-chart-inspection"><div className="chart-point-day">
        <time dateTime={active.date}>{active.date}</time>
        <span className="chart-period-caption">{chartDate(chart.points[0].date)} ~ {chartDate(chart.points.at(-1)!.date)} · {chart.points.length}거래일</span>
      </div><dl>
        {([['시가',active.open],['고가',active.high],['저가',active.low],['종가',active.close]] as const).map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{chartPrice(value,currency)}</dd></div>)}
        <div><dt>거래량</dt><dd>{active.volume === null ? "자료 없음" : `${active.volume.toLocaleString("ko-KR")}주`}</dd></div>
      </dl></div>
      <label className="broker-chart-scrubber">날짜 살펴보기<input type="range" min={0} max={chart.points.length-1} value={activeIndex} aria-label="차트 날짜 선택" aria-valuetext={`${active.date}, 종가 ${chartPrice(active.close,currency)}, 거래량 ${active.volume === null ? "자료 없음" : active.volume.toLocaleString("ko-KR")+"주"}`} onChange={event => inspect(Number(event.target.value))}/></label>
      <p id={helpId} className="broker-chart-note">날짜를 선택해도 기간 수익률은 첫날 종가부터 마지막 종가까지 계산해요. MA20은 종가 20일 평균이에요. 모의주문은 주문서에 표시한 시세를 다시 조회해요.</p>
      <details className="broker-chart-table"><summary>가격·거래량 표로 보기</summary><div role="region" aria-label="일별 가격과 거래량" tabIndex={0}><table><caption>{name} · {currency} · {chart.points.length}개 일별 기록</caption><thead><tr><th scope="col">거래일</th><th scope="col">시가</th><th scope="col">고가</th><th scope="col">저가</th><th scope="col">종가</th><th scope="col">거래량(주)</th></tr></thead><tbody>{chart.points.map(point => <tr key={point.date}><th scope="row"><time dateTime={point.date}>{point.date}</time></th><td>{chartPrice(point.open,currency)}</td><td>{chartPrice(point.high,currency)}</td><td>{chartPrice(point.low,currency)}</td><td>{chartPrice(point.close,currency)}</td><td>{point.volume === null ? "자료 없음" : point.volume.toLocaleString("ko-KR")}</td></tr>)}</tbody></table></div></details>
    </div>}
    {expandedFor === identityKey && history?.points.length ? <ChartExplorer key={identityKey} points={history.points} currency={currency} symbol={symbol} name={name} initialDays={days} onDismiss={() => setExpandedFor(null)}/> : null}
  </section>;
}
