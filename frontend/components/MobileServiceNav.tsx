"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BookOpen,
  BarChart3,
  BadgeCheck,
  BrainCircuit,
  Check,
  ChevronDown,
  ChevronRight,
  Gauge,
  GraduationCap,
  Home,
  Star,
  Wallet,
  History,
  Menu,
  Search,
  MessageCircle,
  ShieldCheck,
  Trophy,
  UserRound,
  X,
} from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useDialogFocus } from "@/lib/dialog-focus";
import { ALL_INSTRUMENTS_HREF, followMarketBrowseLink } from "@/lib/market-browse";
import { comparisonWatchlistHref } from "@/lib/stock-comparison";
import WorkspaceControls from "./WorkspaceControls";
const subscribeHash = (callback: () => void) => {
  window.addEventListener("hashchange", callback);
  window.addEventListener("popstate", callback);
  window.addEventListener("stockpilot:market-browse", callback);
  window.addEventListener("stockpilot:comparison", callback);
  return () => { window.removeEventListener("hashchange", callback); window.removeEventListener("popstate", callback); window.removeEventListener("stockpilot:market-browse", callback); window.removeEventListener("stockpilot:comparison", callback); };
};
const readHash = () => window.location.hash;
const readComparison = () => window.location.pathname === "/compare" ? window.location.search : "";

const primaryItems = [
  { href: "/#market-rankings", label: "시장", icon: Home },
  { href: "/#favorite-board-title", label: "관심", icon: Star },
  { href: "/#holdings", label: "내 자산", icon: Wallet },
  { href: "/#decision-review", label: "매매 기록", icon: History },
];

const menuGroups = [
  { title: "투자 도구", collapsed: false, items: [
    { href: ALL_INSTRUMENTS_HREF, label: "전체 종목", icon: Search },
    { href: "/compare", label: "종목 비교", icon: BarChart3 },
    { href: "/notifications", label: "알림 모아보기", icon: MessageCircle },
    { href: "/account-tools", label: "계좌 관리", icon: Wallet },
  ] },
  { title: "계정과 도움말", collapsed: false, items: [
    { href: "/profile", label: "내 프로필", icon: UserRound },
    { href: "/support", label: "고객지원", icon: ShieldCheck },
    { href: "/guide", label: "처음 이용 안내", icon: BookOpen },
  ] },
  { title: "학습·커뮤니티·플랜", collapsed: true, items: [
    { href: "/practice", label: "투자 연습", icon: BrainCircuit },
    { href: "/learn", label: "주식 학습", icon: GraduationCap },
    { href: "/growth", label: "성장 허브", icon: Gauge },
    { href: "/league", label: "수익률 리그", icon: Trophy },
    { href: "/lounge", label: "투자 라운지", icon: MessageCircle },
    { href: "/pricing", label: "Pro 플랜", icon: BadgeCheck },
  ] },
];

function isCurrent(pathname: string, href: string) {
  return pathname === href || (href !== "/" && pathname.startsWith(href + "/"));
}

// Long labels can occupy two lines. Keep the order action above the actual
// tab bar, including its safe area, even after a text-size change.
function trackTabBar(node: HTMLElement | null) {
  if (!node || typeof ResizeObserver === "undefined") return;
  const root = document.documentElement.style;
  const observer = new ResizeObserver(() => {
    const height = node.getBoundingClientRect().height;
    if (height) root.setProperty("--tab-bar-height", `${Math.ceil(height)}px`);
    else root.removeProperty("--tab-bar-height");
  });
  observer.observe(node, { box: "border-box" });
  return () => {
    observer.disconnect();
    root.removeProperty("--tab-bar-height");
  };
}

export default function MobileServiceNav() {
  const pathname = usePathname();
  const hash = useSyncExternalStore(subscribeHash, readHash, () => "");
  const comparisonQuery = useSyncExternalStore(subscribeHash, readComparison, () => "");
  const compare = new URLSearchParams(comparisonQuery);
  const [open, setOpen] = useState(false);
  const closeMenu = useCallback(() => setOpen(false), [setOpen]);
  useDialogFocus(open, ".mobile-menu-sheet", closeMenu);
  const hideNavigation = pathname.startsWith("/operations");

  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia("(min-width: 1024px)");
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) closeMenu();
    };
    document.body.classList.add("mobile-menu-open");
    desktop.addEventListener("change", closeOnDesktop);
    return () => {
      document.body.classList.remove("mobile-menu-open");
      desktop.removeEventListener("change", closeOnDesktop);
    };
  }, [open, closeMenu]);

  if (hideNavigation) return null;

  const moreActive = menuGroups.some(group => group.items.some(item => isCurrent(pathname, item.href)));

  return (
    <>
      {open && (
        <div className="mobile-menu-layer">
          <button
            type="button"
            className="mobile-menu-backdrop"
            aria-label="전체 메뉴 닫기"
            onClick={closeMenu}
          />
          <section
            id="mobile-menu-sheet"
            className="mobile-menu-sheet investor-menu-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-menu-title"
          >
            <header>
              <h2 id="mobile-menu-title">더보기</h2>
              <button
                type="button"
                onClick={closeMenu}
                aria-label="전체 메뉴 닫기"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </header>

            <section className="mobile-menu-settings" aria-labelledby="mobile-menu-settings-title">
              <h3 id="mobile-menu-settings-title">화면 설정</h3>
              <WorkspaceControls expanded />
            </section>

            {menuGroups.map(({ title, collapsed, items }) => {
              const menu = <div className="mobile-menu-list">
                {items.map(({ href, label, icon: Icon }) => {
                  const active = isCurrent(pathname, href);
                  return <Link
                    className={active ? "active" : ""}
                    aria-current={active ? "page" : undefined}
                    href={href}
                    prefetch={false}
                    key={href}
                    onClick={event => { followMarketBrowseLink(event); closeMenu(); }}
                  >
                    <Icon size={18} aria-hidden="true" />
                    <span>{label}</span>
                    {active ? <Check size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                  </Link>;
                })}
              </div>;
              return collapsed ? <details className="mobile-menu-secondary" key={title}>
                <summary>{title}<ChevronDown size={17} aria-hidden="true" /></summary>
                {menu}
              </details> : <section className="mobile-menu-group" key={title}>
                <h3>{title}</h3>
                {menu}
              </section>;
            })}

            <p className="mobile-menu-disclaimer">모의투자 서비스 · 실제로 주문하지 않아요.</p>
            <footer>
              <Link href="/privacy" onClick={closeMenu}>
                개인정보처리방침
              </Link>
              <Link href="/terms" onClick={closeMenu}>
                이용약관
              </Link>
            </footer>
          </section>
        </div>
      )}

      <nav ref={trackTabBar} className="mobile-service-nav investor-mobile-nav" aria-label="모바일 주요 메뉴">
        {primaryItems.map(({ href, label, icon: Icon }) => {
          const active = href === "/#market-rankings"
            ? pathname === "/" && (!hash || ["#market-rankings", "#search-card", "#kr-top", "#us-top"].includes(hash))
            : pathname + hash === href;
          const target = pathname === "/compare" && href === "/#favorite-board-title" && compare.has("items")
            ? comparisonWatchlistHref(compare.get("items") || "", compare.get("days")) : href;
          return (
            <a
              href={target}
              className={active ? "active" : ""}
              aria-current={active ? "page" : undefined}
              key={href}
              onClick={(event)=>{
                if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || pathname !== "/") return;
                event.preventDefault();
                window.location.hash=href.split("#")[1];
                window.dispatchEvent(new Event("hashchange"));
              }}
            >
              <span>
                <Icon size={20} strokeWidth={active ? 2.35 : 1.8} aria-hidden="true" />
              </span>
              <small>{label}</small>
            </a>
          );
        })}
        <button
          type="button"
          className={open || moreActive ? "active" : ""}
          aria-expanded={open}
          aria-controls="mobile-menu-sheet"
          onClick={() => setOpen((value) => !value)}
        >
          <span>
            <Menu size={20} strokeWidth={open || moreActive ? 2.35 : 1.8} aria-hidden="true" />
          </span>
          <small>더보기</small>
        </button>
      </nav>
    </>
  );
}
