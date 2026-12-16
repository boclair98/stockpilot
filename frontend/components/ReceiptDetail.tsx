"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { validHistoryPage, type HistoryOrder } from "@/lib/order-history";
import { ApiRequestError, requestJson } from "@/lib/reliable-request";
import OrderTimeline from "./OrderTimeline";

type Props = {
  id: string;
  owner: string;
  onDismiss: () => void;
  onSessionChange: () => void;
};

export default function ReceiptDetail({ id, owner, onDismiss, onSessionChange }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [record, setRecord] = useState<HistoryOrder | "empty" | "error" | null>(null);
  useEffect(() => {
    const node = dialog.current!;
    const overflow = document.body.style.overflow;
    node.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      node.close();
      document.body.style.overflow = overflow;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ orderId: id, limit: "1" });
    void requestJson<unknown>(`/api/trading/orders/history?${query}`, {
      signal: controller.signal, credentials: "include", cache: "no-store",
      headers: { "X-StockPilot-Owner": owner },
    }).then(page => {
      if (controller.signal.aborted) return;
      // Older servers can ignore the filter. Never substitute the latest row.
      if (!validHistoryPage(page) || page.hasMore || page.items.some(row => row.id !== id)) {
        setRecord("error");
      } else setRecord(page.items[0] ?? "empty");
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiRequestError && [401, 403, 412].includes(error.status ?? 0)) onSessionChange();
      else setRecord("error");
    });
    return () => controller.abort();
  }, [owner, id, attempt, onSessionChange]);

  const order = record && typeof record === "object" ? record : null;
  return <dialog ref={dialog} className="receipt-detail" aria-labelledby="receipt-title"
    onClose={() => { if (!dialog.current?.open) onDismiss(); }}>
    <header>
      <h2 id="receipt-title">주문 상세 기록</h2>
      <button type="button" aria-label="주문 상세 닫기" onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true"/></button>
    </header>
    {!record ? <p role="status">이 주문의 처리 내역을 확인하고 있어요.</p>
      : order ? <OrderTimeline orders={[order]} expanded/>
      : record === "empty" ? <p role="status">이 계좌에서 해당 주문을 찾지 못했어요. 주문 번호를 확인한 뒤 다시 조회해 주세요.</p>
      : <p role="alert">상세 기록을 확인하지 못했어요. 연결을 확인한 뒤 다시 조회해 주세요. 새 주문은 보내지 않아요.</p>}
    <div className="receipt-detail-actions">
      <button type="button" disabled={!record} onClick={() => { setRecord(null); setAttempt(n => n + 1); }}>다시 조회</button>
      {order?.status === "FILLED" && <a href="/growth#license-journal">투자일지로 이동</a>}
    </div>
  </dialog>;
}
