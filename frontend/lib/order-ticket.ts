import { MAX_ORDER_SHARES } from "./sell-capacity";

type Currency = "KRW" | "USD";
type Side = "BUY" | "SELL";
export type OrderFees = { commissionRate: number; krSellTaxRate: number };
export const BALANCE_TTL_MS = 30_000;

// Background tabs can delay the expiry timer. Recheck at the actual action.
export function orderBalanceExpired(lastRead: number) {
  return Date.now() - lastRead > BALANCE_TTL_MS;
}
type Input = {
  currency: Currency;
  side: Side;
  kind: "MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT";
  quotePrice?: number;
  triggerPrice: string;
  limitPrice: string;
  quantity: string;
  availableToSell?: number;
  fees?: OrderFees;
};

// Match the submitted decimal string to the server's simulated tick. Number()
// alone would accept empty input or silently round a misplaced fractional digit.
function positiveDecimal(raw: string, places: number): number | null {
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value >= 1e14) return null;
  const [whole, decimals = ""] = raw.split(".");
  const fraction = decimals.replace(/0+$/, "");
  if (fraction.length > places) return null;
  const canonical = String(Number(whole)) + (places ? "." + fraction.padEnd(places, "0") : "");
  return value.toFixed(places) === canonical ? value : null;
}

export function priceIssue(raw: string, currency: Currency, name: string): string {
  if (positiveDecimal(raw, currency === "KRW" ? 0 : 2) !== null) return "";
  const unit = currency === "KRW" ? "1원" : "0.01달러";
  return `${name}은 ${unit} 이상, ${unit} 단위로 입력해 주세요.`;
}

export function evaluateOrder(input: Input) {
  const { currency, side, kind, quotePrice, fees } = input;
  const useLimit = kind === "LIMIT" || kind === "STOP_LIMIT";
  const useTrigger = kind === "STOP" || kind === "STOP_LIMIT";
  const quantity = positiveDecimal(input.quantity, 6);
  // A split or an older order can leave a fractional holding. Allow closing
  // exactly the unreserved balance, never buying or creating a new fraction.
  const closeRemainder = side === "SELL" && quantity === input.availableToSell;
  const errors = {
    limit: useLimit ? priceIssue(input.limitPrice, currency, "희망 가격") : "",
    trigger: useTrigger ? priceIssue(input.triggerPrice, currency, "감시 가격") : "",
    quantity: quantity === null || quantity > MAX_ORDER_SHARES || (!Number.isInteger(quantity) && !closeRemainder)
      ? "수량은 1주부터 10,000주까지 1주 단위로 입력해 주세요." : "",
  };
  if (errors.limit || errors.trigger || errors.quantity || !quantity || !quotePrice || !Number.isFinite(quotePrice) || quotePrice <= 0) {
    return { errors, estimate: null };
  }
  const limitPrice = useLimit ? Number(input.limitPrice) : null;
  const triggerPrice = useTrigger ? Number(input.triggerPrice) : null;
  const unitPrice = limitPrice ?? quotePrice;
  const gross = unitPrice * quantity;
  const rates = fees && [fees.commissionRate, fees.krSellTaxRate].every(
    rate => typeof rate === "number" && Number.isFinite(rate) && rate >= 0 && rate <= 100,
  ) ? fees : null;
  const fee = rates ? gross * rates.commissionRate / 100 : null;
  const domesticSale = side === "SELL" && currency === "KRW";
  const tax = rates ? (domesticSale ? gross * rates.krSellTaxRate / 100 : 0) : null;
  const net = fee === null || tax === null ? null : side === "BUY" ? gross + fee : gross - fee - tax;
  return { errors, estimate: { quantity, unitPrice, triggerPrice, limitPrice, gross, fee, tax, net, rates, domesticSale } };
}

export type OrderEstimate = ReturnType<typeof evaluateOrder>["estimate"];
