"use client";

import { useEffect, useRef, useState } from "react";
import { useCloudSaved } from "@/lib/cloud-saved";
import { BookOpen, Check, FileText } from "lucide-react";
type Entry = {
  id: string;
  symbol: string;
  exchange: string;
  side: string;
  quantity: number;
  status: string;
  fillPrice: number | null;
  createdAt: string;
};
const labels: Record<string, string> = {
  FILLED: "체결",
  OPEN: "조건 대기",
  TRIGGERED: "조건 충족",
  CANCELED: "취소",
  REJECTED: "거절",
};
type NotebookProps = {
  symbol: string;
  exchange: string;
  orders: Entry[];
  orderOwner?: string;
  orderReadState: "loading" | "unavailable" | "guest" | "ready" | "previous";
  ordersRefreshing: boolean;
  onRetryOrders: () => void;
};
type NoteCloud = ReturnType<typeof useCloudSaved<{ note: string }>>;

export default function DecisionNotebook(props: NotebookProps) {
  const cloud = useCloudSaved<{ note: string }>("NOTE");
  // The editor's private draft and save acknowledgements belong to exactly one
  // instrument and owner. Neither a sign-in nor a sign-out inherits that draft.
  const owner = cloud.authenticated === true ? `account:${cloud.owner}` : cloud.authenticated === false ? "browser" : "pending";
  return <NotebookEditor key={`${props.exchange}:${props.symbol}:${owner}`} {...props} cloud={cloud}/>;
}

function NotebookEditor({
  symbol,
  exchange,
  orders,
  orderOwner,
  orderReadState,
  ordersRefreshing,
  onRetryOrders,
  cloud,
}: NotebookProps & { cloud: NoteCloud }) {
  const key = `stockpilot:decision:v1:${exchange}:${symbol}`;
  const cloudKey = `${exchange}:${symbol}`;
  const [dirty, setDirty] = useState(false);
  const [draft, setDraft] = useState(() => {
    try {
      return cloud.authenticated === false && typeof window !== "undefined"
        ? localStorage.getItem(key) || ""
        : "";
    } catch {
      return "";
    }
  });
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState("");
  const [error, setError] = useState("");
  const editRevision = useRef(0);
  const saveLock = useRef(false);
  useEffect(() => {
    if (typeof location === "undefined" || location.hash !== "#instrument-review") return;
    const frame = requestAnimationFrame(() => {
      const title = document.getElementById("decision-title");
      title?.focus({preventScroll: true});
      title?.scrollIntoView({behavior: "instant", block: "start"});
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const storedNote = cloud.items.find((row) => row.key === cloudKey && !row.deleted)?.data?.note;
  const displayed =
    cloud.authenticated === true
      ? dirty
        ? draft
        : typeof storedNote === "string" ? storedNote : ""
      : cloud.authenticated === false
        ? draft
        : "";
  // A failed note read says nothing about a verified portfolio. A confirmed
  // sign-out or a different owner must hide the old account's orders, though.
  const hasSnapshot = orderReadState === "ready" || orderReadState === "previous";
  const sessionChanged = hasSnapshot && cloud.authenticated !== null &&
    (!cloud.authenticated || cloud.owner !== orderOwner);
  const orderState = sessionChanged ? "unavailable" : orderReadState;
  const canRetryOrders = orderState === "previous" || orderState === "unavailable";
  const events = orderState === "ready" || orderState === "previous"
    ? orders.filter((o) => o.symbol === symbol && o.exchange === exchange)
    : [];
  async function save() {
    if (saveLock.current || cloud.busy || cloud.authenticated === null) return;
    saveLock.current = true;
    setSaving(true);
    setSaveNotice("");
    const submittedRevision = editRevision.current;
    try {
      if (cloud.authenticated === true) {
        if (!await cloud.save(cloudKey, { note: displayed }) || !mounted.current) return;
      } else localStorage.setItem(key, displayed);
      const unchanged = editRevision.current === submittedRevision;
      setSaved(unchanged);
      if (unchanged) setDirty(false);
      setSaveNotice(unchanged ? "메모를 저장했어요." : "이전 내용은 저장됐어요. 추가로 입력한 내용은 아직 저장하지 않았어요.");
      setError("");
    } catch {
      if (!mounted.current) return;
      setSaved(false);
      setError(cloud.authenticated === false
        ? "기록을 저장하지 못했어요. 브라우저 저장 공간을 확인한 뒤 다시 시도해 주세요."
        : "기록을 저장하지 못했어요. 입력한 내용을 유지했으니 저장 상태를 확인해 주세요.");
    } finally {
      saveLock.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  function importLocalNote() {
    try {
      const local = localStorage.getItem(key);
      if (!local) {
        setError("이 브라우저에 저장된 메모가 없어요.");
        return;
      }
      if (displayed && displayed !== local && !window.confirm("현재 편집 중인 내용을 이 브라우저의 메모로 바꿀까요? 계정 기록은 저장을 눌러야 바뀌어요.")) return;
      editRevision.current++;
      setDraft(local.slice(0, 1200));
      setDirty(true);
      setSaved(false);
      setSaveNotice("이 브라우저의 메모를 불러왔어요. 내용을 확인하고 기록 저장을 누르면 계정에 반영돼요.");
      setError("");
    } catch {
      setError("브라우저 기록을 읽지 못했어요.");
    }
  }
  return (
    <section className="decision-notebook" aria-labelledby="decision-title">
      <header>
        <h2 id="decision-title" tabIndex={-1}><BookOpen size={18} aria-hidden="true" /> 나의 판단 기록</h2>
        <small>
          {cloud.authenticated === true
            ? "내 계정에 저장"
            : cloud.authenticated === false
              ? "이 브라우저에 저장"
              : cloud.error ? "저장 위치 확인 필요" : "계정 확인 중"}
        </small>
      </header>
      <label htmlFor="decision-note">
        이 종목을 살펴본 이유{" "}
        <small>
          {symbol} · {exchange}
        </small>
      </label>
      <textarea
        id="decision-note"
        value={displayed}
        disabled={cloud.authenticated === null}
        maxLength={1200}
        placeholder="어떤 점을 보고 판단했나요? 나중에 결과와 비교해 보세요."
        onChange={(e) => {
          editRevision.current++;
          setDraft(e.target.value);
          setSaved(false);
          setDirty(true);
          setSaveNotice("");
        }}
      />
      <div className="notebook-actions">
        <small>{displayed.length}/1,200자 · 개인 메모</small>
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || cloud.busy || cloud.authenticated === null}
        >
          {saving ? "저장 중…" : saved ? (
            <>
              <Check size={15} /> 저장됨
            </>
          ) : (
            <>
              <FileText size={15} /> 기록 저장
            </>
          )}
        </button>
      </div>
      {saveNotice ? <p role="status">{saveNotice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {cloud.error ? (
        <div role="alert">
          <p>{cloud.error}{dirty ? " 입력한 메모는 그대로 있어요." : null}</p>
          <button className="notebook-import" type="button" disabled={saving || cloud.busy} onClick={cloud.refresh}>
            메모 다시 조회
          </button>
        </div>
      ) : null}
      {cloud.authenticated === true ? (
        <button className="notebook-import" type="button" disabled={saving || cloud.busy} onClick={importLocalNote}>
          이 브라우저의 메모 가져오기
        </button>
      ) : null}
      {cloud.authenticated === false ? (
        <p className="comparison-basis">로그인해도 메모가 자동으로 옮겨지지 않아요. 같은 브라우저에서 이 종목의 메모를 가져온 뒤 저장하세요.</p>
      ) : null}
      <p className="comparison-basis">
        {orderState === "ready" || events.length > 0 ? "최근 모의주문 30건 중 이 종목의 주문을 최대 20건까지 표시해요. " : null}
        <a href="#decision-review">전체 투자 기록 확인</a>
      </p>
      {orderState !== "ready" ? (
        <div role="status">
          <p>{orderState === "guest" ? "로그인하면 이 종목의 최근 주문을 볼 수 있어요."
            : orderState === "loading" || ordersRefreshing ? "최근 주문을 확인하고 있어요."
            : sessionChanged ? "로그인 상태가 바뀌었어요. 최근 주문을 다시 조회해 주세요."
            : events.length > 0 ? "최근 주문을 갱신하지 못해 이전에 확인한 주문을 표시해요."
            : "최근 주문을 불러오지 못했어요."}</p>
          {canRetryOrders ? (
            <button className="notebook-import" type="button" disabled={ordersRefreshing} onClick={onRetryOrders}>
              최근 주문 다시 조회
            </button>
          ) : null}
        </div>
      ) : null}
      {events.length > 0 ? (
        <ol className="decision-events">
          {events.slice(0, 20).map((o) => (
            <li key={o.id}>
              <span className={`event-mark ${o.side.toLowerCase()}`} />
              <div>
                <b>
                  {o.side === "BUY" ? "모의 매수" : "모의 매도"} ·{" "}
                  {o.quantity.toLocaleString("ko-KR")}주
                </b>
                <small>
                  {new Date(o.createdAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} ·{" "}
                  {labels[o.status] || o.status}
                </small>
              </div>
              <strong className="private-value">
                {o.fillPrice === null
                  ? "미체결"
                  : o.fillPrice.toLocaleString("ko-KR", {style: "currency", currency: ["KRX", "NXT"].includes(o.exchange) ? "KRW" : "USD"})}
              </strong>
            </li>
          ))}
        </ol>
      ) : orderState === "ready" ? (
        <p className="notebook-empty">
          불러온 최근 주문에는 이 종목의 기록이 없어요. 이전 주문은 전체 투자 기록에서 확인해 주세요.
        </p>
      ) : null}
    </section>
  );
}
