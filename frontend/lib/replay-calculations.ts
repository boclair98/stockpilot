/** Two separate historical exercises. No live order or account values enter either model. */
export type Currency = "KRW" | "USD";
export type PracticeSide = "BUY" | "SELL";
export const HORIZON = 10;
export const LOOKBACK = 5;
export const STRATEGIES = [
  { key: "LUMP_SUM", label: "한 번에 매수", description: "시작일 종가로 전액 매수", entries: [0] },
  { key: "SPLIT", label: "3회 분할", description: "시작일과 3·6거래일 뒤에 ⅓씩 매수", entries: [0, 3, 6] },
  { key: "WAIT", label: "현금 대기", description: "매수 없이 10거래일 동안 현금 보유", entries: [] },
] as const;
export type Strategy = (typeof STRATEGIES)[number];
export type StrategyKey = Strategy["key"];

export function signedPercent(value: number) {
  const percent = Number(value.toFixed(2));
  return `${percent > 0 ? "+" : ""}${percent.toFixed(2)}%`;
}

export function rateTone(value: number) {
  const rounded = Number(value.toFixed(2));
  return rounded > 0 ? "positive" : rounded < 0 ? "negative" : "flat";
}

export function replayBudget(draft: string, currency: Currency) {
  const format = currency === "KRW" ? /^\d+$/ : /^\d+(?:\.\d{1,2})?$/;
  const amount = Number(draft);
  if (!format.test(draft) || !(amount > 0) || amount > Number.MAX_SAFE_INTEGER / (currency === "KRW" ? 1 : 100)) return null;
  return amount;
}

/** The path includes the decision close. The first overnight change is day 1, never day 0. */
function performance(path: number[]) {
  const start = path[0];
  const finalValue = path[path.length - 1];
  const daily = path.slice(1).map((amount, i) => (amount - path[i]) / path[i] * 100);
  let peak = start;
  let maxDrawdown = 0;
  for (const amount of path) {
    peak = Math.max(peak, amount);
    maxDrawdown = Math.min(maxDrawdown, (amount - peak) / peak * 100);
  }
  return {
    path, daily, finalValue, returnRate: (finalValue - start) / start * 100,
    maxDrawdown, bestDay: Math.max(...daily), worstDay: Math.min(...daily),
  };
}

export function compareStrategies(prices: number[], budget: number) {
  if (prices.length !== HORIZON + 1 || ![budget, ...prices].every(v => v > 0 && Number.isFinite(v))) {
    throw new Error("시작 자금과 11일분의 종가를 확인해 주세요.");
  }
  const stock = performance(prices);
  const results = STRATEGIES.map(strategy => {
    const entries: readonly number[] = strategy.entries;
    const path = prices.map((price, day) => {
      if (entries.length === 0) return budget;
      // Each uninvested tranche stays in cash. No rounded share counts or fees in this comparison.
      const total = entries.reduce((sum, entry) => sum + (day < entry ? 1 : price / prices[entry]), 0);
      return budget * (total / entries.length);
    });
    if (path.some(amount => !Number.isFinite(amount) || amount <= 0)) throw new Error("평가액 계산 범위를 벗어났어요.");
    return { ...strategy, ...performance(path) };
  });
  const highest = Math.max(...results.map(r => r.returnRate));
  const lowest = Math.min(...results.map(r => r.returnRate));
  const spread = highest - lowest;
  // Remove only floating-point noise from mathematically identical returns.
  const tied = spread < 1e-10;
  return {
    stock, tied,
    results: results.map(item => ({
      ...item,
      best: !tied && highest - item.returnRate < 1e-10,
      score: tied ? 50 : Math.round(50 + 50 * (item.returnRate - lowest) / spread),
    })),
  };
}

export function practiceStart(currency: Currency) {
  return currency === "KRW" ? 10_000_000 : 10_000;
}

// Carry the quoted price and five fee decimals as integers, including fractional cents.
// Only the balance summary rounds to won or cents. Receipts expose the exact components.
const PRICE_PLACES = 8;
const MONEY_PLACES = PRICE_PLACES + 5;
const SCALE = 10n ** BigInt(MONEY_PLACES);

export function practiceCash(currency: Currency) {
  return BigInt(practiceStart(currency)) * SCALE;
}

export function practiceAmount(value: bigint) {
  return Number(value / SCALE) + Number(value % SCALE) / Number(SCALE);
}

export function receiptMoney(value: bigint, currency: Currency) {
  const absolute = value < 0n ? -value : value;
  const integer = (absolute / SCALE).toLocaleString("ko-KR");
  const fraction = (absolute % SCALE).toString().padStart(MONEY_PLACES, "0").replace(/0+$/, "");
  return (value < 0n ? "-" : "") + (currency === "KRW" ? "₩" : "$") + integer +
    (fraction || currency === "USD" ? "." + fraction.padEnd(2, "0") : "");
}

export function tradeAmounts(price: number, count: number, currency: Currency) {
  if (!Number.isFinite(price) || price <= 0 || !Number.isInteger(count) || count < 1 || count > 10_000) return null;
  const decimal = price.toLocaleString("en-US", {
    minimumFractionDigits: PRICE_PLACES, maximumFractionDigits: PRICE_PLACES, useGrouping: false,
  });
  if (Number(decimal) !== price) return null;
  const basis = BigInt(decimal.replace(".", "")) * BigInt(count);
  const gross = basis * 100_000n;
  const fee = basis * 15n;
  const saleTax = currency === "KRW" ? basis * 200n : 0n;
  return {
    gross, fee, saleTax,
    debit: gross + fee, credit: gross - fee - saleTax,
  };
}
