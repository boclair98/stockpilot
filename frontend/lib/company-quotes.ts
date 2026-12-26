import type { InstrumentIdentity } from "./instrument-identity";
import type { QuoteBasis } from "./quote-basis";
import { staleQuoteRead, validQuoteTime } from "./quote-snapshots";
import { comparisonIdentity } from "./ranking-comparison";
import { requestJson } from "./reliable-request";
import { isValidQuote } from "./trading-validation";

export type BoardItem = InstrumentIdentity & {
  logoUrl?: string | null;
  snapshot?: BoardQuote;
};
export type BoardQuote = InstrumentIdentity & QuoteBasis & {
  logoUrl?: string | null;
  price: number;
  change: number;
  changePercent: number;
  asOf: string;
  marketState?: string;
  source?: string;
};

// A small editorial list of public listing identities, checked against the KIS
// instrument catalogue. It is neither an industry ranking nor a price source.
function company(name: string, symbol: string, exchange: "KRX" | "NAS" | "NYS"): InstrumentIdentity {
  const market = exchange === "KRX" ? "KR" : "US";
  return { id: `${market}:${exchange}:${symbol}`, market, exchange, symbol, name, currency: market === "KR" ? "KRW" : "USD" };
}
export const BROKER_COMPANIES = {
  KR: [
    company("대신증권", "003540", "KRX"),
    company("미래에셋증권", "006800", "KRX"),
    company("삼성증권", "016360", "KRX"),
    company("키움증권", "039490", "KRX"),
    company("NH투자증권", "005940", "KRX"),
  ],
  US: [
    company("골드만삭스", "GS", "NYS"),
    company("로빈후드", "HOOD", "NAS"),
    company("모간스탠리", "MS", "NYS"),
    company("인터랙티브 브로커스 그룹", "IBKR", "NAS"),
    company("찰스 슈왑", "SCHW", "NYS"),
  ],
};

export function boardQuote(value: unknown, requested: InstrumentIdentity, now = Date.now()): BoardQuote | undefined {
  const identity = comparisonIdentity(value);
  if (!identity || !comparisonIdentity(requested) || identity.id !== requested.id || !isValidQuote(value)) return;
  const row = value as BoardQuote;
  // Allow a small difference between the device and the provider clock. Keep
  // the original timestamp; list readings never set detail or order prices.
  if (!validQuoteTime(row.asOf, now + 5_000)) return;
  // Overseas KIS `diff` can be an unsigned magnitude even on a down day.
  // Respect a signed `rate` without reversing already-negative stream values.
  const change = identity.market === "US" && row.changePercent < 0 && row.change > 0
    ? -row.change : row.change;
  return {
    ...identity,
    price: row.price, change, changePercent: row.changePercent, asOf: row.asOf,
    logoUrl: typeof row.logoUrl === "string" ? row.logoUrl : null,
    marketState: typeof row.marketState === "string" ? row.marketState : undefined,
    source: typeof row.source === "string" ? row.source : undefined,
    venue: row.venue, tradingDate: row.tradingDate, sourceTime: row.sourceTime,
    sessionCode: row.sessionCode, quoteCache: row.quoteCache,
    previousBase: row.previousBase, baseSource: row.baseSource,
    changeAvailable: row.changeAvailable, rateAvailable: row.rateAvailable,
  };
}

export function latestBoardQuote(current?: BoardQuote, incoming?: BoardQuote) {
  if (!current || !incoming) return incoming ?? current;
  return staleQuoteRead(current, incoming) || incoming.asOf === current.asOf ? current : incoming;
}

export const QUOTE_BATCH = 5;

/** Keep list requests separate from the detail/order quote cache. */
export async function readCompanyQuotes(
  items: InstrumentIdentity[],
  signal: AbortSignal,
  receive: (id: string, quote?: BoardQuote) => void,
) {
  const queue = items.slice(0, QUOTE_BATCH);
  async function worker() {
    while (!signal.aborted && queue.length) {
      const item = queue.shift()!;
      let quote: BoardQuote | undefined;
      if (comparisonIdentity(item)) {
        const { symbol, market, exchange } = item;
        const params = new URLSearchParams({ symbol, market, exchange });
        try {
          const data = await requestJson<unknown>(`/api/trading/quote?${params}`, {
            signal, credentials: "omit", cache: "no-store",
          }, 12_000);
          quote = boardQuote(data, item);
        } catch { /* The other companies in this batch can still succeed. */ }
      }
      if (!signal.aborted) receive(item.id, quote);
    }
  }
  await Promise.all([worker(), worker()]);
}
