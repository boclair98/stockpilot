// Browser smoke of exported routes and focused regressions, using synthetic fixtures only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdir, readFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function loopback(value) {
  assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value || ""), "Use a literal loopback fixture origin");
  return value;
}

const origin = loopback(process.env.STOCKPILOT_VERIFY_URL);
const visitor = loopback(process.env.STOCKPILOT_VISITOR_URL);
assert.notEqual(origin, visitor, "Use separate signed-in and visitor fixtures");
const out = fileURLToPath(new URL("../out/", import.meta.url));
const output = process.argv.find(arg => arg.startsWith("--screenshots="))?.slice("--screenshots=".length);
if (output) await mkdir(resolve(output), { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});

const routes = [
  "/", "/stocks", "/compare", "/notifications", "/account-tools", "/profile",
  "/practice", "/guide", "/learn", "/league", "/lounge", "/pricing", "/growth",
  "/support", "/terms", "/privacy", "/account-deletion",
  "/operations", "/operations/workers", "/operations/personal", "/offline.html",
];
const viewports = [[360,800], [390,844], [768,1024], [829,713], [1440,900]];
const coreViews = [
  ["detail", "/?view=detail&symbol=005930&market=KR&exchange=KRX", ".instrument-heading"],
  ["watch", "/#favorite-board-title", ".watchlist-tools"],
  ["assets", "/#holdings", ".view-assets h1"],
  ["records", "/#decision-review", ".view-records .history-view-switch"],
];

function luma(color) {
  const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number);
  return rgb.reduce((sum, channel, i) => {
    const norm = channel / 255;
    return sum + (norm <= .04045 ? norm / 12.92 : Math.pow((norm + .055) / 1.055, 2.4)) * [.2126,.7152,.0722][i];
  }, 0);
}

function contrast(foreground, background) {
  const [darker, lighter] = [luma(foreground), luma(background)].sort((a, b) => a - b);
  return (lighter + .05) / (darker + .05);
}

async function contextFor(base, dark, width, height) {
  const context = await browser.newContext({
    locale: "ko-KR", colorScheme: dark ? "dark" : "light", viewport: { width, height },
    reducedMotion: "reduce", serviceWorkers: "block",
  });
  const errors = [];
  const writes = [];
  await context.addInitScript(isDark => {
    localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark: isDark, compact: false, privateMode: false }));
    localStorage.setItem("stockpilot_onboarding_v2", "done");
  }, dark);
  await context.routeWebSocket("**/*", socket => socket.close());
  await context.route("**/*", route => {
    const req = route.request();
    const url = new URL(req.url());
    if (!["GET", "HEAD"].includes(req.method())) {
      writes.push(req.method() + " " + url.pathname);
      return route.abort();
    }
    return url.origin === base && !url.pathname.startsWith("/api/auth/")
      ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(18000);
  page.setDefaultNavigationTimeout(30000);
  return { context, page, errors, writes };
}

async function fits(page, label) {
  await page.waitForFunction(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1, null, { timeout: 3500 })
    .catch(async () => {
      const bounds = await page.evaluate(() => ({
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      assert.fail(`${label}: horizontal overflow ${bounds.scroll} > ${bounds.client}`);
    });
}

async function sweep(width, height, dark) {
  const { context, page, errors, writes } = await contextFor(origin, dark, width, height);
  const theme = dark ? "dark" : "light";
  const failures = [];
  const entries = (width === 390 && !dark) || (width === 1440 && dark)
    ? [...routes.map(path => [null, path, "main"]), ...coreViews]
    : [[null, "/", "main"], [null, "/practice", "main"], ...coreViews];
  try {
    for (const [name, path, selector] of entries) {
      const label = `${width} ${theme} ${path}`;
      const from = errors.length;
      try {
        const response = await page.goto(origin + path, { waitUntil: "commit" });
        assert(!response || response.ok(), `${label}: ${response?.status()}`);
        if (path === "/stocks") {
          await page.waitForURL(url => url.pathname === "/" && url.searchParams.get("browse") === "all");
        }
        await page.locator(selector).first().waitFor();
        if (name || path === "/practice" || path === "/") {
          await page.locator("html").evaluate(el => el.ownerDocument.fonts.ready.then(() => undefined));
        }
        if (name === "watch" || name === "assets" || name === "records") {
          // A hash can scroll the SSR market before the workspace switches.
          // Capture only after the mounted workspace has restored its heading.
          await page.waitForFunction(() => {
            const heading = document.querySelector(".workspace-intro h1");
            const topbar = document.querySelector(".topbar");
            return heading && topbar && heading.getBoundingClientRect().top + 1 >= topbar.getBoundingClientRect().bottom;
          }, null, { timeout: 4500 });
        }
        await fits(page, label);
        assert.deepEqual(errors.slice(from), [], label);
        if (name === "watch") {
          const tools = page.getByRole("navigation", { name:"관심종목 투자 도구" });
          const controls = await tools.getByRole("link").evaluateAll(els => els.map(el => [el.getAttribute("href"), el.getBoundingClientRect().height]));
          assert.deepEqual(controls.map(([href]) => href), ["/compare", "/notifications", "/account-tools"]);
          assert(controls.every(([, height]) => height >= 44), "Watchlist actions need 44px targets");
          const positions = await page.locator(".view-watch").evaluate(el => {
            const measure = selector => el.querySelector(selector).getBoundingClientRect();
            return [".watchlist-tools", ".watchlist-board", ".workspace-intro", ".stockpilot-shell-footer"]
              .map(selector => measure(selector).x);
          });
          assert(Math.max(...positions) - Math.min(...positions) <= 2, `Watchlist header, list, tools and footer alignment: ${positions}`);
          assert.equal(await page.locator(".workspace-environment").count(), 0);
          assert.equal(await page.locator(".workspace-secondary").count(), 0, "Do not leave empty space reserved for market-only tools");
        }
        if (name === "records") {
          const trigger = page.locator(".topbar .command-trigger");
          const [fg, bg] = await trigger.evaluate(el => [
            getComputedStyle(el).color, getComputedStyle(el.closest(".topbar")).backgroundColor,
          ]);
          assert(contrast(fg, bg) >= 4.5, "Search must be legible on both masthead themes");
        }
        if (output && (name === "watch" || name === "records" || path === "/practice") && (width === 390 || width === 1440)) {
          await page.screenshot({ path: join(output, `${name || "practice"}-${width}-${theme}.png`), animations: "disabled", timeout: 30000 });
        }
      } catch (e) { failures.push(`${label}: ${e.message.split("\n").slice(0, 6).join(" ")}`); }
    }
    assert.deepEqual(writes, [], "The route sweep must not write to any service");
    return { width, theme, screens: entries.length, failures };
  } finally { await context.close(); }
}

async function guestStorage() {
  const { context, page, errors, writes } = await contextFor(visitor, true, 390, 844);
  try {
    await page.goto(visitor + "/?view=detail&symbol=005930&market=KR&exchange=KRX");
    await page.getByRole("button", {name: /이 종목의 판단과 주문 기록 보기/}).click();
    const editor = page.getByRole("region", {name:"나의 판단 기록"});
    await editor.getByText("이 브라우저에 저장", {exact:true}).waitFor();
    assert.equal(await editor.getByText("내 계정에 저장", {exact:true}).count(), 0);
    assert.equal(await editor.getByRole("button", {name:"이 브라우저의 메모 가져오기"}).count(), 0);
    const note = "격리 검증: 주문이 아닌 브라우저 메모";
    await editor.getByRole("textbox").fill(note);
    await editor.getByRole("button", {name:"기록 저장", exact:true}).click();
    await editor.getByRole("status").getByText("메모를 저장했어요.", {exact:true}).waitFor();
    await page.reload();
    const entry = page.getByRole("button", {name:/이 종목의 판단과 주문 기록 보기/});
    await entry.click();
    await editor.getByText("이 브라우저에 저장", {exact:true}).waitFor();
    assert.equal(await editor.getByRole("textbox").inputValue(), note);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    return "guest memo saved locally, survives reload; no service writes";
  } finally { await context.close(); }
}

async function chartPreparation() {
  const paths = join(out, "_next", "static", "chunks");
  const chunks = await readdir(paths);
  const target = [];
  for (const path of chunks.filter(path => path.endsWith(".js"))) {
    if ((await readFile(join(paths, path), "utf8")).includes("일별 시세 새로고침")) target.push(path);
  }
  assert.equal(target.length, 1, "Expected one separately loaded chart module");
  const { context, page } = await contextFor(origin, true, 1440, 900);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  try {
    await page.route(`**/${target[0]}`, async route => {
      await pending;
      await route.continue();
    });
    await page.goto(origin + "/?view=detail&symbol=005930&market=KR&exchange=KRX", { waitUntil: "commit" });
    const status = page.locator(".chunk-chart");
    await status.getByText("차트를 준비하고 있어요…", {exact:true}).waitFor();
    const [fg, bg] = await status.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.color, style.backgroundColor];
    });
    assert(luma(bg) < .12 && contrast(fg, bg) >= 4.5, "Dark pending chart must use a readable dark surface");
    if (output) await page.screenshot({path:join(output, "chart-preparing-1440-dark.png"), animations:"disabled"});
    release();
    await page.getByRole("slider", {name:"차트 날짜 선택"}).waitFor();
    return "delayed chart module shows readable dark loading state and recovers";
  } finally { release(); await context.close(); }
}

try {
  console.log(await guestStorage());
  console.log(await chartPreparation());
  const results = [];
  for (const [width,height] of viewports) {
    for (const dark of [true, false]) {
      const result = await sweep(width,height,dark);
      results.push(result);
      console.log(JSON.stringify(result));
    }
  }
  const failures = results.flatMap(result => result.failures);
  console.log(JSON.stringify({ screens: results.reduce((count,result) => count+result.screens,0), failures: failures.length }));
  assert.deepEqual(failures, []);
} finally { await browser.close(); }
