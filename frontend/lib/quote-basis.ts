/** Public metadata only. Listing exchange, pricing venue and provider time differ. */
export type QuoteBasis = {
  venue?: string;
  previousBase?: number | null;
  baseSource?: string | null;
  tradingDate?: string | null;
  sourceTime?: string | null;
  sessionCode?: string | null;
  quoteCache?: string;
  changeAvailable?: boolean;
  rateAvailable?: boolean;
};

type Reading = QuoteBasis & {
  price?: number;
  change?: number;
  changePercent?: number | null;
  marketState?: string;
  market?: string;
  asOf?: string;
};

const koreaTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
});
const cacheNames: Record<string, string> = {
  DIRECT: "원천 수신", MEMORY: "서버 캐시", SHARED: "공유 캐시",
  FEATURED: "대표 종목 캐시", RANKING: "순위 목록 캐시", CACHED: "기기 저장본",
};

export function quoteVenue(row: Reading) {
  return typeof row.venue === "string" && ["KRX+NXT 통합", "미국 현지시장", "KRX", "NXT"].includes(row.venue)
    ? row.venue : "거래소 미확인";
}

export function quoteTimestamp(value: unknown) {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? koreaTime.format(new Date(value)) + " 한국시간" : "시각 미확인";
}

/** Legacy responses can supply a signed daily change without the reference price. */
export function previousQuoteBase(row: Reading) {
  if (typeof row.previousBase === "number" && Number.isFinite(row.previousBase) && row.previousBase > 0)
    return row.previousBase;
  if (row.changeAvailable === false || typeof row.change !== "number" || typeof row.price !== "number") return null;
  // Older feeds sometimes substituted zero for both missing fields.
  if (row.change === 0 && row.changeAvailable !== true) return null;
  const change = row.changePercent != null && row.changePercent < 0 ? -Math.abs(row.change) : row.change;
  const value = row.price - change;
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function quoteTrace(row: Reading) {
  const day = typeof row.tradingDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.tradingDate)
    ? row.tradingDate : "미제공";
  const clock = typeof row.sourceTime === "string" && /^\d{2}:\d{2}:\d{2}$/.test(row.sourceTime)
    ? row.sourceTime + (row.market === "US" ? " 미국 현지" : " 한국시간") : "미제공";
  const session = row.market === "KR" && row.sessionCode === "0" ? "장중"
    : typeof row.sessionCode === "string" && /^[a-z0-9]{1,8}$/i.test(row.sessionCode)
      ? "코드 " + row.sessionCode : "미제공";
  const cache = row.marketState === "CACHED" ? "CACHED" : row.quoteCache;
  const cacheText = typeof cache === "string" && Object.hasOwn(cacheNames, cache) ? cacheNames[cache] : "캐시 여부 미확인";
  const transport = row.marketState === "LIVE" ? "체결 스트림" : row.marketState === "SNAPSHOT" ? "현재가 조회" : "시세";
  return `KIS ${transport} · ${cacheText} · 거래일 ${day} · 원천 시각 ${clock} · 장 구분 ${session}`;
}
