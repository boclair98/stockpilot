export const HORIZON_LABEL = {
  DAY: "하루",
  WEEK: "1주",
  MONTH: "1개월",
  LONG: "장기",
};

type Plan = {
  horizon: keyof typeof HORIZON_LABEL;
  targetReturn: number | null;
  stopLoss: number | null;
  review: string | null;
};

const minimumPlans = 3;

// Both counts use the same capped set of filled orders. recentOrders is a
// deduplicated picker and cannot supply either of these numbers.
export function tradingPattern(missions: readonly { key: string; current: number }[]) {
  const filled = missions.find(item => item.key === "first-order")?.current;
  const instruments = missions.find(item => item.key === "three-instruments")?.current;
  if (!filled || !Number.isSafeInteger(filled) || filled < 3 || !instruments
    || !Number.isSafeInteger(instruments) || instruments < 1 || instruments > filled) return null;
  return instruments === 1
    ? `최근 체결 ${filled}건은 모두 한 종목이에요.`
    : `최근 체결 ${filled}건에서 ${instruments}개 종목을 거래했어요.`;
}

function hasLimits(plan: Plan) {
  return Number.isFinite(plan.targetReturn) && Number.isFinite(plan.stopLoss);
}

export function reviewPrompt(plan: Plan) {
  if (!hasLimits(plan)) return "처음 판단을 바꿀 만한 조건은 무엇이었나요?";
  return `${HORIZON_LABEL[plan.horizon]} 계획에서 정한 목표와 손절 기준이 실제 판단에 어떤 영향을 줬나요?`;
}

// The overview contains recent journals (newest first), not a trade-to-journal mapping.
export function growthReflection(plans: readonly Plan[], canWrite: boolean) {
  const total = plans.length;
  const pending = plans.filter(plan => !plan.review?.trim());
  const planned = plans.filter(hasLimits).length;
  const counts = { DAY: 0, WEEK: 0, MONTH: 0, LONG: 0 };
  for (const plan of plans) counts[plan.horizon]++;
  const majority = (Object.keys(counts) as Plan["horizon"][]).find(key => counts[key] > total / 2);
  const tendency = total < minimumPlans
    ? total ? `투자일지 ${minimumPlans - total}건을 더 쓰면 예상 기간을 비교할 수 있어요.` : "투자일지 3건부터 계획한 기간을 비교할 수 있어요."
    : majority
      ? `${total}건 중 ${counts[majority]}건에서 예상 기간을 ${HORIZON_LABEL[majority]}로 잡았어요.`
      : "여러 기간을 계획했어요. 절반을 넘는 예상 기간은 없어요.";

  const summary = { total, planned, reviewed: total - pending.length, tendency };
  if (pending.length) {
    return { ...summary, href: "#growth-next-review", action: "최근 일지 복기하기", prompt: reviewPrompt(pending[0]) };
  }
  if (!canWrite) {
    return {
      ...summary, href: "/#search-card", action: "시장 둘러보기",
      prompt: "모의주문이 체결되면 해당 종목을 선택해 매매 이유와 예상 기간을 남길 수 있어요.",
    };
  }
  if (!total || planned < total || total < minimumPlans) {
    return {
      ...summary, href: "#license-journal", action: total ? "다음 계획 쓰기" : "첫 투자일지 쓰기",
      prompt: total && planned < total
        ? "다음 일지에는 목표와 손절 기준을 함께 적고, 그 기준을 정한 이유를 남겨보세요."
        : "최근 체결 종목에서 하나를 골라 판단 근거와 예상 기간을 적어보세요.",
    };
  }
  return {
    ...summary, href: "/#decision-review", action: "매매 기록 확인하기",
    prompt: "최근 일지를 모두 복기했어요. 체결 시점과 계획을 대조해 다음에도 지킬 원칙을 찾아보세요.",
  };
}

export type GrowthReflection = ReturnType<typeof growthReflection>;
