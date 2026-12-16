"use client";

import {
  BookOpenCheck,
  BrainCircuit,
  CheckCircle2,
  Flame,
  Gauge,
  LogIn,
  Medal,
  RefreshCw,
  Send,
  Share2,
  ShieldCheck,
  Swords,
  Target,
  Trash2,
} from "lucide-react";
import Link from "next/link";
import PilotArt from "./PilotArt";
import PilotNavigation from "./PilotNavigation";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { signInHref } from "@/lib/identity";
import { failedPlanComparison, growthReflection, HORIZON_LABEL, reviewPrompt } from "@/lib/growth-reflection";
import FinancialSafetyReport, { type FinancialSafetyData } from "@/components/FinancialSafetyReport";
import InvestmentLicense, { ReflectionGuide, type InvestmentLicenseData } from "@/components/InvestmentLicense";
import PortfolioAnalytics from "@/components/PortfolioAnalytics";
import AdSlot from "@/components/AdSlot";
import { ApiRequestError, requestJson } from "@/lib/reliable-request";

type Choice = "BUY" | "HOLD" | "SELL";
type Challenge = {
  available: boolean;
  date: string;
  market?: "KR" | "US";
  currency?: "KRW" | "USD";
  context?: Array<{
    step: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>;
  answered: boolean;
  distribution: Record<Choice, number>;
  result?: {
    choice: Choice;
    score: number;
    correctChoice: Choice;
    movePercent: number;
    name: string;
    symbol: string;
    exchange: string;
    outcomePrice: number;
  };
};
type Skill = {
  overall: number;
  grade: string;
  return: number;
  risk: number;
  discipline: number;
  experience: number;
  maxDrawdown: number;
};
type Journal = {
  id: string;
  symbol: string;
  name: string;
  exchange: string;
  thesis: string;
  horizon: keyof typeof HORIZON_LABEL;
  targetReturn: number | null;
  stopLoss: number | null;
  confidence: number;
  review: string | null;
  outcome: "WIN" | "LOSS" | "EVEN" | "OPEN" | null;
  createdAt: string;
};
type GrowthData = {
  authenticated: boolean;
  webOwner?: string;
  challenge: Challenge;
  streak: number;
  skill: Skill | null;
  weeklyCard: {
    valuationComplete?: boolean;
    returnRate: number | null;
    tradeCount: number;
    journalCount: number;
    streak: number;
    skillScore: number | null;
    grade: string | null;
  } | null;
  journals: Journal[];
  recentOrders: Array<{ symbol: string; name: string; exchange: string }>;
  badges: Array<{ key: string; label: string }>;
  license: InvestmentLicenseData;
  financialSafety: FinancialSafetyData;
};

const CHOICE_LABEL: Record<Choice, string> = {
  BUY: "상승",
  HOLD: "횡보",
  SELL: "하락",
};
const OUTCOME_LABEL = {
  WIN: "계획 성공",
  LOSS: "계획 실패",
  EVEN: "본전",
  OPEN: "진행 중",
};

function isOverview(value: GrowthData) {
  return typeof value?.authenticated === "boolean" && typeof value.challenge?.available === "boolean"
    && Array.isArray(value.recentOrders) && Array.isArray(value.badges) && Array.isArray(value.journals)
    && value.journals.every(journal => journal && typeof journal.id === "string"
      && Object.hasOwn(HORIZON_LABEL, journal.horizon)
      && (journal.review === null || typeof journal.review === "string")
      && [journal.targetReturn, journal.stopLoss].every(rate => rate === null || Number.isFinite(rate)));
}

function rateLabel(rate: number | null) {
  return rate === null ? "미설정" : `${rate}%`;
}

function JournalComparison({ journals }: { journals: Journal[] }) {
  const [selected, setSelected] = useState<string[]>([]);
  const comparison = failedPlanComparison(journals, selected);
  if (!comparison) return null;
  const { choices, pair, question } = comparison;
  const dates = choices.map(item => new Date(item.createdAt).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }));
  const rows = [
    { label: "매매 이유", values: pair.map(item => item.thesis) },
    { label: "처음 세운 계획", values: pair.map(item =>
      `${HORIZON_LABEL[item.horizon]} · 확신 ${item.confidence}/5 · 목표 ${rateLabel(item.targetReturn)} · 손절 ${rateLabel(item.stopLoss)}`) },
    { label: "내가 남긴 복기", values: pair.map(item => item.review) },
  ];

  return (
    <details className="journal-comparison growth-sensitive">
      <summary id="journal-comparison">‘계획 실패’로 복기한 일지 비교하기 · {choices.length}건</summary>
      <p>최근 일지 {journals.length}건 중 직접 ‘계획 실패’로 표시한 기록이에요. 실제 손익을 뜻하지 않아요.</p>
      <div className="journal-pair">
        {pair.map((journal, side) => {
          const label = side === 0 ? "일지 A" : "일지 B";
          const index = choices.indexOf(journal);
          return choices.length === 2 ? (
            <div key={side}><b>{label} · {journal.name}</b> {dates[index]}</div>
          ) : (
              <label key={side}>{label} · {journal.name}
              <select value={index} onChange={event => {
                const chosen = choices[Number(event.target.value)];
                setSelected(pair.map((item, i) => (i === side ? chosen : item).id));
              }}>
                {dates.map((date, i) => (
                  <option key={i} value={i} disabled={choices[i] === pair[1 - side]}>{i + 1}. {date}{i !== index && ` · ${choices[i].name}`}</option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
      <dl>
        {rows.map(row => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            {row.values.map((value, side) => <dd key={side}><b>{side === 0 ? "A" : "B"}</b>{value}</dd>)}
          </div>
        ))}
      </dl>
      <p role="status">{question}</p>
      <p>다음 종가를 열기 전에 판단을 바꿀 조건 한 가지를 연습 화면의 ‘판단 메모’에 적어보세요.</p>
      <Link href="/practice">과거 시세로 연습하기</Link>
    </details>
  );
}

function ChallengeLine({ values }: { values: number[] }) {
  const points = useMemo(() => {
    if (!values.length) return "";
    const min = Math.min(...values);
    const max = Math.max(...values);
    const spread = max - min || 1;
    return values
      .map((value, index) => {
        const x = values.length === 1 ? 50 : 4 + (index / (values.length - 1)) * 92;
        const y = 88 - ((value - min) / spread) * 70;
        return `${x},${y}`;
      })
      .join(" ");
  }, [values]);
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="익명 종목 5거래일 가격 흐름">
      <path d="M4 25H96M4 50H96M4 75H96" />
      <polyline points={points} />
    </svg>
  );
}

export default function GrowthHub() {
  const [data, setData] = useState<GrowthData | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ target: string; message: string; saved?: boolean; uncertain?: boolean } | null>(null);
  const [readError, setReadError] = useState("");
  const activeRead = useRef<AbortController | null>(null);
  const sessionVersion = useRef(0);
  const verifiedOwner = useRef<string | undefined>(undefined);
  const writing = useRef(false);
  const [journalStock, setJournalStock] = useState("");
  const [thesis, setThesis] = useState("");
  const [horizon, setHorizon] = useState<Journal["horizon"]>("WEEK");
  const [targetReturn, setTargetReturn] = useState("");
  const [stopLoss, setStopLoss] = useState("");
  const [confidence, setConfidence] = useState("3");

  const reflection = data?.authenticated ? growthReflection(data.journals, !!data.recentOrders.length) : null;
  const nextReview = data?.authenticated ? data.journals.find(journal => !journal.review?.trim()) : null;
  const overviewReady = data !== null;

  // The license and weekly activity load above the destination of the practice link.
  useEffect(() => {
    if (!overviewReady || location.hash !== "#license-journal") return;
    const section = document.getElementById("license-journal");
    if (!section || (document.activeElement !== document.body && document.activeElement !== section)) return;
    section.focus({ preventScroll: true });
    section.scrollIntoView({ block: "start", behavior: "instant" });
  }, [overviewReady]);

  const expireSession = useCallback(() => {
    sessionVersion.current++;
    verifiedOwner.current = undefined;
    activeRead.current?.abort();
    setData(null);
    setReadError("로그인이 만료됐어요. 계정이 바뀌었다면 성장 기록을 다시 확인해 주세요.");
    setJournalStock("");
    setThesis("");
    setTargetReturn("");
    setStopLoss("");
    setHorizon("WEEK");
    setConfidence("3");
    setNotice(null);
  }, []);

  const load = useCallback(async () => {
    activeRead.current?.abort();
    const controller = new AbortController();
    activeRead.current = controller;
    try {
      const next = await requestJson<GrowthData>("/api/growth/overview", {
        credentials: "include",
        headers: verifiedOwner.current ? { "X-StockPilot-Owner": verifiedOwner.current } : undefined,
        cache: "no-store",
        signal: controller.signal,
      });
      if (!isOverview(next)) throw new Error("성장 기록의 응답을 확인하지 못했어요.");
      if (controller.signal.aborted) return;
      if (verifiedOwner.current && next.webOwner !== verifiedOwner.current) return expireSession();
      if (!next.authenticated) expireSession();
      else verifiedOwner.current = next.webOwner;
      setData(next);
      setReadError("");
      setNotice(null);
      if (next.authenticated && next.recentOrders[0]) {
        const choices = next.recentOrders.map(order => `${order.symbol}|${order.exchange}`);
        setJournalStock(current => choices.includes(current) ? current : choices[0]);
      }
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof ApiRequestError && [401, 403, 412].includes(reason.status ?? 0)) expireSession();
      else setReadError(reason instanceof Error ? reason.message : "성장 기록을 불러오지 못했어요.");
    } finally { if (activeRead.current === controller) activeRead.current = null; }
  }, [expireSession]);

  function feedback(target: string) {
    if (notice?.target !== target) return null;
    return (
      <section className="growth-feedback" role="status">
        {notice.message}
        {notice.uncertain && <button type="button" className="audit-retry" disabled={busy} onClick={() => void load()}>기록 다시 조회</button>}
        {notice.saved && data?.authenticated && data.journals.some(item => item.id === target && item.outcome === "LOSS")
          && failedPlanComparison(data.journals) && (
            <span className="growth-sensitive"><a href="#journal-comparison">계획 실패 일지 비교로 이동</a></span>
          )}
        {notice.saved && data?.license && <a href="#growth-license">면허와 다음 미션 확인하기</a>}
      </section>
    );
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => { window.clearTimeout(timer); activeRead.current?.abort(); };
  }, [load]);

  async function request(target: string, url: string, options: RequestInit) {
    if (!data?.authenticated) {
      window.location.assign(signInHref("/growth"));
      return null;
    }
    if (writing.current) return null;
    if (!verifiedOwner.current || verifiedOwner.current !== data.webOwner) {
      expireSession();
      return null;
    }
    writing.current = true;
    const version = sessionVersion.current;
    activeRead.current?.abort();
    setBusy(true);
    setNotice(null);
    try {
      const body = await requestJson<GrowthData | { removed: boolean }>(url, {
        ...options,
        credentials: "include",
        headers: { "Content-Type": "application/json", ...options.headers, "X-StockPilot-Owner": verifiedOwner.current },
      });
      if (version !== sessionVersion.current) return null;
      if (options.method === "DELETE" && body && "removed" in body && body.removed === true) {
        await load();
        if (version === sessionVersion.current) setNotice({ target: "journal", message: "투자일지를 삭제했어요." });
        return null;
      }
      if (!body || "removed" in body || !isOverview(body) || !body.authenticated) throw new ApiRequestError("저장 결과를 확인하지 못했어요.", null, true);
      if (body.webOwner !== verifiedOwner.current) { expireSession(); return null; }
      setData(body);
      setReadError("");
      return body;
    } catch (error) {
      if (version !== sessionVersion.current) return null;
      if (error instanceof ApiRequestError && [401, 403, 412].includes(error.status ?? 0)) {
        expireSession();
        return null;
      }
      const uncertain = error instanceof ApiRequestError && error.uncertain;
      setNotice({ target, uncertain, message: uncertain ? "처리 결과를 확인하지 못했어요. 같은 요청을 다시 보내기 전에 기록을 새로 조회해 주세요." : error instanceof Error ? error.message : "잠시 후 다시 시도해 주세요." });
      return null;
    } finally {
      setBusy(false);
      writing.current = false;
    }
  }

  async function answer(choice: Choice) {
    const body = await request("challenge", "/api/growth/challenge", {
      method: "POST",
      body: JSON.stringify({ choice }),
    });
    if (body) setNotice({ target: "challenge", message: "오늘의 선택을 기록했어요.", saved: true });
  }

  async function createJournal(event: FormEvent) {
    event.preventDefault();
    if (thesis.trim().length < 5) {
      setNotice({ target: "journal", message: "매매 이유를 앞뒤 공백 없이 5자 이상 적어주세요." });
      return;
    }
    const [symbol, exchange] = journalStock.split("|");
    const body = await request("journal", "/api/growth/journals", {
      method: "POST",
      body: JSON.stringify({
        symbol,
        exchange,
        thesis: thesis.trim(),
        horizon,
        targetReturn: targetReturn ? Number(targetReturn) : null,
        stopLoss: stopLoss ? Number(stopLoss) : null,
        confidence: Number(confidence),
      }),
    });
    if (body) {
      setThesis("");
      setTargetReturn("");
      setStopLoss("");
      setNotice({ target: "journal", message: "투자 이유와 계획을 비공개 일지에 저장했어요.", saved: true });
    }
  }

  async function submitReview(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const review = String(fields.get("review") ?? "").trim();
    if (review.length < 5) {
      setNotice({ target: id, message: "복기 내용을 앞뒤 공백 없이 5자 이상 적어주세요." });
      return;
    }
    const body = await request(id, `/api/growth/journals/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ review, outcome: fields.get("outcome") }),
    });
    if (body) {
      const reviewed = body.journals.filter(journal => journal.review?.trim()).length;
      setNotice({ target: id, message: `복기를 저장했어요. 최근 일지 ${body.journals.length}건 중 ${reviewed}건을 복기했어요.`, saved: true });
    }
  }

  async function removeJournal(id: string) {
    if (!confirm("이 투자일지를 삭제할까요?")) return;
    await request(id, `/api/growth/journals/${encodeURIComponent(id)}`, { method: "DELETE" });
  }

  async function shareGrowthLink() {
    const url = new URL("/growth", location.origin).href;
    setNotice(null);
    try {
      if (navigator.share) {
        await navigator.share({ title: "StockPilot 성장 허브", url });
      } else {
        await navigator.clipboard.writeText(url);
        setNotice({ target: "share", message: "개인 기록 없이 성장 허브 링크만 복사했어요." });
      }
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      setNotice({ target: "share", message: `직접 복사할 수 있는 링크: ${url}` });
    }
  }

  const challengeValues = data?.challenge.context?.map((item) => item.close) ?? [];

  return (
    <main className="growth-app">
      <PilotNavigation current="/growth" />

      <section className="growth-hero pilot-hero">
        <div>
          <PilotArt scene="growth" />
          <p>모의투자 · 성장 허브</p>
          <h1>수익보다 오래 남는<br />나만의 투자 습관</h1>
          <small>매일 5분 예측하고, 거래 전 계획하고, 거래 후 복기해 보세요.</small>
        </div>
        <aside>
          <Flame size={26} />
          <span><b>{data?.authenticated ? `${data.streak}일 연속 참여` : "연속 참여 기록"}</b><small>오늘의 익명 차트에 참여하면 기록이 쌓여요.</small></span>
        </aside>
      </section>

      {!data && !readError && <div className="growth-notice" role="status">면허와 투자 기록을 확인하고 있어요…</div>}
      {readError && <div className="growth-notice" role="alert"><p>{readError}</p>{data && <p>이전에 불러온 기록을 표시하고 있어요.</p>}<button type="button" className="audit-retry" disabled={busy} onClick={() => void load()}>다시 조회</button></div>}

      {data?.license ? (
        <InvestmentLicense authenticated={data.authenticated} data={data.license} reflection={reflection} />
      ) : reflection && <ReflectionGuide reflection={reflection} />}

      {data?.financialSafety && (
        <FinancialSafetyReport authenticated={data.authenticated} data={data.financialSafety} />
      )}

      {data && <div id="license-analytics">
        <PortfolioAnalytics key={data.webOwner ?? "guest"} guest={!data.authenticated} owner={data.webOwner} onExpired={expireSession} />
        {data.authenticated && <p className="growth-hidden">금액 가리기가 켜져 있어 투자 성과를 숨겼어요.</p>}
      </div>}

      <AdSlot placement="growth" />

      <section className="growth-primary-grid">
        <article className="daily-challenge" id="license-challenge">
          <div className="growth-section-head">
            <span><BrainCircuit size={18} /></span>
            <div><p>TODAY&apos;S 5 MIN</p><h2>오늘의 익명 차트</h2></div>
            {data?.challenge.market && <em>{data.challenge.market === "US" ? "미국 시장" : "한국 시장"}</em>}
          </div>
          {!data && !readError ? (
            <div className="growth-loading"><RefreshCw className="spin" size={19} /> 문제를 준비하고 있어요</div>
          ) : !data ? (
            <div className="challenge-unavailable">
              <p>오늘의 차트를 불러오지 못했어요.</p>
              <button type="button" className="audit-retry" disabled={busy} onClick={() => void load()}>차트 다시 조회</button>
            </div>
          ) : !data.challenge.available ? (
            <div className="challenge-unavailable">
              <p>오늘의 차트에 필요한 과거 시세가 아직 없어요.</p>
              <button type="button" className="audit-retry" disabled={busy} onClick={() => void load()}>차트 다시 조회</button>
            </div>
          ) : (
            <>
              <div className="challenge-chart">
                <ChallengeLine values={challengeValues} />
                <span>과거 5거래일 종가 흐름</span>
              </div>
              {!data.challenge.answered ? (
                <div className="challenge-actions">
                  <p>다음 거래일은 어떻게 움직였을까요?</p>
                  <div>
                    {(["BUY", "HOLD", "SELL"] as Choice[]).map((choice) => (
                      <button disabled={busy} key={choice} onClick={() => answer(choice)}>
                        {CHOICE_LABEL[choice]}
                      </button>
                    ))}
                  </div>
                  {!data.authenticated && <small>답을 기록하려면 Google 로그인이 필요합니다.</small>}
                </div>
              ) : data.challenge.result ? (
                <div className="challenge-result">
                  <span className={data.challenge.result.score ? "correct" : "wrong"}>
                    {data.challenge.result.score ? <CheckCircle2 size={17} /> : <Target size={17} />}
                    {data.challenge.result.score ? "예측 성공" : "다시 배우는 날"}
                  </span>
                  <b>{data.challenge.result.name} · 다음 날 {data.challenge.result.movePercent >= 0 ? "+" : ""}{data.challenge.result.movePercent.toFixed(2)}%</b>
                  <p>내 선택 {CHOICE_LABEL[data.challenge.result.choice]} · 정답 {CHOICE_LABEL[data.challenge.result.correctChoice]}</p>
                  <div>
                    {(["BUY", "HOLD", "SELL"] as Choice[]).map((choice) => (
                      <span key={choice}>{CHOICE_LABEL[choice]} <b>{data.challenge.distribution[choice]}%</b></span>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
          {feedback("challenge")}
        </article>

        <article className="skill-card">
          <div className="growth-section-head">
            <span><Gauge size={18} /></span>
            <div><p>SKILL SCORE</p><h2>StockPilot 실력 점수</h2></div>
          </div>
          {data?.authenticated && data.skill ? (
            <>
              <div className="skill-score">
                <strong>{data.skill.overall}</strong>
                <span><b>{data.skill.grade}</b><small>100점 만점</small></span>
              </div>
              <div className="skill-bars">
                {[
                  ["성과", data.skill.return],
                  ["위험관리", data.skill.risk],
                  ["투자원칙", data.skill.discipline],
                  ["경험", data.skill.experience],
                ].map(([label, value]) => (
                  <div key={String(label)}>
                    <span>{label}<b>{value}</b></span>
                    <i><em style={{ width: `${value}%` }} /></i>
                  </div>
                ))}
              </div>
              <p><ShieldCheck size={13} /> <span className="growth-sensitive">최대 낙폭 {data.skill.maxDrawdown.toFixed(2)}%p · </span>모의투자 학습용 점수예요.</p>
            </>
          ) : data && !data.authenticated ? (
            <div className="skill-login">
              <Gauge size={29} /><b>로그인하면 내 거래 습관을 계산해요</b>
              <a href={signInHref("/growth")}><LogIn size={14} /> Google로 시작하기</a>
            </div>
          ) : <p>{readError ? "점수를 확인하지 못했어요." : data?.weeklyCard?.valuationComplete === false
            ? "보유 내역과 시세가 모두 확인되면 실력 점수를 계산해요."
            : data ? "아직 점수가 없어요." : "점수를 확인하고 있어요…"}</p>}
        </article>
      </section>

      <section className="weekly-section" id="safety-weekly-card">
        <div className="growth-section-head">
          <span><Medal size={18} /></span>
          <div><p>WEEKLY REPORT</p><h2>최근 7일 활동</h2></div>
        </div>
        {data?.authenticated && data.weeklyCard ? (
          <div className="weekly-card">
            <div>
              <h3>{data.weeklyCard.grade && data.weeklyCard.skillScore !== null
                ? `${data.weeklyCard.grade} · 실력 점수 ${data.weeklyCard.skillScore}`
                : "평가 자료 확인 필요"}</h3>
              <p>최근 체결 주문 최대 100건과 일지 최대 20건 중 7일 내 작성한 기록이에요.</p>
            </div>
            <strong>
              <span className="growth-sensitive">{data.weeklyCard.returnRate !== null && Number.isFinite(data.weeklyCard.returnRate) ? `${data.weeklyCard.returnRate >= 0 ? "+" : ""}${data.weeklyCard.returnRate.toFixed(2)}%` : "—"}</span>
              <span className="growth-hidden">가림</span>
              <small>통합 누적 수익률</small>
            </strong>
            <dl>
              <div><dt>체결 주문</dt><dd>{data.weeklyCard.tradeCount}건</dd></div>
              <div><dt>투자일지</dt><dd>{data.weeklyCard.journalCount}회</dd></div>
              <div><dt>연속 참여</dt><dd>{data.weeklyCard.streak}일</dd></div>
            </dl>
            <button type="button" onClick={shareGrowthLink}><Share2 size={15} aria-hidden="true" /> 성장 허브 링크만 공유</button>
          </div>
        ) : (
          <div className="weekly-empty">{!data ? readError ? "최근 활동을 확인하지 못했어요." : "최근 활동을 확인하고 있어요…" : data.authenticated ? "최근 활동 자료가 아직 없어요." : "로그인하면 최근 체결 주문과 투자일지 수를 확인할 수 있어요."}</div>
        )}
        {feedback("share")}
        {data?.authenticated && !!data.badges.length && (
          <div className="growth-badges">
            {data.badges.map((badge) => <span key={badge.key}><Medal size={13} /> {badge.label}</span>)}
          </div>
        )}
      </section>

      <section className="journal-section" id="license-journal" tabIndex={-1} aria-labelledby="journal-title">
        <div className="growth-section-head">
          <span><BookOpenCheck size={18} /></span>
          <div><p>PRIVATE JOURNAL</p><h2 id="journal-title">투자일지와 복기</h2></div>
          <em>본인에게만 공개</em>
        </div>
        {data?.authenticated && <JournalComparison journals={data.journals} />}
        {!data ? (
          readError ? (
            <div className="growth-feedback">
              일지를 불러오지 못했어요.
              <button type="button" className="audit-retry" onClick={() => void load()}>일지 다시 조회</button>
            </div>
          ) : <p>투자일지를 확인하고 있어요…</p>
        ) : !data.authenticated ? (
          <div className="journal-login">
            <BookOpenCheck size={25} />
            <span><b>거래 이유를 남기면 실력으로 쌓입니다</b><small>투자일지는 리그와 다른 사용자에게 공개되지 않습니다.</small></span>
            <a href={signInHref("/growth")}><LogIn size={14} /> 로그인</a>
          </div>
        ) : (
          <div className="journal-grid">
            {data.recentOrders.length ? (
              <form className="journal-form" onSubmit={createJournal}>
                <h3>매매 이유와 계획 기록</h3>
                <label>최근 거래 종목<select required value={journalStock} onChange={(event) => setJournalStock(event.target.value)}>
                  {data.recentOrders.map((item) => (
                    <option key={`${item.exchange}:${item.symbol}`} value={`${item.symbol}|${item.exchange}`}>{item.name} · {item.symbol}</option>
                  ))}
                </select></label>
                <label>매수·매도한 이유<textarea required minLength={5} maxLength={500} value={thesis} onChange={(event) => setThesis(event.target.value)} placeholder="예: 실적 발표 후 추세가 유지되는지 확인했어요." /></label>
                <div>
                  <label>예상 기간<select value={horizon} onChange={(event) => setHorizon(event.target.value as typeof horizon)}>
                    {Object.entries(HORIZON_LABEL).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                  </select></label>
                  <label>확신 정도<select value={confidence} onChange={(event) => setConfidence(event.target.value)}>
                    {[1, 2, 3, 4, 5].map((value) => <option key={value} value={value}>{value} / 5</option>)}
                  </select></label>
                </div>
                <div>
                  <label>목표 수익률(%) · 선택<input type="number" min="-100" max="1000" step="any" value={targetReturn} onChange={(event) => setTargetReturn(event.target.value)} /></label>
                  <label>손절 기준(%) · 선택<input type="number" min="-100" max="0" step="any" value={stopLoss} onChange={(event) => setStopLoss(event.target.value)} /></label>
                </div>
                <button disabled={busy}><Send size={14} /> 비공개 계획 저장</button>
                {feedback("journal")}
              </form>
            ) : (
              <div className="journal-empty">
                <b>모의 체결 후 종목을 선택할 수 있어요.</b>
                <Link href="/#search-card">시장에서 종목 찾기</Link>
                {feedback("journal")}
              </div>
            )}
            <div className="journal-list">
              {data.journals.length ? data.journals.map((journal) => (
                <article key={journal.id} id={journal === nextReview ? "growth-next-review" : undefined} tabIndex={-1}>
                  <header>
                    <span><b>{journal.name}</b><small>{HORIZON_LABEL[journal.horizon]} 계획 · 확신 {journal.confidence}/5</small></span>
                    <button type="button" disabled={busy} aria-label={`${journal.name} 투자일지 삭제`} onClick={() => removeJournal(journal.id)}><Trash2 size={16} /></button>
                  </header>
                  <p className="growth-sensitive">{journal.thesis}</p>
                  <p className="growth-hidden">금액 가리기 · 일지 본문과 목표, 복기 내용을 숨겼어요.</p>
                  <div><span className="growth-sensitive">목표 {rateLabel(journal.targetReturn)}</span><span className="growth-sensitive">손절 {rateLabel(journal.stopLoss)}</span><span>{new Date(journal.createdAt).toLocaleDateString("ko-KR")}</span></div>
                  {journal.review?.trim() ? (
                    <blockquote className="growth-sensitive"><b>{journal.outcome ? OUTCOME_LABEL[journal.outcome] : "복기"}</b>{journal.review}</blockquote>
                  ) : (
                    <details open={journal === nextReview}>
                      <summary>거래 후 복기하기</summary>
                      <p>{reviewPrompt(journal)}</p>
                      <form onSubmit={(event) => submitReview(event, journal.id)}>
                        <select name="outcome" aria-label="직접 평가한 계획 결과" defaultValue="OPEN">
                          {Object.entries(OUTCOME_LABEL).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                        </select>
                        <textarea required name="review" aria-label="복기 내용" minLength={5} maxLength={500} placeholder="계획과 실제 행동을 비교해 5자 이상 적어보세요." />
                        <button disabled={busy}>복기 저장</button>
                      </form>
                    </details>
                  )}
                  {feedback(journal.id)}
                </article>
              )) : (
                <div className="journal-empty"><BookOpenCheck size={26} /><b>아직 투자일지가 없어요</b><p>첫 계획을 적고 결과를 복기해 보세요.</p></div>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="duel-cta">
        <span><Swords size={25} /></span>
        <div><p>HEAD TO HEAD</p><h2>친구와 1·3·7일 투자 배틀</h2><small>같은 시점의 가상자산으로 시작하고, 대결 중에는 서로의 보유 종목을 숨깁니다.</small></div>
        <Link href="/league"><Swords size={15} /> 1:1 대결 만들기</Link>
      </section>

      <footer className="growth-footer"><ShieldCheck size={14} /> 모든 점수·챌린지·대결은 모의투자 학습용이며 실제 투자 권유가 아닙니다.</footer>
    </main>
  );
}
