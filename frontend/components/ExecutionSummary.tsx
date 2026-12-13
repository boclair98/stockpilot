"use client";

import { useMemo, useState } from "react";
import { ChartNoAxesCombined } from "lucide-react";
import { exactMoney, summarizeFills, type HistoryOrder } from "@/lib/order-history";

export default function ExecutionSummary({orders}: {orders: HistoryOrder[]}) {
  const [selected, select] = useState<"KRW" | "USD">("KRW");
  const totals = useMemo(() => ({
    KRW: summarizeFills(orders, "KRW"),
    USD: summarizeFills(orders, "USD"),
  }), [orders]);
  const current = totals[selected] ?? totals.KRW ?? totals.USD;
  if (!current) return null;

  const { currency, count, buy, sell, costs, realized } = current;
  const traded = buy + sell;
  const tone = realized === null || realized === 0n ? "" : realized > 0n ? "up" : "down";
  return <section className="execution-summary" aria-label="불러온 체결 요약">
    <header>
      <h3><ChartNoAxesCombined size={18} aria-hidden="true"/>불러온 체결 {count}건</h3>
      {totals.KRW && totals.USD
        ? <div role="group" aria-label="요약 통화">
          {(["KRW","USD"] as const).map(code => <button key={code} type="button"
            aria-pressed={currency === code} onClick={() => select(code)}>{code === "KRW" ? "원화" : "달러"}</button>)}
        </div>
        : <span>{currency === "KRW" ? "원화" : "달러"}</span>}
    </header>
    <dl>
      <div><dt>매수 체결액</dt><dd className="private-value">{exactMoney(buy, currency)}</dd></div>
      <div><dt>매도 체결액</dt><dd className="private-value">{exactMoney(sell, currency)}</dd></div>
      <div><dt>수수료·세금</dt><dd className="private-value">{exactMoney(costs, currency)}</dd></div>
      <div><dt>실현손익</dt><dd className={"private-value " + tone}>{exactMoney(realized, currency, true)}</dd></div>
    </dl>
    {traded > 0n && <div className="execution-mix" aria-hidden="true">
      <span style={{flexGrow:Number(buy)}}/><span style={{flexGrow:Number(sell)}}/>
    </div>}
  </section>;
}
