import type { HoldingRecord } from "./portfolio-insights";
import { units } from "./order-history";

export type Currency = HoldingRecord["currency"];
export type Observation = { date: string; KRW: number; USD: number };
export type AssetHistory = {
  asOf: string; observations: Observation[]; fxDates: string[];
  realized?: Record<Currency, string | null>;
};

const dayMs = 86_400_000;
const validDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

export function parseAssetHistory(payload: unknown): AssetHistory {
  const data = payload as AssetHistory;
  if (!validDate(data?.asOf) || !Array.isArray(data.observations) || !Array.isArray(data.fxDates)) {
    throw new Error("자산 기록을 확인하지 못했어요.");
  }
  const inWindow = (date: string) => validDate(date) && date <= data.asOf &&
    Date.parse(data.asOf) - Date.parse(date) < 365 * dayMs;
  if (!data.fxDates.every(inWindow) || !data.observations.every((row, i, rows) =>
    inWindow(row?.date) && (!i || rows[i - 1].date < row.date) &&
    [row.KRW, row.USD].every(value => Number.isFinite(value) && value >= 0))) {
    throw new Error("자산 기록의 날짜나 금액을 확인하지 못했어요.");
  }
  // An older server or malformed optional totals must not invalidate saved dates.
  const { realized, ...history } = data;
  const validAmount = (value: unknown) => value === null ||
    (typeof value === "string" && /^-?\d{1,32}(?:\.\d{1,4})?$/.test(value));
  return realized && Object.keys(realized).length === 2 &&
    validAmount(realized.KRW) && validAmount(realized.USD) ? data : history;
}

/** Weights are a share of quoted stocks within one currency, excluding cash. */
export function stockWeights(positions: HoldingRecord[], currency: Currency) {
  if (positions.some(row => row.currency !== "KRW" && row.currency !== "USD")) return null;
  const holdings = positions.filter(position => position.currency === currency);
  const keys = new Set(holdings.map(row => `${row.exchange}:${row.symbol}`));
  const total = holdings.reduce((sum, row) => sum + row.marketValue, 0);
  if (!Number.isFinite(total) || keys.size !== holdings.length || holdings.some(row =>
    row.valuationBasis !== "QUOTE" || row.market !== (currency === "KRW" ? "KR" : "US") ||
    !(currency === "KRW" ? ["KRX", "NXT"] : ["NAS", "NYS", "AMS"]).includes(row.exchange) ||
    ![row.quantity, row.currentPrice, row.marketValue].every(value => Number.isFinite(value) && value > 0) ||
    Math.abs(row.marketValue - row.quantity * row.currentPrice) > 1e-9 * row.marketValue)) return null;
  return holdings.sort((a, b) => b.marketValue - a.marketValue)
    .map(row => ({ ...row, weight: row.marketValue / total * 100 }));
}

// Only legacy responses omit exact profit on every holding. Never mix the
// rounded JSON numbers with exact price × quantity amounts in one total.
const profitDecimal = new Intl.NumberFormat("en-US", { useGrouping: false, maximumFractionDigits: 10 });
export function holdingProfit(rows: NonNullable<ReturnType<typeof stockWeights>>) {
  if (!rows.length) return null;
  const hasExact = rows.some(row => "profitExact" in row);
  let total = 0n;
  for (const row of rows) {
    const cost = row.averagePrice * row.quantity;
    if (row.currency !== rows[0].currency || row.valuationBasis !== "QUOTE" ||
      !Number.isFinite(row.marketValue) || row.marketValue <= 0 ||
      !Number.isFinite(row.averagePrice) || !Number.isFinite(row.profit) || !Number.isFinite(cost) || cost <= 0 ||
      Math.abs(row.marketValue - cost - row.profit) > Number.EPSILON * 8 * Math.max(cost, row.marketValue)) return null;
    const amount = hasExact ? row.profitExact : profitDecimal.format(row.profit);
    if (typeof amount !== "string" || !/^-?\d{1,32}(?:\.\d{1,10})?$/.test(amount) ||
      Number(amount) !== row.profit) return null;
    total += units(amount);
  }
  return total;
}

export function periodRows(history: AssetHistory, days: number) {
  const cutoff = Date.parse(history.asOf) - (days - 1) * dayMs;
  return history.observations.filter(row => Date.parse(row.date) >= cutoff);
}

function performance(start: Observation | undefined, end: Observation | undefined, currency: Currency, fxDates: string[]) {
  if (!start || !end || start.date >= end.date) return { rate: null, reason: "기록이 두 날짜 이상 필요해요." };
  if (fxDates.some(day => start.date <= day && day <= end.date)) {
    return { rate: null, reason: "가상 환전이 포함돼 수익률을 계산하지 않아요." };
  }
  if (!start[currency]) return { rate: null, reason: "기준일 평가액이 0이에요." };
  const rate = (end[currency] - start[currency]) / start[currency] * 100;
  return Number.isFinite(rate) ? { rate, reason: "" } : { rate: null, reason: "평가액을 확인해 주세요." };
}

/** Use calendar boundaries only when observed. Never stretch a multi-month gap into one month. */
export function monthlyReturns(history: AssetHistory, currency: Currency) {
  const today = new Date(history.asOf);
  return Array.from({ length: 12 }, (_, i) => {
    const month = today.getUTCMonth() - 11 + i;
    const monthEnd = (offset: number) =>
      new Date(Date.UTC(today.getUTCFullYear(), month + offset, 0)).toISOString().slice(0, 10);
    const before = monthEnd(0);
    const last = monthEnd(1);
    const key = last.slice(0, 7);
    const rows = history.observations.filter(row => row.date >= before && row.date <= last);
    const start = rows[0];
    const end = rows.at(-1);
    const partial = start?.date !== before || end?.date !== last || last >= history.asOf;
    return { key, partial, start, end, ...performance(start, end, currency, history.fxDates) };
  });
}

/** KOSPI is a domestic price benchmark. Align the endpoints by date, not array length. */
export function compareKospi(rows: Observation[], fxDates: string[], index: { date: string; close: number }[]) {
  const closes = new Map(index.map(point => [point.date, point.close]));
  const common = rows.filter(row => closes.has(row.date));
  const start = common[0];
  const end = common.at(-1);
  if (!end || start === end) return { reason: "자산과 지수에 공통 날짜가 두 개 이상 필요해요." };
  const { rate, reason } = performance(start, end, "KRW", fxDates);
  if (rate === null) return { reason };
  const first = closes.get(start.date)!;
  const last = closes.get(end.date)!;
  const kospi = (last - first) / first * 100;
  if (!Number.isFinite(kospi) || first <= 0 || last <= 0) return { reason: "지수 종가를 확인해 주세요." };
  return { start, end, rate, kospi, difference: rate - kospi };
}
