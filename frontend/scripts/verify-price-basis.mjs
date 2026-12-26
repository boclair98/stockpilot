// Loopback-only browser audit. Synthetic quotes and history never reach a service.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
const baseline = process.argv.includes("--baseline");
const widths = [320, 360, 390, 430, 768, 1024, 1366, 1440];
if (output) await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
const records = [
  ["005930", "삼성전자", 120000, 124000, 115000],
  ["000660", "SK하이닉스", 950000, 1120000, 1150000],
  ["AAPL", "Apple", 114.44, 121.51, 111.23],
].map(([symbol, name, first, last, previousBase]) => {
  const market = symbol === "AAPL" ? "US" : "KR";
  const exchange = market === "US" ? "NAS" : "KRX";
  const item = {
    market, symbol, exchange, id: `${market}:${exchange}:${symbol}`, name,
    currency: market === "US" ? "USD" : "KRW",
    venue: market === "US" ? "미국 현지시장" : "KRX+NXT 통합",
    quoteCache: "MEMORY", source: "KIS 모의 응답", marketState: "SNAPSHOT",
    previousBase, baseSource: "REPORTED", price: last, change: last - previousBase,
    changePercent: Number(((last / previousBase - 1) * 100).toFixed(2)),
  };
  const history = [];
  for (let t = Date.UTC(2026, 6, 1); history.length < 60; t += 86400000) {
    const day = new Date(t);
    if (day.getUTCDay() % 6 === 0) continue;
    const close = first + (last - first) * history.length / 59;
    const value = Number(close.toFixed(market === "US" ? 2 : 0));
    history.push({date: day.toISOString().slice(0, 10), open:value, high:value+1, low:value-1, close:value, volume:1000 + history.length});
  }
  return {item, history};
});

const ids = records.map(x => x.item.id).join(",");
const href = `${origin}/compare?${new URLSearchParams({ items: ids, days: "60", from: "watchlist" })}`;
const metrics = [];
const failures = [];
const check = (result, message) => { if (!result) failures.push(message); };

async function run(theme) {
  const context = await browser.newContext({
    viewport: {width: 1440, height: 900}, locale: "ko-KR", timezoneId: "Asia/Seoul",
    colorScheme: theme, reducedMotion: "reduce", serviceWorkers: "block",
  });
  const requests = [];
  let fault = "";
  const now = Date.now();
  const quotes = records.map(({item}) => ({...item,asOf:new Date(now - 2000).toISOString()}));
  const ranking = {...quotes[0],price:124100,change:9100,changePercent:7.91,venue:"KRX",quoteCache:"RANKING",marketCapEok:540000};
  await context.addInitScript(dark => {
    localStorage.setItem("stockpilot:display:v1", JSON.stringify({dark, privateMode: false, compact: false}));
    localStorage.setItem("stockpilot_onboarding_v2", "done");
  }, theme === "dark");
  await context.addInitScript(items => {
    localStorage.setItem("stockpilot_favorite_stocks_v1", JSON.stringify(items));
  }, records.map(({item:{name,market,symbol,id,exchange,currency}}) => ({name,market,symbol,id,exchange,currency})));
  await context.routeWebSocket("**/*", () => {});
  await context.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin || req.method() !== "GET") return route.abort();
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const symbol = url.searchParams.get("symbol");
    const row = records.find(x => x.item.symbol === symbol);
    if (url.pathname === "/api/personal/saved") return route.fulfill({status: 401, json: {}});
    if (url.pathname === "/api/trading/portfolio") return route.fulfill({
      json: {authenticated:false, cash:{KRW:0,USD:0}, positions:[],orders:[], protections:[]},
    });
    if (url.pathname === "/api/trading/bootstrap") return route.fulfill({json:{quotes,status:{connected:false}}});
    if (url.pathname === "/api/trading/kospi") return route.fulfill({json:{
      name:"KOSPI", value:2100, change:100, changePercent:5, source:"격리 지수",
      asOf:ranking.asOf, points:[{date:"2026-09-21",close:2000},{date:"2026-09-22",close:2100}],
    }});
    if (url.pathname === "/api/toss-market/browse-rankings") return route.fulfill({
      json:{items:[ranking],asOf:ranking.asOf,hasMore:false,nextOffset:null,partial:false},
    });
    if (url.pathname === "/api/trading/search") return route.fulfill({json:{items:[]}});
    if (row && ["/api/trading/quote","/api/features/history"].includes(url.pathname)) {
      requests.push({symbol, path: url.pathname});
      if (fault === "slow") await new Promise(resolve => setTimeout(resolve, 900));
      if (fault === "offline" && symbol === "AAPL") return route.fulfill({status: 503, json: {}});
      const {market,currency,exchange} = row.item;
      const json = url.pathname.endsWith("/history") ? {market,symbol,currency,exchange,items:row.history} : {...row.item, asOf:new Date().toISOString()};
      return route.fulfill({json});
    }
    return route.fulfill({json:{authenticated:false,items:[]}});
  });
  const pg = await context.newPage();
  pg.setDefaultTimeout(30000);
  pg.on("pageerror", error => failures.push((error.stack || error.message).split("\n").slice(0,3).join(" ")));
  const whenReady = async () => {
    await pg.locator(".comparison-date-picker select").waitFor();
    await pg.evaluate(() => document.fonts.ready);
  };
  const screenshot = async tag => {
    if (output) await pg.screenshot({path: join(output, `quote-${theme}-${tag}.png`), animations: "disabled"});
  };
  try {
    const start = Date.now();
    await pg.goto(href, {waitUntil:"domcontentloaded"});
    await whenReady();
    const readyMs = Date.now() - start;
    assert.equal(requests.length, 6, "one read per symbol and resource");
    for (const size of [...widths, "200pct"]) {
      const width = typeof size === "number" ? size : 720;
      await pg.setViewportSize({width, height: size === "200pct" ? 450 : width >= 1024 ? 900 : width === 768 ? 1024 : width === 360 ? 800 : 844});
      await pg.evaluate(() => scrollTo(0, 0));
      await pg.waitForTimeout(120);
      const shape = await pg.evaluate(() => {
        const prices = [...document.querySelectorAll(".comparison-price")].map(el => el.getBoundingClientRect().top);
        const targets = [...document.querySelectorAll(".comparison-content button,.comparison-content summary,.comparison-content select")];
        return {
          theme: document.documentElement.dataset.theme,
          overflow: document.documentElement.scrollWidth - innerWidth,
          small: targets.filter(el => el.offsetWidth && (el.offsetWidth < 43 || el.offsetHeight < 43)).map(el => el.textContent.slice(0,25)),
          clipped: [...document.querySelectorAll(".comparison-quote,.comparison-title,.comparison-content header,.comparison-date-picker,.comparison-price,.comparison-page .comparison-period-table td")]
            .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className),
          returnY: document.querySelector(".comparison-table-wrap table tbody").getBoundingClientRect().top,
          priceDelta: Math.max(...prices) - Math.min(...prices),
          readCount: document.querySelectorAll(".comparison-price").length,
        };
      });
      const label = `${theme}-${size}`;
      metrics.push({theme, size, readyMs, ...shape});
      check(shape.theme === theme, "theme " + label);
      check(shape.overflow <= 1 && !shape.small.length && !shape.clipped.length, "layout " + label);
      check(shape.readCount === 3, "three quotes " + label);
      check(shape.returnY < 420, "result position " + label);
      if (width >= 1024) check(shape.priceDelta < 1, "price row " + label);
      if ([320,390,768,1440,"200pct"].includes(size)) await screenshot(size);
    }
    await pg.setViewportSize({width: 1440, height:900});
    const first = pg.locator(".comparison-quote").first();
    await first.scrollIntoViewIfNeeded();
    await screenshot("individual");
    const table = pg.locator(".comparison-table-wrap");
    check((await table.innerText()).includes("+3.33%"),"period rate " + theme);
    check((await table.innerText()).includes("120,000"),"first price " + theme);
    check((await first.innerText()).includes("115,000"),"daily base " + theme);
    check((await first.innerText()).includes("+7.83%"),"daily rate " + theme);
    const picker = pg.locator(".comparison-date-picker select");
    await picker.focus();
    await picker.press("Home");
    await pg.waitForFunction(() => document.querySelector(".comparison-date-picker select").selectedIndex === 0);
    assert.match(await pg.locator(".comparison-observations").first().innerText(), /0\.00%/);
    assert((await table.innerText()).includes("+3.33%"),"date change must keep full-period rate");
    await pg.getByRole("button",{name:"다음 공통 거래일"}).press("Enter");
    assert.equal(await picker.inputValue(),records[0].history[1].date);
    if (!baseline) {
      await pg.locator(".comparison-history").locator("..").locator("summary").press("Space");
      assert.equal(await pg.locator(".comparison-history tbody tr").count(),60);
      await pg.locator(".comparison-quote-trace summary").first().press("Enter");
      assert.match(await first.innerText(), /서버 캐시/);
      assert.equal(await pg.locator(".comparison-period-table tbody tr").count(), 3);
    }
    await pg.getByRole("button",{name:"1개월",exact:true}).press("Enter");
    assert.equal(await picker.locator("option").count(),20);
    await pg.goBack();
    await pg.waitForFunction(() => document.querySelectorAll(".comparison-date-picker select option").length === 60);
    assert.equal(requests.length,6,"period navigation must not issue redundant reads");
    await pg.reload({waitUntil:"domcontentloaded"});
    await whenReady();
    assert.equal(await picker.locator("option").count(),60);
    await pg.goto(href + "#compare-chart-title#favorite-board-title",{waitUntil:"domcontentloaded"});
    await whenReady();
    check((new URL(pg.url()).hash.match(/#/g)?.length || 0) <= 1,"double hash " + theme);
    const target = new URL(await pg.getByRole("link",{name:"관심종목", exact:true}).first().getAttribute("href"), origin);
    check(target.hash === "#favorite-board-title" && target.searchParams.get("days") === "60" && target.searchParams.get("items") === ids,"watchlist return " + theme);
    if (theme === "light") {
      fault = "offline";
      const refresh = pg.getByRole("button",{name:"다시 조회",exact:true});
      await refresh.press("Enter");
      const retry = pg.getByRole("button",{name:"Apple 자료 다시 조회"});
      await retry.waitFor();
      await screenshot("offline");
      const reads = requests.length;
      fault = "slow";
      await retry.press("Enter");
      await pg.getByText("시세와 과거 기록을 확인하고 있어요…",{exact:true}).waitFor();
      await whenReady();
      assert.equal(requests.length - reads,2,"only failed symbol retried");
      await pg.locator('.comparison-search input[type="search"]').fill("일치없음");
      await pg.getByText("일치하는 종목이 없어요.",{exact:true}).waitFor();
    }
    fault = "";
    await pg.setViewportSize({width:1440,height:900});
    await pg.goto(origin + "/#market-rankings",{waitUntil:"domcontentloaded"});
    const rank = pg.locator(".ranked-list .stock-row-open").first();
    await rank.waitFor();
    const watch = pg.locator(".watchlist-rows .stock-row-open").first();
    await watch.waitFor();
    assert.match(await rank.innerText(), /124,100/);
    assert.match(await watch.innerText(), /124,000/);
    check(await pg.locator(".ranking-origin").isVisible(), "ranking venue " + theme);
    await screenshot("market-1440");
    await pg.setViewportSize({width:390,height:844});
    await screenshot("market-390");
    await rank.press("Enter");
    const price = pg.locator(".instrument-quote strong").first();
    await price.waitFor();
    assert.match(await price.innerText(), /124,000/);
    await pg.locator(".broker-chart-canvas").waitFor();
    await screenshot("detail-390");
    await pg.setViewportSize({width:1440,height:900});
    const ticket = pg.locator(".ticket-quote-time");
    await ticket.waitFor();
    await screenshot("detail-1440");
    check((await pg.locator(".instrument-meta").first().innerText()).includes("KRX+NXT 통합"),"detail venue " + theme);
    check((await ticket.innerText()).includes("KRX+NXT 통합"),"ticket venue " + theme);
    const basis = pg.locator(".chart-return-basis");
    check(await basis.isVisible() && (await basis.innerText()).includes("124,000"), "detail chart prices " + theme);
    const chartRate = await pg.locator(".chart-summary strong").last().innerText();
    await pg.locator(".broker-chart-scrubber input").press("Home");
    assert.equal(await pg.locator(".chart-summary strong").last().innerText(),chartRate);
    assert.match(await price.innerText(), /124,000/);
    await pg.locator(".broker-chart-table summary").press("Enter");
    assert.equal(await pg.locator(".broker-chart-table tbody tr").count(),20);
    if (!baseline) {
      await pg.evaluate(() => scrollTo(0, 0));
      await pg.locator(".quote-provenance summary").press("Enter");
      const provenance = await pg.locator(".quote-provenance").innerText();
      assert.match(provenance, /서버 캐시/);
      assert.match(provenance, /거래일 미제공/);
      assert.match(provenance, /115,000/);
      await screenshot("provenance");
    }
    await pg.goto(href,{waitUntil:"domcontentloaded"});
    await whenReady();
    await pg.getByRole("link",{name:"관심종목",exact:true}).first().click();
    await pg.locator(".view-watch .company-rows").waitFor();
    const destination = new URL(pg.url());
    check(destination.hash === "#favorite-board-title" && destination.searchParams.get("days") === "60" && destination.searchParams.get("items") === ids,"watchlist navigation " + theme);
    await screenshot("watch-1440");
    await pg.goBack();
    await whenReady();
    assert.equal(await picker.locator("option").count(),60);
  } finally {
    await context.close();
  }
}

try {
  for (const theme of ["light","dark"]) {
    try { await run(theme); }
    catch (error) { failures.push(`${theme}: ${error.message}`); }
  }
} finally {
  await browser.close();
  if (output) await writeFile(join(output,"quotes.json"),JSON.stringify({metrics,failures},null,2));
  console.log(JSON.stringify({baseline, views: metrics.length, readyMs: metrics.filter(m => m.size === 1440).map(m => m.readyMs), failures}));
}
if (!baseline) assert.deepEqual(failures,[]);
