import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const origin = new URL(process.env.STOCKPILOT_VERIFY_URL ?? "http://127.0.0.1:5313");
assert.equal(origin.protocol, "http:");
assert.equal(origin.hostname, "127.0.0.1", "Use the loopback fixture, not a production account.");
const output = process.env.STOCKPILOT_VERIFY_OUTPUT ?? join(tmpdir(), "stockpilot-gemini-shell");
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const cases = [
  { width: 390, height: 844, title: 22, gutter: 16, menu: 200 },
  { width: 829, height: 713, title: 24, gutter: 24, menu: 208 },
  { width: 1440, height: 900, title: 28, gutter: 32, menu: 220 },
];
const closeTo = (actual, expected, label) => assert(Math.abs(actual - expected) <= 2, `${label}: ${actual} vs ${expected}`);
const fixtureUrl = new URL("/?browse=cap&browseMarket=KR&release_case=normal", origin);

async function check(browser, breakpoint, theme, account = "member") {
  const { width, height, title, gutter, menu } = breakpoint;
  const label = `${width}-${theme}-${account}`;
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 1, colorScheme: theme,
    locale: "ko-KR", serviceWorkers: "block", reducedMotion: "reduce",
  });
  try {
    await context.addInitScript(dark => {
      localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark, compact: false, privateMode: false }));
      localStorage.setItem("stockpilot_onboarding_v2", "done");
    }, theme === "dark");
    await context.routeWebSocket("**/*", socket => socket.close());
    const page = await context.newPage();
    const errors = [], writes = [];
    page.on("pageerror", e => errors.push(e.message));
    let failAccount = account === "retry";
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin.origin) return route.abort();
      if (!["GET", "HEAD"].includes(request.method())) {
        writes.push(`${request.method()} ${url.pathname}`);
        return route.abort();
      }
      if (url.pathname === "/api/me") {
        if (account === "guest") return route.fulfill({ status: 401, json: { detail: "격리 미리보기" } });
        if (account === "long") {
          const response = await route.fetch();
          return route.fulfill({ response, json: { ...await response.json(), display_name: "매우 긴 이름도 메뉴 안에서 읽을 수 있는 모의투자 사용자", picture: null } });
        }
      }
      if (url.pathname === "/api/trading/portfolio") {
        if (account === "guest") return route.fulfill({ json: { authenticated: false, cash: { KRW: 0, USD: 0 }, positions: [], orders: [], protections: [] } });
        if (failAccount) return route.fulfill({ status: 503, json: { detail: "격리 미리보기" } });
      }
      return route.continue();
    });
    assert.equal((await page.goto(fixtureUrl.href, { waitUntil: "domcontentloaded" }))?.ok(), true);
    await page.locator(".ranked-list > li").first().waitFor();
    await page.waitForFunction(value => document.documentElement.dataset.theme === value, theme);
    await page.evaluate(() => document.fonts.ready);
    const capture = state => page.screenshot({ path: join(output, `${state}-${label}.png`), animations: "disabled" });
    await capture("market");

    const trigger = page.locator(".workspace-account-menu > summary");
    await trigger.press("Enter");
    const panel = page.locator(".workspace-account-panel");
    if (account === "guest") {
      const link = panel.getByRole("link", { name: "Google로 로그인" });
      assert.equal(await link.getAttribute("href"), "/api/auth/google/login?return_to=%2F");
      assert.equal(await panel.getByRole("button", { name: "로그아웃" }).count(), 0);
    } else {
      if (failAccount) {
        const retry = panel.getByRole("button", { name: "계정 다시 확인" });
        await retry.waitFor();
        failAccount = false;
        await retry.press("Enter");
        assert.equal(await trigger.evaluate(el => document.activeElement === el), true, "Retry preserves a focus target");
      }
      await panel.getByRole("button", { name: "로그아웃" }).waitFor();
      await panel.getByText("연습 계정", { exact: true }).waitFor();
      if (account === "long") await panel.getByText(/매우 긴 이름도 메뉴 안에서/).waitFor();
    }
    const action = panel.locator(".stockpilot-account-action");
    await page.keyboard.press("Tab");
    assert.equal(await action.evaluate(el => document.activeElement === el), true, "Tab reaches the visible action");
    await capture("account");
    const metrics = await page.evaluate(() => {
      const read = selector => {
        const el = document.querySelector(selector), s = getComputedStyle(el), r = el.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height, font: parseFloat(s.fontSize), line: parseFloat(s.lineHeight), weight: s.fontWeight, family: s.fontFamily };
      };
      return {
        title: read("#market-content h1"), basis: read(".market-context-menu > summary"),
        topbar: read(".topbar"),
        titleInset: parseFloat(getComputedStyle(document.querySelector(".workspace-intro")).paddingBlockStart),
        search: read("#search-card .search-input"), footer: read(".stockpilot-footer-identity > b"),
        marketScope: read(".ranked-market-switch"), modes: read(".ranked-metric-tabs"),
        panel: read(".workspace-account-panel"), action: read(".stockpilot-account-action"),
        row: read(".ranked-list .stock-row-open"), price: read(".ranked-list .rank-price b"),
        grid: getComputedStyle(document.querySelector(".market-focus-layout")).gridTemplateColumns.split(" ").length,
        gutter: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--investor-gutter")),
        viewport: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth,
        pret: [...document.fonts].some(f => f.family.includes("StockPilot Pretendard") && f.status === "loaded"),
      };
    });
    assert.equal(metrics.title.font, title, `${label} title size`);
    assert.equal(metrics.title.weight, "700");
    closeTo(metrics.title.line, title * 1.3, `${label} title leading`);
    assert.equal(metrics.basis.font, 13);
    assert.match(metrics.title.family, /Pretendard/);
    assert.equal(metrics.pret, true, "Bundled Pretendard was loaded");
    assert.equal(metrics.gutter, gutter);
    assert.equal(metrics.grid, width >= 1024 ? 2 : 1);
    assert.equal(metrics.titleInset, width >= 1024 ? 24 : width >= 768 ? 20 : 16);
    assert.equal(metrics.price.font, width >= 1024 ? 16 : 15);
    closeTo(metrics.title.x, metrics.footer.x, `${label} footer alignment`);
    closeTo(metrics.title.x, metrics.marketScope.x, `${label} market controls align with the title and footer`);
    assert(metrics.search.x >= metrics.marketScope.x + metrics.marketScope.w && metrics.search.h >= 44);
    assert(Math.abs(metrics.marketScope.y - metrics.search.y) <= 4, `${label} search and scope align in the first control row`);
    assert(metrics.modes.y >= metrics.search.y + metrics.search.h - 1, `${label} ranking modes must follow search`);
    closeTo(metrics.panel.w, menu, `${label} popover width`);
    assert.equal(metrics.action.font, 14);
    assert(metrics.action.h >= 44 && metrics.row.h >= 56, `${label} touch/row height`);
    assert(metrics.topbar.x >= -1 && metrics.topbar.x + metrics.topbar.w <= metrics.viewport + 1, `${label} header inside viewport`);
    assert(metrics.panel.x >= 0 && metrics.panel.x + metrics.panel.w <= metrics.viewport + 1);
    assert(metrics.scrollWidth <= metrics.viewport + 1, `${label} page overflow`);
    await page.keyboard.press("Escape");
    assert.equal(await trigger.evaluate(el => !el.closest("details").open && document.activeElement === el), true);

    const links = page.locator(".stockpilot-shell-footer a");
    assert.deepEqual(await links.evaluateAll(a => a.map(el => el.getAttribute("href"))),
      ["/support", "/guide", "/privacy", "/terms", "https://www.logo.dev"]);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    assert(await links.evaluateAll(a => {
      const dock = document.querySelector(".investor-mobile-nav")?.getBoundingClientRect();
      const bottom = dock?.height > 0 ? dock.top : innerHeight;
      const last = Math.max(...a.map(el => el.getBoundingClientRect().bottom));
      return last <= bottom + 1 && (!(dock?.height > 0) || bottom - last <= 56);
    }), `${label} footer links clear the fixed tab bar`);
    await capture("footer");
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ label, metrics }));
  } finally {
    await context.close();
  }
}

await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
try {
  for (const breakpoint of cases) {
    for (const theme of ["light", "dark"]) await check(browser, breakpoint, theme);
  }
  await check(browser, cases[0], "dark", "long");
  await check(browser, cases[1], "light", "guest");
  await check(browser, cases[1], "dark", "retry");
} finally {
  await browser.close();
}
