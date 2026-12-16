/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const source = fs.readFileSync(path.resolve(__dirname, "../lib/growth-reflection.ts"), "utf8");
const helpers = {};
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText, { exports: helpers });
const { failedPlanComparison, growthReflection, tradingPattern } = helpers;

const day = { horizon: "DAY", targetReturn: 0, stopLoss: 0, review: "이유를 다시 확인했어요." };
const week = { ...day, horizon: "WEEK", stopLoss: null };
const pending = { ...day, review: null };
const failed = { ...day, id: "first", outcome: "LOSS", thesis: "비공개 매매 이유", review: "비공개 복기 내용" };
const previous = { ...failed, id: "second", stopLoss: null };
const older = { ...previous, id: "third", horizon: "MONTH" };

test("comparison requires two distinct, explicitly failed, reviewed journals", () => {
  const others = ["WIN", "EVEN", "OPEN", null, undefined, "loss"].map((outcome, i) => ({
    ...failed, id: String(i), outcome, review: "계획 실패", targetReturn: -5,
  }));
  assert.equal(failedPlanComparison([]), null);
  assert.equal(failedPlanComparison([
    failed, ...others, { ...failed }, { ...failed, id: " " },
    { ...previous, review: " \n " }, { ...older, review: null },
  ]), null);
  const result = failedPlanComparison([others[0], failed, others[1], previous, older]);
  assert.equal(result.choices.length, 3);
  assert.equal(result.pair[0], failed);
  assert.equal(result.pair[1], previous);
  assert.doesNotMatch(JSON.stringify(growthReflection([failed, previous, older], true)), /비공개|first|second|third/);
});

test("selections use the current response, never a stale review or the same entry twice", () => {
  const selected = ["third", "first"];
  const changed = { ...older, review: "새로 확인한 내용" };
  const { pair } = failedPlanComparison([failed, previous, changed], selected);
  assert.equal(pair[0], changed);
  assert.equal(pair[1], failed);
  for (const ids of [selected, ["first", "first"], ["second", "third"]]) {
    const result = failedPlanComparison([failed, previous], ids);
    assert.equal(new Set(result.pair).size, 2);
    assert.ok(result.pair.every(item => item === failed || item === previous));
  }
  assert.equal(failedPlanComparison([previous], selected), null);
});

test("prompts compare stated criteria, distinguishing zero from unset without inferring losses", () => {
  const prompt = (one, two) => failedPlanComparison([one, two]).question;
  assert.match(prompt(failed, { ...previous, stopLoss: 0 }), /손절 기준이 같아요/);
  assert.match(prompt(failed, previous), /하루/);
  assert.match(prompt(previous, older), /예상 기간이 달라요/);
  assert.doesNotMatch(prompt(previous, older), /손절|손실|비공개/);
});

test("no inferred trading tendency from one or two plans; onboarding depends on picker availability", () => {
  assert.equal(growthReflection([], false).href, "/#search-card");
  assert.equal(growthReflection([], true).href, "#license-journal");
  const short = growthReflection([day, day], true);
  assert.match(short.tendency, /1건을 더/);
  assert.doesNotMatch(short.tendency, /하루/);
});

test("an unfinished review takes precedence; a zero limit counts and blank notes are not reviews", () => {
  const guide = growthReflection([week, pending, { ...week, review: " " }], false);
  assert.equal(guide.href, "#growth-next-review");
  assert.equal(guide.planned, 1);
  assert.equal(guide.reviewed, 1);
  assert.match(guide.tendency, /3건 중 2건.*1주/);
  assert.match(guide.prompt, /하루/);
  assert.doesNotMatch(JSON.stringify(guide), /이유를 다시 확인했어요/);
});

test("a tie does not pick a favorite; feedback updates with completed plans", () => {
  const mixed = growthReflection([day, week, day, week], true);
  assert.match(mixed.tendency, /절반을 넘는.*없어요/);
  assert.equal(mixed.href, "#license-journal");
  assert.equal(growthReflection([day, day, day], true).href, "/#decision-review");
});

test("instrument breadth uses matching uncapped mission values and suppresses weak or inconsistent evidence", () => {
  const counts = (orders, instruments) => [
    { key: "first-order", current: orders },
    { key: "three-instruments", current: instruments },
  ];
  assert.equal(tradingPattern([]), null);
  assert.equal(tradingPattern(counts(2, 1)), null);
  assert.equal(tradingPattern(counts(3, 4)), null);
  assert.equal(tradingPattern(counts(4, undefined)), null);
  assert.match(tradingPattern(counts(8, 1)), /8건.*한 종목/);
  assert.match(tradingPattern(counts(100, 15)), /100건.*15개 종목/);
});
