/* eslint-disable @typescript-eslint/no-require-imports -- Local CommonJS checks, no requests. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");
function load(file, dependencies = {}) {
  const output = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports: output, require: key => dependencies[key], AbortController });
  return output;
}
const money = load("lib/order-history.ts");
const domain = load("lib/asset-dashboard.ts", { "./order-history": money });

const stock = (symbol, value, usd = false) => ({
  symbol, marketValue: value, currentPrice: value / 2, quantity: 2, valuationBasis: "QUOTE",
  averagePrice: value / 2 + (usd ? 1.25 : -500), profit: usd ? -2.5 : 1000,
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
for (const invalid of [{ valuationBasis: "COST" }, { valuationBasis: undefined }, { marketValue: 0 }, { market: "US" },
  { quantity: 5 }, { quantity: "2" }, { currency: "EUR" }, { exchange: "NAS" }, { exchange: "UNKNOWN" }]) {
  assert.equal(domain.stockWeights([{ ...stocks[0], ...invalid }, stocks[2]], "KRW"), null);
}
assert.equal(domain.holdingProfit(weights), money.units("2000"));
assert.equal(domain.holdingProfit(domain.stockWeights(stocks, "USD")), money.units("-2.5"));
assert.equal(domain.holdingProfit(stocks), null);
assert.equal(domain.holdingProfit([]), null);
for (const invalid of [{ profit: null }, { profit: Infinity }, { profit: 0 }, { averagePrice: 0 }, { valuationBasis: "COST" }]) {
  assert.equal(domain.holdingProfit([weights[0], { ...weights[1], ...invalid }]), null);
}
const decimalRows = [0.1, 0.2, -0.3].map(profit => ({ ...stocks[0], profit, averagePrice: (40000 - profit) / 2 }));
assert.equal(domain.holdingProfit(decimalRows), 0n);
// The numeric profits cancel, but the Decimal products differ by one 10^-10 unit.
const precise = [
  { ...stocks[1], quantity: 10000000.000001, currentPrice: 11.0001, averagePrice: 10, marketValue: 110001000.000011,
    profit: 10001000.000001, profitExact: "10001000.0000010001" },
  { ...stocks[1], symbol: "MSFT", quantity: 10001000.000001, currentPrice: 10, averagePrice: 11, marketValue: 100010000.00001,
    profit: -10001000.000001, profitExact: "-10001000.0000010000" },
];
assert.equal(domain.holdingProfit(domain.stockWeights(precise, "USD")), 1n);
assert.equal(domain.holdingProfit([{ ...weights[0], profitExact: "1000.0000000000" }]), 1000_0000000000n);
assert.equal(domain.holdingProfit([{ ...weights[0], profitExact: "1000" }, weights[1]]), null);
for (const profitExact of [null, undefined, 1000, "", "NaN", "1e3", " 1000", "0x3e8", "1000.00000000000",
  "0".repeat(29) + "1000", "999", "-1000"]) {
  assert.equal(domain.holdingProfit([{ ...weights[0], profitExact }]), null);
}
for (const invalid of [{ profit: undefined }, { profit: NaN }, { marketValue: undefined }, { averagePrice: 1 }]) {
  assert.equal(domain.holdingProfit([{ ...precise[0], ...invalid }, precise[1]]), null);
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
assert.equal(history.realized, undefined);
const totals = { KRW: "9007199254740993.0001", USD: "-1.0625" };
assert.deepEqual(domain.parseAssetHistory({ ...history, realized: totals }).realized, totals);
for (const realized of [null, {}, { KRW: "0" }, { ...totals, EUR: "42" },
  ...[NaN, 0, "NaN", "0x10", "", "1e9", "1.00001", " 12", "9".repeat(33)].map(USD => ({ ...totals, USD }))]) {
  const parsed = domain.parseAssetHistory({ ...history, realized });
  assert.equal(parsed.realized, undefined);
  assert.equal(parsed.observations, observations);
}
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

// Run the dashboard with isolated keyed hook state and a deferred transport.
async function verifyDashboard() {
  const requests = [], slots = new Map();
  let masked = false, path, cursor, visible, buttons, changed;
  const react = {
    useSyncExternalStore: () => masked,
    useState(initial) {
      const key = `${path}:${cursor++}`;
      if (!slots.has(key)) slots.set(key, { value: initial });
      const slot = slots.get(key);
      return [slot.value, value => {
        slot.value = typeof value === "function" ? value(slot.value) : value;
        changed = true;
      }];
    },
    useEffect(effect, deps) {
      const key = `${path}:${cursor++}`;
      const previous = slots.get(key);
      if (!previous || deps.some((d, i) => d !== previous.deps[i])) {
        previous?.cleanup?.();
        slots.set(key, { deps, cleanup: effect() });
      }
    },
  };
  const jsx = (type, props, key) => ({ type, props, key });
  const Dashboard = load("components/AssetDashboard.tsx", {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
    "./AssetDashboard.module.css": { default: {} }, "lucide-react": { RefreshCw: "icon" },
    "@/lib/asset-dashboard": domain, "@/lib/order-history": money,
    "@/lib/market-index": load("lib/market-index.ts", { "./stock-chart": load("lib/stock-chart.ts") }),
    "@/lib/reliable-request": { requestJson: (url, options) => new Promise((resolve, reject) =>
      requests.push({ url, options, resolve, reject })) },
  }).default;
  const props = {
    owner: "first", profileState: "ready", formatMoney: String,
    portfolio: { cash: { KRW: 1, USD: 2 }, positions: stocks, positionCoverageComplete: true, estimatedPositions: 0,
      orders: Array(30).fill({ side: "SELL", status: "FILLED", realizedPnl: 123 }) },
  };
  function visit(node, parent) {
    if (Array.isArray(node)) return node.map((child, i) => visit(child, `${parent}/${i}`)).join("");
    if (!node || typeof node !== "object") return String(node ?? "");
    if (typeof node.type === "function") {
      path = `${parent}/${node.type.name}:${node.key ?? ""}`;
      cursor = 0;
      visible.add(path);
      const id = path;
      return visit(node.type(node.props), id);
    }
    const text = visit(node.props.children, parent);
    if (node.type === "button") buttons.set(text, node.props.onClick);
    return text;
  }
  function render() {
    visible = new Set(); buttons = new Map(); changed = false;
    const text = visit(jsx(Dashboard, props), "");
    for (const [key, slot] of slots) if (!visible.has(key.slice(0, key.lastIndexOf(":")))) {
      slot.cleanup?.(); slots.delete(key);
    }
    return changed ? render() : text;
  }
  const click = label => { buttons.get(label)(); return render(); };
  const flush = async () => { await new Promise(resolve => setImmediate(resolve)); return render(); };
  const kospi = () => requests.filter(r => r.url === "/api/trading/kospi");
  const payload = { ...history, realized: totals };
  masked = true;
  assert.match(render(), /금액 가리기/);
  masked = false;
  for (const incomplete of [{ positionCoverageComplete: false }, { estimatedPositions: 1 }]) {
    const portfolio = props.portfolio;
    props.portfolio = { ...portfolio, ...incomplete };
    assert.doesNotMatch(render(), /미실현손익|₩/);
    props.portfolio = portfolio;
  }
  assert.equal(requests.length, 0);
  assert.match(render(), /매도 기록 조회 중/);
  assert.equal(requests[0].options.headers["X-StockPilot-Owner"], "first");
  requests[0].resolve(payload);
  assert.match(await flush(), /전체 매도 실현손익\+₩9,007,199,254,740,993\.0001.*보유 미실현손익\+₩2,000/);
  assert.match(click("달러"), /실현손익−US\$1\.0625.*미실현손익−US\$2\.50/);
  click("원화");
  assert.equal(kospi().length, 1);
  assert.equal(kospi()[0].options.signal.aborted, false);
  kospi()[0].resolve({ name: "KOSPI", value: 950, change: 0, changePercent: 0, asOf: history.asOf, source: "test", points: index });
  assert.match(await flush(), /지수 대비\+25\.00%p/);
  assert.doesNotMatch(click("달러"), /지수 대비/);
  assert.match(click("원화"), /지수 대비\+25\.00%p/);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(click("기록 다시 조회"), /9,007,199/);
  requests.at(-1).resolve({ ...history, realized: { KRW: "0", USD: null } });
  assert.match(await flush(), /전체 매도 실현손익₩0/);
  assert.equal(kospi().length, 2);
  kospi()[1].reject(new Error("offline"));
  assert.match(await flush(), /지수 다시 조회/);
  click("지수 다시 조회");
  assert.equal(kospi().length, 3);
  assert.match(click("달러"), /전체 매도 실현손익—/);
  props.owner = "second";
  props.portfolio.positions = [stocks[1]];
  assert.doesNotMatch(render(), /₩0/);
  assert.equal(kospi()[2].options.signal.aborted, true);
  assert.equal(requests.at(-1).options.headers["X-StockPilot-Owner"], "second");
  requests.at(-1).resolve(history);
  assert.match(await flush(), /전체 매도 실현손익—/);
  assert.equal(kospi().length, 3);
  click("원화");
  assert.equal(kospi().length, 4);
  masked = true;
  assert.doesNotMatch(render(), /실현손익|₩|US\$/);
  assert.equal(kospi()[3].options.signal.aborted, true);
}
verifyDashboard().then(() => console.log("Asset analysis: currency P&L, privacy, valuations, history, FX and scoped KOSPI requests passed."));
