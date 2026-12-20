"use client";
import { ChevronDown } from "lucide-react";
import { exactMoney, units, orderMoney, orderStatusLabels, seoulDate, sideLabel, type HistoryOrder } from "@/lib/order-history";

export default function OrderTimeline({orders,dateBasis="created", expanded}: {orders: HistoryOrder[];dateBasis?:"created"|"execution";expanded?:boolean}) {
  const rowTime = (order: HistoryOrder) => dateBasis === "execution" ? order.executionAt || order.createdAt : order.createdAt;
  return <ol className="history-list">{orders.map((order,index) => {
    const date = seoulDate(rowTime(order));
    const newDay = index===0 || date!==seoulDate(rowTime(orders[index-1]));
    const direction = order.side === "BUY" ? "buy" : order.side === "SELL" ? "sell" : "";
    const filled = order.status === "FILLED";
    const timestamp = rowTime(order);
    const timeLabel = dateBasis === "execution"
      ? order.executionTimeEstimated || !order.executionAt ? "주문 시각 대체" : "체결"
      : "주문";
    const amountLabel = filled ? order.grossAmount === null || !order.currency ? "체결금액 미제공" : "체결금액 · 비용 제외"
      : order.status === "OPEN" || order.status === "TRIGGERED" ? "아직 미체결"
      : order.status === "REJECTED" || order.status === "CANCELED" || order.status === "CANCELLED" ? "체결 없음" : "결과 확인 필요";
    const url = order.market ? "/?" + new URLSearchParams({symbol:order.symbol,market:order.market,exchange:order.exchange,view:"detail"}) + "#instrument-workspace" : null;
    return <li key={order.id}>
      {newDay && <h3 className="history-day"><time dateTime={date}>{date.replaceAll("-",".")}</time></h3>}
      <div className="history-entry">
      <div className="history-row">
        <span className={`history-side ${direction}`}>{sideLabel(order.side)}</span>
        <div className="history-identity">
          <div className="history-security">
            {url ? <a href={url}>{order.name || order.symbol}</a> : <b>{order.name || order.symbol}</b>}
            <span>{order.symbol} · {order.exchange}</span>
          </div>
          <small className="history-order-facts">
            <span className="private-value">{order.quantity.toLocaleString("ko-KR",{maximumFractionDigits:6})}주</span>
            {filled && order.fillPrice !== null && order.currency ? <> · <span className="private-value">1주당 {orderMoney(order.fillPrice,order.currency,10)}</span></> : null}
          </small>
          <small className="history-clock">{timeLabel} <time dateTime={timestamp}>{new Date(timestamp).toLocaleTimeString("ko-KR",{timeZone:"Asia/Seoul",hour:"2-digit",minute:"2-digit"})}</time></small>
        </div>
        <div className="history-result">
          <span className={`history-status ${filled?"filled":""}`} data-order-status={order.status}>{orderStatusLabels[order.status] || "상태 미확인"}</span>
          <strong>{!filled ? "—" : order.executionAmounts ? exactMoney(units(order.executionAmounts.gross),order.currency) : orderMoney(order.grossAmount,order.currency,10)}</strong>
          <small>{amountLabel}</small>
        </div>
      </div>
      <details className="history-details" open={expanded}>
        <summary aria-label={`${order.name || order.symbol} 주문 상세`}>주문 상세 <ChevronDown size={16} aria-hidden="true" /></summary>
        <dl>
          <div><dt>주문 방식</dt><dd>{{MARKET:"시장가",LIMIT:"지정가",STOP:"스톱",STOP_LIMIT:"스톱 지정가"}[order.orderType] || order.orderType}</dd></div>
          <div><dt>주문 시각</dt><dd>{new Date(order.createdAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}</dd></div>
          {order.status === "FILLED" && <div><dt>체결 시각</dt><dd>{order.executionAt ? <>{new Date(order.executionAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul"})}{order.executionTimeEstimated ? " · 주문 시각 대체" : ""}</> : "별도 시각 기록 없음"}</dd></div>}
          <div><dt>1주 체결가</dt><dd>{order.status==="FILLED"?orderMoney(order.fillPrice,order.currency):"—"}</dd></div>
          {filled && <>
            <div><dt>수수료</dt><dd>{orderMoney(order.fee,order.currency)}</dd></div>
            <div><dt>세금</dt><dd>{orderMoney(order.tax,order.currency)}</dd></div>
            {order.side==="SELL" && <div><dt>실현손익</dt><dd>{orderMoney(order.realizedPnl,order.currency)}</dd></div>}
            {order.executionAmounts && direction && <div className="history-net">
              <dt>{direction === "buy" ? "비용 포함 매수액" : "비용 차감 매도액"}</dt>
              <dd>{exactMoney(units(order.executionAmounts.net),order.currency)}</dd>
            </div>}
          </>}
          <div className="history-order-id"><dt>주문 번호</dt><dd>{order.id}</dd></div>
        </dl>
      </details>
      </div>
    </li>;
  })}</ol>;
}
