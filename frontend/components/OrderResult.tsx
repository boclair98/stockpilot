"use client";

import { CheckCircle2, Clock3, RefreshCw, TriangleAlert } from "lucide-react";
import { useState } from "react";
import ReceiptDetail from "./ReceiptDetail";
import type { OrderResultState } from "@/lib/order-receipt";
import { exactMoney, units } from "@/lib/order-history";

const statusDisplay = {
  uncertain: { title: "주문 결과를 확인해 주세요", icon: TriangleAlert },
  pending: { title: "모의주문 체결 대기", icon: Clock3 },
  success: { title: "주문 처리 결과", icon: CheckCircle2 },
  error: { title: "주문을 확인해 주세요", icon: TriangleAlert },
} as const;

export default function OrderResult({ result, checking, onCheck, onRetry, retryAvailable, onDismiss, owner, onSessionChange }: {
  owner: string; onSessionChange: () => void;
  result: OrderResultState; checking: boolean; onCheck: () => void; onRetry: () => void; retryAvailable: boolean; onDismiss: () => void;
}) {
  const { title, icon: StatusIcon } = statusDisplay[result.kind];
  const fill = result.fill;
  const [expanded, setExpanded] = useState(false);
  return <><section className={`release-order-result is-${result.kind}`} tabIndex={-1} data-fill={fill?.side} aria-label="최근 주문 처리 결과">
    <div role="status" aria-live="polite">
      <StatusIcon size={20} aria-hidden="true"/>
      <div>
        {fill ? <>
          <b>모의 {fill.side === "BUY" ? "매수" : "매도"} 체결</b>
          <p><strong>{fill.name} <span className="private-value">· {fill.quantity}</span></strong> <span className="private-value">1주당 {fill.price}</span></p>
          {fill.gross && <div className="receipt-gross">체결금액 <span className="private-value">{exactMoney(units(fill.gross),fill.currency)}</span> · 비용 제외</div>}
          {fill.amounts && <div className="receipt-settlement">
            <span>모의 비용 <span className="private-value">{exactMoney(units(fill.amounts.costs), fill.currency)}</span></span>
            <span>{fill.side === "BUY" ? "매수 정산액" : "매도 정산액"} <strong className="private-value">{exactMoney(units(fill.amounts.net), fill.currency)}</strong></span>
          </div>}
          {fill.amounts && <small>계좌 잔고는 {fill.currency === "KRW" ? "1원" : "0.01달러"} 단위로 반올림해요.</small>}
        </> : <><b>{title}</b><p>{result.kind === "error" ? <>
          <span className="receipt-sensitive">{result.message}</span>
          <span className="receipt-safe-message">금액 가리기를 해제하면 상세 사유를 볼 수 있어요.</span>
        </> : result.message}</p></>}
        {result.guidance && <p>{result.guidance}</p>}
        {result.id ? <small>주문 번호 끝 8자리 · <span className="private-value">{result.id.slice(-8)}</span></small> : null}
      </div>
    </div>
    <div className="release-actions">
      {result.kind === "uncertain" ? <button type="button" disabled={checking} onClick={onCheck}><RefreshCw size={16} className={checking ? "spin" : ""}/>{checking ? "확인 중" : "처리 결과 조회"}</button> : null}
      {result.id && <button type="button" className="receipt-open" aria-haspopup="dialog" onClick={() => setExpanded(true)}>이 주문 상세</button>}
      <a href="#decision-review">매매 기록</a>
      {result.reviewURL && <a href={result.reviewURL}>투자 판단 복기</a>}
      {result.kind === "success" || result.kind === "error" ? <a href="#holdings">내 자산</a> : null}
    </div>
    {result.kind === "uncertain" ? <details><summary>아직 결과가 없나요?</summary><p>결과 조회는 새 주문을 만들지 않아요. {retryAvailable ? "원래 주문을 다시 보내면 처리된 주문은 같은 결과만 반환하고, 아직 접수되지 않았다면 원래 내용으로 접수합니다." : "화면을 다시 열었으므로 원래 주문은 다시 보내지 않아요. 매매 기록을 먼저 확인해 주세요."}</p>{retryAvailable ? <button type="button" disabled={checking} onClick={onRetry}>원래 주문 다시 보내기</button> : null}<p>새 주문을 준비해도 앞서 보낸 주문은 취소되지 않아요.</p><button type="button" disabled={checking} onClick={onDismiss}>기록 확인 후 새 주문 준비</button></details> : null}
  </section>
    {expanded && result.id && <ReceiptDetail id={result.id} owner={owner} onSessionChange={onSessionChange} onDismiss={() => setExpanded(false)}/>}
  </>;
}
