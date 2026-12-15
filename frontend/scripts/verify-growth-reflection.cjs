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
const { growthReflection, tradingPattern } = helpers;

const day = { horizon: "DAY", targetReturn: 0, stopLoss: 0, review: "이유를 다시 확인했어요." };
const week = { ...day, horizon: "WEEK", stopLoss: null };
const pending = { ...day, review: null };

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
