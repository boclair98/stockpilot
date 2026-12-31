// Isolated browser QA. Run preview-functional.mjs with UPGRADE_FIXTURE=1.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && new URL(origin).origin === origin, "Use a literal loopback origin");
const args = process.argv.slice(2);
assert(args.length <= 1 && args.every((arg) => /^--screenshots=.+$/.test(arg)));
const output = args[0] ? resolve(args[0].slice("--screenshots=".length)) : null;
if (output) await mkdir(output, { recursive: true });
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});

// Inspect the final paint of each axis, including very short volume panes.
// A DOM overflow check cannot see glyphs clipped inside a canvas.
async function checkChartAxes(page, shot) {
  await page.evaluate(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    const axes = new Map();
    window.chartAxes = axes;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...args) {
      // The chart has a separate canvas for the crosshair on top of each scale.
      if (this.canvas.matches(".interactive-chart-host td:last-child canvas:first-child")) {
        const frame = document.timeline.currentTime;
        if (axes.get(this.canvas)?.frame !== frame) axes.set(this.canvas, { frame, ticks: [] });
        const bounds = this.measureText(text);
        const matrix = this.getTransform();
        const margins = [
          (x - bounds.actualBoundingBoxLeft) * matrix.a + matrix.e,
          (y - bounds.actualBoundingBoxAscent) * matrix.d + matrix.f,
          this.canvas.width - (x + bounds.actualBoundingBoxRight) * matrix.a - matrix.e,
          this.canvas.height - (y + bounds.actualBoundingBoxDescent) * matrix.d - matrix.f,
        ];
        axes.get(this.canvas).ticks.push({ text, margins });
      }
      return fillText.call(this, text, x, y, ...args);
    };
  });
  const expand = page.locator(".chart-expand");
  await expand.press("Enter");
  const dialog = page.locator(".chart-explorer");
  await dialog.locator(".interactive-chart-host canvas").first().waitFor();
  const slider = dialog.getByRole("slider");
  const date = dialog.locator(".explorer-close-price time");
  const latest = await date.getAttribute("datetime");
  await slider.press("ArrowLeft");
  const selected = await date.getAttribute("datetime");
  assert(selected < latest && (await slider.getAttribute("aria-valuetext")).includes(selected));
  const facts = await dialog.locator(".explorer-facts").innerText();
  const price = await dialog.locator(".explorer-close-price strong").innerText();

  async function check(label) {
    await page.waitForFunction(() => window.chartAxes.size >= 2);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const axes = await page.evaluate(() => [...document.querySelectorAll(".interactive-chart-host td:last-child canvas:first-child")]
      .filter(canvas => canvas.clientHeight && window.chartAxes.has(canvas))
      .map(canvas => window.chartAxes.get(canvas).ticks));
    assert.equal(axes.length, label === "line" ? 2 : 3, label + " missing axis");
    assert(axes[0].some(t => /[₩$]/.test(t.text)), label + " price axis is empty");
    assert(axes[1].some(t => /[1-9].*주$/.test(t.text)), label + " volume axis has no positive tick");
    for (const { text, margins } of axes.flat()) {
      assert(Math.min(...margins) >= 0, label + " clipped " + text + " at " + margins);
    }
    assert.equal(await date.getAttribute("datetime"), selected);
    assert.equal(await dialog.locator(".explorer-facts").innerText(), facts);
    assert.equal(await dialog.locator(".explorer-close-price strong").innerText(), price);
    await shot("-axes-" + label);
  }
  await check("line");
  if (page.viewportSize().width === 390) await page.setViewportSize({ width: 844, height: 390 });
  for (const name of ["RSI", "일봉", "MACD", "선"]) {
    await page.evaluate(() => window.chartAxes.clear());
    const button = dialog.getByRole("button", { name, exact: true });
    await button.press("Enter");
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    await check(name);
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert(await expand.evaluate(el => el === document.activeElement));
}

async function verify({ width, height, theme, failure }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, locale: "ko-KR", reducedMotion: "reduce", serviceWorkers: "block" });
  const US = failure === "quote";
  const [symbol, market, exchange, name] = US ? ["AAPL", "US", "NAS", "애플"] : ["005930", "KR", "KRX", "삼성전자"];
  let failQuote = US;
  let refreshWithCurrentTime = false;
  let failAccount = failure === "account";
  const pageErrors = [], writes = [];
  const label = `detail-${theme}-${width}${failure ? "-" + failure : ""}`;
  let page;
  async function shot(suffix = "") {
    if (output) await page.screenshot({ path: join(output, label + suffix + ".png"), animations: "disabled" });
  }
  try {
    await context.addInitScript((dark) => {
      localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark, compact: false, privateMode: false }));
      localStorage.setItem("stockpilot_onboarding_v2", "done");
    }, theme === "dark");
    await context.routeWebSocket("**/*", (socket) => socket.close());
    await context.route("**/*", async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (!["GET", "HEAD"].includes(req.method())) { writes.push(req.method() + " " + url.pathname); return route.abort(); }
      if (url.origin !== origin || /^\/api\/auth(?:\/|$)/.test(url.pathname)) return route.abort();
      if (US && url.pathname === "/api/trading/bootstrap") {
        const res = await route.fetch({ maxRedirects: 0 });
        const data = await res.json();
        return route.fulfill({ response: res, json: { ...data, quotes: data.quotes.filter((quote) => quote.symbol !== symbol) } });
      }
      if (failQuote && url.pathname === "/api/trading/quote" && url.searchParams.get("symbol") === symbol) {
        return route.fulfill({ status: 503, json: { detail: "격리 시세 오류" } });
      }
      if (refreshWithCurrentTime && url.pathname === "/api/trading/quote" && url.searchParams.get("symbol") === symbol) {
        const res = await route.fetch({ maxRedirects: 0 });
        return route.fulfill({ response: res, json: { ...await res.json(), asOf: new Date().toISOString() } });
      }
      if (failAccount && url.pathname === "/api/trading/portfolio") return route.fulfill({ status: 503, json: { detail: "격리 잔고 오류" } });
      return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const params = new URLSearchParams({ view: "detail", symbol, market, exchange, release_case: "normal" });
    assert((await page.goto(`${origin}/?${params}`, { waitUntil: "domcontentloaded" })).ok());
    const details = page.locator(".view-detail");
    const header = details.locator(".instrument-heading");
    const quote = header.locator(".instrument-quote");
    if (US) {
      const unknown = quote.getByText("시세 조회 실패", { exact: true });
      await unknown.waitFor();
      assert.doesNotMatch((await unknown.getAttribute("class")) ?? "", /\b(?:up|down)\b/);
      assert.equal(await quote.locator("strong").textContent(), "—");
      assert.equal(await header.locator(".instrument-meta time").count(), 0);
      await shot("-initial");
      failQuote = false;
      await details.getByRole("button", { name: "시세 다시 조회", exact: true }).press("Enter");
    }
    await header.getByRole("heading", { name, exact: true }).waitFor();
    assert.match(await quote.locator("strong").innerText(), US ? /220\.00/ : /72,000/);
    if (US) {
      // A successful read of the dated fixture clears the error, not the stale-data warning.
      await header.locator('[data-freshness="stale"]').waitFor();
      assert.equal(await details.locator('.instrument-quote-recovery[role="alert"]').count(), 0);
      await details.locator('.instrument-quote-recovery[role="status"]').waitFor();
      assert.equal(await page.locator(".toast").filter({ hasText: "이 종목의 시세" }).count(), 0);
    }
    const timestamp = header.locator(".instrument-meta time");
    // Both fixture quotes were observed at 01:00 UTC, i.e. 10:00 in Seoul.
    assert.match(await timestamp.innerText(), /10:00\s+한국시간\s+조회/);
    assert.equal(Date.parse(await timestamp.getAttribute("datetime")), Date.parse("2026-10-13T01:00:00Z"));
    const chart = details.locator(".broker-chart");
    await chart.locator(".broker-chart-canvas svg").waitFor();
    await page.evaluate(() => document.fonts.ready);
    const fitsAxis = () => chart.locator(".broker-chart-axis b").evaluate(label => {
      const axis = label.parentElement.getBoundingClientRect();
      const date = label.getBoundingClientRect();
      return date.height <= axis.height && date.left >= axis.left - 1 && date.right <= axis.right + 1;
    });
    assert(await fitsAxis(), "Latest date must fit on one line inside the chart");
    for (const side of ["low", "high"]) {
      const bound = chart.locator(`button[data-bound="${side}"]`);
      assert((await bound.boundingBox()).height >= 44);
      await bound.press("Enter");
      const day = await bound.locator("time").getAttribute("datetime");
      assert.equal(await chart.locator(".broker-chart-inspection time").getAttribute("datetime"), day);
      assert(await fitsAxis(), "Selected date must stay within the axis");
    }
    await chart.getByRole("slider", { name: "차트 날짜 선택" }).press("End");
    await page.evaluate(() => window.scrollTo(0, 0));
    const [nameBox, priceBox, timestampBox, chartBox] = await Promise.all([
      header.locator(".instrument-identity").boundingBox(), quote.boundingBox(), timestamp.boundingBox(), chart.boundingBox(),
    ]);
    assert(nameBox && priceBox && timestampBox && chartBox);
    assert(priceBox.y >= nameBox.y + nameBox.height - 1 && Math.abs(priceBox.x - nameBox.x) < 3, "Keep symbol and price together");
    assert(chartBox.y > timestampBox.y && chartBox.y < height - 120, "Chart controls must remain reachable in the initial view");
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
    assert(fits, "Detail must fit the viewport");
    const ticket = details.locator("#order-ticket");
    const trigger = details.locator(".mobile-ticket-trigger");
    await details.locator(".detail-jump").press("Enter");
    const currentTab = details.locator('.workspace-detail-tabs button[aria-pressed="true"]');
    assert(await currentTab.evaluate(el => {
      const box = el.getBoundingClientRect();
      return document.activeElement === el && el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), "Analysis shortcut must focus a reachable tab");
    await page.evaluate(() => window.scrollTo({top:0,behavior:"instant"}));
    const notice = page.getByRole("region", { name: "잔고 조회 상태" });
    if (failure === "account") {
      const accountMenu = page.locator(".workspace-account-menu");
      await accountMenu.locator("summary").first().press("Enter");
      const accountRetry = accountMenu.getByRole("button", { name: "계정 다시 확인", exact: true });
      await accountRetry.waitFor();
      assert.match(await accountRetry.locator("span:visible").innerText(), /계정 다시 확인/, "The account retry is a visible, named action inside account controls");
      await page.keyboard.press("Escape");
      assert.equal(await accountMenu.getAttribute("open"), null, "Escape closes the account disclosure");
    }
    await shot();
    if (width < 1024) {
      assert(await ticket.isHidden(), "Mobile ticket must not show before opening");
      const button = await trigger.boundingBox();
      const dock = await page.locator(".investor-mobile-nav").boundingBox();
      assert(button && button.height >= 44 && button.height <= 60 && button.y + button.height <= dock.y,
        `Order entry should stay compact and above navigation: ${JSON.stringify({button,dock})}`);
      if (width === 390) {
        const canvas = await chart.locator(".broker-chart-canvas").boundingBox();
        assert((await trigger.boundingBox()).y - canvas.y >= 55, "Keep part of the plot visible above the fixed order button");
      }
      assert(await notice.isHidden(), "Account warning must stay with the order sheet, not above public research");
      await trigger.press("Enter");
      assert.equal(await ticket.getAttribute("role"), "dialog");
    } else {
      assert(await ticket.isVisible() && await trigger.isHidden());
      assert((await ticket.boundingBox()).x > priceBox.x + priceBox.width, "Use an adjacent desktop ticket");
    }
    if (failure === "account") {
      const retry = ticket.getByRole("button", { name: "잔고 다시 확인", exact: true });
      await retry.waitFor();
      assert.equal(await notice.count(), 1);
      assert(await ticket.locator(".quick-quantity").isHidden(), "Unverified cash must not show a buy capacity");
      await shot("-account-sheet");
      failAccount = false;
      await retry.press("Enter");
      await notice.waitFor({ state: "hidden" });
      await ticket.getByText(/^주문 가능 금액 기준 · 최대 /).waitFor();
    }
    await ticket.getByRole("button", { name: "모의 매수 주문 확인", exact: true }).waitFor();
    if (US) {
      await ticket.locator("form select").first().selectOption("LIMIT");
      const price = ticket.locator(".input-money input").first();
      const quantity = ticket.locator('[aria-label="주문 수량"]');
      await price.fill("218.35");
      await quantity.fill("3");
      refreshWithCurrentTime = true;
      await ticket.locator(".ticket-quote-time button").press("Enter");
      await ticket.locator('.ticket-quote-time[data-freshness="fresh"]').waitFor();
      await details.locator(".instrument-quote-recovery").waitFor({ state: "hidden" });
      assert.equal(await price.inputValue(), "218.35");
      assert.equal(await quantity.inputValue(), "3");
    }
    if (width < 1024) {
      await page.keyboard.press("Escape");
      await ticket.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.classList.contains("mobile-ticket-trigger"));
    }
    if (width === 390 || width === 1440) await checkChartAxes(page, shot);
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(writes, []);
    return { width, height, theme, failure: failure ?? null, chartTop: Math.round(chartBox.y), writes: 0 };
  } catch (error) {
    if (page) await shot("-unexpected").catch(() => {});
    throw new Error(label + ": " + error.message, { cause: error });
  } finally { await context.close(); }
}

try {
  const cases = [];
  for (const config of [
    { width: 360, height: 800, theme: "dark" },
    { width: 390, height: 844, theme: "dark", failure: "account" },
    { width: 768, height: 1024, theme: "dark" },
    { width: 1440, height: 900, theme: "dark" },
    { width: 390, height: 844, theme: "light", failure: "quote" },
    { width: 1440, height: 900, theme: "light" },
  ]) cases.push(await verify(config));
  console.log(JSON.stringify({ mode: "isolated-loopback", cases }, null, 2));
} finally { await browser.close(); }
