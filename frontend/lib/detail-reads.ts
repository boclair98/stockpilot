import { requestJson } from "@/lib/reliable-request";

type Instrument = { market: "KR" | "US"; symbol: string; exchange: string };

export function companyPath(market: Instrument["market"], symbol: string) {
  if (market === "KR") return `/api/company/${symbol}`;
  return symbol.includes("/")
    ? `/api/company/us-lookup?${new URLSearchParams({ symbol })}`
    : `/api/company/us/${encodeURIComponent(symbol)}`;
}

export function historyPath({ symbol, market, exchange }: Instrument) {
  return `/api/features/history?${new URLSearchParams({ symbol, market, exchange })}`;
}

// A one-shot handoff from explicit selection to the lazy-loaded detail panels.
// Never warm on hover, persist data, or include quote, account or order reads.
const pending = new Map<string, { controller: AbortController; result: Promise<unknown> }>();

export function cancelDetailReads() {
  for (const read of pending.values()) read.controller.abort();
  pending.clear();
}

export function startDetailReads(item: Instrument, research: boolean) {
  cancelDetailReads();
  if (!(item.market === "KR" ? /^[0-9A-Z]{6}$/ : /^[A-Z0-9][A-Z0-9./-]{0,11}$/).test(item.symbol)) return;
  const paths = [historyPath(item)];
  if (research) paths.push(companyPath(item.market, item.symbol));
  for (const path of paths) {
    const controller = new AbortController();
    const result = requestJson(path, { cache: "no-store", signal: controller.signal });
    const read = { controller, result };
    pending.set(path, read);
    // A quote failure or a navigation away may mean no panel ever claims it.
    void result.catch(() => undefined);
    setTimeout(() => {
      if (pending.get(path) === read) {
        controller.abort();
        pending.delete(path);
      }
    }, 15_000);
  }
}

export function readDetail<T>(path: string, signal: AbortSignal): Promise<T> {
  const read = pending.get(path);
  if (!read) return requestJson<T>(path, { cache: "no-store", signal });
  pending.delete(path);
  const abort = () => read.controller.abort();
  if (signal.aborted) abort();
  signal.addEventListener("abort", abort, { once: true });
  return (read.result as Promise<T>).finally(() => signal.removeEventListener("abort", abort));
}
