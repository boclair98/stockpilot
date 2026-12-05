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

const dimensions = [[360, 800], [390, 844], [768, 1024], [1440, 900]];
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
    assert.equal(await directory.locator("details.directory-settings").getAttribute("open"), null);
    const first = await directory.locator(".directory-list li").first().boundingBox();
    const nav = await page.locator(".investor-mobile-nav").boundingBox();
    assert(first && first.y + first.height <= (nav?.y ?? height) + 2, "First instrument must be visible above the dock");
    await noOverflow();
    await capture("catalog");

    await page.getByRole("button", {name: "미국", exact: true}).click();
    await directory.locator("#directory-search-scope").getByText(/미국 주식/).waitFor();
    await directory.locator(".directory-settings summary").press("Enter");
    await directory.getByRole("button", {name: "나스닥", exact: true}).click();
    await directory.getByRole("button", {name: "나스닥", exact: true, pressed: true}).waitFor();
    await directory.locator(".directory-settings summary").press("Enter");
    await openMarketSearch("directory-query");
    failDirectoryOnce = true;
    await input.fill("TEST");
    await input.press("Enter");
    const error = directory.getByRole("alert");
    await error.getByText("목록을 불러오지 못했어요").waitFor();
    assert.equal(lastQuery.get("exchange"), "NAS");
    assert.equal(lastQuery.get("q"), "TEST");
    assert.equal(await input.inputValue(), "TEST");
    await error.getByRole("button", {name: "다시 조회"}).click();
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
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(unexpectedWrites, []);
    return {width, height, theme, firstCatalogRow: Math.round(first.y), scopedRetry: true, sameRowAndUrl: true};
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
