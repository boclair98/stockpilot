// Run against preview-functional.mjs with UPGRADE_FIXTURE=1. No external writes.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL || "";
assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin), "Loopback preview only");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});
const kr = "/?view=detail&market=KR&exchange=KRX&symbol=005930#order-ticket";
const us = "/?view=detail&market=US&exchange=NAS&symbol=AAPL#order-ticket";
const owner = "00000000-0000-0000-0000-000000000123";

async function verify(width, dark, login = false) {
  const height = width === 768 ? 1024 : width >= 1024 ? 900 : width === 390 ? 844 : 800;
  const id = [width, dark ? "dark" : "light", login ? "login" : "entry"].join("-");
  const page = await browser.newPage({
    viewport: { width, height }, locale: "ko-KR", colorScheme: dark ? "dark" : "light",
    serviceWorkers: "block", reducedMotion: "reduce",
  });
  page.setDefaultTimeout(30000);
  const errors = [];
  const writes = [];
  const reads = [];
  let returned = false;
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text() + " " + message.location().url); });
  await page.addInitScript(d => {
    localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark: d, compact: false, privateMode: false }));
    localStorage.setItem("stockpilot_onboarding_v2", "done");
  }, dark);
  // The static preview has no quote socket. Keep the local fixture connected
  // but silent and isolate third-party fonts / logo resources.
  await page.routeWebSocket("**/api/trading/ws*", () => {});
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) {
      if (request.method() !== "GET") writes.push({ path: url.pathname });
      return route.fulfill({ status: 204, headers: { "Access-Control-Allow-Origin": "*" } });
    }
    const path = url.pathname;
    if (request.method() === "HEAD" && ["/compare", "/"].includes(path)) return route.continue();
    if (request.method() !== "GET") {
      writes.push({ path, method: request.method(), body: request.postData(), key: request.headers()["idempotency-key"] });
      if (path !== "/api/trading/orders" || !returned) return route.abort();
      return route.fulfill({ status: 201, json: {
        id: "00000000-0000-0000-0000-000000000031", symbol: "005930", exchange: "KRX", currency: "KRW",
        side: "BUY", quantity: 2, status: "FILLED", fillPrice: 71000, executionGross: "142000",
        executionAmounts: { gross: "142000", costs: "21.30", net: "142021.30", realized: null },
      } });
    }
    if (path === "/api/auth/google/login") {
      const back = new URL(url.searchParams.get("return_to"), origin);
      assert.equal(back.origin, origin);
      assert.equal(back.hash, "#order-ticket");
      assert.equal(back.searchParams.get("symbol"), "005930");
      returned = true;
      return route.fulfill({ status: 302, headers: { Location: back.href } });
    }
    if (path === "/api/trading/portfolio") {
      const authenticated = !login || returned;
      if (returned) reads.push("portfolio");
      const positions = !login && !dark ? [{
        symbol: "005930", name: "삼성전자", market: "KR", exchange: "KRX", currency: "KRW",
        quantity: 1.125, averagePrice: 70000, currentPrice: 72000, marketValue: 81000,
        costBasis: 78750, profit: 2250, returnRate: 2.86, valuationBasis: "QUOTE",
        sellCapacity: { pendingOrderQuantity: 0, protectionQuantity: 0, availableQuantity: 1.125 },
      }] : [];
      return route.fulfill({ json: {
        authenticated, webOwner: authenticated ? owner : undefined, cash: { KRW: returned ? 800000 : 1000000, USD: 3000 },
        positions, orders: [], protections: [], positionCoverageComplete: true,
        orderFees: { commissionRate: 0.015, krSellTaxRate: 0.2 },
      } });
    }
    if (path === "/api/trading/quote" && returned) {
      reads.push("quote");
      await waiting;
      const response = await route.fetch({ maxRedirects: 0 });
      const previousBase = 71900;
      const price = 71000;
      const change = price - previousBase;
      return route.fulfill({ json: {
        ...await response.json(), price, previousBase, change, changePercent: change / previousBase * 100, asOf: new Date().toISOString(),
      } });
    }
    return route.continue();
  });
  const ticket = page.locator("#order-ticket");
  const select = ticket.getByLabel("가상주문 방식");
  const quantity = ticket.getByLabel("주문 수량", { exact: true });
  const limit = ticket.getByRole("spinbutton", { name: /희망 가격/ });
  const trigger = ticket.getByRole("spinbutton", { name: /감시 가격/ });
  const submit = ticket.locator("button.submit");
  const review = page.getByRole("dialog", { name: "주문 내용을 확인해 주세요" });

  async function capture(name) {
    if (output && (width === 390 || width === 1440)) {
      await page.screenshot({ path: join(output, id + "-" + name + ".png"), animations: "disabled" });
    }
  }
  async function fits() {
    const issues = await page.evaluate(() => {
      const selectors = ["html", "body", "#order-ticket", ".order-entry", ".ticket-costs", ".ticket-error", ".order-confirm"];
      return selectors.flatMap(selector => [...document.querySelectorAll(selector)].filter(node =>
        node.clientWidth && node.scrollWidth - node.clientWidth > 2
      ).map(node => [selector, node.scrollWidth, node.clientWidth]));
    });
    assert.deepEqual(issues, [], id + " horizontal overflow " + JSON.stringify(issues));
  }
  async function invalid(field) {
    assert.equal(await field.getAttribute("aria-invalid"), "true", id);
    const message = await field.getAttribute("aria-describedby");
    assert(message && await ticket.locator("#" + message).isVisible());
    assert.equal(await ticket.locator(".estimate b").innerText(), "—");
    assert.match(await ticket.locator(".ticket-maximum").innerText(), /—/);
    assert((await ticket.locator(".ticket-costs dd").allInnerTexts()).every(value => value === "—"));
    assert(await submit.isDisabled());
    await field.press("Enter");
    assert(!returned, "Login must wait for valid input");
    assert(await review.isHidden(), "Invalid input must stay on the ticket");
    assert.deepEqual(writes.map(row => [row.method,row.path]), [], "Unexpected request before confirmation");
    await fits();
  }
  try {
    const dollar = !login && dark;
    if (login) {
      await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
      const query = page.locator("#market-instrument-query");
      await query.fill("005930");
      await page.locator("#search-results button").filter({hasText:"삼성전자"}).waitFor();
      await query.press("Escape");
      await page.locator(".ranked-list-tools > .start-comparison").press("Enter");
      for (const name of ["삼성전자","SK하이닉스"]) {
        await page.locator(".ranked-list").getByRole("button", {name: name+" 비교 추가", exact:true}).press("Space");
      }
      await page.locator(".ranking-comparison-action a").click();
      await page.locator(".comparison-period-table tbody tr").nth(1).waitFor();
      await page.locator('a[href*="view=detail"][href*="005930"]').filter({hasText:"종목 상세"}).first().click();
      await page.locator(".instrument-quote strong").waitFor();
      if (width < 1024) await page.getByRole("button",{name:/005930 모의주문 열기/}).click();
    } else {
      await page.goto(origin + (dollar ? us : kr), { waitUntil: "domcontentloaded" });
    }
    await ticket.waitFor();
    await ticket.getByRole("button", { name: login ? "로그인하고 투자 연습" : "모의 매수 주문 확인", exact: true }).waitFor();
    await select.selectOption("LIMIT");
    await quantity.fill(dollar ? "1" : "2");
    await limit.fill(dollar ? "-5" : "0");
    await invalid(limit);
    await capture("price");
    await quantity.fill("1.5");
    await invalid(quantity);
    await limit.fill(dollar ? "345.67" : "71000");
    assert.equal(await limit.getAttribute("aria-invalid"), "false");
    await invalid(quantity);
    await capture("quantity");
    await quantity.fill("2");
    assert.equal(await quantity.getAttribute("aria-invalid"), "false");
    assert(await submit.isEnabled());
    assert.match(await ticket.locator(".estimate b").innerText(), dollar ? /691\.34/ : /142,000/);
    if (login) {
      await submit.press("Enter");
      await ticket.locator(".ticket-return").waitFor();
      assert(await submit.isDisabled(), "A cached quote cannot unlock an order after login");
      release();
      await ticket.locator(".ticket-return").filter({ hasText: "다시 조회했어요" }).waitFor();
      assert.deepEqual([...new Set(reads)].sort(), ["portfolio", "quote"]);
      assert.match(await ticket.locator(".ticket-buying-power").innerText(), /800,000/);
      assert.match(await ticket.locator(".estimate b").innerText(), /71,000/);
      assert.equal(writes.length, 0);
      await select.selectOption("LIMIT");
      await limit.fill("71000");
      await quantity.fill("2");
      await submit.press("Enter");
      await review.waitFor();
      for (const checkbox of await review.getByRole("checkbox").all()) {
        if (await checkbox.isEnabled()) await checkbox.press("Space");
      }
      await review.getByRole("button", { name: "가상매수 확정" }).press("Enter");
      const result = page.getByRole("region", { name: "최근 주문 처리 결과" });
      await result.getByText("모의 매수 체결").waitFor();
      assert.equal(writes.length, 1);
      assert(writes[0].key);
      assert.equal(JSON.parse(writes[0].body).limitPrice, 71000);
      assert.match(await result.innerText(), /142,021\.3/);
      const back = await result.getByRole("link", { name: "투자 판단 복기" }).getAttribute("href");
      assert.equal(back, kr.replace("#order-ticket", "#instrument-review"));
      await capture("filled");
      await result.getByRole("link", { name: "투자 판단 복기" }).press("Enter");
      await page.locator("#decision-title").waitFor();
      assert.match(await page.locator('label[for="decision-note"]').innerText(), /005930 · KRX/);
      assert.equal(writes.length, 1, "Review must not submit a second order");
      await capture("review-note");
    } else {
      await limit.fill(dollar ? "220.001" : "71000.5");
      await invalid(limit);
      await limit.fill("");
      await invalid(limit);
      await limit.fill(dollar ? "220.01" : "71000");
      await select.selectOption("STOP_LIMIT");
      await trigger.fill(dollar ? "221.001" : "71000.5");
      await invalid(trigger);
      await trigger.fill(dollar ? "221.01" : "71000");
      await ticket.getByLabel("주문 수량 1주 늘리기").press("Space");
      assert.equal(await quantity.inputValue(), "3");
      await ticket.getByLabel("주문 수량 1주 줄이기").press("Enter");
      assert.equal(await quantity.inputValue(), "2");
      await ticket.getByRole("button", { name: "50%", exact: true }).press("Enter");
      assert.equal(await quantity.inputValue(), dollar ? "6" : "7");
      await quantity.fill("2");
      await submit.press("Enter");
      await review.waitFor();
      await page.keyboard.press("Shift+Tab");
      assert(await review.evaluate(element => element.contains(document.activeElement)));
      await page.keyboard.press("Tab");
      assert(await review.evaluate(element => element.contains(document.activeElement)));
      await fits();
      await capture("review");
      await page.keyboard.press("Escape");
      await review.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.matches("#order-ticket button.submit"));
      if (!dollar) {
        await ticket.getByRole("button", { name: "매도", exact: true }).press("Enter");
        await quantity.fill("0.125");
        await invalid(quantity);
        await quantity.fill("1");
        await ticket.getByRole("button", { name: "가능 수량 채우기" }).press("Enter");
        assert.equal(await quantity.inputValue(), "1.125");
        await limit.fill("71001");
        assert.match(await ticket.locator(".estimate b").innerText(), /79,876\.125/);
        assert(await ticket.getByLabel("주문 수량 1주 줄이기").isDisabled());
        assert(await ticket.getByLabel("주문 수량 1주 늘리기").isDisabled());
        assert(await submit.isEnabled());
        assert.match(await ticket.locator(".ticket-costs").innerText(), /모의 매도세 0.2%/);
        await ticket.getByRole("button", { name: "매수", exact: true }).press("Enter");
        await invalid(quantity);
      }
      if (width === 390 || width === 1440) {
        await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
        await quantity.fill("1.5");
        await invalid(quantity);
        await capture("double-text");
      }
      assert.equal(writes.length, 0);
    }
    assert.deepEqual(errors, [], id + " console errors " + JSON.stringify(errors));
    console.log("PASS", id);
  } catch (error) {
    await capture("failure");
    throw error;
  } finally {
    release();
    await page.close();
  }
}
try {
  if (process.argv.includes("--path")) {
    for (const width of [390,1440]) await verify(width, width === 390, true);
  } else {
    for (const width of [390, 1440, 320, 360, 430, 768, 1024, 1366]) {
      for (const dark of [false, true]) await verify(width, dark);
      if (width === 390 || width === 1440) await verify(width, width === 390, true);
    }
  }
} finally {
  await browser.close();
}
