// Run with the loopback UPGRADE_FIXTURE preview. Synthetic prices, no accounts or external traffic.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
const button = (root, name) => root.getByRole("button", { name, exact: true });
const moves = { "003540": -1.5, "006800": 2.1, "016360": 0, "039490": 1.5, "005940": -0.4, GS: 0, IBKR: 1, HOOD: -2, SCHW: 2, MS: -1 };
const symbols = Object.keys(moves);
const listing = symbol => {
  const market = /^\d+$/.test(symbol) ? "KR" : "US";
  const exchange = market === "KR" ? "KRX" : ["IBKR", "HOOD"].includes(symbol) ? "NAS" : "NYS";
  return { symbol, market, exchange, id: `${market}:${exchange}:${symbol}`, currency: market === "KR" ? "KRW" : "USD", name: `격리 종목 ${symbol}` };
};

async function verify(width, theme, flow = false) {
  const context = await browser.newContext({
    viewport: { width, height: width > 800 ? 900 : 844 }, locale: "ko-KR", colorScheme: theme,
    reducedMotion: "reduce", serviceWorkers: "block",
  });
  const issues = [], reads = [], rankings = [];
  let fault = flow ? "wrong-id" : "", inflight = 0, peak = 0, stream, release;
  try {
    await context.addInitScript(dark => {
      localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark, privateMode: false, compact: false }));
      localStorage.setItem("stockpilot_onboarding_v2", "done");
    }, theme === "dark");
    await context.routeWebSocket("**/*", socket => { stream = socket; });
    await context.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (!["GET", "HEAD"].includes(req.method())) issues.push(req.method() + " " + url.pathname);
      if (url.origin !== origin || req.method() !== "GET") return route.abort();
      if (url.pathname === "/api/personal/saved") return route.fulfill({ status: 401, json: {} });
      if (fault === "bad-bootstrap" && url.pathname === "/api/trading/bootstrap") {
        const mismatch = { ...listing("GS"), id: listing("006800").id, price: 655, change: 5, changePercent: 1, asOf: new Date().toISOString() };
        return route.fulfill({ json: { quotes: [mismatch] } });
      }
      if (url.pathname.endsWith("/browse-rankings")) rankings.push(url.search);
      if (url.pathname !== "/api/trading/quote") return route.continue();
      const symbol = url.searchParams.get("symbol"), item = listing(symbol);
      assert.equal(url.searchParams.get("exchange"), item.exchange);
      assert.equal(url.searchParams.get("market"), item.market);
      reads.push(symbol);
      if (fault === "pending") return new Promise(resolve => {
        const previous = release;
        release = () => { previous?.(); resolve(route.abort()); };
      });
      peak = Math.max(++inflight, peak);
      await new Promise(resolve => setTimeout(resolve, 45));
      inflight--;
      if (fault === "offline" || fault === "bad-bootstrap") return route.fulfill({ status: 503, json: {} });
      if (fault === "wrong-id" && symbol === "016360") item.id = "KR:KRX:005930";
      const base = item.market === "KR" ? 100000 : 100;
      const change = moves[symbol] * base / 100;
      return route.fulfill({ json: { ...item, price: base + change, change: symbol === "HOOD" ? Math.abs(change) : change, changePercent: moves[symbol],
        asOf: new Date(Date.now() - (fault === "older" ? 120000 : 1000)).toISOString(), source: "격리 검증 자료", marketState: "SNAPSHOT" } });
    });
    const p = await context.newPage();
    p.setDefaultTimeout(7000);
    p.on("pageerror", error => issues.push(error.message));
    const shot = tag => output && p.screenshot({ path: join(output, `${width}-${theme}-${tag}.png`) });
    const board = p.locator(".company-board");
    const idle = () => board.locator('.company-rows[aria-busy="false"]').waitFor();
    const home = button(p, "첫 화면 설정"), dialog = p.getByRole("dialog");
    const uncovered = locator => locator.evaluate(el => {
      const box = el.getBoundingClientRect();
      return [box.top + 2, box.bottom - 2].every(y => el.contains(document.elementFromPoint(box.x + box.width / 2, y)));
    });
    const fits = async () => {
      const geometry = await p.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        clipped: [...document.querySelectorAll(".company-open, .company-name, .company-values b, .board-actions, .market-home dialog[open], .view-market .ranked-metric-tabs")]
          .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className),
        small: [...document.querySelectorAll(".company-board button, .company-board select, .market-home button")]
          .filter(el => el.offsetWidth && (el.offsetWidth < 44 || el.offsetHeight < 44)).map(el => el.className),
      }));
      assert(geometry.overflow <= 1 && !geometry.clipped.length && !geometry.small.length, `${width}: ${JSON.stringify(geometry)}`);
      if (await board.locator(".board-heading").isVisible() && !await dialog.isVisible()) {
        const differences = await board.evaluate(el => {
          const right = selector => el.querySelector(selector).getBoundingClientRect().right;
          return [".company-values b", ".company-change", ".company-time"].map((selector, i) =>
            Math.abs(right(selector) - right(`.board-heading span:nth-child(${i + 2})`)));
        });
        assert(differences.every(delta => delta < 2), `Column alignment: ${differences}`);
      }
    };
    await p.goto(`${origin}/?browse=brokers&browseMarket=KR`, { waitUntil: "domcontentloaded" });
    await idle();
    await p.evaluate(() => document.fonts.ready);
    assert.equal(await board.locator("li").count(), 5);
    assert.equal(reads.length, 5);
    assert.equal(rankings.length, 0);
    if (flow) {
      assert.match(await board.innerText(), /미확인 1/);
      assert.equal(await board.locator("time").count(), 4);
      await shot("partial");
      fault = "";
      await button(board, "실패 1개 재조회").click();
      await idle();
      assert.deepEqual(reads.slice(5), ["016360"]);
    }
    assert.equal(await board.locator("time").count(), 5);
    assert.match(await board.innerText(), /보합 1/);
    await fits();
    await shot("kr");
    await board.getByRole("combobox").selectOption("change");
    assert.match(await board.locator("li").first().innerText(), /006800/);
    await button(board, "미래에셋증권 관심종목 추가").click();
    await button(board, "미래에셋증권 관심종목 제거").waitFor();
    assert.equal(await p.locator(".watchlist-rows .rank-price b").first().textContent(), "₩102,100");
    assert.equal(reads.length, flow ? 6 : 5, "Saving a broker reuses the public price in the sidebar");
    await button(board, "종목 비교").press("Enter");
    const first = board.locator(".company-compare").first();
    await first.press("Enter");
    assert.equal(await first.getAttribute("aria-pressed"), "true");
    assert(await uncovered(first), "Selected comparison action must stay above the dock");
    await p.keyboard.press("Tab");
    assert(await uncovered(p.locator(":focus")), "Next keyboard target must be visible");
    await button(p.locator(".ranked-market-switch"), "미국").click();
    await idle();
    const robinhood = button(board, "로빈후드 상세 보기");
    assert.equal(await robinhood.locator(".company-change span").innerText(), "-US$2.00");
    assert.equal(await robinhood.locator(".company-change strong").innerText(), "-2.00%");
    await button(board, "찰스 슈왑 비교 추가").click();
    const href = await p.locator(".ranking-comparison-action a").getAttribute("href");
    assert.equal(decodeURIComponent(href), "/compare?items=KR:KRX:006800,US:NYS:SCHW");
    assert.equal(await board.locator(".board-selection a").getAttribute("href"), href);
    const note = board.locator(".board-note");
    await note.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
    assert(await uncovered(note), "Source note must not be obscured by comparison actions");
    await fits();
    await shot("compare");
    await p.evaluate(() => scrollTo(0, 0));
    await shot("compare-top");
    await button(board, "비교 종료").click();
    await p.evaluate(() => scrollTo(0, 0));
    await shot("us");
    await home.press("Enter");
    await dialog.waitFor();
    await fits();
    await shot("settings");
    await p.keyboard.press("Escape");
    assert(await home.evaluate(el => el === document.activeElement));
    if (width === 360 || width === 1440) {
      await p.evaluate(() => { document.documentElement.style.fontSize = "125%"; });
      await fits();
      await shot("enlarged");
      await home.click();
      await fits();
      await p.keyboard.press("Escape");
      await p.goto(`${origin}/#favorite-board-title`);
      await idle();
      assert(await uncovered(home), "Direct watchlist link must keep first-screen settings visible");
      await shot("direct-watch");
    }
    if (flow) {
      await home.press("Enter");
      await button(dialog, "저장하고 보기").click();
      const startAt = reads.length;
      await p.goto(origin);
      await idle();
      assert.equal(new URL(p.url()).searchParams.get("browseMarket"), "US");
      assert.deepEqual(new Set(reads.slice(startAt)), new Set(["GS", "IBKR", "MS", "HOOD", "SCHW"]));
      assert.equal(rankings.length, 0);
      fault = "offline";
      await button(board, "시세 갱신").click();
      await idle();
      await button(board, "실패 5개 재조회").waitFor();
      assert.equal(await board.locator("time").count(), 5);
      assert.equal(await board.locator(".company-time").filter({ hasText: "이전" }).count(), 5);
      assert.match(await board.innerText(), /미확인 5/);
      fault = "older";
      const times = await board.locator("time").evaluateAll(els => els.map(el => el.dateTime));
      await button(board, "실패 5개 재조회").click();
      await idle();
      assert.deepEqual(await board.locator("time").evaluateAll(els => els.map(el => el.dateTime)), times);
      fault = "";
      await button(board, "실패 5개 재조회").click();
      await idle();
      await button(board, "찰스 슈왑 상세 보기").click();
      await p.locator(".view-detail .back-to-market").click();
      await idle();
      assert.match(p.url(), /browse=brokers/);
      await home.click();
      await button(dialog, "관심종목").click();
      await button(dialog, "저장하고 보기").click();
      await p.locator(".view-watch .company-board").waitFor();
      await idle();
      assert.equal(rankings.length, 0, "Saving WATCH must not start hidden ranking requests");
      await p.goto(origin);
      await idle();
      assert.equal(new URL(p.url()).hash, "#favorite-board-title");
      assert.equal(await board.locator("li").count(), 1);
      await home.click();
      await p.keyboard.press("/");
      await p.keyboard.press("Control+k");
      assert.equal(new URL(p.url()).hash, "#favorite-board-title");
      assert.equal(await dialog.count(), 1);
      await p.keyboard.press("Escape");
      const tick = { ...listing("006800"), price: 46000, change: 10, changePercent: 0.02, asOf: new Date().toISOString(), marketState: "OPEN" };
      stream.send(JSON.stringify({ type: "quotes", data: [tick] }));
      await board.getByText("₩46,000", { exact: true }).waitFor();
      fault = "bad-bootstrap";
      await p.evaluate(() => localStorage.removeItem("stockpilot_quote_snapshot"));
      await p.reload();
      await idle();
      assert.equal(await board.locator("time").count(), 0, "Cross-market fallback must be discarded");
      assert.match(await board.innerText(), /미확인 1/);
      fault = "";
      await button(board, "미래에셋증권 관심종목 제거").click();
      await p.getByText("다시 보고 싶은 종목을 모아보세요.").waitFor();
      await p.evaluate(data => localStorage.setItem("stockpilot_favorite_stocks_v1", JSON.stringify(data)), symbols.map(listing));
      await p.reload();
      await idle();
      await button(board, "다음 5개 조회").click();
      await idle();
      assert.equal(await board.locator("time").count(), 10);
      await p.locator(".watchlist-filter-disclosure > summary").click();
      await p.getByRole("searchbox", { name: "관심종목 찾기" }).fill("nothing");
      await p.getByText(/조건에 맞는 관심종목이 없어요/).waitFor();
      await button(p, "조건 초기화").click();
      await p.locator(".watchlist-filter-disclosure > summary").click();
      await fits();
      await shot("watch");
      const startFilter = reads.length;
      fault = "pending";
      await p.reload();
      await board.locator('.company-rows[aria-busy="true"]').waitFor();
      await p.locator(".watchlist-filter-disclosure > summary").click();
      await p.getByRole("searchbox", { name: "관심종목 찾기" }).fill("IBKR");
      await idle();
      assert.equal(reads.length - startFilter, 2);
      fault = "";
      release();
      await button(board, "1개 시세 조회").click();
      await idle();
      assert.deepEqual(reads.slice(startFilter + 2), ["IBKR"]);
      assert.equal(await board.locator("time").count(), 1);
      await p.goto(`${origin}/compare`);
      await p.locator(".comparison-back").click();
      await p.locator(".view-market .ranked-list li").first().waitFor();
      assert.equal(new URL(p.url()).hash, "#market-rankings");
      await p.goto(`${origin}/?browse=up&browseMarket=US`);
      await p.locator(".ranked-list li").first().waitFor();
      await home.click();
      await button(dialog, "기본값 복원").click();
      await p.goto(origin);
      await p.locator(".ranked-list li").first().waitFor();
      assert.match(rankings.at(-1), /market=KR&metric=CAP/);
      await p.evaluate(() => { Storage.prototype.setItem = () => { throw new Error("blocked"); }; });
      await home.click();
      await button(dialog, "저장하고 보기").click();
      await dialog.getByRole("alert").waitFor();
    }
    assert(peak <= 2, `Concurrent quotes: ${peak}`);
    assert.deepEqual(issues, []);
    console.log(`${width}px ${theme} PASS: KR/US quotes, compare, favorite, dialog focus, geometry${flow ? ", partial/retry, home/deep link/reset, watch batches, storage failure" : ""}`);
  } finally {
    await context.close();
  }
}

try {
  for (const width of [390, 360, 768, 1440, 320]) {
    for (const theme of ["dark", "light"]) await verify(width, theme, width === 390 && theme === "dark");
  }
} finally {
  await browser.close();
}
