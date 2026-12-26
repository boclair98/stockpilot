"use client";

import {
  ArrowRight,
  BadgeCheck,
  Check,
  CircleHelp,
  Crown,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";
import Link from "next/link";
import PilotArt from "./PilotArt";
import PilotNavigation from "./PilotNavigation";
import { useCallback, useEffect, useMemo, useState } from "react";

import { signInHref, useMe } from "@/lib/identity";
import {
  FALLBACK_PLANS,
  type BillingPlan,
  type BillingPlanId,
  priceText,
} from "@/lib/billing";

type PlanResponse = {
  plans: BillingPlan[];
};

// The server currently exposes only free access and paid-plan launch alerts.
// A configured provider alone isn't confirmation that checkout is available.
function isCatalog(value: PlanResponse | null): value is PlanResponse {
  if (!value || !Array.isArray(value.plans) || value.plans.length !== FALLBACK_PLANS.length) return false;
  return FALLBACK_PLANS.every(entry => value.plans.some(plan =>
    plan?.id === entry.id && plan.status === entry.status &&
    typeof plan.name === "string" && typeof plan.description === "string" &&
    typeof plan.period === "string" && typeof plan.eyebrow === "string" &&
    Number.isSafeInteger(plan.priceKrw) && plan.priceKrw >= 0 &&
    Array.isArray(plan.features) && plan.features.every(feature => typeof feature === "string") &&
    Number.isSafeInteger(plan.limits?.historyDays) && [plan.limits.alerts, plan.limits.leagues]
      .every(limit => limit === null || Number.isSafeInteger(limit))
  ));
}

const planIcons: Record<BillingPlanId, typeof BadgeCheck> = {
  FREE: ShieldCheck,
  PRO: Crown,
  TEAM: Users,
};

const planHighlights: Record<BillingPlanId, string> = {
  FREE: "처음 시작하는 투자 학습",
  PRO: "나만의 투자 습관을 복기",
  TEAM: "스터디·교육기관 운영",
};

function formatLimit(value: number | null, suffix: string) {
  return value === null ? "무제한" : `${value}${suffix}`;
}

export default function PricingPage() {
  const me = useMe();
  const [catalog, setCatalog] = useState<PlanResponse>({
    plans: FALLBACK_PLANS,
  });
  const [selectedPlan, setSelectedPlan] = useState<BillingPlanId | null>(null);
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/billing/plans", {
      credentials: "include",
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: PlanResponse | null) => {
        if (controller.signal.aborted) return;
        if (!isCatalog(payload)) {
          setUnavailable(true);
          return;
        }
        setCatalog(payload);
      })
      .catch(() => { if (!controller.signal.aborted) setUnavailable(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [attempt]);

  const planMap = useMemo(
    () => new Map(catalog.plans.map((plan) => [plan.id, plan])),
    [catalog.plans],
  );

  const requestPlan = useCallback(
    async (planId: BillingPlanId) => {
      if (planId === "FREE") {
        window.location.assign("/");
        return;
      }
      if (!me) {
        window.location.assign(signInHref("/pricing"));
        return;
      }
      setSelectedPlan(planId);
      setNotice("");
      try {
        const response = await fetch(
          "/api/billing/interests",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ planId }),
          },
        );
        const body = await response.json().catch(() => ({}));
        if (response.ok && body?.ok === true && body.planId === planId && body.status === "interest_recorded") {
          setNotice(`${planMap.get(planId)?.name ?? planId} 출시 알림을 신청했어요.`);
          return;
        }
        if (response.status === 401) {
          window.location.assign(signInHref("/pricing"));
          return;
        }
        const message = body?.detail?.message ?? body?.detail;
        setNotice(typeof message === "string" ? message : "신청 결과를 확인하지 못했어요.");
      } catch {
        setNotice("네트워크가 잠시 불안정해요. 잠시 후 다시 시도해 주세요.");
      } finally {
        setSelectedPlan(null);
      }
    },
    [me, planMap],
  );

  return (
    <main className="pricing-page">
      <PilotNavigation current="/pricing" />

      <section className="pricing-hero pilot-hero">
        <div>
          <PilotArt scene="pricing" />
          <p>모의투자</p>
          <h1>이용 플랜</h1>
          <span>시세 조회와 모의주문은 무료예요. 복기와 팀 기능을 비교해 보세요.</span>
        </div>
        <div className="pricing-hero-proof">
          <ShieldCheck size={19} />
          <b>실거래 없는 학습 서비스</b>
          <small>실제 증권계좌와 연결되지 않아요.</small>
        </div>
      </section>

      {notice && <div className="pricing-notice" role="status" aria-live="polite">{notice}</div>}

      <section className="pricing-section" aria-labelledby="pricing-title">
        <div className="pricing-section-head">
          <h2 id="pricing-title">플랜별 기능과 요금</h2>
          {loading ? <span role="status"><RefreshCw className="spin" size={13} /> 요금제 확인 중</span> :
            unavailable ? <div className="plan-retry" role="alert">
              최신 요금을 불러오지 못해 참고용 요금을 표시해요.
              <button className="audit-retry" type="button" onClick={() => {
                setUnavailable(false);
                setLoading(true);
                setAttempt(value => value + 1);
              }}>다시 조회</button>
            </div> : <span>유료 플랜은 출시 알림만 신청할 수 있어요.</span>}
        </div>
        <div className="pricing-grid">
          {catalog.plans.map((plan) => {
            const Icon = planIcons[plan.id];
            const isPro = plan.id === "PRO";
            return (
              <article className={`pricing-card${isPro ? " featured" : ""}`} key={plan.id}>
                {isPro && <span className="pricing-popular"><Crown size={13} /> 개인 심화 학습</span>}
                <div className="pricing-card-head">
                  <span className={`pricing-plan-icon ${plan.id.toLowerCase()}`}><Icon size={19} /></span>
                  <div><small>{plan.eyebrow}</small><h3>{plan.name}</h3></div>
                </div>
            <p className="pricing-highlight">{plan.id !== "FREE" && "출시 예정 · "}{planHighlights[plan.id]}</p>
                <p className="pricing-description">{plan.description}</p>
                <div className="pricing-price"><strong>{priceText(plan.priceKrw)}</strong><small>{plan.period}</small></div>
                <ul>
                  {plan.features.map((feature) => <li key={feature}><Check size={15} />{feature}</li>)}
                </ul>
                <button
                  type="button"
                  className={`pricing-cta ${plan.id.toLowerCase()}`}
                  disabled={selectedPlan !== null || (plan.id !== "FREE" && (loading || unavailable))}
                  onClick={() => void requestPlan(plan.id)}
                >
                  {selectedPlan === plan.id ? <><RefreshCw className="spin" size={15} /> 처리 중</> : plan.id === "FREE" ? "무료로 시작" : loading ? "확인 중" : "출시 알림 신청"}
                  <ArrowRight size={15} />
                </button>
              </article>
            );
          })}
        </div>
        <p className="pricing-footnote">모든 가격은 부가세·결제 수수료 적용 전 기준이며, 실제 결제 전 최종 금액과 환불 조건을 다시 안내합니다.</p>
      </section>

      <section className="pricing-compare" aria-labelledby="compare-title">
        <div className="pricing-section-head"><h2 id="compare-title">플랜별 이용 한도</h2></div>
        <div className="pricing-table-wrap">
          <table>
            <thead><tr><th>항목</th>{catalog.plans.map((plan) => <th key={plan.id}>{plan.name}</th>)}</tr></thead>
            <tbody>
              <tr><th>가격 알림</th>{catalog.plans.map((plan) => <td key={plan.id}>{formatLimit(plan.limits.alerts, "개")}</td>)}</tr>
              <tr><th>비공개 리그</th>{catalog.plans.map((plan) => <td key={plan.id}>{formatLimit(plan.limits.leagues, "개")}</td>)}</tr>
              <tr><th>복기 데이터</th>{catalog.plans.map((plan) => <td key={plan.id}>{plan.limits.historyDays >= 3650 ? "전체 기간" : `${plan.limits.historyDays}일`}</td>)}</tr>
              <tr><th>팀 대시보드</th>{catalog.plans.map((plan) => <td key={plan.id}>{plan.id === "TEAM" ? "지원" : "—"}</td>)}</tr>
            </tbody>
          </table>
        </div>
      </section>

      {!loading && !unavailable && <section className="pricing-trust">
        <CircleHelp size={17} aria-hidden="true" />
        <p>출시 알림을 신청해도 결제되거나 구독이 시작되지 않아요.</p>
      </section>}

      <footer className="service-page-footer pricing-footer"><b>StockPilot</b><span>실제 시세 기반 가상투자 학습 서비스</span><div><Link href="/guide">이용 가이드</Link><Link href="/privacy">개인정보처리방침</Link><Link href="/terms">이용약관</Link></div></footer>
    </main>
  );
}
