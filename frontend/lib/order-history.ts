// Price (4 decimals) × quantity (6). Keep the API's exact strings until display.
type ExecutionAmounts = { gross: string; costs: string; net: string; realized: string | null };
export type HistoryOrder = {
  id: string; symbol: string; name: string | null; exchange: string;
  market: "KR" | "US" | null; currency: "KRW" | "USD" | null;
  side: string; orderType: string; quantity: number; status: string;
  fillPrice: number | null; grossAmount: number | null;
  fee: number | null; tax: number | null; realizedPnl: number | null; createdAt: string;
  executionAt?: string | null;
  executionTimeEstimated?: boolean;
  executionAmounts?: ExecutionAmounts | null;
};
export type HistoryPage = { items: HistoryOrder[]; hasMore: boolean; nextCursor: string | null; asOf: string };
export const orderStatusLabels: Record<string, string> = {
  FILLED: "체결", OPEN: "조건 대기", TRIGGERED: "조건 충족 · 미체결",
  CANCELED: "취소", CANCELLED: "취소", REJECTED: "거절",
};
export const sideLabel = (side: string) => side === "BUY" ? "매수" : side === "SELL" ? "매도" : "방향 확인 중";
export const orderMoney = (value: number | null, currency: HistoryOrder["currency"], precision = 4) =>
  value !== null && Number.isFinite(value) && currency
    ? new Intl.NumberFormat("ko-KR", {style:"currency",currency,minimumFractionDigits:currency==="USD"?2:0,maximumFractionDigits:precision}).format(value)
    : "—";
export function seoulDate(value: string) {
  return new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Seoul",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date(value));
}
const decimal = (value: unknown): value is string =>
  typeof value === "string" && /^-?\d{1,32}(?:\.\d{1,10})?$/.test(value);

// Reconstruct each numeric column at its ledger scale, before multiplying or
// adding. Rounding a floating point product would lose fractional-share costs.
function column(value: number | null, places: number) {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) >= 10 ** (18 - places)) return null;
  const text = value.toFixed(places);
  return Number(text) === value ? BigInt(text.replace(".", "")) : null;
}

function validAmounts(row: HistoryOrder) {
  if ((row.fee !== null && row.fee < 0) || (row.tax !== null && row.tax < 0)) return false;
  const amounts = row.executionAmounts;
  if (amounts == null) return true; // Older responses have no exact breakdown.
  if (row.status !== "FILLED" || row.fillPrice === null || !row.currency ||
    !["BUY","SELL"].includes(row.side) || !decimal(amounts.gross) || !decimal(amounts.costs) ||
    !decimal(amounts.net) || (amounts.realized !== null && (row.side !== "SELL" || !decimal(amounts.realized)))) return false;
  const gross = units(amounts.gross), costs = units(amounts.costs);
  const price = column(row.fillPrice, 4), quantity = column(row.quantity, 6);
  const fee = column(row.fee, 4), tax = column(row.tax, 4);
  return price !== null && quantity !== null && fee !== null && tax !== null &&
    gross > 0n && gross === price * quantity && Number(amounts.gross) === row.grossAmount &&
    costs === (fee + tax) * 1_000_000n &&
    (amounts.realized === null ? row.realizedPnl === null : Number(amounts.realized) === row.realizedPnl) &&
    units(amounts.net) === (row.side === "BUY" ? gross + costs : gross - costs);
}

const scale = 10_000_000_000n;
export function units(value: string) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(10, "0"));
}

export function exactMoney(amount: bigint | null, currency: HistoryOrder["currency"], signed = false) {
  if (amount === null || !currency) return "—";
  const magnitude = amount < 0n ? -amount : amount;
  const whole = (magnitude / scale).toLocaleString("ko-KR");
  const fraction = (magnitude % scale).toString().padStart(10,"0").replace(/0+$/, "")
    .padEnd(currency === "USD" ? 2 : 0, "0");
  const sign = amount < 0n ? "−" : signed && amount > 0n ? "+" : "";
  return sign + (currency === "USD" ? "US$" : "₩") + whole + (fraction ? "." + fraction : "");
}

export function summarizeFills(rows: HistoryOrder[], currency: "KRW" | "USD") {
  const fills = rows.filter(row => row.status === "FILLED" && row.currency === currency);
  if (!fills.length) return null;
  let buy = 0n, sell = 0n, costs = 0n;
  let realized: bigint | null = 0n;
  let sales = 0;
  for (const row of fills) {
    const amounts = row.executionAmounts;
    // An older API or incomplete record must never look like a zero-cost fill.
    if (!amounts || row.fillPrice === null || !["SELL","BUY"].includes(row.side)) return null;
    costs += units(amounts.costs);
    if (row.side === "SELL") {
      sales++;
      sell += units(amounts.gross);
      realized = realized === null || amounts.realized === null ? null : realized + units(amounts.realized);
    } else buy += units(amounts.gross);
  }
  return {currency, count:fills.length, buy, sell, costs, realized:sales ? realized : null};
}
export function validHistoryPage(value: unknown): value is HistoryPage {
  if (!value || typeof value !== "object") return false;
  const page = value as HistoryPage;
  return Array.isArray(page.items) && page.items.length <= 50 && typeof page.hasMore === "boolean"
    && (page.hasMore ? page.items.length > 0 && typeof page.nextCursor === "string" && page.nextCursor.length > 0 : page.nextCursor === null)
    && typeof page.asOf === "string" && Number.isFinite(Date.parse(page.asOf))
    && page.items.every(row => row && typeof row === "object" && validAmounts(row)
      && [row.id,row.symbol,row.exchange,row.side,row.orderType,row.status].every(v=>typeof v==="string"&&v.length>0)
      && (row.name === null || typeof row.name === "string")
      && [null,"KR","US"].includes(row.market) && [null,"KRW","USD"].includes(row.currency)
      && (row.market === "KR" ? row.currency === "KRW" : row.market === "US" ? row.currency === "USD" : row.currency === null)
      && Number.isFinite(row.quantity) && (row.quantity > 0 || row.quantity === 0 && row.status === "REJECTED")
      && [row.fillPrice,row.grossAmount,row.fee,row.tax,row.realizedPnl].every(v=>v===null||typeof v==="number"&&Number.isFinite(v))
      && (row.fillPrice === null || row.fillPrice > 0)
      && (row.grossAmount === null || row.grossAmount >= 0)
      && typeof row.createdAt==="string" && Number.isFinite(Date.parse(row.createdAt))
      && (row.executionAt === undefined || row.executionAt === null || typeof row.executionAt === "string" && Number.isFinite(Date.parse(row.executionAt)))
      && (row.executionTimeEstimated === undefined || typeof row.executionTimeEstimated === "boolean"))
    && new Set(page.items.map(row => row.id)).size === page.items.length;
}
export function appendHistory(previous: HistoryOrder[], incoming: HistoryOrder[]) {
  const seen = new Set(previous.map(row=>row.id));
  return [...previous, ...incoming.filter(row => { if(seen.has(row.id)) return false; seen.add(row.id); return true; })];
}
// User-initiated, local-only export. Escape formulas and preserve identifier zeros.
function csvCell(value: string | number | null, identifier = false) {
  let text = value === null ? "" : String(value);
  if (identifier || typeof value === "string" && /^[\s]*[=+\-@\t\r\n]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"','""') + '"';
}
export function historyCsv(rows: HistoryOrder[]) {
  const header = ["주문 ID","종목명","종목 코드","거래소","통화","매매","상태","수량","체결가","체결금액(비용 제외)","수수료","세금","실현손익","주문시각(서울)","체결시각(서울)","체결시각 기준"];
  return "\uFEFF" + [header.map(v=>csvCell(v)).join(","), ...rows.map(row => [
    csvCell(row.id,true),csvCell(row.name),csvCell(row.symbol,true),csvCell(row.exchange),csvCell(row.currency),
    csvCell(sideLabel(row.side)),csvCell(orderStatusLabels[row.status]||row.status),csvCell(row.quantity),
    csvCell(row.status==="FILLED"?row.fillPrice:null),csvCell(row.status==="FILLED"?row.grossAmount:null),
    csvCell(row.fee),csvCell(row.tax),csvCell(row.realizedPnl),
    csvCell(new Date(row.createdAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false})),
    csvCell(row.status==="FILLED" && row.executionAt ? new Date(row.executionAt).toLocaleString("ko-KR",{timeZone:"Asia/Seoul",hour12:false}) : null),
    csvCell(row.status==="FILLED" && row.executionAt ? row.executionTimeEstimated ? "주문시각 대체" : "체결시각" : null),
  ].join(","))].join("\r\n");
}
