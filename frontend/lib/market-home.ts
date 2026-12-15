import { BROWSE_METRICS, type BrowseMetric } from "./market-browse";

export type MarketHome = { market: "KR" | "US"; metric: BrowseMetric } | { metric: "WATCH" };
export const DEFAULT_HOME: MarketHome = { market: "KR", metric: "CAP" };
const KEY = "stockpilot:market-home:v1";

export function readHome(): MarketHome | null {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (value?.metric === "WATCH") return { metric: "WATCH" };
    if ((value?.market === "KR" || value?.market === "US") && BROWSE_METRICS.some(([code]) => code === value.metric)) {
      return { market: value.market, metric: value.metric };
    }
  } catch { /* A blocked or invalid preference must not block market access. */ }
  return null;
}

export function homeHref(home: MarketHome) {
  return home.metric === "WATCH"
    ? "/#favorite-board-title"
    : `/?browse=${home.metric.toLowerCase()}&browseMarket=${home.market}#market-rankings`;
}

export function saveHome(home: MarketHome | null): boolean {
  try {
    if (!home) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(home));
    return true;
  } catch {
    return false;
  }
}
