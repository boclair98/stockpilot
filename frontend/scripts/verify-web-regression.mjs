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
  "/operations", "/operations/workers", "/operations/personal", "/offline.html", "/404.html",
];
const viewports = [[320,740], [360,800], [390,844], [430,932], [768,1024], [829,713], [1024,768], [1366,768], [1440,900]];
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

// Pages may use different reading widths. Siblings inside one page must share both edges.
async function aligned(page, label) {
  const problems = await page.locator("main").first().evaluate(root => {
    const issues = [];
    const groups = [
      ".pilot-nav, .pilot-hero, .service-document, .service-page-footer, .learn-content, .learn-live-ribbon, .learn-footer, .lounge-grid, .lounge-footer, .growth-primary-grid, .growth-notice, .journal-section, .weekly-section, .growth-footer, .league-grid, .league-stats, .league-footer, .pricing-section, .pricing-compare",
      ".practice-topbar, .practice-hero, .practice-presets, .practice-grid, .practice-footer",
      ".workspace-intro, .instrument-breadcrumb, .release-account-status, .asset-summary, .workspace-secondary, .stockpilot-shell-footer",
    ];
    for (const group of groups) {
      const siblings = [...root.children].filter(el => el.matches(group) && el.offsetWidth);
      if (siblings.length < 2) continue;
      const first = siblings[0].getBoundingClientRect();
      for (const sibling of siblings.slice(1)) {
        const rect = sibling.getBoundingClientRect();
        if (Math.abs(rect.left - first.left) > 2 || Math.abs(rect.right - first.right) > 2) {
          issues.push([sibling.className, rect.x, rect.width, "expected", first.x, first.width]);
        }
      }
    }
    for (const [outer, inner] of [
      [".growth-primary-grid", ".daily-challenge, .skill-card"],
      [".comparison-content", ".comparison-heading"],
      [".asset-summary", ".holdings-panel"],
    ]) {
      const frame = root.querySelector(outer)?.getBoundingClientRect();
      if (!frame) continue;
      const rows = [...root.querySelectorAll(inner)].filter(el => el.offsetWidth).map(el => el.getBoundingClientRect());
      if (!rows.length) continue;
      if (Math.abs(frame.left - Math.min(...rows.map(r => r.left))) > 2 ||
          Math.abs(frame.right - Math.max(...rows.map(r => r.right))) > 2) issues.push("Double inset: " + inner);
    }
    const note = root.querySelector(".skill-card > p");
    if (note && parseFloat(getComputedStyle(note).fontSize) < 14) issues.push("Unreadable score status");
    if (!root.innerText.trim()) issues.push("Blank page");
    return issues;
  });
  assert.deepEqual(problems, [], label + ": " + JSON.stringify(problems));
}

// Failed reads must never be presented as a confirmed price or a live subscription.
async function planRecovery(page, label) {
  const offers = page.getByRole("button", {name: "출시 알림 신청"});
  await page.locator(".plan-retry").waitFor();
  assert.equal(await offers.count(), 2, label);
  assert(await offers.first().isDisabled());
  assert(await page.getByRole("button", {name: "무료로 시작"}).isEnabled());
  await fits(page, label);
  await page.locator(".plan-retry button").press("Enter");
  await page.locator(".pricing-trust").waitFor();
  assert.equal(await page.locator(".plan-retry").count(), 0);
  assert(await offers.first().isEnabled());
  assert.equal(await page.getByRole("button", {name: /구독 시작|결제/}).count(), 0);
}

async function sweep(width, height, dark) {
  const { context, page, errors, writes } = await contextFor(origin, dark, width, height);
  const theme = dark ? "dark" : "light";
  const failures = [];
  const entries = [...routes.map(path => [null, path, "main"]), ...coreViews];
  // The isolated server simulates a cost-based position, including after route changes.
  await context.addCookies([{ name: "release_fixture", value: "valuation-cost", url: origin }]);
  try {
    for (const [name, path, selector] of entries) {
      const label = `${width} ${theme} ${path}`;
      const from = errors.length;
      try {
        if (path === "/pricing") {
          let reads = 0;
          await page.route(origin + "/api/billing/plans", route => {
            if (route.request().method() !== "GET") return route.fallback();
            if (!reads++) return route.fulfill({status: 503, json: {}});
            const plans = ["FREE", "PRO", "TEAM"].map(id => ({
              id, status: id === "FREE" ? "active" : "prelaunch", name: id, eyebrow: id, priceKrw: 0,
              period: "테스트", description: "격리 검증", features: [], limits: {alerts: 1, leagues: 1, historyDays: 30},
            }));
            return route.fulfill({json: {plans, checkoutConfigured: true}});
          });
        }
        const response = await page.goto(origin + path, { waitUntil: "commit" });
        assert(!response || response.ok(), `${label}: ${response?.status()}`);
        if (path === "/stocks") {
          await page.waitForURL(url => url.pathname === "/" && url.searchParams.get("browse") === "all");
        }
        await page.locator(selector).first().waitFor();
        await page.locator("html").evaluate(el => el.ownerDocument.fonts.ready.then(() => undefined));
        if (path === "/stocks" || name === "watch" || name === "assets" || name === "records") {
          // A hash can scroll the SSR market before the workspace switches.
          // Capture only after the mounted workspace has restored its heading.
          await page.waitForFunction(() => {
            const heading = document.querySelector(".workspace-intro h1");
            const topbar = document.querySelector(".topbar");
            return heading && topbar && heading.getBoundingClientRect().top + 1 >= topbar.getBoundingClientRect().bottom;
          }, null, { timeout: 4500 });
        }
        if (path === "/" || name === "assets") {
          const notice = page.getByRole("region", {name: "자산 평가 기준", exact: true});
          await notice.waitFor();
          assert.equal(await notice.evaluate(el => !!el.closest(".balance-card")), true);
          assert.match(await notice.innerText(), /시세 미확인 1종목.*매입금액/);
          const button = notice.getByRole("button", {name: "평가 기준 다시 확인"});
          assert((await button.boundingBox()).height >= 44);
        }
        if (name && name !== "assets") {
          assert.equal(await page.locator('[aria-label="자산 평가 기준"]').count(), 0, label);
        }
        if (path === "/pricing") await planRecovery(page, label);
        await aligned(page, label);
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
        if (output && (width === 390 || width === 1440)) {
          const key = name || path.slice(1).replaceAll("/", "-") || "market";
          const capture = id => page.screenshot({ path: join(output, `${width}-${theme}-${id}.png`), animations: "disabled", timeout: 30000 });
          await capture(key);
          if (path === "/") {
            await page.locator(".valuation-notice").evaluate(el => el.scrollIntoView({block: "center"}));
            await capture("notice");
          }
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
  const requested = process.env.STOCKPILOT_WIDTHS?.split(",").map(Number);
  const selected = requested ? viewports.filter(([width]) => requested.includes(width)) : viewports;
  assert(selected.length && (!requested || selected.length === requested.length), "Unknown or duplicate viewport");
  for (const [width,height] of selected) {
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
