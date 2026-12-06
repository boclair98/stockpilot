// Playwright exercise for the loopback UPGRADE_FIXTURE preview. No production IO.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});

const dimensions = [[320, 740], [360, 800], [390, 844], [768, 1024], [829, 713], [1440, 900]];
const check = async (width, height, theme) => {
  const context = await browser.newContext({
    viewport: { width, height }, colorScheme: theme, locale: "ko-KR", reducedMotion: "reduce", serviceWorkers: "block",
  });
  const unexpectedWrites = [];
  const pageErrors = [];
  let failDirectoryOnce = false;
  let lastQuery;
  try {
    await context.addInitScript(mode => {
      localStorage.setItem("stockpilot:display:v1", JSON.stringify({dark: mode === "dark", compact: false, privateMode: false}));
      localStorage.setItem("stockpilot_onboarding_v2", "done");
    }, theme);
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", route => {
      const req = route.request();
      const url = new URL(req.url());
      if (!["GET", "HEAD"].includes(req.method())) {
        unexpectedWrites.push(`${req.method()} ${url.pathname}`);
        return route.abort();
      }
      if (url.origin !== origin || /^\/api\/auth(?:\/|$)/.test(url.pathname)) return route.abort();
      if (url.pathname === "/api/market/instruments") {
        lastQuery = url.searchParams;
        if (failDirectoryOnce && lastQuery.get("q") === "TEST") {
          failDirectoryOnce = false;
          return route.fulfill({status: 503, json: {detail: "격리 목록 연결 실패"}});
        }
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    page.on("pageerror", e => pageErrors.push(e.message));
    const input = page.locator(".view-market input[data-market-search]");
    const directory = page.locator(".view-market .market-directory");
    const conditions = directory.getByRole("button", {name: "조건", exact: true});
    const coverage = directory.getByRole("button", {name: "자료 범위", exact: true});
    const coveragePanel = directory.locator(".directory-tool-panel.directory-coverage");
    const openMarketSearch = async id => {
      await page.locator(".view-market h1").focus();
      await page.keyboard.press("/");
      await page.waitForFunction(expected => document.activeElement?.id === expected, id);
      assert.equal(await input.count(), 1, "Only one market input should exist");
    };
    const noOverflow = async () => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}px page overflow`);
    };
    const capture = name => output && page.screenshot({path: join(output, `${name}-${width}-${theme}.png`), animations: "disabled"});

    await page.goto(`${origin}/?release_case=normal`, {waitUntil: "domcontentloaded"});
    await page.locator(".ranked-list li").first().waitFor();
    await openMarketSearch("market-instrument-query");
    assert.equal(await input.getAttribute("maxlength"), "60");
    await input.fill("삼성");
    await page.locator("#search-results").getByRole("button", {name: /삼성전자/}).first().waitFor();
    if (width === 390 && theme === "light") {
      await input.fill("없는격리종목");
      await page.getByRole("button", {name: "선택한 시장의 전체 종목에서 찾기"}).click();
      await directory.getByText("찾는 종목이 없어요").waitFor();
      assert.equal(await input.inputValue(), "없는격리종목");
      assert.equal(lastQuery.get("market"), "KR", "The quick search fallback must retain the explicit market scope");
      await page.goBack();
      await page.locator("#market-instrument-query").waitFor();
      assert.equal(await input.inputValue(), "없는격리종목", "Going back to suggestions retains the previous search");
    }
    await input.press("Escape");
    await page.getByRole("button", {name: "전체 종목", exact: true}).click();
    await directory.locator(".directory-list li").first().waitFor();
    await openMarketSearch("directory-query");
    assert.equal(await input.getAttribute("maxlength"), "80");
    assert.equal(await page.locator('label[for="directory-query"]').innerText(), "상장 종목 검색");
    assert.equal(await conditions.getAttribute("aria-expanded"), "false");
    assert.equal(await coverage.getAttribute("aria-expanded"), "false");
    assert.equal(await coveragePanel.isVisible(), false);
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(() => window.scrollTo({top: 0, behavior: "instant"}));
    const first = await directory.locator(".directory-list li").first().boundingBox();
    const nav = await page.locator(".investor-mobile-nav").boundingBox();
    assert(first && first.y + first.height <= (nav?.y ?? height) + 2, "First instrument must be visible above the dock");
    const visibleRows = await directory.locator(".directory-list li").evaluateAll((rows, viewportBottom) => rows.filter(row => row.getBoundingClientRect().bottom <= viewportBottom + 1).length, nav?.y ?? height);
    const gate = {320: [470, 3], 390: [405, 5], 829: [430, 3], 1440: [380, 7]}[width];
    if (gate) assert(first.y <= gate[0] && visibleRows >= gate[1], `${width}px: first row ${first.y}, ${visibleRows} complete rows above the dock`);
    const actions = await directory.locator(".directory-control").evaluateAll(elements => elements.map(element => {
      const {width, height} = element.getBoundingClientRect();
      return [width, height];
    }));
    assert(actions.length === 3 && actions.every(sides => sides.every(side => side >= 44)), "All three result tools retain 44px targets");
    await noOverflow();
    await capture("catalog");
    await coverage.press("Space");
    await coveragePanel.getByText("2/2개 거래소 수신", {exact: true}).waitFor();
    assert.equal(await coveragePanel.getByText(/목록 수신 시각은 시세 기준 시간이 아니며/).count(), 1);
    await coverage.press("Escape");
    assert.equal(await coveragePanel.isVisible(), false);
    assert(await coverage.evaluate(el => el === document.activeElement));

    await page.getByRole("button", {name: "미국", exact: true}).click();
    await directory.locator("#directory-search-scope").getByText(/미국 주식/).waitFor();
    await conditions.press("Enter");
    await page.keyboard.press("Tab");
    assert(await directory.locator(".directory-exchanges button").first().evaluate(el => el === document.activeElement));
    await page.keyboard.press("Escape");
    assert(await conditions.evaluate(el => el === document.activeElement));
    assert.equal(await conditions.getAttribute("aria-expanded"), "false");
    await conditions.press("Enter");
    await directory.getByRole("button", {name: "나스닥", exact: true}).click();
    await directory.getByRole("button", {name: "나스닥", exact: true, pressed: true}).waitFor();
    await conditions.press("Enter");
    await openMarketSearch("directory-query");
    failDirectoryOnce = true;
    await input.fill("TEST");
    await input.press("Enter");
    const error = directory.getByRole("alert");
    await error.getByText("목록을 불러오지 못했어요").waitFor();
    assert.equal(lastQuery.get("exchange"), "NAS");
    assert.equal(lastQuery.get("q"), "TEST");
    assert.equal(await input.inputValue(), "TEST");
    await error.getByRole("button", {name: "다시 조회"}).press("Enter");
    await page.waitForFunction(() => document.activeElement?.classList.contains("directory-result-summary") && document.activeElement.textContent.includes("검색 결과"));
    await directory.getByRole("button", {name: "다음 종목 페이지"}).press("Enter");
    await page.waitForFunction(() => new URLSearchParams(location.search).get("catalogPage") === "2");
    await directory.getByText(/21–40번째/).waitFor();
    const row = directory.locator(".directory-instrument").nth(8);
    await row.focus();
    const instrument = await row.getAttribute("data-catalog-instrument");
    const startingUrl = page.url();
    const startingScroll = await page.evaluate(() => window.scrollY);
    await row.press("Enter");
    await page.locator(".view-detail .instrument-identity").waitFor();
    await page.getByRole("button", {name: /시장으로 돌아가기/}).click();
    await page.waitForURL(startingUrl);
    await page.waitForFunction(id => document.activeElement?.dataset.catalogInstrument === id, instrument);
    assert.equal(await input.inputValue(), "TEST");
    assert(Math.abs(await page.evaluate(() => window.scrollY) - startingScroll) <= 80, "Directory scroll is restored near the selected row");
    await input.fill("찾을수없는격리종목");
    await input.press("Enter");
    await directory.getByText("찾는 종목이 없어요").waitFor();
    assert.equal(await directory.getByRole("alert").count(), 0, "Confirmed empty search is not a failure");
    await noOverflow();
    if (width === 390 || width === 829) {
      await page.goto(`${origin}/?browse=all&browseMarket=US&release_case=catalog-partial`, {waitUntil: "domcontentloaded"});
      await directory.locator(".directory-list li").first().waitFor();
      const warning = directory.locator(".directory-partial-note");
      assert.match(await warning.innerText(), /아멕스 자료를 받지 못했어요.*받은 종목만 표시해요/s);
      assert.equal(await coveragePanel.isVisible(), false, "Partial coverage must be explicit even with the panel closed");
      assert(await directory.getByRole("status").getByText(/수신 범위 \d+개/).isVisible());
      await noOverflow();
      await capture("catalog-partial");
      await coverage.click();
      await coveragePanel.getByText("2/3개 거래소 수신", {exact: true}).waitFor();
      await conditions.click();
      assert.equal(await coveragePanel.isVisible(), false, "Only a single tool panel should be open");
      await conditions.press("Escape");
    }
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(unexpectedWrites, []);
    return {width, height, theme, firstCatalogRow: Math.round(first.y), visibleRows, scopedRetry: true, sameRowAndUrl: true};
  } finally {
    await context.close();
  }
};
try {
  const results = [];
  for (const [width, height] of dimensions) {
    for (const theme of ["light", "dark"]) results.push(await check(width, height, theme));
  }
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
}
