"use client";

import { useRef, useState } from "react";
import { Check, Pin, Star, X } from "lucide-react";
import { BROWSE_METRICS, navigateMarketBrowse, parseMarketBrowse, readMarketBrowse, type BrowseMetric } from "@/lib/market-browse";
import { DEFAULT_HOME, homeHref, readHome, saveHome, type MarketHome } from "@/lib/market-home";

function label(home: MarketHome) {
  if (home.metric === "WATCH") return "관심종목";
  return `${home.market === "KR" ? "국내" : "미국"} · ${BROWSE_METRICS.find(([code]) => code === home.metric)?.[1]}`;
}

export default function MarketHomeSettings({ watching, notify }: { watching: boolean; notify: (text: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState<MarketHome>(DEFAULT_HOME);
  const [market, setMarket] = useState<"KR" | "US" | "WATCH">("KR");
  const [metric, setMetric] = useState<BrowseMetric>("CAP");
  const [error, setError] = useState(false);
  const choice: MarketHome = market === "WATCH" ? { metric: "WATCH" } : { market, metric };

  function open() {
    const current = parseMarketBrowse(readMarketBrowse());
    setSaved(readHome() ?? DEFAULT_HOME);
    setMarket(watching ? "WATCH" : current.market);
    setMetric(current.metric);
    setError(false);
    dialog.current?.showModal();
  }

  function apply(next: MarketHome | null) {
    if (!saveHome(next)) {
      setError(true);
      return;
    }
    dialog.current?.close();
    const home = next ?? DEFAULT_HOME;
    navigateMarketBrowse(homeHref(home));
    notify(next ? `첫 화면 설정 완료 · ${label(home)}` : "첫 화면을 국내 시가총액으로 되돌렸어요.");
  }

  return (
    <div className="market-home">
      <button type="button" className="home-trigger" aria-haspopup="dialog" aria-label="첫 화면 설정" onClick={open}>
        <Pin size={15} aria-hidden="true" /> 첫 화면
      </button>
      <dialog ref={dialog} aria-labelledby="home-title" aria-describedby="home-scope" onKeyDown={event => event.stopPropagation()}>
        <header>
          <h2 id="home-title">첫 화면 설정</h2>
          <button type="button" aria-label="설정 닫기" onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true" /></button>
        </header>
        <p id="home-scope">이 브라우저에서 StockPilot을 열면 가장 먼저 보여요.</p>
        <p className="home-current">현재 설정 <strong>{label(saved)}</strong></p>
        <fieldset>
          <legend>시작할 곳</legend>
          <div className="home-options">
            {(["KR", "US", "WATCH"] as const).map(code => (
              <button key={code} type="button" aria-pressed={market === code} onClick={() => setMarket(code)}>
                {code === "WATCH" ? <><Star size={15} aria-hidden="true" />관심종목</> : code === "KR" ? "국내" : "미국"}
              </button>
            ))}
          </div>
        </fieldset>
        {market !== "WATCH" ? (
          <fieldset>
            <legend>먼저 볼 목록</legend>
            <div className="home-options home-lists">
              {BROWSE_METRICS.map(([code, text]) => (
                <button key={code} type="button" onClick={() => setMetric(code)} aria-pressed={metric === code}>
                  {text}{metric === code ? <Check size={16} aria-hidden="true" /> : null}
                </button>
              ))}
            </div>
          </fieldset>
        ) : <p>로그인 중에는 내 계정에, 로그인 전에는 이 브라우저에 저장한 종목을 보여요.</p>}
        {error ? <p role="alert">설정을 저장하지 못했어요. 브라우저의 사이트 데이터 저장 권한을 확인해 주세요.</p> : null}
        <footer>
          <button type="button" onClick={() => apply(null)}>기본값 복원</button>
          <button className="home-submit" type="button" onClick={() => apply(choice)}>저장하고 보기</button>
        </footer>
      </dialog>
    </div>
  );
}
