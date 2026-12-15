// Read-only browser checks for the loopback StockPilot static fixture.
// Start preview-functional.mjs with UPGRADE_FIXTURE=1, set STOCKPILOT_VERIFY_URL,
// and optionally set STOCKPILOT_VERIFY_OUTPUT for captures and a JSON report.
// --stress adds narrow-width/zoom-equivalent, text scale, and cached quote checks.
// --market-only reruns the normal market checks without traversing the other pages.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { checkWorkspaceFonts } from "./workspace-fonts.mjs";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
assert.equal(new URL(origin).origin, origin, "Use the literal loopback fixture, never production");
const flags = process.argv.slice(2);
assert(flags.every((flag) => ["--baseline", "--stress", "--market-only"].includes(flag)), "Unrecognized verification flag");
const baseline = flags.includes("--baseline");
const stress = flags.includes("--stress");
const marketOnly = flags.includes("--market-only");
assert(!(stress && marketOnly), "--market-only is for the normal viewport matrix");
const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (output) await mkdir(output, { recursive: true });

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
const dimensions = new Map([[320, 740], [360, 800], [390, 844], [720, 450], [768, 1024], [1440, 900]]);
const widths = process.env.STOCKPILOT_VERIFY_WIDTHS?.split(",").map(Number) ?? [360, 390, 768, 1440];
assert(widths.length > 0 && widths.every((width) => dimensions.has(width)), "Invalid viewport set");

const detail = (symbol, market, exchange) =>
  "/?" + new URLSearchParams({ view: "detail", market, exchange, symbol, release_case: "normal" });
const market = { id: "market", path: "/?release_case=normal", root: ".view-market", title: /^시장$/ };
const primary = [
  market,
  { id: "detail-kr", path: detail("005930", "KR", "KRX"), root: ".view-detail", title: /삼성전자/, ready: ".instrument-quote strong" },
  { id: "detail-us", path: detail("AAPL", "US", "NAS"), root: ".view-detail", title: /애플/, ready: ".instrument-quote strong" },
  { id: "watchlist", path: "/?release_case=normal#favorite-board-title", root: ".view-watch", ready: ".favorite-board", action: /.상세 보기|종목 찾아보기/ },
  { id: "assets", path: "/?release_case=normal#holdings", root: ".view-assets", ready: ".holdings-list li", action: /삼성전자 종목 상세 보기/ },
  { id: "history", path: "/?release_case=normal#decision-review", root: ".view-records", ready: ".history-list", action: /검색·필터/ },
];
const secondary = [
  { id: "directory", path: "/stocks?market=US", root: ".market-directory", ready: ".directory-list li", input: /상장 종목 검색/, action: /다음 종목 페이지/ },
  { id: "compare", path: "/compare", root: ".comparison-page", title: /함께 놓고 살펴보세요/, input: /회사명·코드·티커/ },
  { id: "profile", path: "/profile", root: ".service-page", title: /내 프로필/, text: /아직 작성한 글이 없어요/, profileData: true },
  { id: "notifications", path: "/notifications", root: ".personal-page", title: /알림/ },
  { id: "account-tools", path: "/account-tools", root: ".personal-page", title: /계좌 관리/ },
  { id: "practice", path: "/practice", root: ".practice-app", title: /과거 시세로 판단 연습/, action: /시장으로/ },
  { id: "learn", path: "/learn", root: ".learn-page", title: /주식이 뭔지부터/, action: /첫 코스 시작/ },
  { id: "growth", path: "/growth", root: ".growth-app", title: /수익보다 오래 남는/, ready: ".license-missions a" },
  { id: "league", path: "/league", root: ".league-app", title: /종목은 비밀/ },
  { id: "lounge", path: "/lounge", root: ".lounge-app", title: /투자 생각을 가볍게/ },
  { id: "support", path: "/support", root: ".personal-page", title: /고객지원/, ready: "summary" },
  { id: "guide", path: "/guide", root: ".guide-page", title: /투자, 내 돈 없이/, action: /로그인 없이 과거 시세로 연습/ },
  { id: "privacy", path: "/privacy", root: ".service-page", title: /개인정보처리방침/ },
  { id: "terms", path: "/terms", root: ".service-page", title: /StockPilot 이용약관/ },
  { id: "account-deletion", path: "/account-deletion", root: ".service-page", title: /계정 삭제 안내/ },
  { id: "pricing", path: "/pricing", root: ".pricing-page", title: /배우는 만큼 깊어지는/ },
  { id: "operator", path: "/operations", root: ".ops-shell", title: /기관 운영센터/, operator: true },
  { id: "worker", path: "/operations/workers", root: ".worker-page", title: /워커 운영 상태/, operator: true },
  { id: "operator-support", path: "/operations/personal", root: ".personal-page", title: /운영|문의/, operator: true },
];
const recovery = [
  { id: "market-failure", path: "/?release_case=normal", root: ".view-market", title: /^시장$/,
    ready: ".market-rankings-panel [role=alert]", action: /다시 조회/, failureApi: "/api/toss-market/browse-rankings" },
  { id: "assets-failure", path: "/?release_case=portfolio-error#holdings", root: ".view-assets", ready: ".holdings-panel",
    text: "보유 주식을 확인하지 못했어요", action: /다시 확인/, failureApi: "/api/trading/portfolio" },
  { id: "profile-guest", path: "/profile", root: ".service-page", title: /내 프로필/,
    text: "내 계정을 연결해 주세요", action: /Google로 로그인/, guest: true },
];
const recentSnapshot = {
  ...primary[1], id: "recent-offline-quote", cacheOnly: true,
  stale: ".detail-quote-status[data-freshness=stale]",
};

// A heading alone also matches the loading and failure screens.
const growthOverview = {
  authenticated: false, challenge: { available: false }, streak: 0, journals: [], recentOrders: [], badges: [],
  license: {
    tier: "비행 전 준비생", progress: 0, completedMissions: 0, totalMissions: 1, currentStage: "first",
    stages: [{
      key: "first", level: 1, status: "ACTIVE", title: "시장 탐색 면허",
      summary: "시세를 읽고 첫 계획과 첫 가상주문을 남겨요.",
      missions: [{ key: "practice", title: "차트 판단", description: "가격 흐름을 보고 다음 거래일의 방향을 판단해요.",
        current: 0, target: 1, unit: "회", completed: false, href: "/practice" }],
    }],
    disclaimer: "격리된 검증 자료입니다.",
  },
};

async function checkMission(surface) {
  const readable = await surface.locator(".license-stage summary small, .license-missions p").evaluateAll((nodes) =>
    nodes.length === 2 && nodes.every((e) => {
      const style = getComputedStyle(e);
      return parseFloat(style.fontSize) >= .8125 * parseFloat(getComputedStyle(document.documentElement).fontSize)
        && e.clientWidth > 0 && e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1;
    }));
  assert(readable, "Stage and mission descriptions must scale and wrap without clipping");
  const link = surface.locator(".license-missions a");
  await visible(link, "Practice mission");
  const box = await link.boundingBox();
  assert(box.width >= 44 && box.height >= 44, "Mission link is too small");
}

const results = [];
const failures = [];
const capture = async (page, name) => {
  if (output) await page.screenshot({ path: join(output, name + ".png"), animations: "disabled", timeout: 7000 });
};
const layout = async (page, surface) => {
  const result = await surface.evaluate((element) => {
    const root = document.documentElement;
    const ownRect = element.getBoundingClientRect();
    return {
      viewport: root.clientWidth,
      viewportHeight: root.clientHeight,
      documentWidth: Math.max(root.scrollWidth, document.body.scrollWidth),
      surfaceWidth: Math.round(ownRect.width),
      theme: root.dataset.theme,
    };
  });
  assert(result.documentWidth <= result.viewport + 1, "Horizontal overflow: " + JSON.stringify(result));
  assert(result.surfaceWidth > 200 && result.surfaceWidth <= result.viewport + 1, "Page surface outside viewport: " + JSON.stringify(result));
  return result;
};

async function visible(target, title) {
  await target.waitFor({ state: "visible" });
  await target.scrollIntoViewIfNeeded();
  const canHit = () => target.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = Math.max(0, rect.top);
    const bottom = Math.min(innerHeight - 1, rect.bottom);
    const left = Math.max(0, rect.left);
    const right = Math.min(document.documentElement.clientWidth - 1, rect.right);
    if (bottom - top < 2 || right - left < 2) return false;
    return [0.3, 0.5, 0.7].some((ratio) => {
      const hit = document.elementFromPoint((left + right) / 2, top + (bottom - top) * ratio);
      return hit && (element === hit || element.contains(hit));
    });
  });
  // A short, zoom-equivalent window can put an otherwise in-viewport row
  // behind the fixed tab bar. Check it can be reached by scrolling.
  if (!await canHit()) await target.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }));
  assert(await canHit(), title + " is obscured or outside the viewport");
}

async function lessonChecks(page) {
  await page.getByRole("button", { name: "첫 코스 시작" }).click();
  await page.waitForFunction(() => document.activeElement?.classList.contains("learn-content"));
  const heading = page.locator(".course-section h2");
  const box = await heading.boundingBox();
  assert(box && box.y >= 0 && box.y + box.height < page.viewportSize().height, "Course heading outside viewport");
  const opener = page.locator(".lesson-open").first();
  await opener.press("Enter");
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await page.waitForFunction(() => document.querySelector(".lesson-modal")?.contains(document.activeElement));
  await page.keyboard.press("Shift+Tab");
  assert(await dialog.getByRole("button", { name: "학습 완료" }).evaluate(node => node === document.activeElement));
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.classList.contains("lesson-open"));
  await opener.press("Enter");
  await dialog.getByRole("button", { name: "학습 완료" }).click();
  await opener.getByText("다시 보기").waitFor();
  await page.locator(".learn-tabs").getByRole("button", { name: "용어사전" }).click();
  const filters = page.locator(".glossary-filters button");
  await filters.first().waitFor();
  assert(await filters.evaluateAll(buttons => buttons.every(button => {
    const rect = button.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth && rect.height >= 44;
  })), "Glossary filters must wrap inside the viewport");
}

// Use real sequential keyboard focus: scrollIntoView() would hide a tab-bar regression.
async function focusChecks(page, id) {
  const target = {
    "detail-kr": ".broker-chart-modes button",
    compare: ".comparison-note textarea",
    "account-tools": ".personal-form select",
    support: ".personal-form .personal-primary",
    notifications: ".personal-check input",
  }[id];
  if (!target) return;
  for (let step = 0; step < 45; step++) {
    await page.keyboard.press("Tab");
    const result = await page.evaluate(async (selector) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const element = document.activeElement;
      const rect = element.getBoundingClientRect();
      const bottom = [...document.querySelectorAll(".mobile-service-nav,.mobile-ticket-trigger")]
        .reduce((edge, item) => item.getBoundingClientRect().height ? Math.min(edge, item.getBoundingClientRect().top) : edge, innerHeight);
      return { found: element.matches(selector), y: rect.bottom, bottom, tag: element.tagName, className: element.className };
    }, target);
    if (result.tag === "BODY") break;
    assert(result.y <= result.bottom + 1, `Fixed controls obscure keyboard focus: ${JSON.stringify(result)}`);
    if (result.found) return;
  }
  assert.fail("Keyboard did not reach " + target);
}

async function historyDateChecks(page) {
  await page.getByRole("button", { name: /검색·필터/ }).click();
  await page.locator(".history-advanced summary").click();
  const dates = page.locator(".history-advanced input[type=date]");
  assert.equal(await dates.count(), 2);
  for (const input of await dates.all()) {
    await input.fill("2026-12-31");
    const fits = await input.evaluate(element => {
      const style = getComputedStyle(element);
      const context = document.createElement("canvas").getContext("2d");
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const available = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return available >= context.measureText("12/31/2026").width + parseFloat(style.fontSize) + 8;
    });
    assert(fits, "Date field must fit the year and calendar control");
  }
}

async function marketChecks(page, surface, width, releaseImages, armImageProbe) {
  const search = surface.locator("#search-card").getByRole("textbox").or(surface.locator("#search-card").getByRole("searchbox")).first();
  const ranked = surface.locator(".market-rankings-panel .ranked-list li").first();
  const row = ranked.getByRole("button", { name: /상세 보기$/ }).first();
  await ranked.waitFor();
  const logo = row.locator(".symbol-logo").first();
  let initialWhilePending;
  let logoWidth;
  let logoHeight;
  try {
    assert(await logo.isVisible(), "The ranked instrument has no logo slot");
    initialWhilePending = await logo.evaluate((element) => {
      const initial = element.querySelector(".stock-symbol-initial") ?? element;
      const css = getComputedStyle(initial);
      return Boolean(initial.textContent?.trim()) && css.visibility === "visible" && css.display !== "none" && Number(css.opacity) > 0;
    });
    if (armImageProbe && !baseline) assert(initialWhilePending, "A delayed logo must not be a blank tile");
    const box = await logo.boundingBox();
    assert(box.width >= 24 && box.height >= 24 && Math.abs(box.width - box.height) < 3, "Unstable logo slot");
    logoWidth = Math.round(box.width);
    logoHeight = Math.round(box.height);
  } finally {
    releaseImages();
  }
  await page.waitForFunction(() => {
    const first = document.querySelector(".market-rankings-panel .ranked-list li .symbol-logo");
    if (!first) return false;
    const img = first.querySelector("img");
    const initial = first.querySelector(".stock-symbol-initial") ?? first;
    return !!initial.textContent?.trim() && getComputedStyle(initial).visibility === "visible" &&
      (!img || img.complete && img.naturalWidth === 0);
  }, undefined, { timeout: 6000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const firstRowTop = Math.round((await ranked.boundingBox()).y);
  await visible(search, "Quick stock search");
  await visible(row, "First ranked stock");
  assert(await row.evaluate((el) => el.getBoundingClientRect().height >= 44), "First stock row is not touch-sized");
  const columnEndOffsets = width >= 768 ? await row.evaluate((element) => {
    const head = element.closest(".broker-rankings")?.querySelector(".stock-list-heading");
    const endsAt = (node) => node?.getBoundingClientRect().right;
    const priceHeading = endsAt(head?.children[1]);
    const metricHeading = endsAt(head?.querySelector(".stock-metric-heading"));
    const price = endsAt(element.querySelector(".rank-price"));
    const metric = endsAt(element.querySelector(".stock-row-metric"));
    return { price: Math.round(priceHeading - price), metric: Math.round(metricHeading - metric) };
  }) : null;
  if (columnEndOffsets && !baseline)
    assert(Object.values(columnEndOffsets).every((offset) => Number.isFinite(offset) && Math.abs(offset) < 8),
      "Ranking headers and values do not share a right edge: " + JSON.stringify(columnEndOffsets));
  if (width <= 768 && width >= 360 && dimensions.get(width) >= 740 && !baseline) {
    const nav = await page.locator(".mobile-service-nav").boundingBox();
    assert(nav && firstRowTop < nav.y - 36, "The first row must be discoverable before the fixed menu");
  }
  if (width === 390) {
    const nav = page.getByRole("navigation", { name: "모바일 주요 메뉴" });
    const trigger = nav.getByRole("button", { name: "더보기", exact: true });
    await visible(trigger, "Mobile more menu");
    await trigger.press("Enter");
    const dialog = page.getByRole("dialog", { name: "더보기" });
    await dialog.waitFor();
    await page.waitForFunction(() => document.querySelector("#mobile-menu-sheet")?.contains(document.activeElement));
    await page.keyboard.press("Tab");
    assert(await dialog.evaluate((el) => el.contains(document.activeElement)), "Keyboard focus escaped the menu");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-controls") === "mobile-menu-sheet");
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  return { firstRowTop, initialWhilePending, logoWidth, logoHeight, columnEndOffsets };
}

async function scenario(width, theme, specs, { fontFallback = false, textScale = 1, zoomEquivalent = 1 } = {}) {
  const height = dimensions.get(width);
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: zoomEquivalent, colorScheme: theme, locale: "ko-KR",
    serviceWorkers: "block", reducedMotion: "reduce",
  });
  let activeSpec;
  let releaseImages = () => {};
  let waitForImages;
  let current;
  await context.addInitScript(({ dark }) => {
    localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark, compact: false, privateMode: false }));
    localStorage.setItem("stockpilot_onboarding_v2", "done");
  }, { dark: theme === "dark" });
  if (specs.some((spec) => spec.cacheOnly)) {
    await context.addInitScript(() => {
      localStorage.setItem("stockpilot_quote_snapshot", JSON.stringify([{
        id: "KR:KRX:005930", symbol: "005930", name: "삼성전자",
        market: "KR", exchange: "KRX", currency: "KRW", price: 72000,
        change: 100, changePercent: 1.25, asOf: new Date(Date.now() - 8000).toISOString(),
        source: "격리 검증 원본 조회", marketState: "OPEN",
      }]));
    });
  }
  await context.routeWebSocket("**/*", (socket) => socket.close());
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!["GET", "HEAD"].includes(request.method())) {
      if (url.origin === origin) current?.writes.push(request.method() + " " + url.pathname);
      return route.abort();
    }
    if (url.origin !== origin) {
      if (request.resourceType() === "image" && waitForImages) await waitForImages;
      return route.abort();
    }
    if (url.pathname.startsWith("/api/auth/")) return route.abort();
    if (activeSpec?.id === "growth" && url.pathname === "/api/growth/overview") {
      return route.fulfill({ json: growthOverview });
    }
    if (fontFallback && request.resourceType() === "font") return route.abort();
    if ((activeSpec?.guest || activeSpec?.operator) && url.pathname === "/api/me") {
      return route.fulfill({ status: 401, json: { detail: "로그인이 필요해요 (격리 검증)" } });
    }
    if (activeSpec?.profileData && url.pathname === "/api/me") {
      return route.fulfill({ status: 200, json: {
        id: "local-verification", coders_id: "00000000-0000-0000-0000-000000000123",
        display_name: "로컬 검증", email: null, picture: null, provider: "google", first_seen_at: "2026-10-13T01:00:00Z",
      } });
    }
    if (activeSpec?.profileData && url.pathname === "/api/users/local-verification/posts") {
      return route.fulfill({ status: 200, json: [] });
    }
    if (url.pathname === activeSpec?.failureApi ||
        (activeSpec?.cacheOnly && ["/api/trading/bootstrap", "/api/trading/quote"].includes(url.pathname))) {
      return route.fulfill({ status: 503, json: { detail: "조회에 실패했어요 (격리 검증)" } });
    }
    if (activeSpec?.operator && ["/api/ops/", "/api/operations/"].some((prefix) => url.pathname.startsWith(prefix))) {
      return route.fulfill({ status: 403, json: { detail: "운영자 권한이 필요해요 (격리 검증)" } });
    }
    return route.continue();
  });

  try {
    for (const spec of specs) {
      activeSpec = spec;
      current = { route: spec.id, width, height, theme, fontFallback, textScale, zoomEquivalent, writes: [], errors: [] };
      const label = [spec.id, width, theme, fontFallback ? "fallback" : "", textScale > 1 ? "text125" : "",
        zoomEquivalent > 1 ? "zoom200-equivalent" : ""].filter(Boolean).join("-");
      const page = await context.newPage();
      page.setDefaultTimeout(7000);
      page.on("pageerror", (error) => current.errors.push(error.message));
      const armImageProbe = spec === market && width === 390 && !fontFallback;
      if (armImageProbe) waitForImages = new Promise((resolve) => { releaseImages = resolve; });
      try {
        const response = await page.goto(origin + spec.path, { waitUntil: "domcontentloaded", timeout: 12000 });
        assert(response?.ok(), label + " did not load");
        const surface = page.locator(spec.root).first();
        await surface.waitFor();
        // /stocks redirects into the market workspace. Scale the destination document.
        if (textScale > 1) {
          await page.addStyleTag({ content: `html { font-size: ${textScale * 100}% !important; }` });
          await page.waitForFunction((size) => parseFloat(getComputedStyle(document.documentElement).fontSize) === size, 16 * textScale);
        }
        if (spec.title) await surface.getByRole("heading", { name: spec.title }).first().waitFor();
        if (spec.ready) await surface.locator(spec.ready).first().waitFor();
        if (spec.stale) {
          const quote = surface.locator(".detail-quote-status").first();
          await quote.waitFor();
          current.quoteLabel = await quote.textContent();
          assert(await surface.locator(spec.stale).isVisible(), "Browser snapshot cast as recently queried: " + current.quoteLabel);
          assert(await surface.locator(".instrument-meta time[datetime]").isVisible(), "Previous quote needs its original timestamp");
        }
        if (spec.text) await surface.getByText(spec.text, { exact: true }).filter({ visible: true }).first().waitFor();
        if (spec.profileData) assert.equal(await surface.getByText("Invalid Date", { exact: true }).count(), 0);
        if (spec.input) await visible(surface.getByRole("searchbox", { name: spec.input }), label + " search");
        if (spec.action) {
          const action = surface.getByRole("button", { name: spec.action }).or(surface.getByRole("link", { name: spec.action })).filter({ visible: true }).first();
          await visible(action, label + " primary action");
        }
        if (spec.operator) {
          const boundary = surface.getByText(/운영자 권한|운영자에게만 제공|운영자 로그인이 필요|내 계정으로 이용해 주세요/).filter({ visible: true }).first();
          await boundary.waitFor();
          assert.equal(await surface.getByRole("button", { name: /위험한도 저장|원장 대사 실행/ }).count(), 0);
          assert.equal(await page.locator(".mobile-service-nav").count(), 0, "Operator shell should not get a public bottom tab bar");
        }
        if (spec === market) Object.assign(current, await marketChecks(page, surface, width, releaseImages, armImageProbe));
        await page.evaluate(() => document.fonts.ready);
        if (spec.id === "growth" && !baseline) await checkMission(surface);
        await page.evaluate(() => window.scrollTo(0, 0));
        Object.assign(current, await layout(page, surface));
        assert.equal(current.theme, theme);
        Object.assign(current, await checkWorkspaceFonts(surface, { baseline, fontFallback }));
        if (!baseline && (spec === market || spec.id === "watchlist")) {
          const row = surface.locator(spec === market ? ".broker-rankings .stock-row-open" : ".company-open").first();
          const weights = await row.evaluate(element =>
            [".rank-identity b, .company-name b", ".rank-price b, .company-values b", ".rank-price small, .company-change"]
              .map(selector => getComputedStyle(element.querySelector(selector)).fontWeight)
          );
          assert.deepEqual(weights, ["600", "600", "500"], label + " name, price and change weights");
        }
        assert.deepEqual(current.errors, [], "Uncaught page errors");
        assert.deepEqual(current.writes, [], "Unexpected HTTP writes");
        if (stress || width === 390 || width === 1440) await capture(page, label);
        if (stress && width === 320) {
          await focusChecks(page, spec.id);
          if (spec.id === "history") await historyDateChecks(page);
          assert.deepEqual(current.errors, []);
          assert.deepEqual(current.writes, []);
        }
        if (spec.id === "learn") {
          await lessonChecks(page);
          assert.deepEqual(current.errors, []);
          assert.deepEqual(current.writes, []);
        }
        results.push(current);
        if (spec === market) console.log(`${label}: first stock at y=${current.firstRowTop}px, pending logo fallback=${current.initialWhilePending}`);
      } catch (error) {
        await capture(page, label + "-failed").catch(() => {});
        const message = error.message.split("\n").slice(0, 3).join(" ");
        failures.push({ ...current, error: message });
        console.warn(label + ": " + message);
      } finally {
        releaseImages();
        waitForImages = undefined;
        releaseImages = () => {};
        await page.close();
      }
    }
  } finally {
    await context.close();
  }
}

try {
  if (stress) {
    const important = [market, { ...primary[1], action: /모의주문/ }, primary[4]];
    // 720x450 CSS layout at deviceScaleFactor 2 = 1440x900 physical pixels.
    // Equivalent reflow stress, not a desktop browser zoom/Chrome UI test.
    await scenario(720, "light", important, { zoomEquivalent: 2 });
    await scenario(390, "dark", important, { textScale: 1.25 });
    await scenario(320, "light", [
      ...important, primary[5], ...secondary,
    ], { textScale: 1.25 });
    await scenario(390, "light", [recentSnapshot]);
  } else {
    for (const width of widths) {
      for (const theme of ["light", "dark"]) {
        const allFamilies = (width === 390 && theme === "light") || (width === 1440 && theme === "dark");
        await scenario(width, theme, marketOnly ? [market] : allFamilies ? [...primary, ...secondary, ...recovery] : primary);
      }
    }
    if (widths.includes(390)) await scenario(390, "light", [market], { fontFallback: true });
  }
  const report = { mode: baseline ? "baseline" : "candidate", stress, passed: results.length, failed: failures.length, results, failures };
  if (output) await writeFile(join(output, "investor-style.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ...report,
    results: results.filter((result) => result.route === "market"),
  }, null, 2));
  assert.equal(failures.length, 0, "One or more investor-style fixtures failed");
} finally {
  await browser.close();
}
