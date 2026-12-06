import { ArrowUpRight, RefreshCw, Wallet } from "lucide-react";

type Currency = "KRW" | "USD";
type CurrencyAmounts = Record<Currency, number>;

const currencies = [
  { code: "KRW", name: "원화" },
  { code: "USD", name: "달러" },
] as const;

export default function AssetBalanceOverview({
  state, confirmedAt, authenticated, incomplete, cash, positionValues, performance,
  estimated, refreshing, onRefresh, formatMoney, formatTime,
}: {
  state: "loading" | "ready" | "error";
  confirmedAt: number | null;
  authenticated: boolean;
  incomplete: boolean;
  cash: CurrencyAmounts;
  positionValues: CurrencyAmounts;
  performance: CurrencyAmounts;
  estimated: Record<Currency, boolean>;
  refreshing: boolean;
  onRefresh: () => void;
  formatMoney: (amount: number, currency: Currency) => string;
  formatTime: (date: Date) => string;
}) {
  const confirmed = confirmedAt !== null;
  const asOf = confirmed ? new Date(confirmedAt) : null;
  const status = state === "loading" ? "잔고 확인 중" : state === "error"
    ? confirmed ? "마지막으로 확인한 잔고" : "잔고를 확인하지 못했어요"
    : null;

  return <section className="summary workspace-summary asset-summary" aria-label="통화별 모의투자 자산">
    <article className="balance-card">
      <header className="asset-summary-head">
        <div>
          <h2><Wallet size={17} aria-hidden="true"/>{confirmed && !authenticated ? "시작 연습 자금" : "통화별 모의 자산"}</h2>
          <p>원화와 달러는 합산하지 않아요.</p>
        </div>
        {confirmed && authenticated ? <a href="#decision-review">매매 기록<ArrowUpRight size={15} aria-hidden="true"/></a> : null}
      </header>
      {status ? <div className="workspace-balance-status">
        <div role="status"><b>{status}</b>{asOf ? <small><time dateTime={asOf.toISOString()}>{formatTime(asOf)}</time> · 한국시간</small> : null}</div>
        {state === "error" ? <button type="button" disabled={refreshing} onClick={onRefresh}>
          <RefreshCw size={15} aria-hidden="true"/>{refreshing ? "확인 중" : "다시 확인"}
        </button> : null}
      </div> : null}
      {confirmed ? <div className="asset-currencies">
        {currencies.map(({ code, name }) => {
          const total = cash[code] + positionValues[code];
          const pnl = performance[code];
          return <section className="asset-currency" key={code} aria-label={name + " 자산"}>
            <h3>{name} <span>{code}</span></h3>
            <dl>
              {authenticated ? <>
                <div className="asset-currency-primary">
                  <dt>{!incomplete && estimated[code] ? "참고 평가액" : "평가액"}</dt>
                  {incomplete ? <dd className="asset-value-unavailable">미확인</dd> : <dd className="asset-money private-value">{formatMoney(total, code)}</dd>}
                </div>
                <div><dt>주문 가능 금액</dt><dd className="asset-money private-value">{formatMoney(cash[code], code)}</dd></div>
                <div>
                  <dt>평가손익</dt>
                  {incomplete || estimated[code] ? <dd className="asset-value-unavailable">{incomplete ? "보유 종목 확인 필요" : "시세 확인 필요"}</dd>
                    : <dd className={`asset-money private-value ${pnl > 0 ? "up" : pnl < 0 ? "down" : ""}`}>{pnl > 0 ? "+" : ""}{formatMoney(pnl, code)}</dd>}
                </div>
              </> : <div className="asset-currency-primary"><dt>연습 자금</dt><dd className="asset-money private-value">{formatMoney(cash[code], code)}</dd></div>}
            </dl>
          </section>;
        })}
      </div> : null}
      {confirmed && authenticated ? <p className="asset-summary-note">
        {incomplete ? "일부 보유 종목을 확인하지 못해 전체 평가액과 평가손익을 표시하지 않아요."
          : Object.values(estimated).some(Boolean) ? "일부 종목은 매입금액 기준 참고액이에요. 평가액은 현금과 주식 평가액을 더한 금액이에요."
          : "평가액은 같은 통화의 현금과 주식 평가액을 더한 금액이에요."}
      </p> : null}
    </article>
  </section>;
}
