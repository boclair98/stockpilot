// Browser regression for the local export and deterministic market fixtures.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
const snapshot = "2026-10-13T01:00:00Z";
const dimensions = [[360,800,"dark"],[390,844,"light"],[390,844,"dark"],[768,1024,"light"],[829,713,"dark"],[1440,900,"dark"],[1440,900,"light"]];

function ranking(market, offset) {
  const domestic = market === "KR", exchange = domestic ? "KRX" : "NAS";
  const total = domestic ? 60 : 84;
  const items = Array.from({length: Math.min(20, total - offset)}, (_, index) => {
    const n = offset + index, symbol = domestic ? String(100000 + n) : "SP" + n;
    return {
      id: [market, exchange, symbol].join(":"), market, exchange, symbol,
      currency: domestic ? "KRW" : "USD", price: domestic ? 1_268_000 : 220.4,
      name: n === 0 ? "격리 검증 장기 투자 반도체 산업 상장 종목" : "격리 검증 종목 " + (n + 1),
      changePercent: -5.01, marketCapEok: 11_160_546 - n, marketCapUsd: 1_000_000_000 - n, volume: 10000 - n,
    };
  });
  const next = offset + items.length;
  return {asOf: snapshot, items, total, offset, hasMore: next < total, nextOffset: next < total ? next : null, partial: false};
}

async function check(width, height, theme) {
  const context = await browser.newContext({ viewport: {width,height}, colorScheme: theme, locale: "ko-KR", reducedMotion: "reduce", serviceWorkers: "block" });
  const errors = [], writes = [], rankOffsets = [], directoryOffsets = [];
  const flow = width === 390 && theme === "light";
  let failRank = flow, failDirectory = flow, expireDirectory = flow;
  try {
    await context.addInitScript(({mode, seedRecents}) => {
      localStorage.setItem("stockpilot:display:v1", JSON.stringify({dark: mode === "dark", compact: false, privateMode: false}));
      localStorage.setItem("stockpilot_onboarding_v2", "done");
      if (seedRecents) {
        localStorage.setItem("stockpilot_recent_stocks", JSON.stringify([
          {id:"KR:KRX:005930",symbol:"005930",name:"삼성전자",market:"KR",exchange:"KRX",currency:"KRW"},
          {id:"KR:KRX:000660",symbol:"000660",name:"SK하이닉스",market:"KR",exchange:"KRX",currency:"KRW"},
          {id:"US:NAS:AAPL",symbol:"AAPL",name:"애플",market:"US",exchange:"NAS",currency:"USD"},
        ]));
      }
    }, {mode:theme, seedRecents:width === 829});
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (!["GET","HEAD"].includes(req.method())) { writes.push(url.pathname); return route.abort(); }
      if (url.origin !== origin || /^\/api\/auth(?:\/|$)/.test(url.pathname)) return route.abort();
      if (url.pathname === "/api/toss-market/browse-rankings") {
        const offset = Number(url.searchParams.get("offset"));
        rankOffsets.push(offset);
        if (offset === 20 && failRank) {
          failRank = false;
          return route.fulfill({status: 503, json: {detail: "격리된 다음 순위 연결 오류"}});
        }
        if (offset && url.searchParams.get("snapshot") !== snapshot) return route.fulfill({status:409,json:{detail:"격리 스냅샷 만료"}});
        return route.fulfill({status: 200, json: ranking(url.searchParams.get("market"), offset)});
      }
      if (url.pathname === "/api/market/instruments") {
        const offset = Number(url.searchParams.get("offset"));
        directoryOffsets.push(offset);
        if (offset === 20 && failDirectory) {
          failDirectory = false;
          return route.fulfill({status: 503, json: {detail: "격리된 다음 종목 연결 오류"}});
        }
        if (offset === 40 && expireDirectory) {
          expireDirectory = false;
          return route.fulfill({status: 409, json: {detail: "격리된 상장목록 만료"}});
        }
      }
      return route.continue();
    });
    const p = await context.newPage();
    p.setDefaultTimeout(15000);
    p.on("pageerror", e => errors.push(e.message));
    const rank = p.locator(".ranked-list > li");
    const dir = p.locator(".directory-list > li");
    const noOverflow = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    const countRows = async (selector, count) => p.waitForFunction(({selector,count}) => document.querySelectorAll(selector).length === count, {selector,count});
    const topScreenshot = async name => {
      if (output) await p.screenshot({path: join(output,name + "-" + width + "-" + theme + ".png"), animations: "disabled"});
    };
    const exchange = width === 1440 ? "&rankExchange=KOSPI" : "";
    await p.goto(origin + "/?browse=cap&browseMarket=KR&release_case=normal" + exchange, {waitUntil:"domcontentloaded"});
    await rank.first().waitFor();
    await p.evaluate(() => document.fonts.ready);
    assert(await noOverflow(), width + "px initial page overflow");
    if (width === 829) await p.locator(".recent-stocks > summary").filter({hasText:"3"}).waitFor();
    const corners = await p.locator(".broker-rankings").evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius));
    assert(corners >= 16, "The market container visibly rounds its corners");
    assert(await p.locator(".stock-row-open").first().evaluate(el => parseFloat(getComputedStyle(el).borderRadius)) >= 10);
    if (width < 1024) {
      const separation = await p.locator(".market-index-handset").evaluate(el => {
        const meta=el.querySelector(".index-handset-meta").getBoundingClientRect();
        const quote=el.querySelector(".index-handset-quote").getBoundingClientRect();
        return quote.top >= meta.bottom - 1;
      });
      assert(separation, "Index quote and timestamp must not overlap");
    }
    await topScreenshot("market");
    const summary = p.locator(".workspace-environment > summary");
    const practice = p.getByRole("link", {name:"로그인 없이 연습하기"});
    await practice.waitFor();
    assert.equal(await practice.getAttribute("href"), "/practice");
    assert(await practice.evaluate(el => parseFloat(getComputedStyle(el).borderRadius) >= 10 && el.getBoundingClientRect().height >= 44));
    assert(await p.locator(".broker-welcome p").evaluate(el => el.getBoundingClientRect().width >= 170),
      "The practice copy must not collapse into the icon column");
    await summary.scrollIntoViewIfNeeded();
    assert(await p.locator(".workspace-secondary").evaluate(el => {
      const footer=document.querySelector(".stockpilot-shell-footer");
      return Math.abs(el.getBoundingClientRect().left-footer.getBoundingClientRect().left)<2;
    }), "Auxiliary sections and footer share the outer gutter");
    await topScreenshot("bottom");
    await summary.focus();
    await summary.press("Enter");
    assert(await summary.evaluate(el => el.parentElement.open));
    await summary.press("Space");
    assert.equal(await summary.evaluate(el => el.parentElement.open), false);

    let usRows = 0;
    if (flow || width === 1440 && theme === "dark") {
      const more = p.locator(".ranked-more");
      await more.click();
      if (flow) {
        await p.getByRole("button", {name:"다음 순위 다시 조회",exact:true}).waitFor();
        assert.equal(await rank.count(),20);
        await p.getByRole("button", {name:"다음 순위 다시 조회",exact:true}).click();
      }
      await countRows(".ranked-list > li",40);
      await more.click();
      await countRows(".ranked-list > li",60);
      assert.equal(await more.count(),0);
      assert.equal(new Set(await rank.evaluateAll(rows=>rows.map(row=>row.dataset.rankId))).size,60);
      assert.deepEqual(rankOffsets,flow?[0,20,20,40]:[0,20,40]);
      const browseAll = p.getByRole("link",{name:"전체 종목 이어 보기",exact:true});
      const href = new URL(await browseAll.getAttribute("href"),origin);
      assert.equal(href.searchParams.get("catalogExchange"), width===1440 ? "KOSPI" : "ALL");
      await browseAll.click();
      await countRows(".directory-list > li",20);
      const next = p.locator(".directory-more");
      await next.click();
      if (flow) {
        await p.getByRole("button",{name:"다음 종목 다시 조회",exact:true}).waitFor();
        assert.equal(await dir.count(),20);
        await next.click();
      }
      await countRows(".directory-list > li",40);
      await next.click();
      if (flow) {
        await p.getByRole("button",{name:"첫 페이지 다시 조회",exact:true}).waitFor();
        assert.equal(await dir.count(),40);
        await next.click();
        await countRows(".directory-list > li",20);
        await next.click();
        await countRows(".directory-list > li",40);
        await next.click();
      }
      await countRows(".directory-list > li",60);
      assert.equal(new Set(await dir.locator(".directory-instrument").evaluateAll(rows => rows.map(row=>row.dataset.catalogInstrument))).size,60);
      assert.deepEqual(directoryOffsets,flow?[0,20,20,40,0,20,40]:[0,20,40]);
      assert(await noOverflow(), "Extended catalog page overflow");
      if (flow) {
        const added = dir.nth(27).locator(".directory-instrument");
        await added.click();
        await p.locator(".view-detail").waitFor();
        await p.goBack();
        await countRows(".directory-list > li",60);
        await p.waitForFunction(() => document.activeElement?.hasAttribute("data-catalog-instrument"));
        await p.locator("#directory-query").fill("참고자료에없는검색어");
        await p.locator("#directory-query").press("Enter");
        await p.getByText("찾는 종목이 없어요", {exact:true}).waitFor();
        assert.equal(await next.count(),0);
      } else {
        await p.getByRole("button",{name:"미국",exact:true}).click();
        await p.getByRole("button",{name:"시가총액",exact:true}).click();
        await countRows(".ranked-list > li",20);
        for (const count of [40,60,80,84]) {
          await more.click();
          await countRows(".ranked-list > li",count);
        }
        usRows = await rank.count();
        assert.equal(await more.count(),0);
        assert(rankOffsets.slice(-5).every((offset,index) => offset === index * 20));
      }
    }
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
    return {width,height,theme,rankOffsets,directoryOffsets,usRows};
  } finally { await context.close(); }
}
try {
  for (const args of dimensions) console.log(JSON.stringify(await check(...args)));
} finally { await browser.close(); }
