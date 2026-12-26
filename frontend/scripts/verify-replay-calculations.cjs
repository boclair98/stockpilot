/* eslint-disable @typescript-eslint/no-require-imports -- Isolated Node test like verify-practice-prediction. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const filename = path.resolve(__dirname, "../lib/replay-calculations.ts");
const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const api = {};
vm.runInNewContext(code, { exports: api }, { filename });
const { compareStrategies, signedPercent, rateTone, replayBudget, tradeAmounts, receiptMoney, practiceCash, practiceAmount } = api;
const series = [100, 120, 90, 90, 90, 90, 90, 90, 90, 90, 90];
const near = (expected, value) => assert(Math.abs(expected - value) < 1e-8, `${value} ≠ ${expected}`);

test("cash has no return, drawdown or daily change even during a volatile stock period", () => {
  const { stock, results } = compareStrategies(series, 300);
  const cash = results.find(r => r.key === "WAIT");
  assert.equal(cash.path.length, 11);
  assert.equal(cash.daily.length, 10);
  assert(cash.path.every(amount => amount === 300));
  for (const metric of [cash.returnRate, cash.maxDrawdown, cash.bestDay, cash.worstDay, ...cash.daily]) {
    assert.equal(metric, 0);
    assert.equal(signedPercent(metric), "0.00%");
    assert.equal(rateTone(metric), "flat");
  }
  near(20, stock.bestDay);
  near(-25, stock.worstDay);
  assert.equal(cash.score, 100);
});

test("uninvested thirds count in the split account including on the first two days", () => {
  const { results } = compareStrategies(series, 300);
  const split = results.find(r => r.key === "SPLIT");
  near(320, split.path[1]);
  near(290, split.path[2]);
  near(290, split.finalValue);
  near(-10 / 3, split.returnRate);
  near(-30 / 320 * 100, split.maxDrawdown);
  near(20 / 300 * 100, split.bestDay);
  near(-30 / 320 * 100, split.worstDay);
  assert.equal(split.score, 83);
  assert.equal(results.find(r => r.key === "LUMP_SUM").score, 50);
});

test("fractional tranches use the original close and the third and sixth subsequent closes", () => {
  const { results } = compareStrategies([10, 11, 12, 20, 20, 20, 40, 40, 40, 40, 80], 30);
  const split = results.find(r => r.key === "SPLIT");
  near(40, split.path[3]);
  near(70, split.path[6]);
  near(140, split.finalValue);
  near(240, results.find(r => r.key === "LUMP_SUM").finalValue);
});

test("equal outcomes do not designate a unique winner, and the best falling day stays negative", () => {
  const flat = compareStrategies(Array(11).fill(115.25), 1000.01);
  assert.equal(flat.tied, true);
  for (const item of flat.results) {
    assert.equal(item.score, 50);
    assert.equal(item.best, false);
    assert.equal(item.bestDay, 0);
  }
  const prices = Array.from({ length: 11 }, (_, i) => 20 - i);
  assert.equal(signedPercent(compareStrategies(prices, 100).results[0].bestDay), "-5.00%");
  assert.match(signedPercent(compareStrategies(prices.reverse(), 100).results[0].worstDay), /^\+/);
  assert.equal(signedPercent(-0.0003), "0.00%");
  assert.equal(rateTone(-0.0003), "flat");
});

test("invalid data and budgets are not silently repaired", () => {
  assert.throws(() => compareStrategies(series.slice(1), 100));
  for (const invalid of [0, -5, NaN, Infinity]) {
    assert.throws(() => compareStrategies(series, invalid));
    assert.throws(() => compareStrategies([...series.slice(1), invalid], 100));
  }
  for (const value of ["", "-3", "0", "1e3", "2.500", "0x12", "Infinity"]) {
    assert.equal(replayBudget(value, "USD"), null);
    assert.equal(replayBudget(value, "KRW"), null);
  }
  assert.equal(replayBudget("1000.1", "KRW"), null);
  assert.equal(replayBudget("1000.1", "USD"), 1000.1);
  assert.equal(replayBudget("0.01", "USD"), 0.01);
});

test("historical Korean round trip accounts for every fee before rounding the final balance", () => {
  const buy = tradeAmounts(262000, 1, "KRW");
  const sell = tradeAmounts(248500, 1, "KRW");
  const initial = practiceCash("KRW");
  const krw = value => receiptMoney(value, "KRW");
  assert.equal(krw(buy.fee), "₩39.30");
  assert.equal(krw(buy.debit), "₩262,039.30");
  assert.equal(krw(initial - buy.debit), "₩9,737,960.70");
  assert.equal(krw(sell.fee), "₩37.275");
  assert.equal(krw(sell.saleTax), "₩497");
  assert.equal(krw(sell.credit), "₩247,965.725");
  const cash = initial - buy.debit + sell.credit;
  assert.equal(krw(cash), "₩9,985,926.425");
  assert.equal(Math.round(practiceAmount(cash)), 9985926);
});

test("historical US exercises retain sub-cent fees and exclude the KR sale tax", () => {
  const trade = tradeAmounts(215.31, 3, "USD");
  assert.equal(receiptMoney(trade.fee, "USD"), "$0.0968895");
  assert.equal(receiptMoney(trade.credit, "USD"), "$645.8331105");
  assert.equal(trade.saleTax, 0n);
  assert.equal(creditAfterTwoFees(trade), "$9,999.806221");
  function creditAfterTwoFees(t) { return receiptMoney(practiceCash("USD") - t.debit + t.credit, "USD"); }
  for (const invalid of [0, 1.5, 10001, -1, Infinity, NaN]) assert.equal(tradeAmounts(100, invalid, "USD"), null);
  assert.equal(tradeAmounts(0, 1, "USD"), null);
});
