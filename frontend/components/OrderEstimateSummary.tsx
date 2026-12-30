import type { OrderEstimate } from "@/lib/order-ticket";
import { formatShares } from "@/lib/sell-capacity";
import OrderCosts from "./OrderCosts";

type Props = {
  estimate: OrderEstimate;
  currency: "KRW" | "USD";
  side: "BUY" | "SELL";
  unitLabel: string;
  grossLabel: string;
  maximum: number | null;
  onAdjust: () => void;
};

export default function OrderEstimateSummary({
  estimate, currency, side, unitLabel, grossLabel, maximum, onAdjust,
}: Props) {
  return (
    <div className="ticket-summary">
      {estimate && side === "BUY" && maximum !== null && estimate.quantity > maximum && (
        <div className="buy-adjustment">
          <span role="status">{maximum === 0
            ? "이 가격으로는 예상 매수 가능 수량이 1주 미만이에요."
            : "예상 매수 가능 수량을 넘었어요."}</span>
          {maximum > 0 && (
            <button type="button" onClick={onAdjust}>
              {formatShares(maximum)}로 수정
            </button>
          )}
        </div>
      )}
      <div className="estimate" aria-live="polite" aria-atomic="true">
        {estimate && (
          <div className="ticket-calculation private-value">
            {estimate.limitPrice === null ? "참고 가격" : "희망 가격"} {unitLabel} × {formatShares(estimate.quantity)}
          </div>
        )}
        <span>예상 주문금액</span>
        <b className="private-value">{grossLabel}</b>
      </div>
      <OrderCosts estimate={estimate} currency={currency} side={side} />
    </div>
  );
}
