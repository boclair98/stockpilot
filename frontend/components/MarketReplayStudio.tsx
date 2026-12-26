"use client";

import { Check, ChevronDown, Copy, RefreshCw, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useDisplay } from "@/components/WorkspaceControls";
import { requestJson } from "@/lib/reliable-request";
import { chartPrice, parseStockHistory, type ChartIdentity, type StockHistory } from "@/lib/stock-chart";
import {
  compareStrategies, HORIZON, LOOKBACK, rateTone, replayBudget, signedPercent, STRATEGIES,
  type Currency, type StrategyKey,
} from "@/lib/replay-calculations";

type Props = ChartIdentity & { name: string };
type Challenge = { index: number; round: number; choice: StrategyKey | null; revealed: boolean };

function Rate({ value }: { value: number }) {
  return <b data-tone={rateTone(value)}>{signedPercent(value)}</b>;
}

function MiniPath({ values }: { values: number[] }) {
  const min = Math.min(...values);
  const spread = Math.max(...values) - min;
  const points = values.map((value, index) => {
    const x = index / (values.length - 1) * 100;
    const y = spread ? 37 - (value - min) / spread * 32 : 21;
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(" ");
  return (
    <svg className="replay-mini-path" viewBox="0 0 100 42" preserveAspectRatio="none" aria-hidden="true">
      <polyline points={points} />
    </svg>
  );
}

function amount(value: number, currency: Currency) {
  return new Intl.NumberFormat("ko-KR", {
    currency, style: "currency", maximumFractionDigits: currency === "KRW" ? 0 : 2,
  }).format(value);
}

type Outcome = ReturnType<typeof compareStrategies>;
function Result({ name, dates, outcome, choice, currency, budget, privateMode }: {
  name: string; dates: string[]; outcome: Outcome; choice: StrategyKey;
  currency: Currency; budget: number; privateMode: boolean;
}) {
  const { stock, results, tied } = outcome;
  const selected = results.find(result => result.key === choice)!;
  const [message, setMessage] = useState("");
  const money = (value: number) => privateMode ? "가림" : amount(value, currency);
  const period = dates[0] + " → " + dates[HORIZON];
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus({ preventScroll: true });
    title.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, []);

  async function shareResult() {
    // No location, account values or entered budget in the payload.
    const text = `${name} 시장 타임머신 · ${period}\n${selected.label} 수익률 ${signedPercent(selected.returnRate)} · 최대낙폭 ${signedPercent(selected.maxDrawdown)}\nStockPilot 과거 10거래일 연습 결과`;
    try {
      if (navigator.share) {
        await navigator.share({ title: "StockPilot 시장 타임머신", text });
      } else {
        await navigator.clipboard.writeText(text);
        setMessage("자금과 평가액을 뺀 결과를 복사했어요.");
      }
    } catch (error) {
      setMessage(error instanceof Error && error.name === "AbortError"
        ? "공유를 취소했어요." : "결과를 공유하지 못했어요. 브라우저 권한을 확인해 주세요.");
    }
  }

  return (
    <section className="replay-result" aria-labelledby="strategy-title">
      <div className="replay-result-head">
        <div>
          <h3 id="strategy-title" ref={title} tabIndex={-1}>결과 공개 · {selected.label}</h3>
          <p><time dateTime={dates[0]}>{dates[0]}</time> → <time dateTime={dates[HORIZON]}>{dates[HORIZON]}</time> · {HORIZON}거래일</p>
        </div>
        <div className="replay-result-rate">
          전략 수익률 <Rate value={selected.returnRate} />
          <p>{privateMode ? "금액 가리기 사용 중" : `시작 ${money(budget)} → 평가액 ${money(selected.finalValue)}`}</p>
        </div>
      </div>

      <div className="replay-result-path">
        <span>내 전략의 일별 평가액</span>
        <MiniPath values={selected.path} />
        <div><time dateTime={dates[0]}>{dates[0]}</time><time dateTime={dates[HORIZON]}>{dates[HORIZON]}</time></div>
      </div>
      <dl className="replay-result-metrics">
        <div><dt>최대낙폭</dt><dd><Rate value={selected.maxDrawdown} /></dd></div>
        <div><dt>최고 하루</dt><dd><Rate value={selected.bestDay} /></dd></div>
        <div><dt>최저 하루</dt><dd><Rate value={selected.worstDay} /></dd></div>
      </dl>
      <p>{choice === "WAIT" && "현금은 이자 없이 그대로 유지돼요. "}최대낙폭은 이전 최고 평가액에서 가장 많이 하락한 비율이에요. 하루 등락은 전날 평가액을 기준으로 해요.</p>
      <p className="replay-stock-move">{name} 종가 등락률 <Rate value={stock.returnRate} /> · 같은 기간의 종목 수익률이에요.</p>

      <details className="replay-ledger">
        <summary>일별 종가와 전략 평가액 표 보기</summary>
        <div role="region" aria-label="일별 종가와 전략 평가액" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">거래일</th><th scope="col">종목 종가</th><th scope="col">전략 평가액</th><th scope="col">전략 하루 등락률</th></tr></thead>
            <tbody>{dates.map((date, day) => (
              <tr key={date}>
                <th scope="row">{date}{(selected.entries as readonly number[]).includes(day) && <span>매수</span>}</th>
                <td>{chartPrice(stock.path[day], currency)}</td><td>{money(selected.path[day])}</td>
                <td>{day === 0 ? "—" : <Rate value={selected.daily[day - 1]} />}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
        <p>하루 등락률은 반올림 전 평가액으로 계산해요. 전략 수익률은 시작 자금 대비 마지막 평가액의 변화예요.</p>
      </details>

      <h4>같은 10거래일의 전략별 결과</h4>
      <div className="replay-comparison">
        {results.map(item => (
          <div key={item.key} data-chosen={item.key === choice}>
            <span>{item.label}{item.key === choice && <small>내 선택</small>}{item.best && <small>최고 수익률</small>}</span>
            <Rate value={item.returnRate} /><span>{money(item.finalValue)}</span>
          </div>
        ))}
      </div>
      <div className="replay-score">
        <b>상대 점수 {selected.score}점 / 100점</b>
        <p>{tied
          ? "세 전략의 수익률이 같아 모두 50점이에요."
          : "이번 구간의 최저 수익률은 50점, 최고는 100점이에요. 그 사이 수익률은 차이에 비례해 점수를 매겨요."}</p>
        <details>
          <summary>계산 기준 보기</summary>
          <p>50 + 50 × (내 수익률 − 최저 수익률) ÷ (최고 수익률 − 최저 수익률). 표시 전 수익률로 계산해 정수로 반올림해요. 모두 같으면 50점이에요.</p>
          <p>이 점수는 세 전략의 수익률만 비교해요. 투자 실력이나 미래 성과를 뜻하지 않아요.</p>
        </details>
      </div>
      <button type="button" className="replay-share" onClick={shareResult}><Copy size={16} aria-hidden="true" /> 금액 없이 결과 공유</button>
      {message && <p role="status">{message}</p>}
    </section>
  );
}

function ReplaySession({ symbol, name, market, exchange, currency }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<StockHistory | null>(null);
  const [error, setError] = useState("");
  const [challenge, setChallenge] = useState<Challenge>({ index: 0, round: 1, choice: null, revealed: false });
  const [budget, setBudget] = useState(currency === "KRW" ? "1000000" : "1000");
  const { privateMode, save } = useDisplay();
  const checkpointTitle = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!expanded || history || error) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ symbol, market, exchange });
    void requestJson<unknown>(`/api/features/history?${params}`, { cache: "no-store", signal: controller.signal })
      .then(body => {
        if (controller.signal.aborted) return;
        const data = parseStockHistory(body, { symbol, market, exchange, currency });
        const max = data.points.length - HORIZON - 1;
        const index = Math.min(Math.max(LOOKBACK, Math.floor(data.points.length * 0.42)), max);
        setHistory(data);
        setChallenge({ index, round: 1, choice: null, revealed: false });
      })
      .catch(reason => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "과거 종가를 불러오지 못했어요.");
      });
    return () => controller.abort();
  }, [expanded, history, error, currency, exchange, market, symbol]);

  const { index, round, choice, revealed } = challenge;
  const points = history?.points ?? [];
  const maxIndex = points.length - HORIZON - 1;
  const checkpoint = index >= LOOKBACK && index <= maxIndex ? points[index] : null;
  const budgetValue = replayBudget(budget, currency);
  const windowPoints = points.slice(index, index + HORIZON + 1);
  let outcome: Outcome | null = null;
  if (checkpoint && revealed && choice && budgetValue !== null) {
    try {
      outcome = compareStrategies(windowPoints.map(item => item.close), budgetValue);
    } catch {
      // A malformed extreme series must not turn into an invented flat return.
      outcome = null;
    }
  }

  function nextChallenge() {
    const span = maxIndex - LOOKBACK + 1;
    const next = span === 1 ? index : LOOKBACK + (index - LOOKBACK + 1 + Math.floor(Math.random() * (span - 1))) % span;
    setChallenge({ index: next, round: round + 1, choice: null, revealed: false });
    requestAnimationFrame(() => {
      checkpointTitle.current?.focus({ preventScroll: true });
      checkpointTitle.current?.scrollIntoView({ block: "start", behavior: "instant" });
    });
  }

  return (
    <section className="replay-studio" aria-labelledby="replay-studio-title">
      <button type="button" className="replay-studio-head" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
        <RotateCcw size={20} aria-hidden="true" />
        <span><b id="replay-studio-title">시장 타임머신</b><small>과거 10거래일의 세 가지 전략 비교</small></span>
        <ChevronDown size={20} aria-hidden="true" />
      </button>

      {expanded && <div className="replay-studio-body">
        {error ? (
          <div className="replay-state">
            <p role="alert">{error}</p><button type="button" onClick={() => setError("")}>다시 불러오기</button>
          </div>
        ) : !history ? (
          <p role="status">{name}의 과거 시세를 불러오고 있어요.</p>
        ) : !checkpoint ? (
          <div className="replay-state">
            <p role="status">종가 자료가 {points.length}일분이에요. 비교하려면 최소 {LOOKBACK + HORIZON + 1}거래일이 필요해요.</p>
            <button type="button" onClick={() => setHistory(null)}>다시 불러오기</button>
          </div>
        ) : (
          <>
            <div className="replay-meta">
              <b>도전 {round} · {name}</b><span>{history.source && history.source + " · "}{exchange} 일별 종가</span>
            </div>
            {revealed ? (
              outcome && choice && budgetValue !== null
                ? <Result outcome={outcome} name={name} choice={choice} currency={currency} budget={budgetValue} privateMode={privateMode} dates={windowPoints.map(point => point.date)} />
                : <p role="alert">평가액을 계산할 수 없어요. 시작 자금과 시세를 다시 확인해 주세요.</p>
            ) : (
              <>
                <div className="replay-checkpoint">
                  <div>
                    <h3 ref={checkpointTitle} tabIndex={-1}>{checkpoint.date} 종가</h3>
                    <b>{chartPrice(checkpoint.close, currency)}</b>
                    <p>이날부터 어떻게 투자할지 고르세요. 이후 10거래일의 결과는 선택을 확정하면 열려요.</p>
                  </div>
                  <div>
                    <MiniPath values={points.slice(index - LOOKBACK, index + 1).map(item => item.close)} />
                    <p>5거래일 전부터 시작일까지</p>
                  </div>
                </div>
                <div className="replay-budget">
                  {privateMode
                    ? <><span>시작 자금 가림</span><button type="button" onClick={() => save({ privateMode: false })}>금액 가리기 해제</button></>
                    : <label>비교할 시작 자금 ({currency === "KRW" ? "원" : "달러"})
                      <input type="number" inputMode={currency === "KRW" ? "numeric" : "decimal"}
                        value={budget} min={currency === "KRW" ? "1" : "0.01"} step={currency === "KRW" ? "1" : "0.01"}
                        onChange={event => setBudget(event.target.value)}
                        aria-invalid={budgetValue === null} aria-describedby={budgetValue === null ? "replay-budget-error" : undefined} />
                    </label>}
                  {budgetValue === null && <p id="replay-budget-error" role="alert">0보다 큰 금액을 {currency === "KRW" ? "1원" : "0.01달러"} 단위로 입력해 주세요.</p>}
                </div>
                <div className="replay-strategy-grid" role="group" aria-label="비교 전략 선택">
                  {STRATEGIES.map(item => (
                    <button key={item.key} type="button" aria-pressed={choice === item.key} onClick={() => setChallenge({ ...challenge, choice: item.key })}>
                      <b>{item.label}{choice === item.key && <Check size={16} aria-hidden="true" />}</b>
                      <small>{item.description}</small>
                    </button>
                  ))}
                </div>
              </>
            )}
            <div className="replay-study-actions">
              {!revealed && <button type="button" className="replay-primary" disabled={!choice || budgetValue === null}
                onClick={() => setChallenge({ ...challenge, revealed: true })}>선택 확정하고 결과 보기</button>}
              <button type="button" onClick={nextChallenge}><RefreshCw size={16} aria-hidden="true" />{maxIndex === LOOKBACK ? "같은 시점 다시 연습" : "다른 시점"}</button>
            </div>
            <p>소수 단위까지 매수한다고 가정해요. 수수료·세금·이자는 제외해요. 다른 시점을 고르면 시작 자금만 유지돼요. 이 탭을 떠나면 결과는 저장되지 않아요.</p>
            <a className="replay-practice-link" href={["005930", "000660", "AAPL", "TSLA"].includes(symbol) ? `/practice?symbol=${symbol}` : "/practice"}>하루씩 매매하며 비용까지 연습하기 →</a>
          </>
        )}
      </div>}
    </section>
  );
}

export default function MarketReplayStudio(props: Props) {
  return <ReplaySession key={`${props.market}:${props.exchange}:${props.symbol}:${props.currency}`} {...props} />;
}

