/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS verification runner. */
// Actual ranking/row/helper code; isolated hooks, timers and API responses only.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const ts = require("typescript");
const root = path.resolve(__dirname, "..");
const jsx = (type, props) => typeof type === "function" ? type(props) : ({ type, props });
const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" ? [tree, ...nodes(tree.props?.children)] : [];
const text = tree => Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : typeof tree === "string" || typeof tree === "number" ? String(tree) : "";
const kr = (symbol = "005930", name = "삼성전자") => ({ id: `KR:KRX:${symbol}`, symbol, name, market: "KR", exchange: "KRX", currency: "KRW", price: 70000, changePercent: 1.23, marketCapEok: 4000000, volume: 10000 });
const us = (symbol = "AAPL", name = "애플") => ({ id: `US:NAS:${symbol}`, symbol, name, market: "US", exchange: "NAS", currency: "USD", price: 200, changePercent: -0.34, marketCapUsd: 3000000000000, volume: 5000 });
const stamp = "2026-10-25T01:00:00Z";
const page = (items, extra = {}) => ({ items, asOf: stamp, hasMore: false, nextOffset: null, partial: false, ...extra });

function harness() {
  const slots = [], requests = [], modules = new Map(), timers = new Map(), opened = [], saved = [];
  let cursor = 0, effects = [], dirty = false, tree, timerId = 0;
  const listeners = new Map();
  const location = {hash:"",search:"",pathname:"/"};
  const window = {addEventListener(name, fn) { if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn); },removeEventListener(name,fn){listeners.get(name)?.delete(fn);},dispatchEvent(event){listeners.get(event.type)?.forEach(fn=>fn(event));}};
  const history = {pushState(state,title,href){const url=new URL(href,'https://example.test');Object.assign(location,{pathname:url.pathname,search:url.search,hash:url.hash});}};
  const react = {
    useSyncExternalStore(subscribe, read) { const index=cursor++; if(!slots[index])slots[index]={cleanup:subscribe(()=>{dirty=true;})}; return read(); },
    useId: () => ":market-lens:",
    useState(initial) { const index = cursor++; if (!slots[index]) slots[index] = { value: typeof initial === "function" ? initial() : initial }; return [slots[index].value, value => { const next = typeof value === "function" ? value(slots[index].value) : value; if (!Object.is(next, slots[index].value)) { slots[index].value = next; dirty = true; } }]; },
    useRef(initial) { const index = cursor++; if (!slots[index]) slots[index] = { value: { current: initial } }; return slots[index].value; },
    useEffect(effect, deps) { const index = cursor++, previous = slots[index]; if (!previous || previous.deps.some((dep, i) => !Object.is(dep, deps[i]))) effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: effect() }; }); },
  };
  const context = vm.createContext({ AbortController, URLSearchParams, Intl, Event,
    location, window, history,
    document: {activeElement: {}, getElementById: () => null},
    requestAnimationFrame: fn => fn(),
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); },
    fetch(url, init) { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); requests.push({ url, init, resolve, reject }); init.signal.addEventListener("abort", () => reject(new Error("abort")), { once: true }); return promise; },
  });
  function load(file) {
    if (modules.has(file)) return modules.get(file);
    const out = {}; modules.set(file, out);
    const code = ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
    vm.runInContext(`(function(require,exports){${code}\n})`, context)(id => {
      if (id === "react") return react;
      if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      if (id === "lucide-react") return new Proxy({}, { get: () => "icon" });
      if (id === "next/link") return { default: "a" };
      if (id === "./StockLogo") return { default: "logo" };
      if (id === "./StockDirectory") return { default: props => jsx("catalog", {
        ...props,
        // The actual directory inserts these slots around its own search field.
        children: [props.renderSearchHeader?.(jsx("input", {type: "search"})), props.beforeResults],
      }) };
      if (id.startsWith("@/")) return load(id.replace("@/", "") + ".ts");
      if (id.startsWith("./")) return load(path.posix.join(path.posix.dirname(file), id) + (file.startsWith("components/") ? ".tsx" : ".ts"));
      throw new Error(id);
    }, out);
    return out;
  }
  const component = load("components/RankedMarketBrowser.tsx").default;
  const render = () => { cursor = 0; effects = []; dirty = false; tree = component({ selectedId: "", savedIds: new Set(), onSelect: async item => opened.push(item.id), onSave: item => saved.push(item.id) }); effects.forEach(effect => effect()); return tree; };
  const flush = async () => { for (let round = 0; round < 6; round++) { await new Promise(resolve => setImmediate(resolve)); if (dirty) render(); } };
  return { load, render, flush, requests, opened, saved, text: () => text(tree), nodes: () => nodes(tree),
    pop(href) { history.pushState(null,"",href);window.dispatchEvent(new Event("popstate")); },
    findButton(label) { return nodes(tree).find(node => node.type === "button" && (node.props["aria-label"] ?? text(node).trim()) === label); },
    click(label) { const button = this.findButton(label); assert(button, label); assert(!button.props.disabled, label); button.props.onClick(); },
    respond(index, data, status = 200) { requests[index].resolve({ ok: status >= 200 && status < 300, status, json: async () => data }); },
    expire() { for (const [id, timer] of timers) if (timer.ms === 15000) { timers.delete(id); timer.fn(); } },
    unmount() { slots.forEach(slot => slot.cleanup?.()); timers.clear(); },
  };
}

test("whole-universe tab stays in the market, avoids ranking reads and restores safe currency state", async t => {
  const h=harness();t.after(h.unmount);h.render();await h.flush();h.respond(0,page([kr()]));await h.flush();
  h.click("전체 종목");await h.flush();assert(h.nodes().some(n=>n.type==="catalog"&&n.props.embedded===true));assert.equal(h.requests.length,1);
  h.click("미국");await h.flush();assert.equal(h.requests.length,1);
  h.click("시가총액");await h.flush();assert(h.requests[1].url.includes("market=US"));h.respond(1,page([us()]));await h.flush();assert(h.text().includes("애플"));
  h.pop("/?browse=cap&browseMarket=KR#market-rankings");await h.flush();assert(!h.text().includes("애플"));
  h.respond(2,page([kr()]));await h.flush();assert(h.text().includes("삼성전자"));
});

test("catalog comparison selection persists across countries and ranking tabs without extra quotes",async t=>{
 const h=harness();t.after(h.unmount);h.render();await h.flush();h.respond(0,page([kr()]));await h.flush();
 h.click("전체 종목");await h.flush();let catalog=h.nodes().find(n=>n.type==="catalog");assert.equal(catalog.props.onCompare,undefined);
 assert.equal(text(catalog.props.extraSettings), "종목 비교");
 assert.equal(catalog.props.extraSettings.props["aria-label"], "목록에서 비교 종목 고르기");
 catalog.props.extraSettings.props.onClick();await h.flush();catalog=h.nodes().find(n=>n.type==="catalog");catalog.props.onCompare(kr());await h.flush();
 h.click("미국");await h.flush();catalog=h.nodes().find(n=>n.type==="catalog");assert.equal(catalog.props.comparison.length,1);catalog.props.onCompare(us());await h.flush();
 assert(h.nodes().some(n=>n.type==="a"&&n.props.href?.includes("items=KR%3AKRX%3A005930%2CUS%3ANAS%3AAAPL")));assert.equal(h.requests.length,1);
 h.click("시가총액");await h.flush();h.respond(1,page([us()]));await h.flush();assert(h.text().includes("2/3"));
 h.click("전체 종목");await h.flush();assert.equal(h.nodes().find(n=>n.type==="catalog").props.comparison.length,2);
 let focused=0;h.nodes().find(n=>n.props?.["aria-label"]==="종목 탐색 방식").props.ref.current={
  querySelector(selector){assert.equal(selector,'button[aria-pressed="true"]');return {focus(){focused++;}};},
 };
 h.click("삼성전자 비교 선택 해제");await h.flush();assert.equal(focused,1);
 h.click("선택 초기화");await h.flush();assert.equal(h.nodes().find(n=>n.type==="catalog").props.comparison.length,0);assert.equal(focused,2);
});

test("comparison accepts canonical public identities only and caps two-to-three-item URLs", t => {
  const h = harness(); t.after(h.unmount); const lib = h.load("lib/ranking-comparison.ts");
  const privateRow = { ...kr(), cash: 100000000, quantity: 30, note: "private", token: "not-a-real-token" };
  const id = lib.comparisonIdentity(privateRow);
  assert.deepEqual(Object.keys(id).sort(), ["currency", "exchange", "id", "market", "name", "symbol"]);
  let selection = lib.toggleComparison([], privateRow).items;
  assert.equal(lib.rankingComparisonHref(selection), null);
  selection = lib.toggleComparison(selection, us()).items;
  const href = lib.rankingComparisonHref(selection);
  assert.equal(new URL(href, "https://example.test").searchParams.get("items"), "KR:KRX:005930,US:NAS:AAPL");
  assert(!/cash|quantity|note|token|private|100000000/.test(href));
  selection = lib.toggleComparison(selection, kr("000660", "SK하이닉스")).items;
  assert.equal(selection.length, 3);
  assert.equal(lib.toggleComparison(selection, us("NVDA", "엔비디아")).items.length, 3);
  assert.equal(lib.toggleComparison(selection, kr()).items.length, 2);
  assert.equal(lib.rankingComparisonHref([id, id]), null);
  for (const bad of [{ ...kr(), id: "US:NAS:AAPL" }, { ...kr(), symbol: "005930&private=1" }, { ...us(), exchange: "KRX" }, { ...us(), currency: "KRW" }, null]) assert.equal(lib.comparisonIdentity(bad), null);
  const compare = h.load("lib/stock-comparison.ts");
  assert.equal(compare.parseComparisonIds(new URL(href, "https://example.test").searchParams.get("items")).length, 2);
});

test("ranking read validation preserves unknown metrics, valid zeros and cursor progress", t => {
  const h = harness(); t.after(h.unmount); const lib = h.load("lib/ranking-comparison.ts");
  const payload = page([null, {}, kr(), { ...kr("000660"), volume: 0, marketCapEok: NaN, changePercent: Infinity }, us()], { hasMore: true, nextOffset: 20 });
  const data = lib.normalizeRankingPage(payload, "KR", 0);
  assert.equal(data.items.length, 2); assert.equal(data.partial, true); assert.equal(data.hasMore, true);
  assert.equal(data.items[1].volume, 0); assert.equal(data.items[1].marketCapEok, null); assert.equal(data.items[1].changePercent, null);
  for (const offset of [0, -1, "20", null, Infinity]) assert.equal(lib.normalizeRankingPage({ ...payload, nextOffset: offset }, "KR", 0).hasMore, false);
  assert.throws(() => lib.normalizeRankingPage({ ...payload, asOf: "invalid" }, "KR", 0));
  assert.equal(lib.normalizeRankingPage(page([kr(), kr()]), "KR", 0).items.length, 1);
});

test("dropped rows leave rank gaps and a partial notice after a clean next page", async t => {
  const h = harness(); t.after(h.unmount); h.render(); await h.flush();
  const ranks = () => h.nodes().filter(node => node.props.className === "rank-number").map(node => node.props.children);
  h.respond(0, page([kr(), null, kr("000660", "SK하이닉스"), kr()], { hasMore: true, nextOffset: 4 }));
  await h.flush();
  assert.deepEqual(ranks(), [1, 3]);
  h.click("20개 더 보기"); await h.flush();
  assert.equal(new URL(h.requests[1].url, "https://example.test").searchParams.get("offset"), "4");
  h.respond(1, page([{ ...kr("035420", "NAVER"), changePercent: -1 }], { offset: 4 }));
  await h.flush();
  assert.deepEqual(ranks(), [1, 3, 5]);
  assert.match(h.text(), /일부 자료 미확인/);
  assert.match(h.text(), /원래 순위를 표시/);
  h.click("하락"); await h.flush();
  assert.deepEqual(ranks(), [5]);
});

test("ranking timestamps need a real calendar date and zone, with optional row times", t => {
  const h = harness(); t.after(h.unmount);
  const { normalizeRankingPage } = h.load("lib/ranking-comparison.ts");
  const asOf = "2024-02-29T15:12:00.123456+09:00";
  for (const invalid of ["2026-02-30T14:30:00Z", "2026-12-20T14:30:00", "2026-02-20T24:00:00Z"]) {
    assert.throws(() => normalizeRankingPage(page([kr()], { asOf: invalid }), "KR", 0));
    const data = normalizeRankingPage(page([{ ...kr(), asOf: invalid }, { ...kr("000660"), asOf }], { asOf }), "KR", 0);
    assert.equal(data.items[0].asOf, undefined);
    assert.equal(data.items[1].asOf, asOf);
    assert.equal(data.asOf, asOf);
  }
});

test("ranking market cap keeps whole-eok precision and the existing USD notation", async t => {
  const h = harness(); t.after(h.unmount);
  const { formatKoreanMarketCap } = h.load("lib/ranking-comparison.ts");
  for (const [amount, label] of [
    [10_055_599, "1,005조 5,599억원"],
    [9_999.49, "9,999억원"],
    [9_999.5, "1조원"],
    [10_000, "1조원"],
    [10_000.49, "1조원"],
    [10_000.5, "1조 1억원"],
    [19_999.5, "2조원"],
    [0.49, "0억원"],
    [null, "—"], [NaN, "—"], [Infinity, "—"], [0, "—"], [-1, "—"],
  ]) assert.equal(formatKoreanMarketCap(amount), label);

  h.render(); await h.flush();
  h.respond(0, page([{ ...kr(), marketCapEok: 10_055_599 }, { ...kr("000660"), marketCapEok: null }]));
  await h.flush();
  const marketCap = id => {
    const row = h.nodes().find(node => node.props["data-rank-id"] === id);
    const metric = nodes(row).find(node => node.props.className === "stock-row-metric");
    return text(metric.props.children.at(-1));
  };
  assert.equal(marketCap("KR:KRX:005930"), "1,005조 5,599억원");
  assert.equal(marketCap("KR:KRX:000660"), "—");
  h.click("미국"); await h.flush();
  h.respond(1, page([{ ...us(), marketCapUsd: 3_200_000_000_000 }])); await h.flush();
  assert.equal(marketCap("US:NAS:AAPL"), "US$3.2조");
});

test("actual ranking selection survives more pages and market changes without nesting buttons", async t => {
  const h = harness(); t.after(h.unmount); h.render(); await h.flush();
  h.respond(0, page([kr(), kr("000660", "SK하이닉스")], { hasMore: true, nextOffset: 20 })); await h.flush();
  assert(!h.findButton("삼성전자 비교 추가") && !h.findButton("SK하이닉스 비교 추가"));
  h.click("목록에서 비교 종목 고르기"); await h.flush();
  h.click("삼성전자 비교 추가"); await h.flush(); h.click("SK하이닉스 비교 추가"); await h.flush();
  assert(h.nodes().some(node => node.type === "a" && node.props.href.startsWith("/compare?items=")));
  h.click("삼성전자 관심종목 추가"); assert.deepEqual(h.saved, ["KR:KRX:005930"]);
  h.click("삼성전자 상세 보기"); assert.deepEqual(h.opened, ["KR:KRX:005930"]);
  assert(h.nodes().filter(node => node.type === "button").every(button => !nodes(button.props.children).some(node => node.type === "button" || node.type === "a")));
  const summary = () => h.nodes().find(node => node.props.id === "ranked-summary");
  assert.equal(h.findButton("20개 더 보기").props["aria-describedby"], summary().props.id);
  assert.match(text(summary()), /^2종목 조회/);
  assert.equal(text(nodes(summary()).find(node => node.type === "time")), text(h.nodes().find(node => node.props.id === "rank-as-of")));
  h.click("20개 더 보기"); await h.flush();
  assert.equal(new URL(h.requests[1].url, "https://example.test").searchParams.get("snapshot"), stamp);
  h.respond(1, page([kr("035420", "NAVER")])); await h.flush();
  assert.match(text(summary()), /^3종목 조회/);
  assert(h.nodes().some(node => node.type === "a" && text(node).includes("전체 종목 이어 보기")));
  h.click("미국"); await h.flush(); h.respond(2, page([us(), us("NVDA", "엔비디아")])); await h.flush();
  assert(h.text().includes("SK하이닉스")); h.click("애플 비교 추가"); await h.flush();
  h.click("엔비디아 비교 추가"); await h.flush(); assert(h.text().includes("최대 3개"));
  h.click("SK하이닉스 비교 선택 해제"); await h.flush();
  const links = h.nodes().filter(node => node.type === "a" && node.props.href.startsWith("/compare?"));
  assert(links.length); assert(links.every(node => !decodeURIComponent(node.props.href).includes("000660")));
  h.click("선택 초기화"); await h.flush();
  assert.equal(h.nodes().some(node => node.type === "a" && node.props.href.startsWith("/compare?")), false);
  h.click("비교 선택 끝내기"); await h.flush();
  assert(!h.findButton("애플 비교 추가"));
});

test("timeout, malformed response, first-page retry and stale pagination recover safely", async t => {
  const h = harness(); t.after(h.unmount); h.render(); await h.flush(); h.expire(); await h.flush();
  assert(h.text().includes("응답이 늦어")); h.click("다시 조회"); await h.flush();
  h.respond(1, null); await h.flush(); assert(h.text().includes("확인 가능한 목록"));
  h.click("다시 조회"); await h.flush(); h.respond(2, page([kr()], { hasMore: true, nextOffset: 20 })); await h.flush();
  h.click("20개 더 보기"); await h.flush(); h.respond(3, page([kr("000660")], { asOf: "2026-10-25T02:00:00Z" })); await h.flush();
  assert(h.text().includes("순위가 갱신됐어요")); assert(h.findButton("삼성전자 상세 보기"));
  assert(!h.findButton("20개 더 보기"));
  h.click("첫 순위 다시 조회"); await h.flush(); assert.equal(new URL(h.requests[4].url, "https://example.test").searchParams.get("offset"), "0");
  h.respond(4, page([kr()], { hasMore: true, nextOffset: 20 })); await h.flush();
  h.click("순위 새로고침"); await h.flush(); h.respond(5, { detail: "temporarily unavailable" }, 503); await h.flush();
  h.click("다시 조회"); await h.flush(); assert.equal(new URL(h.requests[6].url, "https://example.test").searchParams.get("offset"), "0");
  h.click("미국"); await h.flush(); assert(h.requests[6].init.signal.aborted);
  h.respond(6, page([kr("000660", "old data")])); h.respond(7, page([us()])); await h.flush();
  assert(!h.text().includes("old data")); assert(h.findButton("애플 상세 보기"));
  assert(h.requests.every(request => !request.init.method && !request.init.body && request.init.cache === "no-store"));
});

test("empty and delayed rankings offer the same catalog without claiming the list was exhausted", async t => {
  for (const partial of [false, true]) {
    const h = harness(); t.after(h.unmount);
    h.pop("/?browse=cap&browseMarket=US&rankExchange=NAS");
    h.render(); await h.flush();
    h.respond(0, page([], { partial })); await h.flush();
    assert.equal(h.text().includes("이 조건의 자료가 없어요."), !partial);
    assert.equal(h.text().includes("아직 확인된 순위가 없어요."), partial);
    assert(!h.text().includes("여기까지") && !h.text().includes("0종목 조회"));
    assert(!h.findButton("20개 더 보기"));
    const link = h.nodes().find(node => node.type === "a" && text(node).includes("전체 종목에서 찾기"));
    const query = new URL(link.props.href, "https://example.test").searchParams;
    assert.equal(query.get("browseMarket"), "US");
    assert.equal(query.get("catalogExchange"), "NAS");
  }
});

test("first ranking failure stays distinct from an empty list and links to the same market catalog", async t => {
  const h = harness(); t.after(h.unmount);
  h.pop("/?browse=down&browseMarket=US#market-rankings");
  h.render(); await h.flush();
  h.respond(0, {detail: "다음 자료를 준비하고 있어요. 다시 시도해 주세요."}, 503);
  await h.flush();
  assert(h.text().includes("하락률 순위를 불러오지 못했어요."));
  assert(!h.text().includes("0종목") && !h.text().includes("이 조건의 자료가 없어요."));
  assert(!h.text().includes("다음 자료를 준비하고"));
  const fallback = h.nodes().find(node => node.type === "a" && text(node).includes("전체 종목에서 찾기"));
  assert(fallback);
  assert.equal(new URL(fallback.props.href, "https://example.test").searchParams.get("browseMarket"), "US");
  fallback.props.onClick({button: 0, preventDefault() {}, currentTarget: {getAttribute: () => fallback.props.href}});
  await h.flush();
  assert(h.nodes().some(node => node.type === "catalog" && node.props.embedded));
  assert.equal(h.requests.length, 1, "An explicit catalog transition must not retry the failed ranking");
});

test("actual list lens filters loaded rows, keeps server rank, and resets price units on market change", async t => {
  const h=harness();t.after(h.unmount);h.render();await h.flush();h.respond(0,page([kr(),{...kr("000660","SK하이닉스"),price:175000,changePercent:-2}],{hasMore:true,nextOffset:20}));await h.flush();
  const field=label=>h.nodes().find(node=>node.type==="input"&&node.props["aria-label"]===label);
  field("불러온 종목에서 찾기").props.onChange({target:{value:"하이닉스"}});await h.flush();assert(h.findButton("SK하이닉스 상세 보기"));assert(!h.findButton("삼성전자 상세 보기"));
  assert.equal(h.nodes().find(node=>node.props?.className==="rank-number").props.children,2);
  field("목록 최저 가격").props.onChange({target:{value:"200000"}});await h.flush();assert(h.text().includes("현재 목록에서 찾지 못했어요"));assert(h.findButton("20개 더 보기"));
  assert.match(h.text(), /“하이닉스” · 200,000원 이상/);
  field("목록 최고 가격").props.onChange({target:{value:"30000"}});await h.flush();
  assert.match(h.text(), /최고 가격을 최저 가격 이상/);
  assert.equal(h.nodes().filter(node=>node.type==="button"&&node.props.children?.includes("조건 초기화")).length,1);
  h.click("조건 초기화");await h.flush();assert(h.findButton("삼성전자 상세 보기"));h.click("하락");await h.flush();assert(h.findButton("SK하이닉스 상세 보기"));assert(!h.findButton("삼성전자 상세 보기"));
  h.click("미국");await h.flush();h.respond(1,page([us()]));await h.flush();assert(h.findButton("애플 상세 보기"));assert.equal(field("목록 최저 가격").props.value,"");assert.equal(field("불러온 종목에서 찾기").props.value,"");
});
