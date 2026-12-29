// Opt-in browser QA against the static loopback preview. No submit or live traffic.
// Start preview-functional.mjs with UPGRADE_FIXTURE=1 from the candidate frontend.
// STOCKPILOT_VERIFY_URL=http://127.0.0.1:<port> node scripts/verify-market-focus.mjs
// Optional: --screenshots=<directory>.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert(
  /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)
    && new URL(origin).origin === origin,
  "Use a literal loopback fixture origin",
);
const args = process.argv.slice(2);
assert(args.length <= 1 && args.every((arg) => /^--screenshots=.+$/.test(arg)), "Invalid market-focus test argument");
const output = args[0] ? resolve(args[0].slice("--screenshots=".length)) : null;
if (output) await mkdir(output, { recursive: true });

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
const viewports = [
  { width: 320, height: 800 },
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 829, height: 713 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
];
const searchName = "빠른 종목 검색";
const stockName = "삼성전자";
const longStockName = "격리 검증: 아주 긴 미국 기술주 상장지수펀드 이름";
const indexFixture = (refreshed) => ({
  name: "KOSPI",
  value: refreshed ? 6088.42 : 5555.55,
  change: refreshed ? 10 : 0,
  changePercent: refreshed ? 0.2 : 0,
  asOf: refreshed ? "2026-10-23T01:00:00Z" : "2026-10-22T01:00:00Z",
  source: "격리된 로컬 검증 자료",
  points: [{ date: "2026-10-21", close: 5400 }, { date: "2026-10-22", close: 5555.55 }],
});

const shot = (page, name) => output
  ? page.screenshot({ path: join(output, `${name}.png`), animations: "disabled" })
  : Promise.resolve();

async function assertNoOverflow(page, label) {
  const dimensions = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  assert(dimensions.document <= dimensions.viewport + 1 && dimensions.body <= dimensions.viewport + 1,
    `${label}: horizontal overflow ${JSON.stringify(dimensions)}`);
}

async function assertBalanceLabels(overview) {
  const labels = await overview.locator(".balance-card").evaluate((card) => {
    const luminance = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number).map((value) => {
      const s = value / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }).reduce((total, value, i) => total + value * [0.2126, 0.7152, 0.0722][i], 0);
    const surface = luminance(getComputedStyle(card).backgroundColor);
    return [...card.querySelectorAll(".balance-detail > span")].slice(0, 2).map((label) => {
      const color = getComputedStyle(label).color;
      const numbers = color.match(/[\d.]+/g);
      if (numbers.length === 4 && Number(numbers[3]) < 1) return 1;
      const ink = luminance(color);
      return (Math.max(surface, ink) + 0.05) / (Math.min(surface, ink) + 0.05);
    });
  });
  assert(labels.length === 2 && labels.every((ratio) => ratio >= 4.5), `Unreadable cash labels: ${labels.join(", ")}`);
}

async function assertInitiallyReachable(page, locator, label) {
  const target = await locator.evaluate((element) => {
    const { x, y, width, height, bottom } = element.getBoundingClientRect();
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    return { x, y, width, height, bottom, overlay: !element.contains(hit), scroll: scrollY };
  });
  assert.equal(target.scroll, 0, `${label}: verify from the initial viewport before scrolling`);
  assert(target.width > 0 && target.height > 0 && target.y >= -1 && target.bottom <= await page.evaluate(() => innerHeight) + 1
    && !target.overlay, `${label}: not fully in view and reachable ${JSON.stringify(target)}`);
}

async function assertLayout(page, viewport, stage, searchCard, rankings, overview) {
  const order = await page.evaluate(() => {
    const stage = document.querySelector("main .market-discovery-stage");
    const search = document.getElementById("search-card");
    const rankings = document.querySelector(".market-rankings-panel");
    const overview = document.getElementById("market-overview");
    const scope = rankings?.querySelector(".ranked-market-switch");
    const choices = rankings?.querySelector(".ranked-metric-tabs");
    const list = rankings?.querySelector(".ranked-list");
    if (!stage || !search || !rankings || !overview || !scope || !choices || !list) return false;
    const before = (first, next) => Boolean(first.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
    return stage.contains(rankings) && rankings.contains(search)
      && before(scope, search) && before(search, choices) && before(choices, list) && before(rankings, overview);
  });
  assert(order, "Market scope, active search, ranking modes, instrument list and overview must follow the visual reading order");
  const [stageBox, searchBox, rankingsBox, overviewBox] = await Promise.all(
    [stage, searchCard, rankings, overview].map((locator) => locator.boundingBox()),
  );
  assert(stageBox && searchBox && rankingsBox && overviewBox, "The primary stage and auxiliary overview must have a visible layout");
  const scopeBox = await rankings.locator(".ranked-market-switch").boundingBox();
  const fieldBox = await searchCard.locator(".search-input").boundingBox();
  const modesBox = await rankings.locator(".ranked-metric-tabs").boundingBox();
  assert(scopeBox && fieldBox && modesBox && fieldBox.y + fieldBox.height <= modesBox.y + 1, "Search must be visually ahead of ranking modes");
  if (viewport.width >= 360) {
    assert(scopeBox.x + scopeBox.width <= fieldBox.x && Math.abs(scopeBox.y - fieldBox.y) <= 8,
      "Market switch and search field should share the same line where they fit");
  }
  if (viewport.width === 1440) {
    assert(fieldBox.width >= 320, "Desktop browser must not squeeze the search field");
    const row = await rankings.locator(".ranked-list > li").first().boundingBox();
    assert(row && row.y <= 365, "The desktop first row cannot be pushed below the starting layout");
  }
  const rightOf = overviewBox.x >= stageBox.x + stageBox.width - 2;
  const below = overviewBox.y >= rankingsBox.y + rankingsBox.height - 2;
  if (viewport.width >= 1024) {
    assert(rightOf && !below, "Desktop overview must sit in a right column next to the discovery stage");
  } else {
    assert(below, `${viewport.width}px: overview must follow the primary sections visually`);
  }
}

async function verify(viewport, theme, recovery = false, narrowQuote = false) {
  const label = narrowQuote ? `market-us-long-${theme}-${viewport.width}` : `market-focus-${theme}-${viewport.width}`;
  const context = await browser.newContext({ viewport, colorScheme: theme, locale: "ko-KR", timezoneId: "America/New_York", reducedMotion: "reduce", serviceWorkers: "block" });
  const unexpectedWrites = [];
  const errors = [];
  const sameOriginSearchStatuses = [];
  const searchQueries = [];
  const verifyIndex = viewport.width === 1440 && theme === "dark";
  let pendingSearchFault = recovery;
  let refreshIndex = false;
  let page;
  try {
    await context.addInitScript((mode) => {
      localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark: mode === "dark", compact: false, privateMode: false }));
      localStorage.setItem("stockpilot_onboarding_v2", "done");
    }, theme);
    await context.routeWebSocket("**/*", (socket) => socket.close());
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() !== "GET" && request.method() !== "HEAD") {
        unexpectedWrites.push(`${request.method()} ${url.pathname}`);
        return route.abort();
      }
      if (url.origin !== origin || /^\/api\/auth(?:\/|$)/.test(url.pathname)) return route.abort();
      if (url.pathname === "/api/trading/search") searchQueries.push(url.searchParams.get("q"));
      if (!narrowQuote && [320, 390, 1440].includes(viewport.width) && url.pathname === "/api/toss-market/browse-rankings") {
        const response = await route.fetch({ maxRedirects: 0 });
        const data = await response.json();
        const changes = viewport.width === 320 ? [1.25, -2] : [1.25, -2, 0, null];
        data.items.forEach((row, index) => { row.changePercent = changes[index % changes.length]; });
        data.asOf = "2026-12-16T14:59:00Z";
        if (url.searchParams.get("market") === "KR") data.items[0].marketCapEok = 10_055_599;
        return route.fulfill({ response, json: data });
      }
      if (narrowQuote && url.pathname === "/api/toss-market/browse-rankings" && url.searchParams.get("market") === "US") {
        const response = await route.fetch({maxRedirects: 0});
        const data = await response.json();
        data.items[0] = {...data.items[0], name: longStockName, price: 12456789.12, changePercent: -12.25};
        data.partial = true;
        return route.fulfill({response, json: data});
      }
      if (verifyIndex && url.pathname === "/api/trading/bootstrap") {
        const response = await route.fetch({ maxRedirects: 0 });
        return route.fulfill({ response, json: { ...await response.json(), kospi: indexFixture(false) } });
      }
      if (verifyIndex && url.pathname === "/api/trading/kospi") {
        return route.fulfill({ json: indexFixture(refreshIndex) });
      }
      if (pendingSearchFault && url.pathname === "/api/trading/search" && url.searchParams.get("q") === "삼성") {
        pendingSearchFault = false;
        return route.fulfill({ status: 503, json: { detail: "격리 검증: 일시적인 검색 실패" } });
      }
      return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (url.origin === origin && url.pathname === "/api/trading/search" && url.searchParams.get("q") === "삼성") {
        sameOriginSearchStatuses.push(response.status());
      }
    });
    const browse = narrowQuote ? "&browse=cap&browseMarket=US" : "";
    const navigation = await page.goto(`${origin}/?release_case=normal${browse}`, { waitUntil: "domcontentloaded" });
    assert(navigation?.ok(), "Market navigation failed");
    await page.waitForFunction((mode) => document.documentElement.dataset.theme === mode, theme);
    await page.evaluate(() => document.fonts.ready);
    const stage = page.locator("main .market-discovery-stage");
    const searchCard = stage.locator("#search-card");
    const rankings = stage.locator(".market-rankings-panel");
    const overview = page.locator("#market-overview");
    if (narrowQuote) {
      if (viewport.width === 720) await page.addStyleTag({content: "html { font-size: 125%; }"});
      const row = rankings.locator(".consumer-stock-row").filter({hasText: longStockName});
      await row.getByRole("button", {name: `${longStockName} 상세 보기`, exact: true}).waitFor();
      assert.match(await rankings.locator(".ranked-list-tools .ranked-basis").innerText(), /일부 자료 미확인/);
      const boxes = await row.evaluate(element => {
        const name = element.querySelector(".rank-identity b");
        const price = element.querySelector(".rank-price b");
        const star = element.querySelector(".stock-row-save").getBoundingClientRect();
        const a = name.getBoundingClientRect();
        const b = price.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(price);
        return {
          nameLines: a.height / parseFloat(getComputedStyle(name).lineHeight),
          quote: price.textContent,
          change: element.querySelector(".rank-price small").textContent,
          quoteLines: range.getClientRects().length,
          noOverlap: a.bottom <= b.top + 1 || a.right <= b.left + 1,
          safeAction: range.getBoundingClientRect().right <= star.left + 1 && star.height >= 44 && star.width >= 44,
        };
      });
      assert.match(boxes.quote, /12,456,789\.12/);
      assert.equal(boxes.change, "-12.25%");
      assert(boxes.nameLines <= 3.1 && boxes.quoteLines === 1 && boxes.noOverlap && boxes.safeAction, JSON.stringify(boxes));
      await assertNoOverflow(page, "Long dollar quote and company name");
      await row.scrollIntoViewIfNeeded();
      await shot(page, label);
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpectedWrites, []);
      return {width: viewport.width, height: viewport.height, theme, narrowQuote: true, ...boxes};
    }
    const search = searchCard.getByRole("textbox", { name: searchName })
      .or(searchCard.getByRole("searchbox", { name: searchName }));
    const rankedStock = rankings.getByRole("button", { name: "삼성전자 상세 보기", exact: true }).first();
    await rankedStock.waitFor();
    await search.waitFor();
    await assertLayout(page, viewport, stage, searchCard, rankings, overview);
    await assertInitiallyReachable(page, search, "Search input");
    await assertInitiallyReachable(page, rankedStock, "First ranked fixture stock");
    const replay = page.getByRole("link", { name: "로그인 없이 과거 시세로 연습", exact: true });
    assert.equal(await replay.getAttribute("href"), "/practice");
    assert(await replay.evaluate(link => {
      const rect = link.getBoundingClientRect();
      const label = link.querySelector("span").getBoundingClientRect();
      return rect.width >= 44 && rect.height >= 44 && label.left >= rect.left && label.right <= rect.right
        && rect.right <= document.querySelector(".workspace-account-menu").getBoundingClientRect().left;
    }), "Replay label must fit the tap target and stay clear of the account menu");
    await assertNoOverflow(page, "Market");
    assert.equal(await page.locator(".topbar :is(.command-trigger, .top-search):visible").count(), 0, "Market search has one visible entry");
    assert.equal(await rankings.locator("[data-market-search]").count(), 1);
    assert.equal(await rankings.locator(".stock-row-compare").count(), 0, "Compare is opt-in on ranked rows");
    const save = rankings.getByRole("button", {name: /삼성전자 관심종목 (추가|제거)/}).first();
    const saveBox = await save.boundingBox();
    assert(saveBox && saveBox.width >= 44 && saveBox.height >= 44, "Ranked watchlist action must remain available on mobile");
    await assertInitiallyReachable(page, save, "Ranked watchlist action");
    if (viewport.width === 390) {
      const visibleRows = await rankings.locator(".ranked-list > li").evaluateAll((rows) => {
        const dock = document.querySelector(".investor-mobile-nav")?.getBoundingClientRect().top ?? innerHeight;
        return rows.filter((row) => row.getBoundingClientRect().bottom <= dock).length;
      });
      assert(visibleRows >= 6, `390px: only ${visibleRows} ranked rows initially visible`);
    }
    if (viewport.width <= 390) {
      const trigger = rankings.locator(".ranked-settings > summary");
      await trigger.press("Enter");
      const input = rankings.getByLabel("불러온 종목에서 찾기");
      await input.waitFor();
      const fits = await input.evaluate(async field => {
        await document.fonts.ready;
        const style = getComputedStyle(field, "::placeholder");
        const ctx = document.createElement("canvas").getContext("2d");
        ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        ctx.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
        const box = getComputedStyle(field);
        const available = field.clientWidth - parseFloat(box.paddingLeft) - parseFloat(box.paddingRight);
        return field.placeholder.length > 0 && ctx.measureText(field.placeholder).width <= available;
      });
      assert(fits, "The entire list search hint must be legible next to the filter buttons");
      await shot(page, `${label}-filter-hint`);
      await trigger.press("Enter");
    }
    if (viewport.width === 1440) {
      await overview.locator(".balance-detail > span").first().waitFor();
      await assertBalanceLabels(overview);
    }
    await shot(page, label);
    const menu = page.locator(".market-context-menu");
    const summary = menu.locator("summary");
    await summary.press("Enter");
    const contextPanel = menu.locator(".market-overview-context");
    await contextPanel.waitFor();
    assert(await contextPanel.evaluate(panel => {
      const box = panel.getBoundingClientRect();
      const sections = Array.from(panel.children, child => child.getBoundingClientRect());
      return box.left >= 0 && box.right <= innerWidth + 1 && panel.scrollWidth <= panel.clientWidth + 1
        && sections.every((rect, index) => !index || sections[index - 1].bottom <= rect.top + 1)
        && panel.querySelector(".market-feed-label").getBoundingClientRect().height < 44;
    }), "The quote guide must stack the feed, time and instructions without collisions");
    await summary.press("Tab");
    const calendar = menu.getByRole("link", {name: "거래소 일정"});
    assert(await calendar.evaluate(link => link === document.activeElement && link.hostname === "global.krx.co.kr"));
    await calendar.press("Tab");
    assert(await menu.locator('a[href="/guide"]').evaluate(link => link === document.activeElement));
    await page.keyboard.press("Escape");
    assert(await summary.evaluate(node => node === document.activeElement && !node.parentElement.open));
    const explain = rankings.getByRole("button", {name: "시가총액 순위 설명"});
    await explain.press("Space");
    const guide = rankings.locator("#rank-guide");
    assert(await guide.isVisible());
    assert.match(await guide.innerText(), /주가/);
    await explain.press("Enter");
    assert(await guide.isHidden());
    if (viewport.width === 320) {
      const scale = await page.addStyleTag({content: "html { font-size: 112.5%; }"});
      const toggle = rankings.locator(".pulse-toggle");
      assert.match(await toggle.innerText(), /불러온 20종목\s*상승 10\s*하락 10/);
      assert(await rankings.locator(".ranked-list-tools").evaluate(tools => {
        const rect = selector => tools.querySelector(selector).getBoundingClientRect();
        const time = rect("time"), counts = rect(".pulse-toggle"), settings = rect(".ranked-settings summary");
        const apart = (a, b) => a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
        return apart(time, counts) && apart(counts, settings) && apart(time, settings);
      }), "Large text must keep the timestamp, counts and settings button separate");
      await shot(page, `${label}-large-counts`);
      await scale.evaluate(style => style.remove());
    }
    if ([390, 1440].includes(viewport.width)) {
      const toggle = rankings.locator(".pulse-toggle");
      const first = rankings.locator(".stock-row-open").first();
      assert.equal(await first.locator(".stock-row-metric > span").innerText(), "1,005조 5,599억원");
      assert(await first.evaluate(button => button.getAttribute("aria-describedby").split(" ")
        .map(id => document.getElementById(id)?.textContent).join(" ").includes("시가총액 1,005조 5,599억원")));
      if (viewport.width === 390) {
        assert.match(await toggle.getAttribute("aria-label"), /불러온 20종목.*상승 5, 하락 5, 보합 5, 미확인 5/);
        assert.match(await toggle.innerText(), /불러온 20종목\s*상승 5\s*하락 5/);
        await toggle.press("Enter");
      }
      const pulse = rankings.getByRole("group", { name: "불러온 20종목 등락 필터" });
      const bar = rankings.locator(".ranked-list-tools .lens-pulse-bar:visible");
      const shares = () => bar.evaluate(node => Object.fromEntries([...node.children].map(part => [
        part.dataset.direction, Math.round(100 * part.getBoundingClientRect().width / node.getBoundingClientRect().width),
      ])));
      const distribution = { up: 25, flat: 25, down: 25, unknown: 25 };
      assert.deepEqual(await shares(), distribution, "Missing quotes must not count as flat");
      const flat = pulse.getByRole("button", { name: "보합 5" });
      await flat.press("Space");
      assert.match(await pulse.innerText(), /미확인 5/);
      assert.deepEqual(await rankings.locator(".ranked-list .rank-number").allTextContents(), ["3", "7", "11", "15", "19"]);
      assert.deepEqual(await shares(), distribution, "Filtering must keep the full loaded sample as the denominator");
      await assertNoOverflow(page, "Filtered ranking");
      await flat.press("Space");
      assert.equal(await rankings.locator(".ranked-list > li").count(), 20);
      if (viewport.width === 390) {
        await flat.press("Escape");
        assert(await pulse.isHidden() && await toggle.evaluate(el => el === document.activeElement));
      }
    }
    const index = page.locator(".market-index-lead .market-index-card");
    const indexValue = index.locator(".index-title strong:visible, .index-handset-quote strong:visible");
    if (viewport.width === 1024) {
      const valueBox = await indexValue.boundingBox();
      const chartBox = await index.locator(".market-index-visual").boundingBox();
      assert(valueBox && chartBox && chartBox.y >= valueBox.y + valueBox.height, "A narrow desktop index must not place the chart over the quote");
    }
    if (verifyIndex) {
      await indexValue.filter({hasText:"5,555.55"}).waitFor();
      assert.equal(await index.locator(".index-title > span").innerText(), "0.00 · 0.00%");
      const history = index.getByRole("slider", {name: "KOSPI 거래일별 종가"});
      assert.match(await index.locator(".index-axis").innerText(), /10월 21일.*10월 22일/s);
      await history.press("Home");
      assert.equal(await index.locator(".index-axis").innerText(), "2026-10-21 종가 5,400.00");
      assert.equal(await indexValue.innerText(), "5,555.55", "A historical close must not replace the headline value");
      await history.press("ArrowRight");
      assert.equal(await history.getAttribute("aria-valuetext"), "2026-10-22 종가 5,555.55");
      await history.press("Escape");
      assert.equal(await index.locator(".index-axis b").count(), 0);
      const line = index.locator(".index-line");
      const flatStroke = await line.evaluate(el => getComputedStyle(el).stroke);
      assert.notEqual(flatStroke, "none");
      const reload = index.getByRole("button", { name: "KOSPI 지수 다시 조회", exact: true });
      refreshIndex = true;
      await reload.click();
      await indexValue.filter({hasText:"6,088.42"}).waitFor();
      assert.equal(await index.locator(".index-title > span").innerText(), "+10.00 · +0.20%");
      assert.notEqual(await line.evaluate(el => getComputedStyle(el).stroke), flatStroke);
    }

    if (viewport.width === 390 && theme === "light") {
      const modes = rankings.getByRole("group", {name: "종목 탐색 방식"});
      const all = modes.getByRole("button", {name: "전체 종목", exact: true});
      await all.press("Enter");
      await rankings.getByRole("searchbox", {name: "상장 종목 검색"}).waitFor();
      assert.equal(await rankings.locator("[data-market-search]").count(), 1, "The catalogue has only its own scoped search");
      assert(await all.evaluate(element => document.activeElement === element), "Switching search implementations preserves focus on the selected mode");
      const cap = modes.getByRole("button", {name: "시가총액", exact: true});
      await cap.press("Enter");
      await rankedStock.waitFor();
      assert(await cap.evaluate(element => document.activeElement === element), "Focus returns to the selected ranking mode");
      const conditions = rankings.locator(".ranked-settings > summary");
      await conditions.press("Enter");
      await rankings.getByLabel("순위 거래소 필터").waitFor();
      await rankings.getByRole("button", {name:"목록에서 비교 종목 고르기"}).click();
      await rankings.getByRole("button", {name:"삼성전자 비교 추가"}).first().waitFor();
      await rankings.getByRole("button", {name:"비교 선택 끝내기"}).click();
      assert.equal(await rankings.locator(".stock-row-compare").count(), 0);
      assert(await rankings.getByLabel("불러온 종목에서 찾기").isVisible(), "A single disclosure exposes the list filters");
      await rankings.getByLabel("불러온 종목에서 찾기").fill("삼성");
      await conditions.press("Enter");
      assert.match(await conditions.innerText(), /불러온 20개 중 1개/, "A closed disclosure still reports that the loaded list is filtered");
      await shot(page, `${label}-filtered`);
      const filters = rankings.locator(".ranked-applied-filters");
      assert.match(await filters.innerText(), /“삼성”/);
      await filters.getByRole("button", {name:"조건 초기화"}).press("Enter");
      await filters.waitFor({state: "hidden"});
      assert(await conditions.evaluate(element => document.activeElement === element), "Reset restores keyboard focus");
      assert.equal(await rankings.locator(".ranked-list .rank-number").count(), 20);
    }

    await search.focus();
    assert(await search.evaluate((element) => document.activeElement === element), "Inline search should accept keyboard focus");
    if (viewport.width === 390 && theme === "light") {
      const input = await context.newCDPSession(page);
      try {
        await input.send("Input.imeSetComposition", {text: "삼서", selectionStart: 2, selectionEnd: 2});
        assert.equal(await search.inputValue(), "삼서");
        // Let even a mistakenly queued debounce fire before the real IME commits.
        await new Promise(resolve => setTimeout(resolve, 400));
        assert(!searchQueries.includes("삼서"), "Intermediate Hangul composition must not reach search");
        await input.send("Input.insertText", {text: "삼성"});
      } finally {
        await input.detach();
      }
    } else {
      await search.fill("삼성");
    }
    const results = searchCard.locator("#search-results");
    if (recovery) {
      const failure = results.getByRole("alert");
      await failure.waitFor();
      assert.match(await failure.innerText(), /검색을 불러오지 못했어요/);
      assert.equal(await results.getByRole("button", { name: /삼성전자/ }).count(), 0, "A failed search must not offer a stale result");
      await failure.getByRole("button", { name: "다시 검색", exact: true }).press("Enter");
    }
    const result = results.getByRole("button", { name: /삼성전자/ }).first();
    await result.waitFor();
    assert.match(await result.innerText(), /005930/);
    const contrast = await result.evaluate(row => {
      function luminance(css) {
        const channels = css.match(/[\d.]+/g).slice(0, 3).map(value => {
          const s = Number(value) / 255;
          return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4;
        });
        return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
      }
      const background = luminance(getComputedStyle(row).backgroundColor);
      return Array.from(row.querySelectorAll("b, small"), label => {
        const text = luminance(getComputedStyle(label).color);
        return (Math.max(text, background) + .05) / (Math.min(text, background) + .05);
      });
    });
    assert(contrast.length >= 3 && Math.min(...contrast) >= 4.5, "Search name, ticker and exchange must all be readable");
    assert(await results.evaluate(list => list.clientWidth >= list.parentElement.clientWidth - 12),
      "Results must use the full combined width of the country and search controls");
    assert.deepEqual(sameOriginSearchStatuses, recovery ? [503, 200] : [200], "Search must use the isolated route and recover by reissuing the read");
    await search.press("ArrowDown");
    assert(await result.evaluate(element => document.activeElement === element), "Down arrow enters the visible results");
    await result.press("Escape");
    assert(await search.evaluate(element => document.activeElement === element), "Escape from a result returns focus to search");
    assert.equal(await search.inputValue(), "삼성");
    if (viewport.width === 360) {
      await search.press("Tab");
      const clear = searchCard.getByRole("button", { name: "검색어 지우기" });
      assert(await clear.evaluate(el => document.activeElement === el));
      await clear.press("Space");
      assert.equal(await search.inputValue(), "");
      assert(await results.isHidden());
      assert(await search.evaluate(el => el === document.activeElement));
      await search.fill("삼성");
      await result.waitFor();
    }
    await search.press("Enter");
    const detailHeading = page.locator(".view-detail .instrument-identity").getByRole("heading", { name: stockName, exact: true });
    await detailHeading.waitFor();
    assert.match(page.url(), /(?:[?&])symbol=005930(?:&|$)/, "Detail identity does not match the selected stock");
    const detailQuote = page.locator(".view-detail .instrument-quote strong");
    await detailQuote.filter({ hasText: "72,000" }).waitFor();
    await assertNoOverflow(page, "Stock detail");
    await shot(page, `${label}-detail`);

    const ticket = page.locator(".view-detail #order-ticket");
    const mobile = viewport.width <= 1023;
    const opener = page.locator(".view-detail .mobile-ticket-trigger");
    if (mobile) {
      await opener.waitFor();
      assert(await opener.evaluate((element) => {
        const box = element.getBoundingClientRect();
        return box.height >= 44 && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), "Mobile order entry is too small or occluded");
      await opener.press("Enter");
    }
    await ticket.waitFor();
    if (mobile) assert.equal(await ticket.getAttribute("role"), "dialog");
    await ticket.getByRole("heading", { name: stockName, exact: true }).waitFor();
    const confirmEntry = ticket.getByRole("button", { name: "모의 매수 주문 확인", exact: true });
    await confirmEntry.waitFor();
    assert(await confirmEntry.isEnabled(), "The authenticated local fixture should reach the order entry");
    await assertNoOverflow(page, "Order entry");
    await shot(page, `${label}-order`);
    if (mobile) {
      await page.keyboard.press("Escape");
      await ticket.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.classList.contains("mobile-ticket-trigger"));
    }
    await page.goBack({ waitUntil: "domcontentloaded" });
    await page.locator(".view-market").waitFor();
    await assertNoOverflow(page, "Returned market");
    if (verifyIndex) await indexValue.filter({hasText:"6,088.42"}).waitFor();
    assert.deepEqual(errors, [], "Unexpected page errors");
    assert.deepEqual(unexpectedWrites, [], "A market/detail/order-entry check may not send writes");
    return { width: viewport.width, height: viewport.height, theme, recovered: recovery, writes: unexpectedWrites.length };
  } catch (error) {
    if (page) await shot(page, `${label}-failure`).catch(() => {});
    throw new Error(`${label}: ${error.message}`, { cause: error });
  } finally {
    await context.close();
  }
}

try {
  const cases = [];
  for (const viewport of viewports) cases.push(await verify(viewport, "dark", viewport.width === 390));
  for (const viewport of viewports.filter(({width}) => width === 390 || width === 829 || width === 1440)) cases.push(await verify(viewport, "light"));
  cases.push(await verify(viewports[0], "dark", false, true));
  cases.push(await verify(viewports.find(({width}) => width === 390), "light", false, true));
  cases.push(await verify({width: 720, height: 450}, "dark", false, true));
  console.log(JSON.stringify({ mode: "isolated-loopback", cases }, null, 2));
} finally {
  await browser.close();
}
