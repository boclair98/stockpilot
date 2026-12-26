import { ArrowUpRight, RefreshCw, Wallet } from "lucide-react";

type Currency = "KRW" | "USD";
type CurrencyAmounts = Record<Currency, number>;

const currencies = [
  { code: "KRW", name: "원화" },
  { code: "USD", name: "달러" },
] as const;

export function ValuationNotice({ count, refreshing, onRefresh }: {
  count: number;
  refreshing: boolean;
  onRefresh?: () => void;
}) {
  if (count <= 0) return null;
  return <section className="valuation-notice" aria-label="자산 평가 기준">
    <div role="status">
      <b>시세 미확인 {count}종목은 매입금액 기준이에요</b>
      <p>해당 통화의 평가손익과 일부 투자 지표는 표시하지 않아요.</p>
    </div>
    {onRefresh && <button type="button" disabled={refreshing} onClick={onRefresh}>
      <RefreshCw size={15} aria-hidden="true" />{refreshing ? "확인 중" : "평가 기준 다시 확인"}
    </button>}
  </section>;
}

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
  estimated: Record<Currency, boolean> & { count: number };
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
        <p>{confirmed && !authenticated ? "모의계좌를 처음 만들 때 받는 금액이에요. 내 주문 가능액과 체결 기록은 로그인 후 확인하세요." : "원화와 달러는 합산하지 않아요."}</p>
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
      {confirmed && authenticated && (incomplete
        ? <p className="asset-summary-note">보유 종목이 일부 누락돼 평가액과 평가손익을 표시하지 않아요.</p>
        : estimated.count > 0
          ? <ValuationNotice count={estimated.count} refreshing={refreshing} onRefresh={state === "ready" ? onRefresh : undefined} />
          : <p className="asset-summary-note">평가액은 같은 통화의 현금과 주식 평가액을 합한 금액이에요.</p>
      )}
    </article>
  </section>;
}
