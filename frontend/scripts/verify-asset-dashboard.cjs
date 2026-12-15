/* eslint-disable @typescript-eslint/no-require-imports -- Local CommonJS checks, no requests. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
const domain = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync("lib/asset-dashboard.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: domain });

const stock = (symbol, value, usd = false) => ({
  symbol, marketValue: value, currentPrice: value / 2, quantity: 2, valuationBasis: "QUOTE",
  exchange: usd ? "NAS" : "KRX", currency: usd ? "USD" : "KRW", market: usd ? "US" : "KR",
});
const stocks = [stock("005930", 40000), stock("AAPL", 1000000, true), stock("000660", 60000)];
const weights = domain.stockWeights(stocks, "KRW");
assert.equal(weights[0].symbol, "000660");
assert.equal(weights[0].weight, 60);
assert.equal(weights[1].weight, 40);
assert.equal(domain.stockWeights(stocks, "USD")[0].weight, 100);
assert.equal(domain.stockWeights([], "KRW").length, 0);
assert.equal(domain.stockWeights(stocks.concat(stocks[0]), "KRW"), null);
for (const invalid of [{ valuationBasis: "COST" }, { valuationBasis: undefined }, { marketValue: 0 }, { market: "US" }, { quantity: 5 }]) {
  assert.equal(domain.stockWeights([{ ...stocks[0], ...invalid }, stocks[2]], "KRW"), null);
}

const observations = [
  { date: "2025-12-31", KRW: 120000, USD: 100 },
  { date: "2026-01-31", KRW: 132000, USD: 80 },
  { date: "2026-03-02", KRW: 110000, USD: 80 },
  { date: "2026-03-04", KRW: 100000, USD: 80 },
  { date: "2026-03-05", KRW: 116000, USD: 80 },
  { date: "2026-03-09", KRW: 120000, USD: 80 },
  { date: "2026-03-12", KRW: 121000, USD: 80 },
];
const history = domain.parseAssetHistory({ asOf: "2026-03-12", observations, fxDates: [] });
for (const bad of [
  { observations: [...observations, observations[6]] },
  { observations: [{ ...observations[0], date: "2026-02-31" }] },
  { observations: [{ ...observations[0], KRW: null }] },
  { observations: [{ ...observations[0], USD: -1 }] },
  { observations: [{ ...observations[0], date: "2026-03-13" }] },
  { fxDates: ["not a day"] }, { fxDates: null },
]) assert.throws(() => domain.parseAssetHistory({ ...history, ...bad }));

const months = domain.monthlyReturns(history, "KRW");
assert.equal(months.length, 12);
assert.equal(months[9].key, "2026-01");
assert.equal(months[9].rate, 10);
assert.equal(months[9].partial, false);
assert.equal(domain.monthlyReturns(history, "USD")[9].rate, -20);
assert.equal(months[10].rate, null);
assert.equal(months[11].rate, 10);
assert.equal(months[11].partial, true);
assert.equal(domain.monthlyReturns(history, "USD")[11].rate, 0);
assert.equal(domain.monthlyReturns({ ...history, fxDates: ["2026-01-31"] }, "USD")[9].rate, null);
const rows = domain.periodRows(history, 30);
assert.equal(rows.length, 5);
const index = [
  { date: "2026-03-03", close: 900 },
  { date: "2026-03-04", close: 1000 },
  { date: "2026-03-09", close: 950 },
  { date: "2026-03-10", close: 1200 },
];
const comparison = domain.compareKospi(rows, [], index);
assert.equal(comparison.start.date, "2026-03-04");
assert.equal(comparison.end.date, "2026-03-09");
assert.equal(comparison.rate, 20);
assert.equal(comparison.kospi, -5);
assert.equal(comparison.difference, 25);
assert.ok(domain.compareKospi(rows, [], index.slice(2)).reason);
assert.ok(domain.compareKospi(rows, ["2026-03-07"], index).reason);
assert.ok(domain.compareKospi(rows.map(row => ({ ...row, KRW: 0 })), [], index).reason);
console.log("Asset analysis: currency weights, input integrity, full/partial months, FX and date-aligned KOSPI passed.");
