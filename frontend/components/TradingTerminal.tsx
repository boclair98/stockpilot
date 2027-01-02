"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import {
  FormEvent,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  Check,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Bell,
  BrainCircuit,
  ChartCandlestick,
  ChevronRight,
  ChevronDown,
  Gauge,
  History,
  HelpCircle,
  LogIn,
  LogOut,
  PieChart,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Target,
  Wallet,
  X,
} from "lucide-react";

import DeferredMount from "./DeferredMount";
import MarketIndexChart, { type IndexData } from "./MarketIndexChart";
import { marketHoursLabel } from "@/lib/market-hours";
import WorkspaceControls, { ThemeShortcut } from "./WorkspaceControls";
import { PaperLabel, PilotMark, StockPilotAccountAction, StockPilotAccountIdentity, StockPilotFooter, StockPilotPageHeading } from "./StockPilotShellParts";
import CommandSearch from "./CommandSearch";
import DecisionNotebook from "./DecisionNotebook";
import RankedMarketBrowser from "./RankedMarketBrowser";
import MarketHomeSettings from "./MarketHomeSettings";
import { homeHref, readHome } from "@/lib/market-home";
import { boardQuote, latestBoardQuote, type BoardQuote } from "@/lib/company-quotes";
import { MARKET_BROWSE_EVENT, marketBrowseHref, marketReturnHref, navigateMarketBrowse, parseMarketBrowse, readMarketBrowse, serverMarketBrowse, subscribeMarketBrowse } from "@/lib/market-browse";
import { cancelDetailReads, startDetailReads } from "@/lib/detail-reads";
import { embeddedDirectoryCriteria, embeddedDirectoryHref } from "@/lib/stock-directory";
import { useDialogFocus } from "@/lib/dialog-focus";
import { isInstrument } from "@/lib/instrument-identity";
import StockLogo from "./StockLogo";
import MarketWatchlist, { type WatchlistItem } from "./MarketWatchlist";
import HoldingsPanel from "./HoldingsPanel";
import AssetBalanceOverview, { ValuationNotice } from "./AssetBalanceOverview";
import { portfolioRisk } from "@/lib/portfolio-insights";
import { useCloudSaved } from "@/lib/cloud-saved";
import { importWatchlist, watchlistImportMessage } from "@/lib/watchlist-import";
import { useWorkspaceStart } from "@/lib/workspace-scroll";
import AdSlot from "./AdSlot";
import OrderResult from "./OrderResult";
import { describeOrderReceipt, type OrderResultState } from "@/lib/order-receipt";
import { ApiRequestError, requestJson } from "@/lib/reliable-request";
import { isOrderReceipt, isValidPortfolio, isValidQuote, type OrderReceipt } from "@/lib/trading-validation";
import { mergeQuoteSnapshots } from "@/lib/quote-snapshots";
import { previousQuoteBase, quoteTrace, quoteVenue, type QuoteBasis } from "@/lib/quote-basis";
import { confirmedSellCapacity, formatShares, MAX_ORDER_SHARES, UNKNOWN_SELL_CAPACITY } from "@/lib/sell-capacity";
import { BALANCE_TTL_MS, evaluateOrder, orderBalanceExpired, priceIssue, type OrderFees } from "@/lib/order-ticket";
import OrderCosts from "./OrderCosts";
import OrderEstimateSummary from "./OrderEstimateSummary";
import { orderMoney } from "@/lib/order-history";
import "./order-ticket.css";

const InvestmentHistory = dynamic(() => import("./InvestmentHistory"), {
  loading: () => <p role="status">투자 기록 화면을 준비하고 있어요…</p>,
});
const AssetDashboard = dynamic(() => import("./AssetDashboard"), {
  loading: () => <p role="status">자산 분석을 준비하고 있어요…</p>,
});
const KospiBenchmarkCard = dynamic(() => import("./KospiBenchmarkCard"), {
  loading: () => <p role="status">코스피 비교 지표를 준비하고 있어요…</p>,
});
const CompanyInsight = dynamic(() => import("./CompanyInsight"), {
  loading: () => (
    <div
      className="chunk-placeholder"
      style={{ minHeight: 320 }}
      aria-hidden="true"
    />
  ),
});
const InvestorTools = dynamic(() => import("./InvestorTools"), {
  loading: () => (
    <div
      className="chunk-placeholder"
      style={{ minHeight: 420 }}
      aria-hidden="true"
    />
  ),
});
const OnboardingGuide = dynamic(() => import("./OnboardingGuide"), {
  loading: () => null,
});
const StockTrendPanel = dynamic(() => import("./StockTrendPanel"), {
  loading: () => (
    <div className="chunk-placeholder chunk-chart" role="status">
      <strong>가격 흐름</strong>
      <span>차트를 준비하고 있어요…</span>
    </div>
  ),
});
const USMarketDetails = dynamic(() => import("./USMarketDetails"), {
  loading: () => <p className="broker-detail-loading" role="status">종목 지표를 준비하고 있어요…</p>,
});
const SimulationControlCenter = dynamic(
  () => import("./SimulationControlCenter"),
  {
    loading: () => (
      <div
        className="chunk-placeholder compact"
        style={{ minHeight: 92 }}
        aria-hidden="true"
      />
    ),
  },
);
const MarketReplayStudio = dynamic(() => import("./MarketReplayStudio"), {
  loading: () => (
    <div
      className="chunk-placeholder compact"
      style={{ minHeight: 160 }}
      aria-hidden="true"
    />
  ),
});

type Currency = "KRW" | "USD";
type Market = "KR" | "US";
type Quote = QuoteBasis & {
  id: string;
  symbol: string;
  name: string;
  market: Market;
  currency: Currency;
  exchange: string;
  price: number;
  change: number;
  changePercent: number;
  marketState: string;
  asOf: string;
  source: string;
  venue: string;
  isTop: boolean;
  logoUrl?: string | null;
};
type Position = {
  symbol: string;
  name: string;
  market: Market;
  currency: Currency;
  quantity: number;
  averagePrice: number;
  currentPrice: number;
  costBasis: number;
  marketValue: number;
  profit: number;
  returnRate: number;
  exchange: string;
  logoUrl?: string | null;
  valuationBasis?: "QUOTE" | "COST";
  quoteAsOf?: string | null;
  sellCapacity?: unknown;
};
type Order = {
  id: string;
  symbol: string;
  exchange: string;
  side: string;
  orderType: string;
  quantity: number;
  fillPrice: number | null;
  referencePrice?: number | null;
  spreadBps?: number | null;
  slippageBps?: number | null;
  participationRate?: number | null;
  status: string;
  createdAt: string;
};
type Protection = {
  id: string;
  symbol: string;
  exchange: string;
  quantity: number;
  takeProfitPrice: number;
  stopLossPrice: number;
  status: string;
  triggerReason: string | null;
  exitOrderId: string | null;
  triggeredAt: string | null;
  createdAt: string;
};
type Portfolio = {
  authenticated: boolean;
  webOwner?: string;
  cash: Record<Currency, number>;
  orderFees?: OrderFees;
  positions: Position[];
  orders: Order[];
  protections: Protection[];
  estimatedPositions?: number;
  positionCoverageComplete?: boolean;
};
type MarketStatus = {
  configured: boolean;
  connected: boolean;
  source: string;
  domesticVenue: string;
  domesticMarketCode: string;
  quoteCount: number;
};
type MarketQuoteTimes = Record<Market, string | null>;
const EMPTY_MARKET_QUOTE_TIMES: MarketQuoteTimes = { KR: null, US: null };
const MARKET_LABELS = { KR: "국내", US: "미국" } as const;
const marketTimeFormat = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul", month: "numeric", day: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function observedQuoteTime(value: unknown, now: number): string | null {
  if (typeof value !== "string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= now ? value : null;
}

function readMarketQuoteTimes(value: unknown): MarketQuoteTimes {
  const result = { ...EMPTY_MARKET_QUOTE_TIMES };
  if (!value || typeof value !== "object") return result;
  const observedAt = Date.now();
  for (const market of ["KR", "US"] as const) {
    const item = (value as Record<Market, unknown>)[market];
    if (!item || typeof item !== "object") continue;
    const { count, latestAt } = item as { count?: unknown; latestAt?: unknown };
    if (typeof count === "number" && Number.isSafeInteger(count) && count > 0) {
      result[market] = observedQuoteTime(latestAt, observedAt);
    }
  }
  return result;
}
type SearchItem = {
  id: string;
  symbol: string;
  name: string;
  englishName: string;
  market: Market;
  currency: Currency;
  exchange: string;
  logoUrl?: string | null;
};
type Me = {
  coders_id: string;
  display_name: string;
  email: string | null;
  picture: string | null;
};
type TerminalProfile = {
  kind: "loading" | "error" | "guest" | "ready";
  me: Me | null;
  message: string;
};

function isTerminalProfile(value: unknown): value is Me {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const profile = value as Record<string, unknown>;
  return typeof profile.coders_id === "string" && profile.coders_id.trim().length > 0
    && typeof profile.display_name === "string" && profile.display_name.trim().length > 0
    && (profile.email === null || typeof profile.email === "string")
    && (profile.picture === null || typeof profile.picture === "string" && /^https?:\/\//.test(profile.picture));
}

function useTerminalProfile(authenticated: boolean | null) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<(TerminalProfile & { attempt: number }) | null>(null);
  useEffect(() => {
    if (authenticated !== true) {
      // An account boundary must discard the previous private identity, including
      // before a later sign-in with a different account.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setResult(null);
      return;
    }
    const controller = new AbortController();
    void requestJson<unknown>("/api/me", {
      credentials: "include", cache: "no-store", signal: controller.signal,
    }).then(value => {
      if (controller.signal.aborted) return;
      if (!isTerminalProfile(value)) throw new Error("계정 응답을 확인하지 못했어요. 다시 확인해 주세요.");
      setResult({ attempt, kind: "ready", me: value, message: "" });
    }).catch(error => {
      if (controller.signal.aborted) return;
      const guest = error instanceof ApiRequestError && [401, 403].includes(error.status || 0);
      setResult({ attempt, kind: guest ? "guest" : "error", me: null,
        message: guest ? "로그인이 만료됐어요. 다시 로그인한 뒤 기록을 확인해 주세요." : error instanceof Error ? error.message : "계정을 확인하지 못했어요." });
    });
    return () => controller.abort();
  }, [authenticated, attempt]);
  const state: TerminalProfile = authenticated === false
    ? { kind: "guest", me: null, message: "" }
    : authenticated === null || result?.attempt !== attempt
      ? { kind: "loading", me: null, message: "" }
      : result;
  return { ...state, retry: () => setAttempt(value => value + 1) };
}

function TerminalHistory({ profile, onRetry, onSessionChange }: { profile: TerminalProfile; onRetry: () => void; onSessionChange: () => void }) {
  if (profile.kind === "loading") return <section className="release-account-status" aria-label="투자 기록 계정 확인" aria-busy="true"><p role="status">투자 기록을 표시할 계정을 확인하고 있어요…</p></section>;
  if (profile.kind === "error") return <section className="release-account-status is-error" aria-label="투자 기록 계정 확인">
    <div role="alert"><b>투자 기록의 계정을 확인하지 못했어요</b><p>{profile.message} 계정을 다시 확인한 뒤 기록을 표시해요.</p></div>
    <button type="button" onClick={onRetry}><RefreshCw size={16} aria-hidden="true"/>계정 다시 확인</button>
  </section>;
  return <>{profile.message ? <p role="status">{profile.message}</p> : null}<InvestmentHistory key={profile.me?.coders_id || "visitor"} owner={profile.me?.coders_id} onSessionChange={onSessionChange} authenticated={profile.kind === "ready" && Boolean(profile.me)} /></>;
}

function terminalDetailUrl(href: string, instrument: { symbol: string; market: Market; exchange: string }) {
  const url = new URL(href);
  url.searchParams.delete("items");
  url.searchParams.delete("days");
  // Legacy #us-top/#kr-top carries the market only in its hash. Materialize
  // that browse context before replacing the hash with the detail anchor.
  if (["#us-top", "#kr-top"].includes(url.hash)) {
    const browse = new URL(marketBrowseHref(url.search + url.hash), url.origin);
    for (const [key, value] of browse.searchParams) url.searchParams.set(key, value);
  }
  url.searchParams.set("view", "detail");
  url.searchParams.set("symbol", instrument.symbol);
  url.searchParams.set("market", instrument.market);
  url.searchParams.set("exchange", instrument.exchange);
  url.hash = "instrument-workspace";
  return url;
}

function terminalValuationStatus(positions: Pick<Position, "currency" | "valuationBasis">[], estimatedPositions = 0) {
  const costPositions = positions.filter(position => position.valuationBasis === "COST");
  const count = Math.max(costPositions.length, estimatedPositions);
  // A summary without matching row metadata cannot identify a safe currency.
  const unresolvedCurrency = count > costPositions.length;
  return {
    count,
    KRW: unresolvedCurrency || costPositions.some(position => position.currency === "KRW"),
    USD: unresolvedCurrency || costPositions.some(position => position.currency === "USD"),
  };
}
type OrderSafetyChecks = {
  simulation: boolean;
  quote: boolean;
  amount: boolean;
  inventory: boolean;
};

const palette = [
  "#111827",
  "#2563eb",
  "#76b900",
  "#ef4444",
  "#f59e0b",
  "#0668e1",
  "#18a46b",
];
const colorFor = (symbol: string) =>
  palette[
    [...symbol].reduce((sum, char) => sum + char.charCodeAt(0), 0) %
      palette.length
  ];
const ORDER_LABELS = {
  MARKET: "시장가",
  LIMIT: "지정가",
  STOP: "손절·돌파 주문",
  STOP_LIMIT: "조건부 지정가",
} as const;

function orderExplanation(kind: keyof typeof ORDER_LABELS, side: "BUY" | "SELL") {
  const limit = side === "BUY" ? "희망 가격 이하에서만 사요." : "희망 가격 이상에서만 팔아요.";
  switch (kind) {
    case "MARKET": return "가격을 정하지 않고 주문해요. 체결 가격은 참고 가격과 다를 수 있어요.";
    case "LIMIT": return limit + " 조건에 맞지 않으면 체결을 기다려요.";
    case "STOP": return side === "BUY"
      ? "시세가 감시 가격 이상이 되면 시장가로 매수해요."
      : "시세가 감시 가격 이하가 되면 시장가로 매도해요.";
    case "STOP_LIMIT": return (side === "BUY"
      ? "시세가 감시 가격 이상이 된 뒤 "
      : "시세가 감시 가격 이하가 된 뒤 ") + limit;
  }
}
const money = (value: number, currency: Currency) =>
  new Intl.NumberFormat("ko-KR", {
    style: "currency",
    currency,
    maximumFractionDigits: currency === "KRW" ? 0 : 2,
  }).format(value);
const percentText = (value: number) =>
  `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;

type WorkspaceView = "MARKET" | "DETAIL" | "WATCH" | "ASSETS" | "RECORDS";

function readTerminalRoute(search: string, hash: string): {view: WorkspaceView; instrument?: SearchItem} {
  if (hash === "#holdings") return {view: "ASSETS"};
  if (hash === "#decision-review") return {view: "RECORDS"};
  if (hash === "#favorite-board-title") return {view: "WATCH"};
  if (["#market-rankings", "#search-card", "#kr-top", "#us-top"].includes(hash)) return {view: "MARKET"};
  const params = new URLSearchParams(search);
  const detailAnchor = ["#investor-tools", "#news-panel", "#order-ticket"].includes(hash);
  if (!detailAnchor && params.get("view") !== "detail") return {view: "MARKET"};
  // Bare legacy anchors operate on the current selection. An explicit,
  // malformed instrument must not silently open a different company's order.
  if (!params.has("symbol")) return {view: detailAnchor ? "DETAIL" : "MARKET"};
  const symbol = (params.get("symbol") ?? "").toUpperCase();
  const market = params.get("market") || "KR";
  const exchange = params.get("exchange") || (market === "US" ? "NAS" : "KRX");
  if ((market !== "KR" && market !== "US") || !/^[A-Z]{3,8}$/.test(exchange) ||
      !(market === "KR" ? /^[A-Z0-9]{6}$/ : /^[A-Z0-9][A-Z0-9./-]{0,11}$/).test(symbol)) {
    return {view: "MARKET"};
  }
  return {view: "DETAIL", instrument: {
    id: `${market}:${exchange}:${symbol}`, symbol, name: symbol, englishName: "",
    market, exchange, currency: market === "US" ? "USD" : "KRW",
  }};
}

function sessionChanged(error: unknown) {
  return error instanceof ApiRequestError && [401, 403, 412].includes(error.status ?? 0);
}

export default function TradingTerminal() {
  const [expired, setExpired] = useState(false);
  const expireAccount = useCallback(() => setExpired(true), []);
  // Discard the entire terminal, including private tables and in-flight reads,
  // when the authenticated ledger no longer matches the profile.
  if (expired) return <main className="account-expired">
    <h1 role="alert">로그인 계정이 달라졌거나 만료됐어요.</h1>
    <p>새로고침하면 현재 계정의 모의투자 내역을 다시 확인해요.</p>
    <button type="button" onClick={() => location.reload()}>새로고침</button>
  </main>;
  return <TerminalWorkspace onSessionChange={expireAccount} />;
}

function TerminalWorkspace({ onSessionChange }: { onSessionChange: () => void }) {
  const browseLocation = useSyncExternalStore(subscribeMarketBrowse, readMarketBrowse, serverMarketBrowse);
  const isUS = parseMarketBrowse(browseLocation).market === "US";
  const practiceHref = isUS ? "/practice?symbol=AAPL" : "/practice";
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [chosenInstrument, setChosenInstrument] = useState<SearchItem | null>(null);
  const [quoteReadError, setQuoteReadError] = useState<{id:string;message:string}|null>(null);
  const [refreshingQuote, setRefreshingQuote] = useState<string | null>(null);
  const [portfolio, setPortfolio] = useState<Portfolio>({
    authenticated: false,
    cash: { KRW: 100_000_000, USD: 100_000 },
    positions: [],
    orders: [],
    protections: [],
  });
  const [providerConnected, setProviderConnected] = useState(false);
  const [bootstrapKospi, setBootstrapKospi] = useState<IndexData | null>(null);
  const latestKospiSnapshot = useRef<IndexData | null>(null);
  const getLatestKospiSnapshot = useCallback(() => latestKospiSnapshot.current, []);
  const rememberKospiSnapshot = useCallback((snapshot: IndexData) => {
    const previous = latestKospiSnapshot.current;
    if (!previous || Date.parse(snapshot.asOf) >= Date.parse(previous.asOf)) {
      latestKospiSnapshot.current = snapshot;
    }
  }, []);
  const [bootstrapQuoteTimes, setBootstrapQuoteTimes] = useState<MarketQuoteTimes>(EMPTY_MARKET_QUOTE_TIMES);
  // Route and instrument are one render snapshot: URL restoration can have a
  // different React priority from an earlier quote read for the same identity.
  const [{selected, view:workspaceView}, setWorkspace] = useState<{selected:string;view:WorkspaceView}>({
    selected:"KR:KRX:005930", view:"MARKET",
  });
  const setSelected = useCallback((id:string) => setWorkspace(previous =>
    previous.selected === id ? previous : {...previous, selected:id}), []);
  const setWorkspaceView = useCallback((view:WorkspaceView, instrumentId?:string) => setWorkspace(previous => {
    const id=instrumentId ?? previous.selected;
    return previous.view === view && previous.selected === id ? previous : {view, selected:id};
  }), []);
  const selectedIdentity = useRef("KR:KRX:005930");
  const selectionRequest = useRef(0);
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [kind, setKind] = useState<"MARKET" | "LIMIT" | "STOP" | "STOP_LIMIT">(
    "MARKET",
  );
  const [quantity, setQuantity] = useState("1");
  const quantityRef = useRef<HTMLInputElement>(null);
  const [limitPrice, setLimitPrice] = useState("");
  const [triggerPrice, setTriggerPrice] = useState("");
  const orderPriceEdited = useRef({ limit: false, trigger: false });
  const [returnQuotePending, setReturnQuotePending] = useState<string | null>(null);
  const [returnedToOrder, setReturnedToOrder] = useState<string | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [accountState, setAccountState] = useState<"loading" | "ready" | "error">("loading");
  const [accountUpdatedAt, setAccountUpdatedAt] = useState<number | null>(null);
  const [expiredAccountAt, setExpiredAccountAt] = useState<number | null>(null);
  const [accountRefreshing, setAccountRefreshing] = useState(false);
  const [orderResult, setOrderResult] = useState<OrderResultState | null>(null);
  const [checkingOrder, setCheckingOrder] = useState(false);
  const [pendingRetryAvailable, setPendingRetryAvailable] = useState(false);
  const accountRequest = useRef<Promise<void> | null>(null);
  const accountLastSuccess = useRef(0);
  const orderLock = useRef(false);
  const accountActionLock = useRef(false);
  const pendingOrder = useRef<{ key: string; body: string; name: string; owner: string; instrument?: string } | null>(null);
  const [toast, setToast] = useState("");
  const knownSession = accountUpdatedAt === null ? null : portfolio.authenticated;
  const profile = useTerminalProfile(knownSession);
  const mismatched = Boolean(portfolio.webOwner && profile.me && portfolio.webOwner !== profile.me.coders_id);
  const me = mismatched ? null : profile.me;
  // Keep polling callbacks stable; changing the profile must not restart the
  // quote socket or bootstrap. A changed session discards this whole workspace.
  const verifiedOwner = useRef<string | null>(null);
  useEffect(() => {
    if (mismatched || (knownSession === true && profile.kind === "guest")) return onSessionChange();
    if (!me) return;
    if (verifiedOwner.current && verifiedOwner.current !== me.coders_id) return onSessionChange();
    verifiedOwner.current = me.coders_id;
  }, [knownSession, me, mismatched, profile.kind, onSessionChange]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchComposing, setSearchComposing] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const composingSearch = useRef(false);
  const [searchScopeChoice, setSearchScopeChoice] = useState<{context: Market; scope: "ALL" | Market} | null>(null);
  const browseMarket = isUS ? "US" : "KR";
  const primaryCurrency = isUS ? "USD" : "KRW";
  const primaryUnit = isUS ? "달러" : "원화";
  const otherUnit = isUS ? "원화" : "달러";
  const explicitMarket = new URLSearchParams(browseLocation.split("#")[0]).has("browseMarket") || isUS;
  const searchMarket = searchScopeChoice?.context === browseMarket ? searchScopeChoice.scope : (explicitMarket ? browseMarket : "ALL");
  const setSearchMarket = (scope: "ALL" | Market) => setSearchScopeChoice({context: browseMarket, scope});
  const searchScope = searchMarket === "ALL" ? "국내·미국" : searchMarket === "KR" ? "국내" : "미국";
  const [searchResults, setSearchResults] = useState<SearchItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const searchRequest = useRef(0);
  const [clock, setClock] = useState<Date | null>(null);
  const [unreadAlerts, setUnreadAlerts] = useState(0);
  const [alertFocusKey, setAlertFocusKey] = useState(0);
  const [recentStocks, setRecentStocks] = useState<SearchItem[]>([]);
  const [browserFavorites, setFavoriteStocks] = useState<SearchItem[]>([]);
  const cloudFavorites = useCloudSaved<SearchItem>("FAVORITE",
    knownSession === null && accountState === "error" ? undefined : knownSession);
  const [importingFavorites, setImportingFavorites] = useState(false);
  const importFavoritesLock = useRef(false);
  const favoriteStocks=useMemo(()=>cloudFavorites.authenticated===true?cloudFavorites.items.filter(row=>!row.deleted&&isInstrument(row.data)).map(row=>({...row.data,englishName:row.data.englishName||""})):cloudFavorites.authenticated===false?browserFavorites:[],[cloudFavorites.items,cloudFavorites.authenticated,browserFavorites]);
  const [confirmingOrder, setConfirmingOrder] = useState(false);
  const [reviewedTerms, setReviewedTerms] = useState<string | null>(null);
  const [orderSafetyChecks, setOrderSafetyChecks] = useState<OrderSafetyChecks>(
    {
      simulation: false,
      quote: false,
      amount: false,
      inventory: false,
    },
  );
  const [stressMove, setStressMove] = useState(-5);
  const [protectionQuantity, setProtectionQuantity] = useState("1");
  const [takeProfitPrice, setTakeProfitPrice] = useState("");
  const [stopLossPrice, setStopLossPrice] = useState("");
  const [guideOpen, setGuideOpen] = useState(false);
  const [environmentOpen, setEnvironmentOpen] = useState(false);
  const [mobileOrderOpen, setMobileOrderOpen] = useState(false);
  const [detailFromWatch, setDetailFromWatch] = useState(false);
  const [marketStarted, setMarketStarted] = useState(false);
  useWorkspaceStart(workspaceView);
  const showMarket = useCallback(() => {
    selectionRequest.current++;
    setSearching(false);
    if (history.state?.stockpilotReturn === "DIRECTORY") {
      history.back();
      return;
    }
    setWorkspaceView("MARKET");
    setMobileOrderOpen(false);
    history.pushState(
      { stockpilotView: "MARKET" },
      "",
      marketReturnHref(location.search),
    );
    window.dispatchEvent(new Event(MARKET_BROWSE_EVENT));
  }, [setWorkspaceView]);
  const [detailTab, setDetailTab] = useState("RESEARCH");
  const [searchFailed, setSearchFailed] = useState(false);
  const [searchCoverage, setSearchCoverage] = useState({partial:false, total:0});
  const [resultsScope, setResultsScope] = useState(searchMarket);
  // Market switches and history traversal must invalidate the previous
  // results before Enter can select a stale row during the debounce.
  if (resultsScope !== searchMarket) {
    setResultsScope(searchMarket);
    setSearchResults([]);
    setSearchFailed(false);
    setSearching(Boolean(searchQuery.trim()));
  }
  const activateInstrument = useCallback((id: string, price?: number) => {
    selectedIdentity.current = id;
    setSelected(id);
    setSide("BUY");
    setKind("MARKET");
    orderPriceEdited.current = { limit: false, trigger: false };
    setReturnQuotePending(null);
    setReturnedToOrder(null);
    setQuantity("1");
    setLimitPrice(price === undefined ? "" : String(price));
    setTriggerPrice(price === undefined ? "" : String(price));
    setProtectionQuantity("1");
    setTakeProfitPrice("");
    setStopLossPrice("");
    setConfirmingOrder(false);
    setMobileOrderOpen(false);
    setOrderSafetyChecks({simulation:false,quote:false,amount:false,inventory:false});
  }, [setSelected]);
  const closeMobileOrder = useCallback(() => setMobileOrderOpen(false), []);
  const closeConfirmation = useCallback(() => {
    if (!busy) setConfirmingOrder(false);
  }, [busy]);
  useDialogFocus(mobileOrderOpen, ".order-card", closeMobileOrder);
  useDialogFocus(confirmingOrder, ".order-confirm", closeConfirmation);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onResize = () => {
      if (desktop.matches) closeMobileOrder();
    };
    desktop.addEventListener("change", onResize);
    return () => desktop.removeEventListener("change", onResize);
  }, [closeMobileOrder]);
  useEffect(() => {
    // Only an unqualified visit to the root may use the browser preference.
    // Resolve it before beginning the first ranking or company quote request.
    if (location.pathname === "/" && !location.search && !location.hash) {
      const home = readHome();
      if (home) {
        history.replaceState(history.state, "", homeHref(home));
        window.dispatchEvent(new Event(MARKET_BROWSE_EVENT));
      }
    }
    const sync = () => {
      const hash = location.hash;
      const {view, instrument} = readTerminalRoute(location.search, hash);
      if (view === "MARKET") setMarketStarted(true);
      setDetailFromWatch(history.state?.stockpilotReturn === "WATCH");
      if (instrument && selectedIdentity.current !== instrument.id) activateInstrument(instrument.id);
      setWorkspaceView(view, instrument?.id);
      if (view !== "DETAIL") setMobileOrderOpen(false);
      if (hash === "#decision-review" || hash === "#instrument-review") setDetailTab("REVIEW");
      if (hash === "#investor-tools" || (!hash && view === "DETAIL" && new URLSearchParams(location.search).get("panel") === "alerts")) {
        setDetailTab("TOOLS");
        setAlertFocusKey((value) => value + 1);
      }
      if (hash === "#news-panel") {
        setAlertFocusKey(0);
        setDetailTab("TOOLS");
      }
      if (
        view === "DETAIL" && hash === "#order-ticket" &&
        window.matchMedia("(max-width:1023px)").matches
      )
        setMobileOrderOpen(true);
    };
    // Resolve a saved home before requesting the first page, without waiting
    // for another timer after hydration.
    let mounted = true;
    queueMicrotask(() => { if (mounted) sync(); });
    const changeBrowse = () => {
      cancelDetailReads();
      selectionRequest.current++;
      setSearching(false);
      sync();
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    window.addEventListener(MARKET_BROWSE_EVENT, changeBrowse);
    return () => {
      cancelDetailReads();
      mounted = false;
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
      window.removeEventListener(MARKET_BROWSE_EVENT, changeBrowse);
    };
  }, [activateInstrument,setWorkspaceView]);
  const toastTimer = useRef<number | null>(null);
  const marketSearchPending = useRef(false);
  const quoteRequestCache = useRef(
    new Map<string, { expiresAt: number; request: Promise<Quote> }>(),
  );

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 3500);
  }, []);

  const refreshPortfolio = useCallback((): Promise<void> => {
    if (accountRequest.current) return accountRequest.current;
    setAccountRefreshing(true);
    const owner = verifiedOwner.current;
    const request = requestJson<Portfolio>("/api/trading/portfolio", {
      credentials:"include", cache:"no-store", headers: owner ? { "X-StockPilot-Owner": owner } : undefined,
    })
      .then(data => {
        if (accountRequest.current !== request) return;
        if (!isValidPortfolio(data)) throw new Error("계좌 응답 확인 실패");
        if (!data.authenticated && verifiedOwner.current) return onSessionChange();
        if (data.authenticated) {
          if (!data.webOwner) throw new Error("잔고의 계정을 확인하지 못했어요.");
          if (verifiedOwner.current && data.webOwner !== verifiedOwner.current) return onSessionChange();
          verifiedOwner.current = data.webOwner;
        }
        setPortfolio(data);
        accountLastSuccess.current = Date.now();
        setAccountUpdatedAt(accountLastSuccess.current);
        setAccountState("ready");
      }).catch(error => {
        if (accountRequest.current !== request) return;
        if (owner && sessionChanged(error)) return onSessionChange();
        setAccountState("error");
      }).finally(() => {
        if (accountRequest.current === request) {
          accountRequest.current = null;
          setAccountRefreshing(false);
        }
      });
    accountRequest.current = request;
    return request;
  }, [onSessionChange]);

  function refreshAfterReservationChange() {
    // A pre-mutation response must not replace this post-mutation snapshot.
    accountRequest.current = null;
    accountLastSuccess.current = 0;
    setAccountState("loading");
    return refreshPortfolio();
  }

  useEffect(() => {
    if (accountUpdatedAt === null) return;
    const timeout = window.setTimeout(
      () => setExpiredAccountAt(accountUpdatedAt),
      Math.max(0, accountUpdatedAt + BALANCE_TTL_MS - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [accountUpdatedAt]);

  // Keep only the request key across a reload. No balances, credentials or
  // order draft are persisted. Restored requests are queried, never resent.
  useEffect(() => {
    if (!me?.coders_id || pendingOrder.current) return;
    try {
      const stored = JSON.parse(sessionStorage.getItem("stockpilot_pending_order_v1") || "null");
      if (stored?.owner === me.coders_id && typeof stored.key === "string" && /^[a-zA-Z0-9._:-]{8,128}$/.test(stored.key)) {
        pendingOrder.current = {key:stored.key,owner:me.coders_id,body:"",name:"이전 주문"};
        // Restore an external session-storage receipt when the authenticated owner changes.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setOrderResult({kind:"uncertain",message:"이전에 보낸 주문의 응답을 확인하지 못했어요. 처리 결과를 조회해 주세요."});
      }
    } catch { /* Private browsing can block session storage. */ }
  }, [me?.coders_id]);

  useEffect(() => {
    const initialPortfolioTimer = window.setTimeout(refreshPortfolio, 0);
    const portfolioTimer = window.setInterval(() => {
      if (!document.hidden) void refreshPortfolio();
    }, 10_000);
    let socket: WebSocket | null = null;
    // Browser timers are numbers; avoid NodeJS.Timeout leaking into the client
    // bundle's type inference when both DOM and Node types are installed.
    let reconnectTimer = 0;
    let stopped = false;
    let lastSnapshotSaved = 0;
    const bootstrapController = new AbortController();
    const saveSnapshot = (rows: Quote[]) => {
      const now = Date.now();
      if (now - lastSnapshotSaved < 5000) return;
      lastSnapshotSaved = now;
      try { localStorage.setItem("stockpilot_quote_snapshot", JSON.stringify(rows)); } catch { /* Storage is optional. */ }
    };
    try {
      const saved = JSON.parse(
        localStorage.getItem("stockpilot_quote_snapshot") || "[]",
      );
      if (Array.isArray(saved) && saved.length) {
        window.setTimeout(() => {
          if (!stopped) setQuotes(current => mergeQuoteSnapshots(current, saved.filter((item:Quote) => isValidQuote(item) && Date.now() - Date.parse(item.asOf) < 7 * 86400_000).map((item:Quote) => ({...item,marketState:"CACHED"}))));
        }, 0);
      }
    } catch {
      try { localStorage.removeItem("stockpilot_quote_snapshot"); } catch { /* Storage is optional. */ }
    }
    void requestJson<{quotes:Quote[];status:MarketStatus;kospi?:IndexData;quoteSummary?:unknown}>("/api/trading/bootstrap", {
      cache: "default",
      signal: bootstrapController.signal,
    })
      .then((data) => {
        if (!data || stopped) return;
        if (Array.isArray(data.quotes) && data.quotes.length) {
          const valid = data.quotes.filter(isValidQuote);
          setQuotes(current => mergeQuoteSnapshots(current, valid));
          saveSnapshot(valid);
        }
        if (data.status) setProviderConnected(data.status.connected === true);
        if (data.kospi?.points?.length) setBootstrapKospi(data.kospi);
        setBootstrapQuoteTimes(readMarketQuoteTimes(data.quoteSummary));
      })
      .catch(() => undefined);
    let reconnectDelay = 1000;
    let connecting = false;
    const connect = () => {
      if (
        stopped ||
        document.hidden ||
        connecting ||
        socket?.readyState === WebSocket.OPEN
      ) {
        return;
      }
      connecting = true;
      const nextSocket = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/trading/ws`,
      );
      socket = nextSocket;
      nextSocket.onopen = () => {
        connecting = false;
        reconnectDelay = 1000;
        setSocketConnected(true);
      };
      nextSocket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          if (message.type === "quotes" && Array.isArray(message.data)) {
            const incoming: Quote[] = message.data.filter(isValidQuote);
            startTransition(() => {
              setQuotes(current => mergeQuoteSnapshots(current, incoming));
              setProviderConnected(message.status?.connected === true);
            });
            saveSnapshot(incoming);
          }
        } catch {
          // Ignore a malformed frame; the next snapshot can still recover.
        }
      };
      nextSocket.onclose = () => {
        if (socket !== nextSocket) return;
        connecting = false;
        setSocketConnected(false);
        if (!stopped && !document.hidden) {
          const jitter = Math.floor(Math.random() * 400);
          reconnectTimer = window.setTimeout(connect, reconnectDelay + jitter);
          reconnectDelay = Math.min(reconnectDelay * 2, 30_000);
        }
      };
      nextSocket.onerror = () => nextSocket.close();
    };
    const refreshWhenVisible = () => {
      if (!document.hidden) {
        void refreshPortfolio();
        connect();
        return;
      }
      window.clearTimeout(reconnectTimer);
      if (
        socket?.readyState === WebSocket.OPEN ||
        socket?.readyState === WebSocket.CONNECTING
      ) {
        socket.close(1000, "background");
      }
    };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    connect();
    return () => {
      stopped = true;
      bootstrapController.abort();
      window.clearTimeout(initialPortfolioTimer);
      window.clearInterval(portfolioTimer);
      window.clearTimeout(reconnectTimer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      socket?.close();
    };
  }, [refreshPortfolio]);

  const closeGuide = useCallback(() => {
    setGuideOpen(false);
  }, []);

  const focusMarketInput = useCallback(() => {
    const input = document.querySelector<HTMLInputElement>(".view-market #search-card input[data-market-search]");
    if (!input) return false;
    input.focus({ preventScroll: true });
    input.scrollIntoView({ behavior: "instant", block: "nearest" });
    return true;
  }, []);

  const focusSearch = useCallback(() => {
    if (focusMarketInput()) return;
    marketSearchPending.current = true;
    selectionRequest.current++;
    navigateMarketBrowse(marketReturnHref(location.search));
    setWorkspaceView("MARKET");
  }, [focusMarketInput, setWorkspaceView]);

  useEffect(() => {
    if (workspaceView !== "MARKET" || !marketSearchPending.current) return;
    const frame = requestAnimationFrame(() => {
      if (focusMarketInput()) marketSearchPending.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, [workspaceView, focusMarketInput]);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.defaultPrevented || event.repeat || event.isComposing ||
          event.metaKey || event.ctrlKey || event.altKey ||
          document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]'))
        return;
      const activeElement = document.activeElement as HTMLElement | null;
      if (
        activeElement?.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT"].includes(activeElement?.tagName ?? "")
      ) {
        return;
      }
      event.preventDefault();
      focusSearch();
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [focusSearch]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const saved = JSON.parse(
          localStorage.getItem("stockpilot_recent_stocks") || "[]",
        );
        if (Array.isArray(saved)) setRecentStocks(saved.filter(isInstrument).slice(0, 6).map(item => ({...item,englishName:""})));
        const favorites = JSON.parse(
          localStorage.getItem("stockpilot_favorite_stocks_v1") || "[]",
        );
        if (Array.isArray(favorites)) setFavoriteStocks(favorites.filter(isInstrument).slice(0, 12).map(item => ({...item,englishName:""})));
      } catch {
        try { localStorage.removeItem("stockpilot_recent_stocks"); localStorage.removeItem("stockpilot_favorite_stocks_v1"); } catch { /* Storage is optional. */ }
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!confirmingOrder) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) setConfirmingOrder(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [busy, confirmingOrder]);

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  function finishSearchComposition(value: string) {
    if (!composingSearch.current) return;
    composingSearch.current = false;
    setSearchComposing(false);
    setSearchQuery(value);
    setSearching(Boolean(value.trim()));
  }

  useEffect(() => {
    const query = searchQuery.trim();
    if (!query || searchComposing) {
      return;
    }
    const controller = new AbortController();
    const request = ++searchRequest.current;
    const timer = window.setTimeout(async () => {
      try {
        const data = await requestJson<{items?: unknown[]; partial?: boolean; total?: number}>(
          `/api/trading/search?q=${encodeURIComponent(query)}&market=${searchMarket}&limit=20`,
          { signal: controller.signal, cache: "no-store" },
        );
        if (!controller.signal.aborted && request === searchRequest.current) {
          setSearchFailed(false);
          if (!data || !Array.isArray(data.items)) throw new Error("search unavailable");
          const valid = data.items.filter(isInstrument).filter(item => searchMarket === "ALL" || item.market === searchMarket);
          if (data.items.length && !valid.length) throw new Error("search scope mismatch");
          const partial = data.partial === true || valid.length !== data.items.length;
          setSearchCoverage({partial, total: typeof data.total === "number" && Number.isSafeInteger(data.total) && data.total >= valid.length ? data.total : valid.length});
          if (partial && !valid.length) setSearchFailed(true);
          setSearchResults(valid.map(item => ({
            ...item,
            englishName: "englishName" in item && typeof item.englishName === "string" ? item.englishName : "",
          })));
        }
      } catch {
        if (!controller.signal.aborted && request === searchRequest.current) {
          setSearchResults([]);
          setSearchCoverage({partial:false, total:0});
          setSearchFailed(true);
        }
      } finally {
        if (!controller.signal.aborted && request === searchRequest.current) setSearching(false);
      }
    }, 180);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [searchQuery, searchMarket, searchAttempt, searchComposing]);

  const quoteById = useMemo(
    () => new Map(quotes.map((item) => [item.id, item])),
    [quotes],
  );
  const snapshot = quoteById.get(selected);
  const quote = snapshot && `${snapshot.market}:${snapshot.exchange}:${snapshot.symbol}` === selected ? snapshot : undefined;
  const quoteBase = quote ? previousQuoteBase(quote) : null;
  const observedQuotes = useRef(quoteById);
  useEffect(() => { observedQuotes.current = quoteById; }, [quoteById]);
  const activeMarket: Market = selected.startsWith("US:") ? "US" : "KR";
  const activeExchange = selected.split(":")[1] || (activeMarket === "US" ? "NAS" : "KRX");
  const activeCurrency: Currency = activeMarket === "US" ? "USD" : "KRW";
  const activeSymbol = quote?.symbol ?? selected.split(":").at(-1) ?? "005930";
  const selectedName = quote?.name ?? (chosenInstrument?.id === selected ? chosenInstrument.name : activeSymbol);
  const favoriteIds = useMemo(
    () => new Set(favoriteStocks.map((item) => item.id)),
    [favoriteStocks],
  );
  // Keep verified list reads when moving between the watchlist and its sidebar.
  // The ticket still re-reads the selected instrument before an order.
  const [brokerQuotes, setBrokerQuotes] = useState<Record<string, BoardQuote>>({});
  const onBrokerQuote = useCallback((quote: BoardQuote) => {
    setBrokerQuotes(current => latestBoardQuote(current[quote.id], quote) === quote
      ? { ...current, [quote.id]: quote } : current);
  }, []);
  const favoriteItems = useMemo<WatchlistItem[]>(
    () =>
      favoriteStocks.map((item) => {
        // Check the source identity before combining it with saved metadata.
        const liveQuote = latestBoardQuote(boardQuote(quoteById.get(item.id), item), boardQuote(brokerQuotes[item.id], item));
        return {
          ...item,
          snapshot: liveQuote,
          price: liveQuote?.price,
          changePercent: liveQuote?.rateAvailable === false ? undefined : liveQuote?.changePercent,
          logoUrl: liveQuote?.logoUrl ?? item.logoUrl,
        };
      }),
    [favoriteStocks, quoteById, brokerQuotes],
  );
  const clockMs = clock?.getTime();
  const marketQuoteTimes = useMemo(() => {
    const latest = { ...bootstrapQuoteTimes };
    if (clockMs === undefined) return latest;
    for (const quote of quotes) {
      // Browser fallback rows must not be mistaken for a confirmed market record.
      if (quote.marketState === "CACHED") continue;
      const time = observedQuoteTime(quote.asOf, clockMs);
      const previous = latest[quote.market];
      if (time && (!previous || Date.parse(time) > Date.parse(previous))) {
        latest[quote.market] = time;
      }
    }
    return latest;
  }, [bootstrapQuoteTimes, clockMs, quotes]);
  const quoteObservedAt = quote?.asOf;
  const quoteAmount = quote ? money(quote.price, quote.currency) : "—";
  useEffect(() => {
    const update = () => setClock(new Date());
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, [quoteObservedAt]);
  const detailQuoteAsOf = clockMs === undefined ? null : observedQuoteTime(quoteObservedAt, clockMs);
  const quoteFreshness = (() => {
    if (!clockMs || !detailQuoteAsOf)
      return { label: quote && clockMs ? "조회 시각 미확인" : "기준 시각 확인 중", state: "waiting" };
    const isOlder = clockMs - Date.parse(detailQuoteAsOf) >= 60_000;
    if (isOlder || quote?.marketState === "CACHED" || /cached|cache|백업/i.test(quote?.source ?? ""))
      return { label: "이전 조회 시세", state: "stale" };
    return { label: "조회 시세", state: "fresh" };
  })();
  const detailQuoteIssue = quoteReadError?.id === selected ? quoteReadError : null;
  const detailQuoteFailed = Boolean(detailQuoteIssue && !quote);
  const orderAccountReady = accountState === "ready" && (!portfolio.authenticated || Boolean(me));
  const matchingPositions = portfolio.positions.filter(
    (position) =>
      position.symbol === activeSymbol && position.exchange === quote?.exchange,
  );
  const activePosition = matchingPositions.length === 1 &&
    matchingPositions[0].market === quote?.market && matchingPositions[0].currency === quote?.currency
    ? matchingPositions[0] : undefined;
  const activeProtections = portfolio.protections.filter(
    (plan) =>
      plan.status === "ACTIVE" &&
      plan.symbol === activeSymbol &&
      plan.exchange === quote?.exchange,
  );
  const sellCapacity =
    portfolio.authenticated && accountState === "ready" && accountUpdatedAt !== null &&
    expiredAccountAt !== accountUpdatedAt && quote?.symbol === activeSymbol && quote.exchange &&
    (activePosition !== undefined || matchingPositions.length === 0)
      ? confirmedSellCapacity(activePosition, portfolio.positionCoverageComplete)
      : null;
  const maxSellQuantity = sellCapacity
    ? Math.min(MAX_ORDER_SHARES, sellCapacity.availableQuantity)
    : 0;
  const sellCapacityIssue = !sellCapacity
    ? UNKNOWN_SELL_CAPACITY
    : sellCapacity.heldQuantity === 0
      ? `${selectedName} 보유 수량이 없어 매도할 수 없어요.`
      : sellCapacity.availableQuantity === 0
        ? "보유 수량이 대기 매도 또는 보호 설정에 묶여 있어요."
        : "";
  const fractionalSale = side === "SELL" && !Number.isInteger(maxSellQuantity);
  const { estimate, errors } = evaluateOrder({
    currency: activeCurrency, side, kind, quotePrice: quote?.price, quantity,
    limitPrice, triggerPrice, availableToSell: sellCapacity?.availableQuantity,
    fees: portfolio.orderFees,
  });
  const requestedQuantity = estimate?.quantity ?? 0;
  const sellIssue =
    side !== "SELL" || !portfolio.authenticated
      ? ""
      : sellCapacityIssue || (requestedQuantity > maxSellQuantity
          ? `한 번에 ${formatShares(maxSellQuantity)}까지 매도할 수 있어요.`
          : "");
  const estimatedPrice = estimate?.unitPrice;
  const balanceExpired = accountUpdatedAt !== null && expiredAccountAt === accountUpdatedAt;
  const buyCapacityKnown =
    portfolio.authenticated && accountState === "ready" && accountUpdatedAt !== null &&
    !balanceExpired && Boolean(quote);
  const maxBuyQuantity =
    estimate && buyCapacityKnown
      ? Math.min(MAX_ORDER_SHARES, Math.max(0, Math.floor(
          (portfolio.cash[activeCurrency] * 0.998) / estimate.unitPrice,
        )))
      : 0;
  const orderQuotePending = returnQuotePending === selected;
  const buyShortcutReady = buyCapacityKnown && orderAccountReady && !busy && !accountRefreshing;
  const orderInputReady = Boolean(estimate) && !sellIssue && !orderQuotePending;
  const projected = orderInputReady ? estimate : null;
  const grossLabel = projected
    ? Number.isInteger(projected.quantity) ? money(projected.gross, activeCurrency) : orderMoney(projected.gross, activeCurrency, 8)
    : "—";
  const quantityCeiling = side === "SELL" && sellCapacity ? maxSellQuantity : MAX_ORDER_SHARES;
  // A quote tick alone is not a new decision. Compare the price used by this
  // order type, not the timestamp or an unrelated market price for a limit.
  const currentTerms = JSON.stringify([
    me?.coders_id, quote?.id, quote?.currency, side, kind, requestedQuantity, estimatedPrice,
    accountState === "ready" && !balanceExpired, orderInputReady,
    estimate?.triggerPrice, estimate?.fee, estimate?.tax,
    side === "BUY" ? portfolio.cash[activeCurrency] : null,
    side === "SELL" ? sellCapacity?.heldQuantity : null,
    side === "SELL" ? sellCapacity?.availableQuantity : null,
  ]);
  const reviewChanged = confirmingOrder && !busy && reviewedTerms !== currentTerms;
  // Keep the review invalid even if a later tick returns to the old price.
  if (reviewChanged && reviewedTerms !== null) setReviewedTerms(null);
  const orderSafetyCount =
    Object.values(orderSafetyChecks).filter(Boolean).length;
  const orderSafetyReady = orderAccountReady && orderInputReady && !balanceExpired && !reviewChanged && orderSafetyCount === 4;
  const orderSafetyItems: Array<{
    key: keyof OrderSafetyChecks;
    label: string;
    detail: string;
    disabled?: boolean;
  }> = [
    {
      key: "simulation",
      label: "실제 증권계좌가 아닌 가상주문임을 확인했어요.",
      detail: "체결과 잔고는 StockPilot 내부 가상원장에만 기록됩니다.",
    },
    {
      key: "quote",
      label: "표시된 기준 가격과 주문 방식을 확인했어요.",
      detail: `${quoteFreshness.label} · ${ORDER_LABELS[kind]}`,
    },
    {
      key: "amount",
      label: "수량과 예상 주문금액을 확인했어요.",
      detail: projected ? `${formatShares(projected.quantity)} · ${grossLabel}` : "—",
    },
    {
      key: "inventory",
      label:
        side === "SELL"
          ? "보유 수량과 매도 가능 수량을 확인했어요."
          : "매수 주문이라 보유 수량 확인이 필요 없어요.",
      detail:
        side === "SELL"
          ? sellCapacity ? `보유 ${formatShares(sellCapacity.heldQuantity)} · 매도 가능 ${formatShares(sellCapacity.availableQuantity)}` : UNKNOWN_SELL_CAPACITY
          : "매수 주문 자동 확인",
      disabled: side !== "SELL",
    },
  ];
  const valuation = useMemo(() => terminalValuationStatus(portfolio.positions, portfolio.estimatedPositions), [portfolio.positions, portfolio.estimatedPositions]);
  const positionValues = useMemo(
    () =>
      portfolio.positions.reduce(
        (sum, position) => {
          const price =
            position.currentPrice ??
            quotes.find(
              (item) =>
                item.symbol === position.symbol &&
                item.exchange === position.exchange,
            )?.price ??
            position.averagePrice;
          sum[position.currency] += position.quantity * price;
          return sum;
        },
        { KRW: 0, USD: 0 } as Record<Currency, number>,
      ),
    [portfolio.positions, quotes],
  );
  const performance = useMemo(
    () =>
      portfolio.positions.reduce(
        (sum, position) => {
          sum[position.currency] += position.profit ?? 0;
          return sum;
        },
        { KRW: 0, USD: 0 } as Record<Currency, number>,
      ),
    [portfolio.positions],
  );
  const marketPulse = useMemo(() => {
    const topQuotes = quotes.filter((item) => item.isTop);
    const sorted = [...topQuotes].sort(
      (a, b) => b.changePercent - a.changePercent,
    );
    const riser = sorted[0] ?? null;
    const faller = sorted.at(-1) ?? null;
    const average =
      topQuotes.length > 0
        ? topQuotes.reduce((sum, item) => sum + item.changePercent, 0) /
          topQuotes.length
        : 0;
    const risingCount = topQuotes.filter(
      (item) => item.changePercent > 0,
    ).length;
    return {
      average,
      faller,
      risingCount,
      total: topQuotes.length,
      riser,
    };
  }, [quotes]);
  const portfolioCheck = useMemo(() => {
    const invested = {
      KRW: positionValues.KRW,
      USD: positionValues.USD,
    } satisfies Record<Currency, number>;
    const {largest,concentration,protectionCoverage,cashRatio} = portfolioRisk(portfolio.positions,portfolio.cash,portfolio.protections);
    const winners = portfolio.positions.filter(
      (position) => position.profit > 0,
    ).length;
    const losers = portfolio.positions.filter(
      (position) => position.profit < 0,
    ).length;
    const notices: string[] = [];
    const stressLoss = {
      KRW: invested.KRW * (stressMove / 100),
      USD: invested.USD * (stressMove / 100),
    } satisfies Record<Currency, number>;
    if (!portfolio.authenticated) {
      notices.push("Google로 로그인하면 내 보유 종목 기준 체크업이 표시돼요.");
    } else if (valuation.count > 0) {
      notices.push(`시세 미확인 ${valuation.count}종목이 있어 비중·손익 균형과 보호 범위 안내를 잠시 보류해요. 보유 주식의 평가 기준을 확인해 주세요.`);
    } else if (portfolio.positions.length === 0) {
      notices.push("아직 보유 종목이 없어 현금 중심의 안정 상태예요.");
    } else {
      if (concentration >= 55 && largest) {
        notices.push(
          `${largest.name}의 ${largest.currency==="KRW"?"원화":"달러"} 자산 내 비중이 ${concentration.toFixed(0)}%예요.`,
        );
      }
      const activeCashRatios = [cashRatio.KRW,cashRatio.USD].filter((ratio):ratio is number=>ratio!==null);
      if (activeCashRatios.some(ratio=>ratio<8)) {
        notices.push("현금 비중이 낮은 통화가 있어요. 추가 주문 전에 주문 가능 금액을 확인해 주세요.");
      } else if (activeCashRatios.length>0&&activeCashRatios.every(ratio=>ratio>80)) {
        notices.push("현금 비중이 높아 아직 시장 노출이 작은 편이에요.");
      }
      if (losers > winners && losers > 0) {
        notices.push(
          "손실 중인 종목이 더 많아 손절·목표가 알림을 점검해 보세요.",
        );
      }
      for (const currency of ["KRW","USD"] as const) {
        const coverage=protectionCoverage[currency];
        if(coverage!==null&&coverage<25) notices.push(`${currency==="KRW"?"원화":"달러"} 보유 주식의 익절·손절 보호 범위는 ${coverage.toFixed(0)}%예요.`);
      }
      if (!notices.length) {
        notices.push("현금, 보유 비중, 손익 균형이 무난한 상태예요.");
      }
    }
    return {
      cashRatio,
      concentration,
      largest,
      losers,
      notices: notices.slice(0, 3),
      positionCount: portfolio.positions.length,
      protectionCoverage,
      stressLoss,
      winners,
    };
  }, [
    portfolio.authenticated,
    portfolio.cash,
    portfolio.positions,
    portfolio.protections,
    positionValues,
    stressMove,
    valuation.count,
  ]);

  const rememberStock = useCallback((item: SearchItem) => {
    setRecentStocks((current) => {
      const next = [
        item,
        ...current.filter(
          (entry) =>
            !(
              entry.symbol === item.symbol &&
              entry.exchange === item.exchange &&
              entry.market === item.market
            ),
        ),
      ].slice(0, 6);
      try { localStorage.setItem("stockpilot_recent_stocks", JSON.stringify(next)); } catch { /* Recent items still work in memory. */ }
      return next;
    });
  }, []);

  const loadQuote = useCallback((item: SearchItem) => {
    const key = `${item.market}:${item.exchange}:${item.symbol}`;
    const cached = quoteRequestCache.current.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.request;
    quoteRequestCache.current.delete(key);
    const request = requestJson<Quote>(
      `/api/trading/quote?symbol=${encodeURIComponent(item.symbol)}&market=${item.market}&exchange=${item.exchange}`,
      { cache: "no-store" },
    )
      .then((data) => {
        if (!isValidQuote(data) || data.id !== key || data.symbol !== item.symbol || data.market !== item.market || data.exchange !== item.exchange)
          throw new Error("선택한 종목의 시세를 확인하지 못했어요.");
        const entry = quoteRequestCache.current.get(key);
        if (entry?.request === request) entry.expiresAt = Date.now() + 5_000;
        return data as Quote;
      })
      .catch((error) => {
        if (quoteRequestCache.current.get(key)?.request === request) quoteRequestCache.current.delete(key);
        throw error;
      });
    // Share the whole in-flight read, even if it runs longer than the
    // completed-result handoff. Bound the map during long browsing sessions.
    for (const [id, entry] of quoteRequestCache.current) {
      if (entry.expiresAt <= Date.now()) quoteRequestCache.current.delete(id);
    }
    quoteRequestCache.current.set(key, { expiresAt: Infinity, request });
    return request;
  }, []);
  const readInstrumentQuote = useCallback(async (item: SearchItem, request: number) => {
    setQuoteReadError(null);
    try {
      const incoming = await loadQuote(item);
      if (request !== selectionRequest.current) return;
      const visible = observedQuotes.current.get(item.id);
      const data = visible ? mergeQuoteSnapshots([visible], [incoming])[0] : incoming;
      setQuotes(current => mergeQuoteSnapshots(current, [data]));
      // The ticket may already have a price entered while the quote was loading.
      if (!orderPriceEdited.current.limit) setLimitPrice(current => current || String(data.price));
      if (!orderPriceEdited.current.trigger) setTriggerPrice(current => current || String(data.price));
      setReturnQuotePending(previous => previous === item.id ? null : previous);
      return data;
    } catch {
      if (request === selectionRequest.current) {
        setQuoteReadError({id: item.id, message: "이 종목의 시세를 불러오지 못했어요. 다시 조회하거나 다른 종목을 선택해 주세요."});
      }
    }
  }, [loadQuote]);

  async function refreshSelectedQuote() {
    if (refreshingQuote === selected) return;
    const item = readTerminalRoute(location.search, location.hash).instrument ??
      (chosenInstrument?.id === selected ? chosenInstrument : quote && { ...quote, englishName: "" });
    if (!item || item.id !== selected) return;
    const entry = quoteRequestCache.current.get(selected);
    if (entry && Number.isFinite(entry.expiresAt)) quoteRequestCache.current.delete(selected);
    setRefreshingQuote(selected);
    try {
      const fresh = await readInstrumentQuote(item, ++selectionRequest.current);
      if (fresh) setOrderResult(previous => previous?.staleQuote === item.id ? { ...previous, staleQuote: undefined } : previous);
    }
    finally { setRefreshingQuote(current => current === item.id ? null : current); }
  }

  useEffect(() => {
    const requests = selectionRequest;
    const restoreInstrument = () => {
      // Back/forward also cancels a quote selection that has not finished yet.
      const request = ++requests.current;
      setSearching(false);
      setConfirmingOrder(false);
      const {instrument} = readTerminalRoute(location.search, location.hash);
      if (!instrument) return;
      const {id} = instrument;
      if (selectedIdentity.current !== id) activateInstrument(id);
      if (location.hash === "#order-ticket") {
        if (window.matchMedia("(max-width:1023px)").matches) setMobileOrderOpen(true);
        // Only a navigation marker is returned from login. The page's initial
        // no-store portfolio read and this quote must both succeed before review.
        const url = new URL(location.href);
        if (url.searchParams.get("reviewOrder") === "1") {
          url.searchParams.delete("reviewOrder");
          history.replaceState(history.state, "", url);
          quoteRequestCache.current.delete(id);
          setReturnQuotePending(id);
          setReturnedToOrder(id);
        }
      }
      void readInstrumentQuote(instrument, request);
    };
    restoreInstrument();
    const entry = readTerminalRoute(location.search, location.hash);
    if (entry.instrument) startDetailReads(entry.instrument, location.hash !== "#investor-tools");
    window.addEventListener("popstate", restoreInstrument);
    window.addEventListener("hashchange", restoreInstrument);
    return () => {
      requests.current++;
      window.removeEventListener("popstate", restoreInstrument);
      window.removeEventListener("hashchange", restoreInstrument);
    };
  }, [activateInstrument, readInstrumentQuote]);

  const toggleFavorite = useCallback(
    async (item: SearchItem) => {
      const exists = favoriteStocks.some((entry) => entry.id === item.id);
      if(cloudFavorites.authenticated!==false){
        if(cloudFavorites.authenticated===null){notify("저장 계정을 확인하고 있어요. 잠시 후 다시 눌러 주세요.");return;}
        const success=await cloudFavorites.save(item.id,exists?null:item);
        if(success) notify(exists?`${item.name}을 관심종목에서 제거했어요.`:`${item.name}을 관심종목에 추가했어요.`);
        else notify("저장 상태를 확인하지 못했어요. 관심종목의 다시 조회를 눌러 확인해 주세요.");
        return;
      }
      if (!exists && favoriteStocks.length >= 12) {
        notify("관심종목은 최대 12개까지 저장할 수 있어요. 기존 종목을 해제한 뒤 추가해 주세요.");
        return;
      }
      const next = exists
        ? favoriteStocks.filter((entry) => entry.id !== item.id)
        : [item, ...favoriteStocks].slice(0, 12);
      setFavoriteStocks(next);
      try {
        localStorage.setItem(
          "stockpilot_favorite_stocks_v1",
          JSON.stringify(next),
        );
      } catch {
        // The watchlist still works for this session when storage is unavailable.
      }
      notify(
        exists
          ? `${item.name}을 관심종목에서 제거했어요.`
          : `${item.name}을 관심종목에 추가했어요.`,
      );
    },
    [favoriteStocks, notify, cloudFavorites],
  );

  async function chooseSearchResult(item: SearchItem) {
    const url = terminalDetailUrl(location.href, item);
    if (!isInstrument(item) || readTerminalRoute(url.search, url.hash).instrument?.id !== item.id ||
        item.id !== `${item.market}:${item.exchange}:${item.symbol}`) {
      notify("종목 정보를 확인하지 못했어요. 다시 검색해 주세요.");
      return;
    }
    const request = ++selectionRequest.current;
    const fromWatch = location.hash === "#favorite-board-title";
    setSearching(false);
    setDetailTab("RESEARCH");
    setDetailFromWatch(fromWatch);
    setChosenInstrument(item);
    activateInstrument(item.id);
    setWorkspaceView("DETAIL", item.id);
    history.pushState({ stockpilotView: "DETAIL", stockpilotReturn: fromWatch ? "WATCH" : "MARKET" }, "", url);
    requestAnimationFrame(() => {
      if (request !== selectionRequest.current) return;
      window.scrollTo(0, 0);
      document.getElementById("market-content")?.focus({ preventScroll: true });
    });
    const quoteRequest = readInstrumentQuote(item, request);
    startDetailReads(item, true);
    const data = await quoteRequest;
    if (data && request === selectionRequest.current) {
      rememberStock({
        id: data.id, symbol: data.symbol, name: data.name, englishName: item.englishName || "",
        market: data.market, currency: data.currency, exchange: data.exchange, logoUrl: data.logoUrl,
      });
    }
  }

  function searchListedInstruments() {
    const current = readMarketBrowse();
    const market = searchMarket === "ALL" ? parseMarketBrowse(current).market : searchMarket;
    navigateMarketBrowse(embeddedDirectoryHref({
      ...embeddedDirectoryCriteria(current), market, exchange: "ALL", q: searchQuery.trim(), page: 1,
    }));
    // The active input changes on the next commit. Context and results stay
    // in the linked URL, while the original quick-search query is untouched.
    requestAnimationFrame(() => focusMarketInput());
  }

  async function logout() {
    try {
      await requestJson("/api/auth/logout", { method: "POST", credentials: "include" });
      location.href = "/";
    } catch { notify("로그아웃을 확인하지 못했어요. 연결을 확인하고 다시 시도해 주세요."); }
  }

  async function cancelOrder(orderId: string) {
    if (!me) { notify("계정을 확인한 뒤 취소해 주세요."); return; }
    if (accountActionLock.current || orderLock.current) return;
    accountActionLock.current = true;
    setBusy(true);
    try {
      const receipt = await requestJson<{ id?: unknown; status?: unknown } | null>(`/api/trading/orders/${orderId}`, {
        method: "DELETE",
        credentials: "include",
        headers: { "X-StockPilot-Owner": me.coders_id },
      });
      if (receipt?.id !== orderId || receipt.status !== "CANCELED") {
        throw new ApiRequestError("취소 응답을 확인하지 못했어요.", 200, true);
      }
      notify("대기 중인 모의주문을 취소했어요.");
      if (orderResult?.id === orderId) setOrderResult({ id: orderId, kind: "success", message: "모의주문이 취소됐어요." });
      await refreshAfterReservationChange();
    } catch (error) {
      if (sessionChanged(error)) return onSessionChange();
      const unknown = error instanceof ApiRequestError && error.uncertain;
      if (unknown || error instanceof ApiRequestError && error.status === 409) void refreshAfterReservationChange();
      const message = unknown ? "취소 응답을 확인하지 못했어요. 매매 기록에서 주문 상태를 확인해 주세요."
        : error instanceof Error ? error.message : "주문 상태를 확인해 주세요.";
      if (!pendingOrder.current) setOrderResult({kind:"error",message});
      notify(message);
    } finally {
      accountActionLock.current = false;
      setBusy(false);
    }
  }

  async function createProtection(event: FormEvent) {
    event.preventDefault();
    if (!me) { notify("계정을 확인한 뒤 보호 설정을 등록해 주세요."); return; }
    if (!portfolio.authenticated || !quote || !activePosition) return;
    if (accountActionLock.current || orderLock.current || pendingOrder.current) return;
    if (accountState !== "ready" || orderBalanceExpired(accountLastSuccess.current)) { notify("잔고를 다시 확인한 뒤 보호 주문을 설정해 주세요."); void refreshPortfolio(); return; }
    const takeProfit = Number(takeProfitPrice);
    const stopLoss = Number(stopLossPrice);
    const protectedQuantity = Number(protectionQuantity);
    const protectionIssue = priceIssue(takeProfitPrice, activeCurrency, "익절 가격") ||
      priceIssue(stopLossPrice, activeCurrency, "손절 가격");
    if (protectionIssue || !Number.isInteger(protectedQuantity) || protectedQuantity <= 0) {
      notify(protectionIssue || "보호 수량은 1주 단위로 입력해 주세요.");
      return;
    }
    if (sellCapacityIssue || protectedQuantity > maxSellQuantity) {
      notify(sellCapacityIssue || `한 번에 ${formatShares(maxSellQuantity)}까지 보호할 수 있어요.`);
      return;
    }
    if (
      takeProfit <= quote.price ||
      stopLoss >= quote.price ||
      stopLoss >= takeProfit
    ) {
      notify("익절은 현재가보다 높게, 손절은 현재가보다 낮게 입력해 주세요.");
      return;
    }
    accountActionLock.current = true;
    setBusy(true);
    try {
      await requestJson("/api/trading/protections", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-StockPilot-Owner": me.coders_id },
        body: JSON.stringify({
          symbol: activeSymbol,
          market: quote.market,
          exchange: quote.exchange,
          quantity: protectedQuantity,
          takeProfitPrice: takeProfit,
          stopLossPrice: stopLoss,
        }),
      });
      notify(
        `${selectedName} ${protectedQuantity}주에 익절·손절 보호를 설정했어요.`,
      );
      setTakeProfitPrice("");
      setStopLossPrice("");
      await refreshAfterReservationChange();
    } catch (error) {
      if (sessionChanged(error)) return onSessionChange();
      if (error instanceof ApiRequestError && error.uncertain) void refreshAfterReservationChange();
      setOrderResult({kind:"error",message:error instanceof ApiRequestError && error.uncertain ? "보호 설정 응답을 확인하지 못했어요. 해당 종목의 익절·손절 목록을 먼저 확인해 주세요. 자동으로 다시 등록하지 않아요." : error instanceof Error ? error.message : "보호 설정을 확인해 주세요."});
      notify(
        error instanceof Error ? error.message : "잠시 후 다시 시도해 주세요.",
      );
    } finally {
      accountActionLock.current = false;
      setBusy(false);
    }
  }

  async function cancelProtection(planId: string) {
    if (!me) { notify("계정을 확인한 뒤 취소해 주세요."); return; }
    if (accountActionLock.current || orderLock.current) return;
    accountActionLock.current = true;
    setBusy(true);
    try {
      await requestJson(`/api/trading/protections/${planId}`, {
        method: "DELETE",
        credentials: "include",
        headers: { "X-StockPilot-Owner": me.coders_id },
      });
      notify("익절·손절 보호 설정을 취소했어요.");
      await refreshAfterReservationChange();
    } catch (error) {
      if (sessionChanged(error)) return onSessionChange();
      if (error instanceof ApiRequestError && error.uncertain) void refreshAfterReservationChange();
      if (!pendingOrder.current) setOrderResult({kind:"error",message:error instanceof ApiRequestError && error.uncertain ? "보호 설정 취소 응답을 확인하지 못했어요. 해당 종목의 익절·손절 목록에서 상태를 확인해 주세요." : error instanceof Error ? error.message : "보호 설정을 확인해 주세요."});
      notify(
        error instanceof Error ? error.message : "잠시 후 다시 시도해 주세요.",
      );
    } finally {
      accountActionLock.current = false;
      setBusy(false);
    }
  }

  function setQuickQuantity(percent: number) {
    if (!estimate || orderQuotePending) return;
    if (side === "BUY") {
      if (!buyShortcutReady || accountRequest.current || accountLastSuccess.current !== accountUpdatedAt) return;
      if (orderBalanceExpired(accountLastSuccess.current)) {
        setExpiredAccountAt(accountUpdatedAt);
        void refreshPortfolio();
        return;
      }
    }
    const maximum = side === "SELL" ? maxSellQuantity : maxBuyQuantity;
    const next = percent === 100 ? maximum : Math.floor(maximum * percent / 100);
    if (next > 0) setQuantity(String(next));
  }

  function reviewOrder(event: FormEvent) {
    event.preventDefault();
    if (!orderAccountReady || !quote || !orderInputReady || busy) return;
    if (!portfolio.authenticated) {
      const target = terminalDetailUrl(location.href, quote);
      target.searchParams.set("reviewOrder", "1");
      target.hash = "order-ticket";
      window.location.assign(`/api/auth/google/login?return_to=${encodeURIComponent(target.pathname + target.search + target.hash)}`);
      return;
    }
    if (pendingOrder.current) { notify("이전 주문의 처리 결과를 먼저 확인해 주세요."); return; }
    if (accountState !== "ready" || orderBalanceExpired(accountLastSuccess.current)) { notify("잔고를 다시 확인한 뒤 주문해 주세요."); void refreshPortfolio(); return; }
    setOrderSafetyChecks({
      simulation: false,
      quote: false,
      amount: false,
      inventory: side === "SELL" ? false : true,
    });
    setReviewedTerms(currentTerms);
    setConfirmingOrder(true);
  }

  function clearPendingOrder() {
    pendingOrder.current = null;
    setPendingRetryAvailable(false);
    try { sessionStorage.removeItem("stockpilot_pending_order_v1"); } catch { /* Storage is optional. */ }
  }

  function showReceipt(data: OrderReceipt, name: string) {
    const result = describeOrderReceipt(data, name, money);
    if (data.status === "FILLED") {
      const [, pendingExchange, pendingSymbol] = pendingOrder.current?.instrument?.split(":") ?? [];
      const symbol = data.symbol ?? pendingSymbol;
      const exchange = data.exchange ?? pendingExchange;
      if (symbol && exchange) {
        const market = data.currency === "KRW" ? "KR" : "US";
        const params = new URLSearchParams({ view: "detail", market, exchange, symbol });
        if (readTerminalRoute(params.toString(), "").instrument) {
          result.reviewURL = `/?${params}#instrument-review`;
        }
      }
    }
    if (data.riskCode === "STALE_MARKET_DATA") result.staleQuote = pendingOrder.current?.instrument;
    clearPendingOrder();
    setOrderResult(result);
    // Announce once in the persistent receipt; rejection details can also
    // contain private quantities.
    void refreshAfterReservationChange();
  }

  async function checkPendingOrder() {
    const pending = pendingOrder.current;
    if (!pending || orderLock.current) return;
    if (pending.owner !== me?.coders_id) return onSessionChange();
    orderLock.current = true;
    setCheckingOrder(true);
    try {
      const data = await requestJson<unknown>(`/api/trading/orders/request/${encodeURIComponent(pending.key)}`,{
        credentials:"include", cache:"no-store", headers: { "X-StockPilot-Owner": pending.owner },
      });
      if (!isOrderReceipt(data)) throw new Error("처리 결과 형식 확인 실패");
      showReceipt(data,pending.name);
    } catch (error) {
      if (sessionChanged(error)) return onSessionChange();
      setOrderResult({kind:"uncertain",message:error instanceof ApiRequestError && error.status === 404
        ? "아직 저장된 결과가 없어요. 처리 중일 수 있으니 잠시 후 다시 조회해 주세요."
        : "주문 결과를 확인하지 못했어요. 연결을 확인하고 다시 조회해 주세요. 새 주문은 자동으로 보내지 않아요."});
    } finally { orderLock.current = false; setCheckingOrder(false); }
  }

  async function placeOrder(retry = false) {
    if (orderLock.current || accountActionLock.current) return;
    if (!portfolio.authenticated || !me) { notify("주문할 계정을 다시 확인해 주세요."); return; }
    if (!retry && !orderSafetyReady) {
      notify("주문 전 확인 항목을 모두 체크해 주세요.");
      return;
    }
    if (accountState !== "ready" || orderBalanceExpired(accountLastSuccess.current)) { notify("잔고를 다시 확인한 뒤 주문해 주세요."); void refreshPortfolio(); return; }
    if (retry && (!pendingOrder.current?.body || pendingOrder.current.owner !== me.coders_id)) return;
    if (!retry && (pendingOrder.current || !quote || !estimate || !orderInputReady)) return;
    const attempt = retry ? pendingOrder.current! : {
      key:crypto.randomUUID(),name:selectedName,owner:me.coders_id,instrument:selected,
      body: JSON.stringify({
        symbol: activeSymbol, market: quote!.market, exchange: quote!.exchange, side, orderType: kind,
        quantity: estimate!.quantity, limitPrice: estimate!.limitPrice, triggerPrice: estimate!.triggerPrice,
      }),
    };
    pendingOrder.current = attempt;
    setPendingRetryAvailable(true);
    try { if (attempt.owner) sessionStorage.setItem("stockpilot_pending_order_v1",JSON.stringify({key:attempt.key,owner:attempt.owner})); } catch { /* Query recovery remains available in this tab. */ }
    orderLock.current = true;
    setBusy(true);
    setCheckingOrder(true);
    try {
      // A manual retry uses the original frozen payload AND the original key.
      // Reconnection and background polling only read; they never resend.
      const data = await requestJson<unknown>("/api/trading/orders", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": attempt.key,
          "X-StockPilot-Owner": attempt.owner,
        },
        body: attempt.body,
      },20_000);
      if (!isOrderReceipt(data)) throw new ApiRequestError("주문 응답을 확인하지 못했어요.",200,true);
      showReceipt(data,attempt.name);
    } catch (error) {
      if (sessionChanged(error)) return onSessionChange();
      if (error instanceof ApiRequestError && isOrderReceipt(error.payload)) showReceipt(error.payload,attempt.name);
      // A rejected retry cannot disprove an earlier successful submission.
      else if (!retry && error instanceof ApiRequestError && !error.uncertain) {
        clearPendingOrder();
        setOrderResult({kind:"error",message:error.message});
      } else setOrderResult({kind:"uncertain",message:"주문 응답을 확인하지 못했어요. 접수됐을 수도 있으니 처리 결과를 먼저 조회해 주세요. 같은 주문을 자동으로 다시 보내지 않아요."});
    } finally {
      orderLock.current = false;
      setBusy(false);
      setCheckingOrder(false);
      setConfirmingOrder(false);
      setMobileOrderOpen(false);
      requestAnimationFrame(() => {
        document.getElementById("order-ticket")?.scrollTo({ top: 0, behavior: "instant" });
        window.scrollTo({ top: 0, behavior: "instant" });
        document.querySelector<HTMLElement>(".release-order-result")?.focus({ preventScroll: true });
      });
    }
  }

  const hasConfirmedAccount = accountUpdatedAt !== null;
  const hasKnownHoldings = hasConfirmedAccount && portfolio.authenticated;
  const holdingsIncomplete = hasKnownHoldings && portfolio.positionCoverageComplete === false;
  const holdingsReadState = accountState === "ready"
    ? portfolio.authenticated ? "ready" : "guest"
    : hasKnownHoldings ? "previous" : accountState === "loading" ? "loading" : "unavailable";
  const hasVisibleBalance = workspaceView === "MARKET" || workspaceView === "ASSETS";
  const feedConnected = socketConnected && providerConnected;
  const accountReadNotice = !hasVisibleBalance && workspaceView !== "WATCH" && accountState !== "ready" ? (
    <section className={`release-account-status is-${accountState}${workspaceView === "DETAIL" ? " detail-order-recovery" : ""}`} aria-label="잔고 조회 상태">
      <div>
        <b>{accountState === "loading" ? "계좌를 확인하고 있어요" : "잔고를 다시 확인해 주세요"}</b>
        <p>{accountState === "loading" ? "잔고 확인 후 주문할 수 있어요." : accountUpdatedAt ? "이전 잔고예요. 다시 확인할 때까지 주문할 수 없어요." : "잔고를 확인해야 주문할 수 있어요."}</p>
        {accountUpdatedAt ? <small>마지막 확인 · {new Date(accountUpdatedAt).toLocaleTimeString("ko-KR")}</small> : null}
      </div>
      <button type="button" disabled={accountRefreshing} onClick={() => void refreshPortfolio()}>
        <RefreshCw size={16} className={accountRefreshing ? "spin" : ""} aria-hidden="true" />
        {accountRefreshing ? "확인 중" : "잔고 다시 확인"}
      </button>
    </section>
  ) : null;
  const marketIndex = (
    <div id="market-indices" className="workspace-index">
      <MarketIndexChart
        key={browseMarket}
        market={browseMarket}
        initialData={isUS ? null : bootstrapKospi}
        getLatestSnapshot={isUS ? undefined : getLatestKospiSnapshot}
        onSnapshot={isUS ? undefined : rememberKospiSnapshot}
        compactOnMobile={workspaceView === "MARKET"}
      />
    </div>
  );
  const marketOverview = (
      <section
        className="summary workspace-summary"
        id="market-overview"
        aria-label="시장과 내 투자 요약"
      >
        <article className="balance-card">
          <div className="card-title">
            <span className="balance-heading">
              <Wallet size={17} aria-hidden="true" />
              {!hasConfirmedAccount ? "모의투자 자산" : holdingsIncomplete ? "모의 주문 가능 금액" : portfolio.authenticated ? "내 모의투자 자산" : "시작 연습 자금"}
            </span>
            {hasConfirmedAccount ? <small>{!portfolio.authenticated ? "로그인 후 모의계좌에서 사용" : `${primaryUnit} ${holdingsIncomplete ? "현금" : valuation[primaryCurrency] ? "참고 평가액" : "평가액"} · ${otherUnit} 별도`}</small> : null}
            {workspaceView === "MARKET" ? <a className="balance-account-link" href="#holdings" aria-label="내 자산 보기"><ArrowUpRight size={18} aria-hidden="true"/></a> : null}
          </div>
          {hasConfirmedAccount ? <>
          <strong className="private-value">
            {money(!portfolio.authenticated || holdingsIncomplete ? portfolio.cash[primaryCurrency] : portfolio.cash[primaryCurrency] + positionValues[primaryCurrency], primaryCurrency)}
          </strong>
            {portfolio.authenticated && workspaceView === "MARKET" ? <details className="balance-mobile-disclosure"><summary>주문 가능 금액<ChevronDown size={14} aria-hidden="true"/></summary><div><span>원화<b className="private-value">{money(portfolio.cash.KRW,"KRW")}</b></span><span>달러<b className="private-value">{money(portfolio.cash.USD,"USD")}</b></span></div></details> : null}
          {portfolio.authenticated ? (
          <div className="balance-detail">
            <span>
              원화 주문 가능{" "}
              <b className="private-value">
                {money(portfolio.cash.KRW, "KRW")}
              </b>
            </span>
            <span>
              달러 주문 가능{" "}
              <b className="private-value">
                {money(portfolio.cash.USD, "USD")}
              </b>
            </span>
            <span>
              국내 평가손익{" "}
              <b
                  className={`private-value ${holdingsIncomplete || valuation.KRW ? "" : performance.KRW >= 0 ? "up" : "down"}`}
              >
                {holdingsIncomplete ? "보유 종목 확인 필요" : valuation.KRW ? "시세 확인 필요" : money(performance.KRW, "KRW")}
              </b>
            </span>
            <span>
              미국 평가손익{" "}
              <b
                  className={`private-value ${holdingsIncomplete || valuation.USD ? "" : performance.USD >= 0 ? "up" : "down"}`}
              >
                {holdingsIncomplete ? "보유 종목 확인 필요" : valuation.USD ? "시세 확인 필요" : money(performance.USD, "USD")}
              </b>
            </span>
          </div>
          ) : <p className="starting-funds">{otherUnit} 시작 자금 <b className="private-value">{isUS ? money(portfolio.cash.KRW,"KRW") : money(portfolio.cash.USD,"USD")}</b><br/>내 주문 가능액은 로그인 후 확인할 수 있어요.</p>}
          {holdingsIncomplete ? <p className="balance-coverage-note">보유 종목이 일부 누락돼 주문 가능 금액만 표시해요.</p> :
            portfolio.authenticated && <ValuationNotice count={valuation.count} refreshing={accountRefreshing}
              onRefresh={accountState === "ready" ? refreshPortfolio : undefined} />}
          </> : null}
          {accountState !== "ready" ? (
            <div className="workspace-balance-status">
              <div role="status">
                <b>{accountState === "loading" ? "잔고 확인 중" : hasConfirmedAccount ? "마지막으로 확인한 잔고" : "잔고를 확인하지 못했어요"}</b>
                {accountUpdatedAt !== null ? <small>{marketTimeFormat.format(new Date(accountUpdatedAt))} · 한국시간</small> : null}
              </div>
              {accountState === "error" ? (
                <button type="button" disabled={accountRefreshing} onClick={() => void refreshPortfolio()}>
                  {accountRefreshing ? "확인 중" : "다시 확인"}
                </button>
              ) : null}
            </div>
          ) : null}
        </article>
      </section>
  );
  const marketCheckup = (
    <>
        <details className="advanced-checkup">
          <summary>
            <span>
              <Gauge size={17} />
              <b>고급 투자 체크업</b>
              <small>시장 강도·포트폴리오 집중도·급락 스트레스 테스트</small>
            </span>
            <ChevronRight size={18} />
          </summary>
          <section className="insight-grid" aria-label="시장과 내 투자 체크업">
            <article className="pulse-card">
              <div className="insight-title">
                <span>
                  <BarChart3 size={16} /> 오늘의 시장 요약
                </span>
                <small>
                  {marketPulse.total
                    ? `${marketPulse.total}개 주요 종목 기준`
                    : "시세 수신 대기"}
                </small>
              </div>
              <strong className={marketPulse.total ? (marketPulse.average >= 0 ? "up" : "down") : undefined}>
                {marketPulse.total ? percentText(marketPulse.average) : "—"}
              </strong>
              <p>
                {marketPulse.total ? `주요 종목 중 ${marketPulse.risingCount}개가 상승 중이에요. ` : null}
                {marketPulse.riser && marketPulse.faller
                  ? ` 강한 종목은 ${marketPulse.riser.name}, 약한 종목은 ${marketPulse.faller.name}입니다.`
                  : " 시세가 들어오면 상승·하락 종목을 자동으로 요약해요."}
              </p>
              <div className="pulse-movers">
                <span>
                  <small>상승 선두</small>
                  <b>{marketPulse.riser ? marketPulse.riser.name : "—"}</b>
                  <em className="up">
                    {marketPulse.riser
                      ? percentText(marketPulse.riser.changePercent)
                      : "—"}
                  </em>
                </span>
                <span>
                  <small>하락 선두</small>
                  <b>{marketPulse.faller ? marketPulse.faller.name : "—"}</b>
                  <em className="down">
                    {marketPulse.faller
                      ? percentText(marketPulse.faller.changePercent)
                      : "—"}
                  </em>
                </span>
              </div>
            </article>

            <article className="checkup-card">
              <div className="insight-title">
                <span>
                  <Gauge size={16} /> 내 투자 체크업
                </span>
                <small>{!hasKnownHoldings || holdingsIncomplete ? "보유 내역 미확인" : `${portfolioCheck.positionCount}개 보유 종목`}</small>
              </div>
              {!hasKnownHoldings || holdingsIncomplete ? <p className="checkup-currency-note" role="status">
                {!portfolio.authenticated && hasConfirmedAccount ? "로그인하면 내 보유 종목 기준 체크업을 볼 수 있어요." : "보유 내역이 모두 확인되면 비중과 예상 변동을 볼 수 있어요."}
              </p> : <>
              <div className="checkup-metrics">
                <span>
                  <small>원화 현금</small>
                  <b>{valuation.count || portfolioCheck.cashRatio.KRW===null?"—":portfolioCheck.cashRatio.KRW.toFixed(0)+"%"}</b>
                </span>
                <span>
                  <small>달러 현금</small>
                  <b>{valuation.count || portfolioCheck.cashRatio.USD===null?"—":portfolioCheck.cashRatio.USD.toFixed(0)+"%"}</b>
                </span>
                <span>
                  <small>최대 비중</small>
                  <b>{valuation.count ? "—" : portfolioCheck.concentration.toFixed(0)+"%"}</b>
                </span>
                <span>
                  <small>손익 종목</small>
                  <b>
                    {valuation.count ? "—" : `${portfolioCheck.winners}/${portfolioCheck.losers}`}
                  </b>
                </span>
                <span>
                  <small>원화 보호 범위</small>
                  <b>{valuation.count || portfolioCheck.protectionCoverage.KRW===null?"—":portfolioCheck.protectionCoverage.KRW.toFixed(0)+"%"}</b>
                </span>
                <span>
                  <small>달러 보호 범위</small>
                  <b>{valuation.count || portfolioCheck.protectionCoverage.USD===null?"—":portfolioCheck.protectionCoverage.USD.toFixed(0)+"%"}</b>
                </span>
              </div>
              <p className="checkup-currency-note">최대 비중과 보호 범위는 같은 통화 안에서 계산해요.</p>
              <div className="checkup-advice">
                <PieChart size={16} />
                <div>
                  {portfolioCheck.notices.map((notice) => (
                    <p key={notice}>{notice}</p>
                  ))}
                </div>
              </div>
              <div className="stress-test">
                <div className="stress-head">
                  <span>
                    <BrainCircuit size={15} /> 급락 스트레스 테스트
                  </span>
                  <div>
                    {[-1, -3, -5, -10].map((move) => (
                      <button
                        className={stressMove === move ? "active" : ""}
                        key={move}
                        onClick={() => setStressMove(move)}
                        type="button"
                      >
                        {move}%
                      </button>
                    ))}
                  </div>
                </div>
                <div className="stress-result">
                  <span>
                    <small>국내 보유분 예상 변동</small>
                    <b>{valuation.KRW ? "시세 확인 필요" : money(portfolioCheck.stressLoss.KRW, "KRW")}</b>
                  </span>
                  <span>
                    <small>미국 보유분 예상 변동</small>
                    <b>{valuation.USD ? "시세 확인 필요" : money(portfolioCheck.stressLoss.USD, "USD")}</b>
                  </span>
                </div>
                <p>
                  모든 보유 종목이 같은 폭으로 움직인 단순 가정이며, 실제 손실
                  예측이나 투자 조언이 아닙니다.
                </p>
              </div>
              </>}
            </article>
          </section>
        </details>
    </>
  );

  const recentInstruments = recentStocks.length > 0 ? (
    <details className="recent-stocks">
      <summary>
        <History size={14} aria-hidden="true" /> 최근 본 종목
        <span className="recent-stocks-count" aria-label={`${recentStocks.length}개`}>{recentStocks.length}</span>
      </summary>
      <div className="recent-stocks-list" role="region" aria-label={`최근 본 종목 ${recentStocks.length}개`} tabIndex={0}>
        {recentStocks.map(item => (
          <button
            type="button"
            key={item.id}
            onPointerEnter={() => void loadQuote(item).catch(() => undefined)}
            onFocus={() => void loadQuote(item).catch(() => undefined)}
            onClick={() => void chooseSearchResult(item)}
          >
            <StockLogo symbol={item.symbol} name={item.name} color={colorFor(item.symbol)} logoUrl={item.logoUrl} />
            <span><b>{item.name}</b><small>{item.symbol}</small></span>
          </button>
        ))}
      </div>
    </details>
  ) : null;

  return (
    <main
      className={`app workspace-app consumer-app product-edition stitch-workspace view-${workspaceView.toLowerCase()}${mobileOrderOpen ? " mobile-order-open" : ""}`}
    >
      <a className="skip-link" href="#market-content">
        본문으로 건너뛰기
      </a>
      <header className="topbar">
        <Link className="brand" href="/">
          <PilotMark />
          StockPilot
        </Link>
        <nav className="workspace-primary" aria-label="주요 메뉴">
          <a
            href="#market-rankings"
            aria-current={workspaceView === "MARKET" ? "page" : undefined}
          >
            <ChartCandlestick size={17} aria-hidden="true" /> 시장
          </a>
          <a
            href="#favorite-board-title"
            aria-current={workspaceView === "WATCH" ? "page" : undefined}
          >
            <Star size={17} aria-hidden="true" /> 관심종목
          </a>
          <a
            href="#holdings"
            aria-current={workspaceView === "ASSETS" ? "page" : undefined}
          >
            <Wallet size={17} aria-hidden="true" /> 내 자산
          </a>
          <a
            href="#decision-review"
            aria-current={workspaceView === "RECORDS" ? "page" : undefined}
          >
            <History size={17} aria-hidden="true" /> 매매 기록
          </a>
        </nav>
        <div className="top-actions">
          {workspaceView === "MARKET" ? (
            <Link className="replay-entry" href={practiceHref} prefetch={false} aria-label="로그인 없이 과거 시세로 연습">
              <Play size={14} fill="currentColor" aria-hidden="true" />
              <span><span>로그인 없이 </span>과거 <span>시세로 </span>연습</span>
            </Link>
          ) : null}
          <CommandSearch onChoose={chooseSearchResult} showTrigger={workspaceView !== "MARKET"} />
          {workspaceView !== "MARKET" ? <button
            type="button"
            className="top-search"
            aria-label="종목 검색"
            aria-keyshortcuts="/"
            title="종목 검색 (/)"
            onClick={focusSearch}
          >
            <Search size={19} />
          </button> : null}
          {workspaceView === "MARKET" && <ThemeShortcut />}
          <details className="workspace-account-menu" onKeyDown={event => {
            if (event.key !== "Escape" || !event.currentTarget.open) return;
            event.preventDefault();
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }}>
          <summary>계정 <ChevronDown size={14} aria-hidden="true" /></summary>
          <div className="workspace-account-panel">
          {accountUpdatedAt === null ? (
            <StockPilotAccountAction disabled={accountRefreshing || accountState === "loading"} onClick={event => {
              event.currentTarget.closest("details")?.querySelector("summary")?.focus();
              void refreshPortfolio();
            }}>
              <RefreshCw size={16} aria-hidden="true"/>
              <span>{accountRefreshing || accountState === "loading" ? "계정 확인 중" : "계정 다시 확인"}</span>
            </StockPilotAccountAction>
          ) : portfolio.authenticated && profile.kind !== "guest" ? (
            <>
              <StockPilotAccountIdentity name={me?.display_name} />
              <StockPilotAccountAction onClick={logout}>
                <LogOut size={16} aria-hidden="true" />
                <span>로그아웃</span>
              </StockPilotAccountAction>
            </>
          ) : (
            <StockPilotAccountAction href="/api/auth/google/login?return_to=%2F">
              <LogIn size={16} aria-hidden="true" />
              <span>Google로 로그인</span>
            </StockPilotAccountAction>
          )}
          <div className="workspace-account-desktop">
            <WorkspaceControls expanded />
            <Link className="workspace-utility-link" href="/notifications"><Bell size={17} aria-hidden="true" /> 알림{unreadAlerts ? ` ${unreadAlerts > 99 ? "99+" : unreadAlerts}` : ""}</Link>
            <Link className="workspace-utility-link" href="/account-tools"><Wallet size={17} aria-hidden="true" /> 계좌 관리</Link>
            <Link className="workspace-utility-link" href="/compare"><BarChart3 size={17} aria-hidden="true" /> 종목 비교</Link>
            <button type="button" className="workspace-utility-link" onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); setGuideOpen(true); }}>
              <HelpCircle size={17} aria-hidden="true" /> 처음 이용 안내
            </button>
            <details className="workspace-account-extra">
              <summary>학습 및 기타 서비스</summary>
              <nav aria-label="학습 및 기타 서비스">
                <Link href="/practice">시나리오 연습</Link><Link href="/learn">주식 학습</Link>
                <Link href="/league">수익률 리그</Link><Link href="/growth">투자 성장 기록</Link>
                <Link href="/lounge">투자 라운지</Link><Link href="/pricing">Pro 플랜</Link>
              </nav>
            </details>
          </div>
          </div>
          </details>
        </div>
      </header>

      {workspaceView !== "DETAIL" ? (
      <section className="workspace-intro" id="market-content" tabIndex={-1}>
        <StockPilotPageHeading title={{
          MARKET: "시장",
          WATCH: "관심종목",
          ASSETS: "내 자산",
          RECORDS: "매매 기록",
        }[workspaceView]} />
        {workspaceView === "ASSETS" && holdingsReadState === "ready" && (
          <button type="button" className="asset-jump" aria-controls="asset-analysis" onClick={() => {
            const analysis = document.getElementById("asset-analysis");
            analysis?.focus({ preventScroll: true });
            analysis?.scrollIntoView({ block: "start" });
          }}>
            자산 분석 <ChevronDown size={16} aria-hidden="true" />
          </button>
        )}
        {workspaceView === "MARKET" ? <p className="paper-intro market-session-label"><strong>{isUS ? "미국 · USD" : "국내 · KRW"}</strong> {marketHoursLabel(browseMarket, clock)}</p> : null}
        {workspaceView === "MARKET" || workspaceView === "WATCH" ? (
          <MarketHomeSettings watching={workspaceView === "WATCH"} notify={notify} />
        ) : null}
        {workspaceView === "MARKET" ? (
          <details className="market-context-menu" onKeyDown={event => {
            if (event.key !== "Escape") return;
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }} onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }}>
            <summary>시세 기준 <ChevronDown size={13} aria-hidden="true" /></summary>
            <div className="market-overview-context" aria-label="시장 데이터">
            <p>{isUS ? "미국 정규장 09:30~16:00 뉴욕 시간" : "KRX 정규장 09:00~15:30 한국시간"} 기준이에요. 휴일·임시 변경은 <a href={isUS ? "https://www.nyse.com/markets/hours-calendars" : "https://global.krx.co.kr/"} target="_blank" rel="noopener noreferrer">거래소 일정</a>을 확인하세요. 장 시간과 시세 수신, 모의 체결 가능 여부는 달라요.</p>
            <div className="market-overview-labels">
              <span className="market-feed-label" data-connected={feedConnected}>
                시세 수신 {feedConnected ? "연결됨" : "확인 중"}
              </span>
            </div>
            <span className="market-quote-time-caption">시세 표본 · 한국시간</span>
            <dl className="market-quote-times" aria-label="시세 표본 시각 · 한국시간">
              {(["KR", "US"] as const).map((market) => {
                const last = marketQuoteTimes[market];
                return (
                  <div key={market}>
                    <dt>{MARKET_LABELS[market]}</dt>
                    <dd>
                      {last
                        ? <time dateTime={last}>{marketTimeFormat.format(new Date(last))}</time>
                        : "기록 미확인"}
                    </dd>
                  </div>
                );
              })}
            </dl>
            <p>시세 수신 상태와 종목별 조회 시각은 달라요. 주문 전 종목 화면의 시각을 확인하세요.</p>
            <p>종목을 고르면 차트와 모의주문이 열려요. 로그인하면 연습 자금으로 주문하고 매매 기록을 볼 수 있어요.</p>
            <Link href="/guide" prefetch={false}>모의투자 이용 가이드 <ChevronRight size={16} aria-hidden="true" /></Link>
            </div>
          </details>
        ) : null}
      </section>
      ) : null}
      {workspaceView === "MARKET" && !me && (
        <a className="synthetic-entry" href="/trial/">
          <span>로그인 없이 100만 원으로</span>
          <strong>가상 시세 체험 <ChevronRight size={16} aria-hidden="true" /></strong>
        </a>
      )}
      {workspaceView === "DETAIL" ? null : accountReadNotice}
      {orderResult && me ? <OrderResult key={orderResult.id} owner={me.coders_id} onSessionChange={onSessionChange} result={orderResult} checking={checkingOrder} onCheck={() => void checkPendingOrder()} onRetry={() => void placeOrder(true)} retryAvailable={pendingRetryAvailable} onDismiss={() => {
        if (window.confirm("결과가 확인되지 않은 주문은 취소되지 않아요. 매매 기록을 확인했으며 새 주문을 준비할까요?")) { clearPendingOrder(); setOrderResult(null); }
      }}/> : null}
      {workspaceView === "DETAIL" ? (
        <div className="instrument-breadcrumb" id="market-content" tabIndex={-1}>
          <button type="button" className="back-to-market" aria-label={detailFromWatch ? "관심종목으로 돌아가기" : "시장으로 돌아가기"} onClick={detailFromWatch ? () => history.back() : showMarket}>
            {detailFromWatch ? "← 관심종목" : "← 시장"}<span>으로 돌아가기</span>
          </button>
          <button className="detail-jump" type="button" onClick={() => {
            const tabs = document.querySelector<HTMLElement>(".workspace-detail-tabs");
            tabs?.scrollIntoView({ block: "start", behavior: "instant" });
            tabs?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
          }}>종목 분석<ChevronDown size={16} aria-hidden="true"/></button>
          <PaperLabel />
        </div>
      ) : null}
      {workspaceView === "ASSETS" ? <AssetBalanceOverview
        state={accountState} confirmedAt={accountUpdatedAt} authenticated={portfolio.authenticated}
        incomplete={holdingsIncomplete} cash={portfolio.cash} positionValues={positionValues}
        performance={performance} estimated={valuation} refreshing={accountRefreshing}
        onRefresh={() => void refreshPortfolio()} formatMoney={money} formatTime={(date) => marketTimeFormat.format(date)}
      /> : null}
      {workspaceView !== "MARKET" ? marketCheckup : null}

      <section className={workspaceView === "MARKET" ? "content market-focus-layout" : "content"} id="market-rankings">
        {workspaceView === "MARKET" ? <div className="market-index-lead">{marketIndex}</div> : null}
        <div className="market-column instrument-browser market-discovery-stage">
          <div className="market-rankings-panel">
          <RankedMarketBrowser
            visible={marketStarted && workspaceView === "MARKET"}
            selectedId={selected}
            onSelect={chooseSearchResult}
            savedIds={favoriteIds}
            onBrokerQuote={onBrokerQuote}
            saveError={Boolean(cloudFavorites.error)}
            savePending={cloudFavorites.authenticated === null || cloudFavorites.busy || importingFavorites || Boolean(cloudFavorites.error)}
            onSave={toggleFavorite}
            recentInstruments={recentInstruments}
          >
          <div
            className="search-card market-quick-search"
            id="search-card"
            role="search"
            aria-label="빠른 종목 검색"
            data-query={Boolean(searchQuery.trim())}
          >
            <div className="discovery-search-meta">
              <label htmlFor="market-instrument-query">빠른 종목 검색</label>
              <span id="market-quick-scope">{searchScope} · 이름, 별칭, 코드, 티커 · 최대 20개</span>
            </div>
            <div className="search-controls">
              <div className="search-input">
                <Search size={18} aria-hidden="true" />
                <input
                  id="market-instrument-query"
                  ref={searchInputRef}
                  data-market-search
                  aria-describedby="market-quick-scope"
                  aria-controls={searchQuery.trim() && !searchComposing ? "search-results" : undefined}
                  maxLength={60}
                  value={searchQuery}
                  onCompositionStart={() => {
                    composingSearch.current = true;
                    searchRequest.current++;
                    selectionRequest.current++;
                    setSearchComposing(true);
                    setSearchResults([]);
                    setSearchFailed(false);
                  }}
                  onCompositionEnd={(event) => finishSearchComposition(event.currentTarget.value)}
                  onBlur={(event) => finishSearchComposition(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || composingSearch.current) return;
                    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                      event.preventDefault();
                      const rows = document.querySelectorAll<HTMLButtonElement>("#search-results button");
                      rows[event.key === "ArrowUp" ? rows.length - 1 : 0]?.focus();
                    }
                    if (event.key === "Enter" && !searching && !searchFailed && searchResults[0]) {
                      event.preventDefault();
                      void chooseSearchResult(searchResults[0]);
                    }
                    if (event.key === "Escape") {
                      searchRequest.current++;
                      selectionRequest.current++;
                      setSearchQuery("");
                      setSearchResults([]);
                      setSearchFailed(false);
                      setSearching(false);
                    }
                  }}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === searchQuery) return;
                    searchRequest.current++;
                    selectionRequest.current++;
                    setSearchQuery(value);
                    setSearchResults([]);
                    setSearchFailed(false);
                    setSearching(Boolean(value.trim()));
                  }}
                  placeholder={`${searchScope} 종목 검색`}
                />
                {searchQuery ? (
                  <button type="button" className="clear-search" aria-label="검색어 지우기" onClick={() => {
                    searchRequest.current++;
                    setSearchQuery("");
                    setSearchResults([]);
                    setSearchFailed(false);
                    setSearching(false);
                    searchInputRef.current?.focus();
                  }}><X size={17} aria-hidden="true" /></button>
                ) : <kbd className="search-key-hint" aria-hidden="true">/</kbd>}
              </div>
              <div className="search-market" role="group" aria-label="빠른 검색 범위">
                {(["ALL", "KR", "US"] as const).map((item) => (
                  <button
                    type="button"
                    key={item}
                    className={searchMarket === item ? "active" : ""}
                    aria-pressed={searchMarket === item}
                    onClick={() => {
                      if (searchMarket === item) return;
                      searchRequest.current++;
                      selectionRequest.current++;
                      setSearchMarket(item);
                      setSearchResults([]);
                      setSearchFailed(false);
                      setSearching(Boolean(searchQuery.trim()));
                    }}
                  >
                    {item === "ALL" ? "국내·미국" : item === "KR" ? "국내만" : "미국만"}
                  </button>
                ))}
              </div>
            </div>
            {searchQuery.trim() && !searchComposing && (
              <div
                className="search-results"
                id="search-results"
                aria-busy={searching}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || !["ArrowDown", "ArrowUp", "Home", "End", "Escape"].includes(event.key)) return;
                  event.preventDefault();
                  const rows = Array.from(event.currentTarget.querySelectorAll("button"));
                  const at = rows.findIndex(row => row === event.target);
                  if (event.key === "Escape" || (event.key === "ArrowUp" && at === 0)) {
                    searchInputRef.current?.focus();
                    return;
                  }
                  const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : at + (event.key === "ArrowUp" ? -1 : 1);
                  rows[Math.min(rows.length - 1, next)]?.focus();
                }}
              >
                {!searching && searchResults.length > 0 && (searchCoverage.partial || searchCoverage.total > searchResults.length) ? (
                  <p className="search-state" role="status">
                    {searchCoverage.partial ? "일부 거래소의 목록을 받지 못했어요. " : ""}
                    {searchCoverage.total.toLocaleString("ko-KR")}개 일치 · {searchResults.length}개 표시
                  </p>
                ) : null}
                {searching ? (
                  <p className="search-state" role="status" aria-live="polite">
                    <RefreshCw className="spin" size={16} /> 종목을 찾고 있어요
                  </p>
                ) : searchResults.length ? (
                  searchResults.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      onPointerEnter={() =>
                        void loadQuote(item).catch(() => undefined)
                      }
                      onFocus={() =>
                        void loadQuote(item).catch(() => undefined)
                      }
                      onClick={() => chooseSearchResult(item)}
                    >
                      <StockLogo
                        symbol={item.symbol}
                        name={item.name}
                        color={colorFor(item.symbol)}
                        logoUrl={item.logoUrl}
                      />
                      <span>
                        <b>{item.name}</b>
                        {item.englishName && item.englishName !== item.symbol && item.englishName !== item.name
                          ? <small>{item.englishName}</small> : null}
                      </span>
                      <span>
                        <b>{item.symbol}</b>
                        <small>
                          {item.market === "KR" ? "한국" : "미국"} ·{" "}
                          {item.exchange}
                        </small>
                      </span>
                      <ChevronRight size={17} />
                    </button>
                  ))
                ) : (
                  <div
                    className="search-state"
                    role={searchFailed ? "alert" : "status"}
                  >
                    {searchFailed
                      ? searchCoverage.partial ? "일부 거래소의 목록이 없어 검색 결과를 확인할 수 없어요." : "검색을 불러오지 못했어요. 다시 시도해 주세요."
                      : "제안할 종목이 없어요."}
                    {searchFailed ? (
                      <button type="button" onClick={() => {
                        searchRequest.current++;
                        setSearchResults([]);
                        setSearchFailed(false);
                        setSearching(true);
                        setSearchAttempt((current) => current + 1);
                      }}>다시 검색</button>
                    ) : (
                      <button type="button" onClick={searchListedInstruments}>
                        {searchMarket === "ALL" ? "선택한 시장의 전체 종목에서 찾기" : "전체 종목에서 찾기"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {!searchQuery.trim() ? recentInstruments : null}
          </div>
          </RankedMarketBrowser>
          </div>
        </div>
        {workspaceView === "MARKET" || workspaceView === "WATCH" ? (
          <aside className={workspaceView === "MARKET" ? "consumer-personal market-auxiliary" : "consumer-personal"}>
            {workspaceView === "MARKET" ? marketOverview : null}
            <MarketWatchlist
              key={cloudFavorites.owner ?? "browser"}
              accountSaved={cloudFavorites.authenticated===true}
              loadState={cloudFavorites.error ? "error" : cloudFavorites.authenticated === null ? "loading" : "ready"}
              errorMessage={cloudFavorites.error}
              onRetry={cloudFavorites.refresh}
              onQuote={onBrokerQuote}
              retryDisabled={cloudFavorites.busy || importingFavorites}
              dedicated={workspaceView === "WATCH"}
              items={favoriteItems}
              selectedId={selected}
              onSelect={(item) => {
                void chooseSearchResult({ ...item, englishName: "" });
              }}
              onRemove={(item) => toggleFavorite({ ...item, englishName: "" })}
            />
            {workspaceView === "WATCH" && cloudFavorites.authenticated === true ? <div className="personal-inline-actions">
              <small>이 브라우저에서 저장한 종목 중 계정에 없는 종목을 추가해요. 브라우저 목록은 그대로 남아요.</small>
              <button type="button" disabled={cloudFavorites.busy || importingFavorites} onClick={async () => {
                if (importFavoritesLock.current || cloudFavorites.busy) return;
                importFavoritesLock.current = true;
                setImportingFavorites(true);
                try {
                  const raw: unknown = JSON.parse(localStorage.getItem("stockpilot_favorite_stocks_v1") || "[]");
                  const result = await importWatchlist(raw, favoriteStocks.map(item => item.id), item => cloudFavorites.save(item.id, { ...item, englishName: "" }));
                  notify(watchlistImportMessage(result));
                } catch { notify("브라우저 저장 기록을 확인하지 못했어요. 기존 기록은 그대로 유지돼요."); }
                finally { importFavoritesLock.current = false; setImportingFavorites(false); }
              }}>{importingFavorites ? "가져오는 중…" : "브라우저 관심종목 가져오기"}</button>
              {!cloudFavorites.error ? <button type="button" disabled={cloudFavorites.busy || importingFavorites} onClick={cloudFavorites.refresh}>저장 목록 다시 조회</button> : null}
            </div> : null}
            {workspaceView === "WATCH" ? (
              <nav className="watchlist-tools" aria-label="관심종목 투자 도구">
                <Link href="/compare"><BarChart3 size={17} aria-hidden="true" />새 비교 시작</Link>
                <Link href="/notifications"><Bell size={17} aria-hidden="true" />알림 모아보기</Link>
                <Link href="/account-tools"><Wallet size={17} aria-hidden="true" />계좌 관리·정기 매수</Link>
              </nav>
            ) : null}
          </aside>
        ) : null}
        <div className="analysis-column" id="instrument-workspace">
          {workspaceView === "DETAIL" && <>
          <header className="instrument-heading">
            <div className="instrument-identity">
              <StockLogo
                symbol={activeSymbol}
                name={selectedName}
                color={colorFor(activeSymbol)}
                logoUrl={quote?.logoUrl}
                large
              />
              <div>
                <span className="workspace-eyebrow">
                  {activeSymbol} · {activeExchange} ·{" "}
                  {activeCurrency}
                </span>
                {workspaceView === "DETAIL" ? <h1>{selectedName}</h1> : <h2>{selectedName}</h2>}
              </div>
            </div>
            <div className="instrument-quote">
              <strong style={{ "--quote-length": quoteAmount.length } as React.CSSProperties}>{quoteAmount}</strong>
              <span
                className={quote && quote.changePercent !== 0 ? (quote.changePercent > 0 ? "up" : "down") : undefined}
              >
                {quote
                  ? quote.rateAvailable === false ? "전일 대비 미확인" : `${percentText(quote.changePercent)} · 전일 대비`
                  : detailQuoteFailed ? "시세 조회 실패" : "시세 확인 중"}
              </span>
            </div>
            <div className="instrument-meta">
              <span className="detail-quote-status" data-freshness={quoteFreshness.state}>
                {detailQuoteFailed ? "시세 미확인" : quoteFreshness.label}
              </span>
              {quote && <span>{quoteVenue(quote)}</span>}
              {detailQuoteAsOf && <time dateTime={detailQuoteAsOf}>{marketTimeFormat.format(new Date(detailQuoteAsOf))} 한국시간 조회</time>}
              {quote && <details className="quote-provenance">
                <summary>전일 기준가 {quoteBase != null ? money(quoteBase, quote.currency) : "—"}</summary>
                <p>{quoteTrace(quote)}</p>
                {quoteBase != null && <p>{quote.baseSource === "REPORTED" ? "KIS가 제공한 기준가예요." : "현재가에서 전일 대비 금액을 빼서 구한 기준가예요."}</p>}
                <p>모의주문은 접수 시점의 {quoteVenue(quote)} 시세로 다시 확인해요. 조회 시각은 체결 시각과 다를 수 있어요.</p>
              </details>}
            </div>
            <div className="instrument-actions">
              <button
                type="button"
                disabled={!quote}
                aria-label={quote && favoriteIds.has(quote.id) ? "관심종목 저장됨" : "관심종목 저장"}
                aria-pressed={quote ? favoriteIds.has(quote.id) : false}
                onClick={() =>
                  quote && toggleFavorite({ ...quote, englishName: "" })
                }
              >
                <Star
                  size={17}
                  fill={
                    quote && favoriteIds.has(quote.id) ? "currentColor" : "none"
                  }
                />
                <span>{quote && favoriteIds.has(quote.id)
                  ? "관심종목 저장됨"
                  : "관심종목 저장"}</span>
              </button>
              <button
                type="button"
                disabled={!quote}
                aria-label="가격 알림"
                onClick={() => {
                  setDetailTab("TOOLS");
                  setAlertFocusKey((value) => value + 1);
                }}
              >
                <Bell size={17} />
                <span>가격 알림</span>
              </button>
            </div>
          </header>
          {detailQuoteIssue || quoteFreshness.state === "stale" || refreshingQuote === selected || orderResult?.staleQuote === selected ? (
            <div className="instrument-quote-recovery" role={detailQuoteIssue ? "alert" : "status"}>
              <p>{refreshingQuote === selected ? "새 시세를 확인하고 있어요."
                : detailQuoteIssue ? quote ? "시세 요청이 실패했어요. 이전 시세의 조회 시각을 확인해 주세요." : detailQuoteIssue.message
                : "이전 시세예요. 주문 전에 다시 조회해 주세요."}</p>
              <button type="button" disabled={refreshingQuote === selected} onClick={refreshSelectedQuote}>시세 다시 조회</button>
              {detailQuoteIssue && <a href={`/stocks?market=${activeMarket}`}>다른 종목 찾기</a>}
            </div>
          ) : null}
          <DeferredMount minHeight={390} rootMargin="420px 0px" eager={workspaceView === "DETAIL"}>
            <StockTrendPanel
              symbol={activeSymbol}
              name={selectedName}
              market={activeMarket}
              exchange={activeExchange}
              currency={activeCurrency}
            />
          </DeferredMount>

          {workspaceView === "DETAIL" && quote?.market === "US" ? (
            <USMarketDetails key={quote.id} symbol={quote.symbol} name={quote.name} market={quote.market} exchange={quote.exchange} currency={quote.currency} />
          ) : null}
          <nav className="workspace-detail-tabs" aria-label="종목 상세 보기">
            {[
              { id: "RESEARCH", name: "기업·공시" },
              { id: "TOOLS", name: "뉴스·알림" },
              { id: "REVIEW", name: "판단 기록" },
              { id: "REPLAY", name: "과거 연습" },
            ].map((tab) => (
              <button
                type="button"
                key={tab.id}
                className={detailTab === tab.id ? "active" : ""}
                aria-pressed={detailTab === tab.id}
                onClick={() => {
                  if (tab.id === "TOOLS" && detailTab !== "TOOLS") setAlertFocusKey(0);
                  setDetailTab(tab.id);
                }}
              >
                {tab.name}
              </button>
            ))}
          </nav>
          {detailTab === "REPLAY" ? (
            <DeferredMount minHeight={160} rootMargin="320px 0px">
              <MarketReplayStudio
                symbol={activeSymbol}
                name={selectedName}
                market={activeMarket}
                exchange={activeExchange}
                currency={activeCurrency}
              />
            </DeferredMount>
          ) : null}

          {detailTab === "RESEARCH" ? (
            <div id="filings-panel" className="market-anchor-section">
              <DeferredMount minHeight={320} rootMargin="320px 0px" eager={workspaceView === "DETAIL"}>
                <CompanyInsight
                  symbol={activeSymbol}
                  market={activeMarket}
                />
              </DeferredMount>
            </div>
          ) : null}

          {detailTab === "RESEARCH" ? <AdSlot placement="market-news" /> : null}

          {detailTab === "TOOLS" ? (
            <DeferredMount minHeight={420} rootMargin="320px 0px" eager>
              <InvestorTools
                key={selected}
                showNews={!alertFocusKey}
                authenticated={portfolio.authenticated}
                selected={
                  quote
                    ? {
                        symbol: quote.symbol,
                        name: quote.name,
                        market: quote.market,
                        currency: quote.currency,
                        exchange: quote.exchange,
                        price: quote.price,
                      }
                    : null
                }
                onSelect={(item) =>
                  chooseSearchResult({
                    id: `${item.market}:${item.exchange}:${item.symbol}`,
                    symbol: item.symbol,
                    name: item.name,
                    englishName: "",
                    market: item.market,
                    currency: item.currency,
                    exchange: item.exchange,
                  })
                }
                onNotice={notify}
                onAlertSummary={({ unread }) => setUnreadAlerts(unread)}
                focusAlertsKey={alertFocusKey}
              />
            </DeferredMount>
          ) : null}
          </>}
          <div id="decision-review">
            {workspaceView === "RECORDS" ? (
              <TerminalHistory onSessionChange={onSessionChange} profile={accountState === "error" && accountUpdatedAt === null && !accountRefreshing
                ? { kind: "error", me: null, message: "먼저 계좌 연결을 다시 확인해 주세요." }
                : profile} onRetry={() => {
                  if (accountUpdatedAt === null) void refreshPortfolio();
                  else profile.retry();
                }} />
            ) : null}
            {detailTab === "REVIEW" ? (
              <DecisionNotebook
                key={`${activeExchange}:${activeSymbol}`}
                symbol={activeSymbol}
                exchange={activeExchange}
                orders={portfolio.orders}
                orderOwner={portfolio.webOwner}
                orderReadState={holdingsReadState}
                ordersRefreshing={accountRefreshing}
                onRetryOrders={() => void refreshPortfolio()}
              />
            ) : (
              <button
                className="review-link"
                type="button"
                onClick={() => setDetailTab("REVIEW")}
              >
                <BookOpen size={17} /> 이 종목의 판단과 주문 기록 보기{" "}
                <ChevronRight size={17} />
              </button>
            )}
          </div>

          <HoldingsPanel positions={portfolio.positions} readState={holdingsReadState} incomplete={holdingsIncomplete} refreshing={accountRefreshing} onRetry={() => void refreshPortfolio()} onSelect={position=>chooseSearchResult({...position,id:`${position.market}:${position.exchange}:${position.symbol}`,englishName:""})}/>
        </div>

        {mobileOrderOpen ? (
          <button
            type="button"
            className="ticket-backdrop"
            aria-label="모의주문 닫기"
            onClick={closeMobileOrder}
          />
        ) : null}
        <aside
          className="order-card"
          id="order-ticket"
          onBlurCapture={event => {
            // Responsive layout can hide the focused desktop field before the
            // media-query change event. Keep the draft reachable on mobile.
            if (!event.relatedTarget && !mobileOrderOpen && !confirmingOrder &&
                workspaceView === "DETAIL" && window.matchMedia("(max-width:1023px)").matches) {
              document.querySelector<HTMLElement>(".mobile-ticket-trigger")?.focus({ preventScroll: true });
            }
          }}
          role={mobileOrderOpen ? "dialog" : undefined}
          aria-modal={mobileOrderOpen || undefined}
          aria-labelledby="order-ticket-title"
        >
          <div className="ticket-title">
            <h2 id="order-ticket-title">모의 주문</h2>
            <span className="ticket-funds"><ShieldCheck size={15} aria-hidden="true" />연습 자금 전용</span>
            <button
              type="button"
              onClick={closeMobileOrder}
              aria-label="모의주문 닫기"
            >
              <X size={20} />
            </button>
          </div>
          {workspaceView === "DETAIL" ? accountReadNotice : null}
          {accountState === "ready" && portfolio.authenticated && !me ? (
            <div className="ticket-recovery">
              {profile.kind === "loading" ? <span role="status">주문할 계정을 확인하고 있어요.</span> : <>
                <span role="alert">{profile.kind === "guest" ? "로그인이 만료됐어요. 계정을 다시 확인해 주세요." : "주문할 계정을 확인하지 못했어요."}</span>
                <button type="button" onClick={() => {
                  profile.retry();
                  if (profile.kind === "guest") void refreshPortfolio();
                }}>계정 다시 확인</button>
              </>}
            </div>
          ) : null}
          {detailQuoteIssue && <div className="ticket-recovery">
            <span>{quote ? "최근 조회에 실패했어요. 아래 시각의 가격을 표시해요." : "시세를 확인한 뒤 주문할 수 있어요."}</span>
            <button type="button" disabled={refreshingQuote === selected} onClick={refreshSelectedQuote}>주문 시세 재조회</button>
          </div>}
          <div className="order-stock">
            <StockLogo
              symbol={activeSymbol}
              name={selectedName}
              color={colorFor(activeSymbol)}
              logoUrl={quote?.logoUrl}
              large
            />
            <div>
              <h3>{selectedName}</h3>
              <p>
                {activeSymbol} · {activeExchange} · {activeCurrency}
              </p>
            </div>
            <span className="current">
              <small>모의주문 참고가</small>
              <b>{quote ? money(quote.price, quote.currency) : "—"}</b>
            </span>
            <div className="ticket-quote-time" data-freshness={quoteFreshness.state}>
              <span>{quote ? `${quoteVenue(quote)} · ${quoteFreshness.label}` : "시세 미확인"}</span>
              {detailQuoteAsOf && <time dateTime={detailQuoteAsOf}>{marketTimeFormat.format(new Date(detailQuoteAsOf))} 한국시간</time>}
              {quote && !detailQuoteIssue && (quoteFreshness.state === "stale" || orderResult?.staleQuote === selected || refreshingQuote === selected) && (
                <button type="button" aria-label="주문 시세 재조회" disabled={busy || refreshingQuote === selected} onClick={refreshSelectedQuote}>
                  <RefreshCw size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
          <div className="side-tabs" role="group" aria-label="매매 방향">
            <button
              type="button"
              aria-pressed={side === "BUY"}
              className={side === "BUY" ? "buy active" : ""}
              onClick={() => setSide("BUY")}
            >
              {side === "BUY" && <Check size={16} aria-hidden="true" />} 매수
            </button>
            <button
              type="button"
              aria-pressed={side === "SELL"}
              className={side === "SELL" ? "sell active" : ""}
              onClick={() => setSide("SELL")}
            >
              {side === "SELL" && <Check size={16} aria-hidden="true" />} 매도
            </button>
          </div>
          <form onSubmit={reviewOrder} noValidate className="order-entry">
            {returnedToOrder === selected && portfolio.authenticated && (
              <p className="ticket-return" role="status">
                {orderQuotePending || !orderAccountReady
                  ? "로그인 후 시세와 잔고를 다시 확인해야 해요. 아직 주문을 보내지 않았어요."
                  : "시세와 잔고를 다시 조회했어요. 주문 조건을 입력하고 직접 확정해 주세요."}
              </p>
            )}
            {side === "BUY" && buyCapacityKnown && quote ? (
              <p className="ticket-buying-power"><span>주문 가능 금액</span><b className="private-value">{money(portfolio.cash[quote.currency], quote.currency)}</b></p>
            ) : side === "BUY" && portfolio.authenticated && accountState === "ready" && balanceExpired ? (
              <div className="ticket-refresh-cash">
                <span>잔고를 다시 확인해 주세요.</span>
                <button type="button" disabled={accountRefreshing} onClick={() => void refreshPortfolio()}>
                  {accountRefreshing ? "조회 중" : "잔고 다시 확인"}
                </button>
              </div>
            ) : null}
            {side === "SELL" && portfolio.authenticated && (
              <div
                className="sell-availability"
              >
                <span role="status">
                  <b>{sellCapacity ? `매도 가능 ${formatShares(sellCapacity.availableQuantity)}` : UNKNOWN_SELL_CAPACITY}</b>
                  {sellCapacity ? (
                    <small>
                      보유 {formatShares(sellCapacity.heldQuantity)} · 대기 매도 {formatShares(sellCapacity.pendingOrderQuantity)} · 보호 설정 {formatShares(sellCapacity.protectionQuantity)}
                      {sellCapacity.availableQuantity > MAX_ORDER_SHARES && <><br />한 번에 최대 {formatShares(MAX_ORDER_SHARES)}</>}
                    </small>
                  ) : <small>입력한 수량은 그대로 유지돼요.</small>}
                </span>
                {!sellCapacity ? (
                  <button type="button" disabled={accountRefreshing} onClick={() => void refreshPortfolio()}>
                    {accountRefreshing ? "조회 중" : "다시 조회"}
                  </button>
                ) : maxSellQuantity > 0 && (
                  <button
                    type="button"
                    disabled={!estimate}
                    onClick={() => setQuickQuantity(100)}
                  >
                    가능 수량 채우기
                  </button>
                )}
              </div>
            )}
            <label>
              가상주문 방식
              <select
                aria-describedby="order-method-help"
                value={kind}
                onChange={(event) =>
                  setKind(
                    event.target.value as
                      | "MARKET"
                      | "LIMIT"
                      | "STOP"
                      | "STOP_LIMIT",
                  )
                }
              >
                <option value="MARKET">시장가</option>
                <option value="LIMIT">지정가</option>
                <option value="STOP">손절·돌파 주문</option>
                <option value="STOP_LIMIT">조건부 지정가</option>
              </select>
            </label>
            <p id="order-method-help" className="order-method-help" aria-live="polite">{orderExplanation(kind, side)}</p>
            {["STOP", "STOP_LIMIT"].includes(kind) && (
              <label>
                감시 가격
                <div className="input-money">
                  <span>{activeCurrency === "KRW" ? "₩" : "$"}</span>
                  <input
                    required
                    type="number"
                    min={activeCurrency === "KRW" ? "1" : "0.01"}
                    step={activeCurrency === "KRW" ? "1" : "0.01"}
                    inputMode={activeCurrency === "KRW" ? "numeric" : "decimal"}
                    aria-invalid={Boolean(errors.trigger)}
                    aria-describedby={errors.trigger ? "order-trigger-error" : undefined}
                    value={triggerPrice}
                    onChange={(event) => { orderPriceEdited.current.trigger = true; setTriggerPrice(event.target.value); }}
                  />
                </div>
              </label>
            )}
            {errors.trigger && <p className="ticket-error" role="alert" id="order-trigger-error">{errors.trigger}</p>}
            {["LIMIT", "STOP_LIMIT"].includes(kind) && (
              <label>
                희망 가격
                <div className="input-money">
                  <span>{activeCurrency === "KRW" ? "₩" : "$"}</span>
                  <input
                    required
                    type="number"
                    min={activeCurrency === "KRW" ? "1" : "0.01"}
                    step={activeCurrency === "KRW" ? "1" : "0.01"}
                    inputMode={activeCurrency === "KRW" ? "numeric" : "decimal"}
                    aria-invalid={Boolean(errors.limit)}
                    aria-describedby={errors.limit ? "order-limit-error" : undefined}
                    value={limitPrice}
                    onChange={(event) => { orderPriceEdited.current.limit = true; setLimitPrice(event.target.value); }}
                  />
                </div>
              </label>
            )}
            {errors.limit && <p className="ticket-error" role="alert" id="order-limit-error">{errors.limit}</p>}
            <label>
              수량
              <div className="stepper">
                <button
                  type="button"
                  aria-label="주문 수량 1주 줄이기"
                  disabled={Boolean(errors.quantity) || !Number.isInteger(Number(quantity)) || Number(quantity) <= 1}
                  onClick={() => setQuantity(String(Number(quantity) - 1))}
                >
                  −
                </button>
                <input
                  aria-label="주문 수량"
                  ref={quantityRef}
                  type="number"
                  required
                  inputMode={fractionalSale ? "decimal" : "numeric"}
                  min={fractionalSale ? Math.min(maxSellQuantity, 1) : 1}
                  step={fractionalSale ? "any" : "1"}
                  max={quantityCeiling > 0 ? quantityCeiling : MAX_ORDER_SHARES}
                  aria-invalid={Boolean(errors.quantity || sellIssue)}
                  aria-describedby={errors.quantity ? "order-quantity-error" : sellIssue && sellCapacity ? "order-sell-error" : "order-quantity-unit"}
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                />
                <button
                  type="button"
                  aria-label="주문 수량 1주 늘리기"
                  disabled={Boolean(errors.quantity) || !Number.isInteger(Number(quantity)) || Number(quantity) + 1 > quantityCeiling}
                  onClick={() => setQuantity(String(Number(quantity) + 1))}
                >
                  ＋
                </button>
              </div>
            </label>
            <p className="ticket-unit" id="order-quantity-unit">
              {fractionalSale
                  ? "소수 보유분은 매도 가능 수량 전부를 입력하면 팔 수 있어요. 일부만 팔 때는 정수로 입력하세요."
                : "1주 단위로 입력해 주세요."}
            </p>
            {errors.quantity && <p className="ticket-error" role="alert" id="order-quantity-error">{errors.quantity}</p>}
            {(side === "BUY" ? buyCapacityKnown : sellCapacity && maxSellQuantity > 0) ? (
              <div className={`quick-quantity ${side === "SELL" ? "sell-percentages" : ""}`}>
                <span className="ticket-maximum private-value">
                  {side === "BUY"
                    ? `주문 가능 금액 기준 · 최대 ${projected ? formatShares(maxBuyQuantity) + " 예상" : "—"}`
                    : `매도 가능 수량 기준 · 최대 ${projected ? formatShares(maxSellQuantity) : "—"}`}
                </span>
                <div>
                  {(side === "SELL" ? [25, 50, 75] : [25, 50, 75, 100]).map((percent) => (
                  <button
                    type="button"
                    key={percent}
                    disabled={!estimate || orderQuotePending || (side === "BUY" && !buyShortcutReady)
                      || Math.floor((side === "SELL" ? maxSellQuantity : maxBuyQuantity) * percent / 100) < 1}
                    onClick={() => setQuickQuantity(percent)}
                  >
                    {`${percent}%`}
                  </button>
                  ))}
                </div>
              </div>
            ) : <p className="ticket-maximum">최대 수량 —</p>}
            {sellIssue && sellCapacity && !errors.quantity && (
              <p className="order-error" role="alert" id="order-sell-error">{sellIssue}</p>
            )}
            <OrderEstimateSummary
              estimate={projected}
              currency={activeCurrency}
              side={side}
              unitLabel={projected ? money(projected.unitPrice, activeCurrency) : "—"}
              grossLabel={grossLabel}
              maximum={buyShortcutReady ? maxBuyQuantity : null}
              onAdjust={() => {
                setQuickQuantity(100);
                quantityRef.current?.focus();
              }}
            />
            <small className="order-help">
              {side === "BUY" && buyCapacityKnown && "최대 수량은 잔액의 99.8%와 1회 10,000주 한도로 계산해요. "}
              {kind === "LIMIT" || kind === "STOP_LIMIT" ? "희망 가격" : "참고 가격"}으로 계산한 금액은 체결가에 따라 달라질 수 있어요.
            </small>
            <button
              className={`submit ${side.toLowerCase()}`}
              disabled={busy || !orderInputReady || !orderAccountReady || balanceExpired || orderResult?.kind === "uncertain"}
            >
              {busy ? (
                <>
                  <RefreshCw className="spin" size={17} /> 처리 중
                </>
              ) : !orderAccountReady ? (
                accountState === "loading" || accountState === "ready" && profile.kind === "loading" ? "계좌 확인 중" : "계좌 확인 필요"
              ) : !quote || orderQuotePending ? (
                detailQuoteFailed ? "시세 확인 필요" : "시세 확인 중"
              ) : portfolio.authenticated ? (
                `${side === "BUY" ? "모의 매수" : "모의 매도"} 주문 확인`
              ) : (
                "로그인하고 투자 연습"
              )}
            </button>
            <p className="disclaimer">
              {accountState === "ready" && !portfolio.authenticated ? "로그인하면 연습 자금으로 주문할 수 있어요." : "모의주문은 실제 거래소로 전송되지 않아요."}
            </p>
          </form>
          {portfolio.authenticated && (
            <section
              className="position-protection"
              aria-labelledby="position-protection-title"
            >
              <div className="protection-title">
                <span>
                  <ShieldCheck size={16} />
                </span>
                <div>
                  <h3 id="position-protection-title">익절·손절 동시 보호</h3>
                  <p>
                    둘 중 먼저 도달한 가격으로 가상 청산하고 나머지는 자동
                    취소해요.
                  </p>
                </div>
              </div>
              {activePosition ? (
                <>
                  <form onSubmit={createProtection}>
                    <label>
                      보호 수량
                      <input
                        type="number"
                        required
                        min="1"
                        step="1"
                        max={maxSellQuantity >= 1 ? Math.floor(maxSellQuantity) : MAX_ORDER_SHARES}
                        value={protectionQuantity}
                        onChange={(event) =>
                          setProtectionQuantity(event.target.value)
                        }
                      />
                    </label>
                    <label>
                      익절 가격
                      <input
                        type="number"
                        required
                        min={activeCurrency === "KRW" ? "1" : "0.01"}
                        step={activeCurrency === "KRW" ? "1" : "0.01"}
                        placeholder={
                          quote
                            ? String(
                                Math.round(
                                  quote.price *
                                    1.1 *
                                    (quote.currency === "KRW" ? 1 : 100),
                                ) / (quote.currency === "KRW" ? 1 : 100),
                              )
                            : ""
                        }
                        value={takeProfitPrice}
                        onChange={(event) =>
                          setTakeProfitPrice(event.target.value)
                        }
                      />
                    </label>
                    <label>
                      손절 가격
                      <input
                        type="number"
                        required
                        min={activeCurrency === "KRW" ? "1" : "0.01"}
                        step={activeCurrency === "KRW" ? "1" : "0.01"}
                        placeholder={
                          quote
                            ? String(
                                Math.round(
                                  quote.price *
                                    0.95 *
                                    (quote.currency === "KRW" ? 1 : 100),
                                ) / (quote.currency === "KRW" ? 1 : 100),
                              )
                            : ""
                        }
                        value={stopLossPrice}
                        onChange={(event) =>
                          setStopLossPrice(event.target.value)
                        }
                      />
                    </label>
                    <button disabled={busy || maxSellQuantity < 1 || orderResult?.kind === "uncertain"}>
                      <Target size={14} /> 보호 설정
                    </button>
                  </form>
                  {side !== "SELL" && sellCapacityIssue && (
                    <div className="sell-availability">
                      <span role="status"><small>{sellCapacityIssue}</small></span>
                      {!sellCapacity && (
                        <button type="button" disabled={accountRefreshing} onClick={() => void refreshPortfolio()}>
                          {accountRefreshing ? "조회 중" : "다시 조회"}
                        </button>
                      )}
                    </div>
                  )}
                  {sellCapacity && Math.round(activeProtections.reduce((total, plan) => total + plan.quantity, 0) * 1_000_000) < Math.round(sellCapacity.protectionQuantity * 1_000_000) && (
                    <p className="protection-empty">보호 수량은 전체 기준이고, 이 화면에서는 최근 설정만 볼 수 있어요.</p>
                  )}
                  {activeProtections.length > 0 && (
                    <div className="protection-list">
                      {activeProtections.map((plan) => (
                        <article key={plan.id}>
                          <span>
                            <b>{plan.quantity}주 보호 중</b>
                            <small>
                              익절{" "}
                              {money(
                                plan.takeProfitPrice,
                                quote?.currency ?? "KRW",
                              )}{" "}
                              · 손절{" "}
                              {money(
                                plan.stopLossPrice,
                                quote?.currency ?? "KRW",
                              )}
                            </small>
                          </span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => cancelProtection(plan.id)}
                          >
                            취소
                          </button>
                        </article>
                      ))}
                    </div>
                  )}
                  <small className="protection-disclaimer">
                    5초 간격으로 실제 KIS 시세를 확인하며, 체결 시 모의 호가
                    차이와 슬리피지를 반영해요.
                  </small>
                </>
              ) : (
                <p className="protection-empty">
                  {sellCapacity ? "선택한 종목을 보유하면 익절·손절 가격을 함께 설정할 수 있어요." : "보유 수량을 확인한 뒤 익절·손절을 설정할 수 있어요."}
                </p>
              )}
            </section>
          )}
          {portfolio.orders.length > 0 && (
            <div className="orders">
              <h3>최근 가상주문</h3>
              {portfolio.orders.slice(0, 4).map((order) => (
                <div key={order.id}>
                  <span>
                    <b>{order.symbol}</b>
                    <small>
                      {order.side === "BUY" ? "매수" : "매도"} {order.quantity}
                      주
                    </small>
                  </span>
                  <span className="order-status">
                    <em className={order.status}>
                      {order.status === "FILLED"
                        ? "체결"
                        : order.status === "OPEN"
                          ? "조건 대기"
                          : order.status === "TRIGGERED"
                            ? "조건 충족"
                            : order.status === "CANCELED"
                              ? "취소"
                              : "거절"}
                    </em>
                    {order.status === "FILLED" && order.slippageBps != null && (
                      <small className="execution-quality">
                        체결비용 {order.slippageBps.toFixed(1)}bp
                      </small>
                    )}
                    {["OPEN", "TRIGGERED"].includes(order.status) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => cancelOrder(order.id)}
                      >
                        주문취소
                      </button>
                    )}
                  </span>
                </div>
              ))}
            </div>
          )}
        </aside>
      </section>
      {workspaceView === "ASSETS" && holdingsReadState === "ready" && (
        <div id="asset-analysis" tabIndex={-1} role="group" aria-label="자산 분석">
          <AssetDashboard
            onSessionChange={onSessionChange}
            key={me?.coders_id} owner={me?.coders_id} profileState={profile.kind} retryProfile={profile.retry}
            portfolio={portfolio} formatMoney={money}
          />
        </div>
      )}
      {workspaceView === "MARKET" ? marketCheckup : null}
      {workspaceView === "MARKET" ? <div className="workspace-secondary">
        {workspaceView === "MARKET" ? <details className="workspace-environment" open={environmentOpen} onToggle={event => setEnvironmentOpen(event.currentTarget.open)}>
          <summary><BarChart3 size={18} aria-hidden="true"/><span><strong>투자 환경·비교 지표</strong><small>KOSPI 비교와 모의 체결 기준</small></span><ChevronDown size={17} aria-hidden="true"/></summary>
          {environmentOpen ? (
            <div className="workspace-environment-content">
              {knownSession !== null && (!portfolio.authenticated || me) ? <>
                <KospiBenchmarkCard key={`benchmark:${me?.coders_id}`} owner={me?.coders_id} onSessionChange={onSessionChange} />
                <SimulationControlCenter key={`statement:${me?.coders_id}`} authenticated={portfolio.authenticated} owner={me?.coders_id} onSessionChange={onSessionChange} onNotice={notify} />
              </> : <p role="status">계좌 확인 후 비교 지표와 명세서를 볼 수 있어요.</p>}
            </div>
          ) : null}
        </details> : null}
      </div> : null}
      <button
        type="button"
        className="mobile-ticket-trigger"
        aria-haspopup="dialog"
        aria-label={`${selectedName} ${activeSymbol} 모의주문 열기 · ${accountState === "error" ? "잔고 확인 필요" : "연습용 자금"}`}
        onClick={() => setMobileOrderOpen(true)}
      >
        <span>
          <span className="ticket-symbol">{selectedName.length <= 8 ? selectedName : activeSymbol}</span>
          <small>
            {accountState === "error" ? "잔고 확인 필요" : "연습용 자금"}
          </small>
        </span>
        <b>
          모의주문 <ArrowUpRight size={17} />
        </b>
      </button>
      <StockPilotFooter />
      {guideOpen ? <OnboardingGuide open onClose={closeGuide} onExplore={() => { closeGuide(); focusSearch(); }} /> : null}
      {confirmingOrder && quote && (
        <div
          className="order-confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) {
              setConfirmingOrder(false);
            }
          }}
        >
          <section
            className="order-confirm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="order-confirm-title"
          >
            <header className="order-review-head">
            <button
              type="button"
              className="confirm-close"
              aria-label="주문 확인 닫기"
              disabled={busy}
              onClick={() => setConfirmingOrder(false)}
            >
              <X size={18} />
            </button>
            <span className={`confirm-side ${side.toLowerCase()}`}>
              {side === "BUY" ? "모의 매수" : "모의 매도"}
            </span>
            <h2 id="order-confirm-title">주문 내용을 확인해 주세요</h2>
            <p>
              {selectedName} · {activeSymbol} · {quote.currency}
            </p>
            </header>
            <div className="order-review-scroll">
            <dl>
              <div>
                <dt>주문 방식</dt>
                <dd>{ORDER_LABELS[kind]}</dd>
              </div>
              <div>
                <dt>수량</dt>
                <dd className="private-value">{formatShares(requestedQuantity)}</dd>
              </div>
              <div>
                <dt>{kind === "LIMIT" || kind === "STOP_LIMIT" ? "희망 가격" : "기준 가격"}</dt>
                <dd>{estimatedPrice ? money(estimatedPrice, quote.currency) : "—"}</dd>
              </div>
              {kind === "STOP" || kind === "STOP_LIMIT" ? <div>
                <dt>감시 가격</dt>
                <dd>{estimate?.triggerPrice ? money(estimate.triggerPrice, quote.currency) : "—"}</dd>
              </div> : null}
              <div className="confirm-total">
                <dt>예상 주문금액</dt>
                <dd className="private-value">
                {grossLabel}
                </dd>
              </div>
            </dl>
            <OrderCosts estimate={projected} currency={activeCurrency} side={side} />
            <div className="confirm-simulation-note">
              <span>{orderExplanation(kind, side)}</span>
              <span>모의주문 · {quoteVenue(quote)} · {quoteFreshness.label}{detailQuoteAsOf ? <> · <time dateTime={detailQuoteAsOf}>{marketTimeFormat.format(new Date(detailQuoteAsOf))}</time> 한국시간</> : null}</span>
            </div>
            {!reviewChanged && <div className="confirm-checklist" aria-label="거래 전 안전 확인">
              <div className="confirm-checklist-head">
                <span>
                  <ShieldCheck size={15} /> 거래 전 안전 확인
                </span>
                <b>{orderSafetyCount}/4</b>
              </div>
              <p className="confirm-checklist-help">
                네 항목을 확인하면 가상주문을 접수할 수 있어요.
              </p>
              <div className="confirm-checklist-items">
                {orderSafetyItems.map((item) => (
                  <label
                    className={`confirm-check${item.disabled ? " disabled" : ""}`}
                    key={item.key}
                  >
                    <input
                      type="checkbox"
                      checked={orderSafetyChecks[item.key]}
                      disabled={item.disabled || busy}
                      onChange={() =>
                        setOrderSafetyChecks((current) => ({
                          ...current,
                          [item.key]: !current[item.key],
                        }))
                      }
                    />
                    <span className="confirm-check-copy">
                      <b>{item.label}</b>
                      <small>{item.detail}</small>
                    </span>
                  </label>
                ))}
              </div>
            </div>}
            </div>
            {reviewChanged && (
              <div role="alert" className="review-change-notice">
                {balanceExpired || accountState !== "ready"
                  ? "주문창에서 잔고와 가능 수량을 다시 확인해 주세요."
                  : "가격이나 주문 조건이 바뀌었어요. 입력한 내용은 그대로예요."}
              </div>
            )}
            <div className="confirm-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmingOrder(false)}
              >
                {reviewChanged ? "주문창으로" : "다시 확인"}
              </button>
              <button
                type="button"
                className={side.toLowerCase()}
                disabled={busy || !orderSafetyReady}
                onClick={() => void placeOrder()}
              >
                {busy
                  ? "처리 중"
                  : `${side === "BUY" ? "가상매수" : "가상매도"} 확정`}
              </button>
            </div>
          </section>
        </div>
      )}
      {toast && (
        <div className="toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </main>
  );
}
