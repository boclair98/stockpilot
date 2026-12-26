import { orderMoney } from "@/lib/order-history";
import type { OrderEstimate } from "@/lib/order-ticket";

export default function OrderCosts({ estimate, currency, side }: {
  estimate: OrderEstimate;
  currency: "KRW" | "USD";
  side: "BUY" | "SELL";
}) {
  const rates = estimate?.rates;
  return (
    <dl className="ticket-costs">
      <div>
        <dt>모의 수수료{rates && ` ${rates.commissionRate}%`}</dt>
        <dd className="private-value">{orderMoney(estimate?.fee ?? null, currency)}</dd>
      </div>
      {currency === "KRW" && side === "SELL" && (
        <div>
          <dt>모의 매도세{rates && ` ${rates.krSellTaxRate}%`}</dt>
          <dd className="private-value">{orderMoney(estimate?.tax ?? null, currency)}</dd>
        </div>
      )}
      <div>
        <dt>{side === "BUY" ? "예상 출금액" : "예상 입금액"}</dt>
        <dd className="private-value">{orderMoney(estimate?.net ?? null, currency)}</dd>
      </div>
      {estimate && !rates && <div><dt>비용 기준 미확인</dt><dd>체결 후 상세에서 확인</dd></div>}
    </dl>
  );
}
