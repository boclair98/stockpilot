"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { RefreshCw } from "lucide-react";
import {
  compareKospi, holdingProfit, monthlyReturns, parseAssetHistory, periodRows, stockWeights,
  type AssetHistory, type Currency, type Observation,
} from "@/lib/asset-dashboard";
import { parseIndexData, type IndexData } from "@/lib/market-index";
import { exactMoney, units } from "@/lib/order-history";
import type { HoldingRecord } from "@/lib/portfolio-insights";
import { ApiRequestError, requestJson } from "@/lib/reliable-request";
import styles from "./AssetDashboard.module.css";

type Props = {
  owner?: string;
  profileState: "loading" | "error" | "guest" | "ready";
  retryProfile: () => void;
  onSessionChange: () => void;
  portfolio: {
    positions: HoldingRecord[];
    cash: Record<Currency, number>;
    positionCoverageComplete?: boolean;
    estimatedPositions?: number;
  };
  formatMoney: (value: number, currency: Currency) => string;
};

function subscribePrivacy(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-private"] });
  return () => observer.disconnect();
}

const hidden = () => document.documentElement.dataset.private === "true";
const percentFormat = new Intl.NumberFormat("ko-KR", {
  signDisplay: "exceptZero", minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const signed = (n: number) => n !== 0 && Math.abs(n) < .005
  ? `${n < 0 ? ">" : "<"}${n < 0 ? "−" : "+"}0.01`
  : percentFormat.format(n);
const dates = (a: string, b: string) => `${a} – ${b}`;

export default function AssetDashboard({ owner, profileState, retryProfile, portfolio, formatMoney, onSessionChange }: Props) {
  const masked = useSyncExternalStore(subscribePrivacy, hidden, () => true);
  const { positions, positionCoverageComplete, estimatedPositions, cash } = portfolio;
  const weights = { KRW: stockWeights(positions, "KRW"), USD: stockWeights(positions, "USD") };
  // Recheck the cookie owner when the ledger changes, even across signed-in tabs.
  const scope = JSON.stringify([owner, cash.KRW, cash.USD, positions.map(p => [p.exchange, p.symbol, p.quantity]).sort()]);
  return <section className={styles.panel} aria-label="내 자산 분석">
    {masked ? <p role="status">금액 가리기를 해제하면 자산 분석을 볼 수 있어요.</p>
      : !owner || profileState !== "ready" ? profileState === "loading" ? <p role="status">분석할 계정을 확인하고 있어요.</p>
        : <div role="alert">계정을 확인하지 못했어요. <button type="button" onClick={retryProfile}>계정 다시 확인</button></div>
      : positionCoverageComplete !== true || estimatedPositions !== 0 || !weights.KRW || !weights.USD
        ? <p role="status">보유 내역과 시세가 모두 확인되면 손익, 자산 추이와 비중을 보여드려요.</p>
        : <Analysis key={scope} owner={owner} weights={{ KRW: weights.KRW, USD: weights.USD }} formatMoney={formatMoney} onSessionChange={onSessionChange} />}
  </section>;
}

type WeightsByCurrency = Record<Currency, NonNullable<ReturnType<typeof stockWeights>>>;

function Analysis({ owner, weights, formatMoney, onSessionChange }: {
  onSessionChange: () => void;
  owner: string; weights: WeightsByCurrency; formatMoney: Props["formatMoney"];
}) {
  const [currency, setCurrency] = useState<Currency>(!weights.KRW.length && weights.USD.length ? "USD" : "KRW");
  const [days, setDays] = useState(90);
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<AssetHistory | "error" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void requestJson<unknown>("/api/growth/asset-history", {
      credentials: "include", cache: "no-store", signal: controller.signal,
      headers: { "X-StockPilot-Owner": owner },
    }).then(parseAssetHistory).then(result => {
      if (!controller.signal.aborted) setHistory(result);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiRequestError && [401, 403, 409].includes(error.status ?? 0)) onSessionChange();
      else setHistory("error");
    });
    return () => controller.abort();
  }, [attempt, owner, onSessionChange]);
  const data = history && history !== "error" ? history : null;
  const rows = data ? periodRows(data, days) : [];
  return <>
    <div className={styles.head}>
      <h2>자산 분석</h2>
      <div className={styles.choices} role="group" aria-label="분석 통화">
        {(["KRW", "USD"] as const).map(code => <button key={code} type="button"
          aria-pressed={currency === code} onClick={() => setCurrency(code)}>{code === "KRW" ? "원화" : "달러"}</button>)}
      </div>
    </div>
    <Profits currency={currency} realized={data?.realized?.[currency]} holdings={weights[currency]} loading={!history}/>
    <div className={styles.columns}>
      <section>
        <div className={styles.row}>
          <h3>자산 추이 · {currency}</h3>
          <div className={styles.choices} role="group" aria-label="자산 추이와 비교 기간">
            {[30, 90, 365].map(period => <button key={period} type="button"
              aria-pressed={days === period} onClick={() => setDays(period)}>{period}일</button>)}
          </div>
        </div>
        <div className={!rows.length ? styles.readState : undefined}>
          {!history ? <p role="status">일별 자산 기록을 불러오고 있어요.</p>
            : history === "error" ? <p role="alert">자산 기록을 불러오지 못했어요. 기록을 다시 조회해 주세요.</p>
            : !rows.length ? <p role="status">선택한 기간에 저장된 자산 기록이 없어요.</p>
            : <Trend key={`${currency}-${days}`} rows={rows} currency={currency} formatMoney={formatMoney}/>}
          <button type="button" disabled={!history} onClick={() => { setHistory(null); setAttempt(n => n + 1); }}>
            <RefreshCw size={15} aria-hidden="true"/>기록 다시 조회
          </button>
        </div>
      </section>
      <section>
        <h3>보유 종목 비중</h3>
        <p>{currency} 주식 평가액 기준 · 현금 제외</p>
        <Weights rows={weights[currency]}/>
      </section>
    </div>
    {data && data.observations.length > 0 ? <>
      <p className={styles.note}>한국시간 일별 마지막 저장액(현금 포함)을 비교해요. 과거 시세 대체나 보유 누락 여부는 확인할 수 없어 실제 종가 기준 수익률과 다를 수 있어요. 가상 환전이 있는 구간은 수익률에서 제외해요.</p>
      <div className={styles.columns}>
        <Monthly history={data} currency={currency}/>
        <section>
          <h3>같은 기간 KOSPI 비교 · 참고용</h3>
          <Benchmark currency={currency} rows={rows} fxDates={data.fxDates}/>
        </section>
      </div>
    </> : null}
  </>;
}

function Profits({ currency, realized, holdings, loading }: {
  currency: Currency; realized?: string | null; holdings: WeightsByCurrency[Currency]; loading: boolean;
}) {
  const sold = realized == null ? null : units(realized);
  const held = holdingProfit(holdings);
  const amount = (value: bigint | null) => <dd className="private-value"
    data-tone={value === null || value === 0n ? undefined : value > 0n ? "up" : "down"}>
    {exactMoney(value, currency, true)}
  </dd>;
  return <dl className={styles.profits} aria-label={`${currency} 손익`} aria-live="polite">
    <div>
      <dt>전체 매도 실현손익</dt>
      {amount(sold)}
      <dd>{loading ? "매도 기록 조회 중" : realized === undefined ? "실현손익을 확인하지 못했어요."
        : sold === null ? "매도 체결이 없거나 손익을 확인할 수 없어요." : "모든 매도 체결 · 수수료와 세금 반영"}</dd>
    </div>
    <div>
      <dt>보유 미실현손익</dt>
      {amount(held)}
      <dd>{!holdings.length ? "보유 종목 없음" : held === null ? "평가손익을 확인하지 못했어요." : "잔고 조회 시세와 평균 매입가 기준"}</dd>
    </div>
  </dl>;
}

function Trend({ rows, currency, formatMoney }: {
  rows: Observation[]; currency: Currency; formatMoney: Props["formatMoney"];
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const index = selected ?? rows.length - 1;
  const point = rows[index];
  const values = rows.map(row => row[currency]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const first = rows[0].date;
  const last = rows[rows.length - 1].date;
  const span = Date.parse(last) - Date.parse(first);
  const points = rows.map(row => ({
    x: (Date.parse(row.date) - Date.parse(first)) / (span || 1) * 100,
    y: min === max ? 50 : 92 - (row[currency] - min) / (max - min) * 84,
  }));
  return <>
    <div className={styles.readout} aria-live="polite"><strong>{formatMoney(point[currency], currency)}</strong> <time>{point.date}</time></div>
    {!span ? <p>다른 날짜의 기록이 쌓이면 추이를 볼 수 있어요.</p> : <>
      <div className={styles.plot} onPointerMove={event => {
        if (event.pointerType !== "mouse") return;
        const rect = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX - rect.left) / rect.width * 100;
        setSelected(points.reduce((best, p, i) => Math.abs(p.x - x) < Math.abs(points[best].x - x) ? i : best, 0));
      }}>
        <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
          <path d="M0 8H100 M0 50H100 M0 92H100" stroke="var(--ws-line)" vectorEffect="non-scaling-stroke"/>
          <polyline points={points.map(p => `${p.x},${p.y}`).join(" ")} fill="none" stroke="currentColor"
            strokeLinejoin="round" strokeWidth="2.5" vectorEffect="non-scaling-stroke"/>
          <path d={`M${points[index].x} 0V100`} stroke="currentColor" strokeDasharray="3 4" vectorEffect="non-scaling-stroke"/>
        </svg>
        <i style={{ left: `${points[index].x}%`, top: `${points[index].y}%` }}/>
      </div>
      <div className={styles.row}><time>{first}</time><time>{last}</time></div>
      <label className={styles.slider}>기록 선택
        <input type="range" min={0} max={rows.length - 1} value={index}
          aria-valuetext={`${point.date} ${formatMoney(point[currency], currency)}`}
          onChange={event => setSelected(Number(event.target.value))}/>
      </label>
      <p>최저 {formatMoney(min, currency)} · 최고 {formatMoney(max, currency)}</p>
      <p>{rows.length}일의 기록만 연결했어요. 중간 날짜의 기록은 없을 수 있어요.</p>
    </>}
  </>;
}

function Weights({ rows }: { rows: WeightsByCurrency[Currency] }) {
  if (!rows.length) return <p>이 통화로 보유한 종목이 없어요.</p>;
  const colors = rows.map((_, i) => `hsl(${(245 + 137.5 * i) % 360} 66% 58%)`);
  const stops: string[] = [];
  let offset = 0;
  rows.forEach((row, i) => {
    stops.push(`${colors[i]} ${offset}% ${offset + row.weight}%`);
    offset += row.weight;
  });
  return <div className={styles.weights}>
    <div className={styles.donut} aria-hidden="true" style={{background: `conic-gradient(${stops.join(",")})`}}>
      <b>{rows.length}종목</b>
    </div>
    <ol tabIndex={0} aria-label="종목별 비중">
      {rows.map((row, i) => <li key={`${row.exchange}:${row.symbol}`}>
        <i style={{backgroundColor: colors[i]}}/>
        <span>{row.name}<small>{row.symbol} · {row.exchange}</small></span>
        <b>{row.weight < .01 ? "<0.01" : row.weight.toFixed(2)}%</b>
      </li>)}
    </ol>
  </div>;
}

function Monthly({ history, currency }: { history: AssetHistory; currency: Currency }) {
  const months = monthlyReturns(history, currency);
  const [index, setIndex] = useState(11);
  const month = months[index];
  return <section>
    <h3>월별 참고 수익률 · 최근 12개월</h3>
    <p>전월 말부터 월말까지 · * 일부 기간 · — 계산 불가</p>
    <div className={styles.months} role="group" aria-label="월별 참고 수익률">
      {months.map(({ key, rate, partial }, i) => <button key={key} type="button" aria-pressed={i === index}
        onClick={() => setIndex(i)} style={rate ? {
          background: `color-mix(in srgb, var(--ws-${rate > 0 ? "up" : "down"}) ${Math.min(24, 9 + 4 * Math.abs(rate))}%, var(--ws-surface))`,
        } : undefined}>
        <span>{key.slice(2).replace("-", ".")}{rate !== null && partial ? "*" : ""}</span>
        <b>{rate === null ? "—" : `${signed(rate)}%`}</b>
      </button>)}
    </div>
    <p role="status">{month.key} · {month.reason || `${dates(month.start.date, month.end!.date)}${month.partial ? " (일부 기간)" : ""} · ${signed(month.rate!)}%`}</p>
  </section>;
}

function Benchmark({ currency, rows, fxDates }: { currency: Currency; rows: Observation[]; fxDates: string[] }) {
  const [index, setIndex] = useState<IndexData | null | "error">(null);
  const [attempt, setAttempt] = useState(0);
  // Start lazily, then keep the in-flight request and its result for this history only.
  if (currency === "KRW" && rows.length >= 2 && !attempt) setAttempt(1);
  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    void requestJson<unknown>("/api/trading/kospi", { signal: controller.signal, cache: "no-store" })
      .then(parseIndexData).then(data => { if (!controller.signal.aborted) setIndex(data); })
      .catch(() => { if (!controller.signal.aborted) setIndex("error"); });
    return () => controller.abort();
  }, [attempt]);
  if (currency === "USD") return <p>국내 지수는 원화 자산과만 비교해요. 분석 통화를 원화로 바꿔 주세요.</p>;
  if (rows.length < 2) return <p>비교하려면 원화 자산 기록이 두 날짜 이상 필요해요.</p>;
  if (!index) return <p role="status">KOSPI를 확인하고 있어요.</p>;
  if (index === "error") return <div role="alert">지수를 불러오지 못했어요. <button type="button"
    onClick={() => { setIndex(null); setAttempt(n => n + 1); }}>지수 다시 조회</button></div>;
  const comparison = compareKospi(rows, fxDates, index.points);
  if ("reason" in comparison) return <p>{comparison.reason}</p>;
  return <>
    <p>{dates(comparison.start.date, comparison.end.date)}{index.stale ? " · 이전 지수 자료" : ""}</p>
    <dl className={styles.compare}>
      <div><dt>원화 자산</dt><dd>{signed(comparison.rate)}%</dd></div>
      <div><dt>KOSPI</dt><dd>{signed(comparison.kospi)}%</dd></div>
      <div><dt>지수 대비</dt><dd>{signed(comparison.difference)}%p</dd></div>
    </dl>
    <p>선택 기간 중 두 자료의 첫 공통일과 마지막 공통일 기준이에요. 지수 종가와 계좌 기록 시각은 다를 수 있어요.</p>
  </>;
}
