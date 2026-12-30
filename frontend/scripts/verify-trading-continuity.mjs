// Start scripts/preview-functional.mjs locally and set STOCKPILOT_VERIFY_URL.
// Only static assets are read from loopback. All API responses are synthetic.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const origin = process.env.STOCKPILOT_VERIFY_URL || "";
assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && new URL(origin).origin === origin,
  "Set STOCKPILOT_VERIFY_URL to http://127.0.0.1:<local fixture port>");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const mobile = { width: 390, height: 844 };
const desktop = { width: 1440, height: 900 };
const profile = { coders_id: "00000000-0000-0000-0000-000000000123", display_name: "격리 검증", email: null, picture: null };
const filled = {
  id: "00000000-0000-0000-0000-000000000031", side: "BUY", quantity: 1, currency: "KRW",
  status: "FILLED", fillPrice: 72_000, executionGross: "72000",
};
const portfolio = {
  webOwner: profile.coders_id,
  authenticated: true, cash: { KRW: 90_000, USD: 0 }, positions: [], orders: [], protections: [],
  positionCoverageComplete: true, estimatedPositions: 0,
};
const stocks = [["005930", "삼성전자", 72_000], ["000660", "SK하이닉스", 175_000]].map(([symbol, name, price]) => ({
  symbol, name, price, id: `KR:KRX:${symbol}`, market: "KR", exchange: "KRX", currency: "KRW",
  change: 0, changePercent: 0, source: "격리 검증", marketState: "OPEN",
}));

const browser = await chromium.launch({
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});

async function verify(viewport, run) {
  const dark = viewport.width === mobile.width;
  const context = await browser.newContext({
    viewport, locale: "ko-KR", colorScheme: dark ? "dark" : "light", reducedMotion: "reduce", serviceWorkers: "block",
  });
  const errors = [];
  const state = { failPortfolio: false, failProfile: false, orders: [], quote: null, receipt: holdResponse() };
  try {
    await context.addInitScript(dark => {
      localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark, compact: false, privateMode: false }));
      localStorage.setItem("stockpilot_onboarding_v2", "done");
    }, dark);
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname;
      if (url.origin !== origin) return route.abort();
      if (path === "/api/trading/orders" && req.method() === "POST") {
        assert.equal(req.headers()["x-stockpilot-owner"], profile.coders_id);
        state.orders.push({ body: req.postDataJSON(), key: req.headers()["idempotency-key"] });
        await state.receipt.ready;
        if (state.lost) return route.abort("connectionreset");
        if (state.reject) return route.fulfill({ status: 422, json: {
          ...filled, status: "REJECTED", riskCode: state.reject, fillPrice: null, executionGross: null, detail: "격리 주문 거절",
        } });
        if (state.inFlight) return route.fulfill({ status: 409, headers: { "Retry-After": "2" }, body: "{" });
        return route.fulfill({ status: 201, json: filled });
      }
      if (!["GET", "HEAD"].includes(req.method()) || path.startsWith("/api/auth/")) {
        errors.push(`Unexpected ${req.method()} ${path}`);
        return route.abort();
      }
      if (!path.startsWith("/api/")) return route.continue();
      const asOf = new Date().toISOString();
      const respond = (json, status = 200) => route.fulfill({ status, json });
      if (path.startsWith("/api/trading/orders/request/")) {
        assert.equal(req.headers()["x-stockpilot-owner"], profile.coders_id);
        assert.equal(path, "/api/trading/orders/request/" + state.orders[0].key);
        if (state.notFound) return respond({}, 404);
        return respond(filled);
      }
      if (path === "/api/trading/orders/history") {
        assert.equal(req.headers()["x-stockpilot-owner"], profile.coders_id);
        assert.equal(url.searchParams.get("orderId"), filled.id);
        if (state.expired) return respond({}, 412);
        const row = { ...filled, symbol: "005930", name: "삼성전자", market: "KR", exchange: "KRX",
          orderType: "MARKET", fee: 10.8, tax: 0, grossAmount: 72000, realizedPnl: null, createdAt: asOf,
          executionAmounts: { gross: "72000", costs: "10.8", net: "72010.8", realized: null } };
        if (state.wrongId) row.id = "99999999-9999-9999-9999-000000000031";
        return respond({ items: state.empty ? [] : [row], asOf, hasMore: false, nextCursor: null });
      }
      if (path === "/api/trading/portfolio") {
        if (state.balance) await state.balance.ready;
        if (state.guest) return respond({ ...portfolio, webOwner: undefined, authenticated: false });
        if (state.mismatch) return respond({ ...portfolio, webOwner: "another-owner" });
        return state.failPortfolio ? respond({}, 503) : respond(portfolio);
      }
      if (state.guest && (path === "/api/personal/saved" || path === "/api/me")) {
        errors.push("Unnecessary private read on guest market");
        return respond({}, 401);
      }
      if (path === "/api/me") return state.failProfile ? respond({}, 503) : respond(profile);
      if (path === "/api/trading/bootstrap") return respond({ asOf, quotes: [], status: { configured: true, connected: false } });
      if (path === "/api/toss-market/browse-rankings") {
        return respond({ asOf, items: stocks, partial: false, hasMore: false, nextOffset: null });
      }
      const stock = stocks.find(item => item.symbol === url.searchParams.get("symbol"));
      if (path === "/api/trading/quote" && stock) {
        state.quotes = (state.quotes || 0) + 1;
        const held = state.quote;
        if (held?.symbol === stock.symbol) {
          await held.ready;
          if (held.fail) return respond({ detail: "격리 시세 오류" }, 503);
        }
        return respond({ ...stock, asOf });
      }
      if (path === "/api/features/history") return respond({ ...stock, asOf, items: [] });
      if (path.startsWith("/api/company/")) {
        if (state.preparing) return respond({ detail: "DART 기업 목록을 불러오고 있습니다. 10초 후 다시 조회해 주세요." }, 503);
        return respond({ symbol: path.split("/").pop(), available: false, configured: true });
      }
      if (path === "/api/features/dashboard") return respond({ authenticated: true, watchlist: [], alerts: [], unreadAlerts: 0 });
      return respond({ items: [] });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on("pageerror", error => errors.push(error.message));
    await run(page, state);
    assert.deepEqual(errors, []);
    console.log(`PASS ${run.name} (${viewport.width}px, ${dark ? "dark" : "light"})`);
  } finally {
    state.quote?.release();
    state.balance?.release();
    state.receipt.release();
    await context.unrouteAll({ behavior: "wait" });
    await context.close();
  }
}

// Hold the actual HTTP response until the UI has navigated. A fixed sleep
// would pass on a fast machine even if selection still waited for the quote.
function holdResponse() {
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  return { ready, release };
}

async function verifyGuestFavorites(page, state) {
  state.guest = true;
  const rankings = page.locator(".broker-rankings");
  const add = rankings.getByRole("button", { name: "삼성전자 관심종목 추가" });
  const remove = rankings.getByRole("button", { name: "삼성전자 관심종목 제거" });
  await page.goto(origin + "/", { waitUntil: "domcontentloaded" });
  await add.click();
  await remove.waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await remove.click();
  await add.waitFor();
  assert.equal(state.orders.length, 0);
}

async function verifySelection(page, state) {
  const isMobile = page.viewportSize().width === mobile.width;
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  const open = async stock => {
    const [request] = await Promise.all([
      page.waitForRequest(req => {
        const url = new URL(req.url());
        return url.pathname === "/api/trading/quote" && url.searchParams.get("symbol") === stock.symbol;
      }),
      page.locator(".broker-rankings").getByRole("button", { name: stock.name + " 상세 보기" }).click(),
    ]);
    await page.locator(".view-detail .instrument-identity").filter({ hasText: stock.symbol }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("symbol"), stock.symbol);
    return request;
  };
  const price = page.locator(".instrument-quote strong");
  state.quote = { symbol: "005930", fail: true, ...holdResponse() };
  await open(stocks[0]);
  assert.equal(await price.innerText(), "—", "A ranking price cannot stand in for the missing quote");
  const ticket = page.locator("#order-ticket");
  const limit = ticket.getByRole("spinbutton", { name: /희망 가격/ });
  if (!isMobile) {
    assert(await ticket.locator(".submit").isDisabled());
    await ticket.getByLabel("가상주문 방식").selectOption("LIMIT");
    assert.equal(await limit.getAttribute("step"), "1", "A pending KRW quote must retain won-denominated inputs");
    assert.match(await ticket.locator(".input-money").innerText(), /₩/);
    await limit.fill("71000");
  }
  state.quote.release();
  const retry = page.getByRole("button", { name: "시세 다시 조회", exact: true });
  await retry.waitFor();
  state.quote = null;
  await retry.press("Enter");
  await price.filter({ hasText: "72,000" }).waitFor();
  await retry.waitFor({ state: "hidden" });
  if (!isMobile) assert.equal(await limit.inputValue(), "71000", "Quote recovery must preserve a typed limit");

  await page.goBack();
  state.quote = { symbol: "000660", ...holdResponse() };
  const late = await open(stocks[1]);
  await page.goBack();
  await page.locator(".broker-rankings").getByRole("button", { name: "삼성전자 상세 보기" }).click();
  await price.filter({ hasText: "72,000" }).waitFor();
  if (isMobile) await page.locator(".mobile-ticket-trigger").click();
  const quantity = page.getByLabel("주문 수량", { exact: true });
  await quantity.fill("3");
  state.quote.release();
  const response = await late.response();
  if (response) await response.finished();
  else assert(late.failure(), "A superseded request may be canceled");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(new URL(page.url()).searchParams.get("symbol"), "005930");
  assert.match(await price.innerText(), /72,000/);
  assert.match(await ticket.locator(".order-stock").innerText(), /005930/);
  assert.equal(await quantity.inputValue(), "3");
  assert.equal(state.orders.length, 0);
}

async function assertUnlocked(page, initialOverflow) {
  await page.waitForFunction(initial => document.body.style.overflow === initial, initialOverflow);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.mouse.move(140, 110);
  await page.mouse.wheel(0, 360);
  await page.waitForFunction(() => window.scrollY > 0);
}

async function verifyStaleShortcut(page, state) {
  await page.goto(origin + "/?view=detail&market=KR&exchange=KRX&symbol=005930", { waitUntil: "domcontentloaded" });
  const ticket = page.locator("#order-ticket");
  const quantity = ticket.getByLabel("주문 수량", { exact: true });
  await quantity.fill("2");
  const adjust = ticket.getByRole("button", {name: "1주로 수정"});
  await adjust.waitFor();
  state.balance = holdResponse();
  // Advance wall time without firing timers, as in a suspended tab.
  await page.evaluate(() => {
    const now = Date.now;
    Date.now = () => now() + 31_000;
  });
  await adjust.press("Enter");
  assert.equal(await quantity.inputValue(), "2", "An expired balance cannot set quantity");
  const ratio = ticket.getByRole("button", {name: "100%", exact: true});
  await page.waitForFunction(() => !document.querySelector("#order-ticket .quick-quantity button:enabled"));
  assert(await adjust.isHidden());
  state.balance.release();
  await adjust.waitFor();
  await ratio.click();
  assert.equal(await quantity.inputValue(), "1");
  assert.equal(state.orders.length, 0);
}

async function verifyTicket(page, state) {
  const isMobile = page.viewportSize().width === mobile.width;
  state.failPortfolio = state.failProfile = true;
  await page.goto(origin + "/?view=detail&market=KR&exchange=KRX&symbol=005930", { waitUntil: "domcontentloaded" });
  await page.locator(".instrument-quote strong").filter({ hasText: "72,000" }).waitFor();
  const initialOverflow = await page.evaluate(() => document.body.style.overflow);
  const ticket = page.locator("#order-ticket");
  const trigger = page.locator(".mobile-ticket-trigger");
  if (isMobile) await trigger.click();
  const balanceRetry = ticket.getByRole("button", { name: "잔고 다시 확인", exact: true });
  await balanceRetry.waitFor();
  assert.equal(await ticket.getByRole("button", { name: /로그인/ }).count(), 0);
  assert(await ticket.locator(".submit").isDisabled());
  assert(await ticket.locator(".quick-quantity").isHidden());
  const quantity = ticket.getByLabel("주문 수량", { exact: true });
  await quantity.fill("2");
  assert(await ticket.locator(".buy-adjustment").isHidden());
  await quantity.press("Enter");
  await balanceRetry.focus();
  state.failPortfolio = false;
  await balanceRetry.press("Enter");
  const profileRetry = ticket.getByRole("button", { name: "계정 다시 확인", exact: true });
  await profileRetry.waitFor();
  assert(await ticket.locator(".submit").isDisabled());
  assert.equal(await quantity.inputValue(), "2");
  await quantity.press("Enter");
  assert(await page.locator(".order-confirm").isHidden());
  assert.equal(state.orders.length, 0);
  await profileRetry.focus();
  state.failProfile = false;
  await profileRetry.press("Enter");
  const review = ticket.getByRole("button", { name: "모의 매수 주문 확인", exact: true });
  await review.waitFor();
  assert.equal(await quantity.inputValue(), "2");
  const ratio = name => ticket.getByRole("button", { name, exact: true });
  assert(await ratio("25%").isDisabled(), "25% of one share cannot round up to one");
  const estimate = ticket.locator(".estimate");
  assert.match(await estimate.innerText(), /참고 가격\s*₩72,000\s*×\s*2주/);
  assert.match(await estimate.innerText(), /₩144,000/);
  const adjust = ticket.getByRole("button", {name: "1주로 수정"});
  await adjust.waitFor();
  if (process.env.STOCKPILOT_TICKET_SHOTS) {
    await ticket.screenshot({path: `${process.env.STOCKPILOT_TICKET_SHOTS}/ticket-${page.viewportSize().width}.png`});
  }
  await adjust.click();
  assert.equal(await quantity.inputValue(), "1");
  assert(await quantity.evaluate(el => document.activeElement === el));
  assert(await ticket.locator(".buy-adjustment").isHidden());
  assert(await page.locator(".order-confirm").isHidden());
  assert.equal(state.orders.length, 0);
  const method = ticket.getByLabel("가상주문 방식");
  await method.selectOption("LIMIT");
  const limit = ticket.getByRole("spinbutton", {name: /희망 가격/});
  await limit.fill("95000");
  assert.match(await estimate.innerText(), /희망 가격\s*₩95,000\s*×\s*1주/);
  assert.match(await ticket.locator(".buy-adjustment").innerText(), /1주 미만/);
  assert.equal(await ticket.locator(".buy-adjustment button").count(), 0);
  await limit.fill("");
  assert.equal(await estimate.locator("b").innerText(), "—");
  assert(await ticket.locator(".quick-quantity button:enabled").count() === 0);
  await method.selectOption("MARKET");
  await quantity.fill("2");
  await ratio("100%").click();
  assert.equal(await quantity.inputValue(), "1");
  const confirmation = page.getByRole("dialog", { name: "주문 내용을 확인해 주세요" });
  if (isMobile) {
    await page.setViewportSize(desktop);
    await page.locator('#order-ticket[role="dialog"]').waitFor({ state: "detached" });
    assert(await ticket.isVisible());
    await assertUnlocked(page, initialOverflow);
    await quantity.focus();
    await page.setViewportSize(mobile);
    await page.waitForFunction(() => document.activeElement?.matches(".mobile-ticket-trigger"));
    await trigger.press("Enter");
    assert.equal(await quantity.inputValue(), "1");
    await review.click();
    await confirmation.waitFor();
    await page.setViewportSize(desktop);
    await page.locator('#order-ticket[role="dialog"]').waitFor({ state: "detached" });
    assert(await confirmation.isVisible());
    assert.equal(await page.evaluate(() => document.body.style.overflow), "hidden");
    await page.keyboard.press("Escape");
    await confirmation.waitFor({ state: "hidden" });
    await assertUnlocked(page, initialOverflow);
    await page.setViewportSize(mobile);
    await trigger.click();
  }
  await review.click();
  await confirmation.waitFor();
  const checks = confirmation.getByRole("checkbox");
  assert.equal(await checks.count(), 4);
  for (const check of await checks.all()) if (await check.isEnabled()) await check.check();
  assert.equal(state.orders.length, 0);
  const [order] = await Promise.all([
    page.waitForRequest(req => req.method() === "POST" && new URL(req.url()).pathname === "/api/trading/orders"),
    confirmation.getByRole("button", { name: "가상매수 확정" }).click(),
  ]);
  const pending = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("stockpilot_pending_order_v1")));
  const key = order.headers()["idempotency-key"];
  assert(key);
  assert.deepEqual(await pending(), { key, owner: profile.coders_id }, "Persist only the key and verified owner");
  state.inFlight = isMobile;
  state.receipt.release();
  if (isMobile) {
    const check = page.getByRole("button", { name: "처리 결과 조회" });
    await check.waitFor();
    assert.equal((await pending()).key, key, "A truncated in-flight reply cannot release the order key");
    await check.click();
  }
  await page.getByRole("region", { name: "최근 주문 처리 결과" }).getByText("모의 매수 체결").waitFor();
  assert.equal(await pending(), null);
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await assertUnlocked(page, initialOverflow);
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].key, key);
  assert.deepEqual(state.orders[0].body, {
    symbol: "005930", market: "KR", exchange: "KRX", side: "BUY", orderType: "MARKET",
    quantity: 1, limitPrice: null, triggerPrice: null,
  });
  state.wrongId = true;
  const open = page.getByRole("button", { name: "이 주문 상세" });
  await open.press("Enter");
  const detail = page.getByRole("dialog", { name: "주문 상세 기록" });
  await detail.getByRole("alert").waitFor();
  assert.equal(await detail.locator(".history-row").count(), 0, "Same suffix is not an identity");
  state.wrongId = false;
  state.empty = true;
  const retry = detail.getByRole("button", { name: "다시 조회" });
  await retry.click();
  await detail.getByText(/해당 주문을 찾지 못했어요/).waitFor();
  state.empty = false;
  await retry.click();
  await detail.getByText(filled.id).waitFor();
  assert.match(await detail.innerText(), /72,010\.8/);
  assert(!page.url().includes(filled.id));
  await page.evaluate(() => document.documentElement.dataset.private = "true");
  assert(await detail.getByText(filled.id).isHidden());
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.textContent === "이 주문 상세");
  state.expired = true;
  await open.click();
  await page.locator(".account-expired").waitFor();
  assert.equal(await page.locator(".release-order-result,.history-row").count(), 0);
  assert.equal(state.orders.length, 1);
}

async function verifyChangedOwner(page, state) {
  state.mismatch = true;
  await page.goto(origin + "/?view=detail&market=KR&exchange=KRX&symbol=005930", { waitUntil: "domcontentloaded" });
  await page.locator(".account-expired").waitFor();
  assert.equal(await page.locator("#order-ticket,.private-value").count(), 0);
  assert.equal(state.orders.length, 0);
}

async function verifyRecovery(page, state) {
  state.preparing = true;
  await page.goto(origin + "/?view=detail&market=KR&exchange=KRX&symbol=005930", { waitUntil: "domcontentloaded" });
  const company = page.locator(".company-insight");
  await company.getByText("DART 기업 목록을 준비하고 있어요").waitFor();
  state.preparing = false;
  await company.getByRole("button", { name: "다시 불러오기" }).click();
  await company.getByText("DART 기업정보가 아직 없어요").waitFor();
  const receipt = page.locator(".release-order-result");
  const submit = async () => {
    const ticket = page.locator("#order-ticket");
    await ticket.getByLabel("주문 수량", { exact: true }).fill("1");
    await ticket.getByRole("button", { name: "모의 매수 주문 확인", exact: true }).click();
    const confirm = page.locator(".order-confirm");
    for (const box of await confirm.getByRole("checkbox").all()) if (await box.isEnabled()) await box.check();
    const send = confirm.getByRole("button", { name: "가상매수 확정" });
    await send.evaluate(button => { button.click(); button.click(); });
    await confirm.waitFor({ state: "hidden" });
  };
  state.receipt.release();
  state.reject = "STALE_MARKET_DATA";
  await submit();
  await receipt.getByText(/시세를 다시 조회/).waitFor();
  const before = state.quotes;
  const refresh = page.getByRole("button", { name: "시세 다시 조회" });
  await refresh.click();
  await refresh.waitFor({ state: "hidden" });
  assert.equal(state.quotes, before + 1);
  state.reject = "INSUFFICIENT_CASH";
  await submit();
  await receipt.getByText(/잔액을 확인/).waitFor();
  assert.equal(state.orders.length, 2);
  state.reject = null;
  state.orders = [];
  state.lost = state.notFound = true;
  await submit();
  const lookup = receipt.getByRole("button", { name: "처리 결과 조회" });
  await lookup.click();
  await receipt.getByText(/아직 저장된 결과/).waitFor();
  await page.reload({ waitUntil: "domcontentloaded" });
  await lookup.waitFor();
  assert.equal(await receipt.getByText("원래 주문 다시 보내기").count(), 0);
  state.notFound = false;
  await lookup.click();
  await receipt.getByText("모의 매수 체결").waitFor();
  assert.equal(state.orders.length, 1, "Repeated clicks and response loss must not duplicate a submission");
}

try {
  await verify(desktop, verifyStaleShortcut);
  await verify(desktop, verifySelection);
  await verify(mobile, verifySelection);
  await verify(mobile, verifyTicket);
  await verify(desktop, verifyTicket);
  await verify(mobile, verifyGuestFavorites);
  await verify(desktop, verifyChangedOwner);
  await verify(desktop, verifyRecovery);
} finally {
  await browser.close();
}
