// Loopback browser regression. The write and receipt lookup are intercepted locally,
// and no request reaches an account, database, or the live site.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL || "http://127.0.0.1:5190";
assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin), "Use a literal loopback fixture origin");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
});

const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (output) await mkdir(output, { recursive: true });

async function verify(lostResponse, width, height, theme) {
  const context = await browser.newContext({ viewport: { width, height }, locale: "ko-KR", colorScheme: theme, reducedMotion: "reduce", serviceWorkers: "block" });
  const receipts = [];
  const lookups = [];
  const unexpectedWrites = [];
  const receipt = { id: "00000000-0000-0000-0000-000000000031", currency: "KRW", status: "TRIGGERED", fillPrice: null };
  const respond = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  try {
    await context.addInitScript(dark => {
      localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark, compact:false, privateMode:false }));
      localStorage.setItem("stockpilot_onboarding_v2", "done");
    },theme==="dark");
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() === "POST" && url.pathname === "/api/trading/orders") {
        receipts.push({ key: req.headers()["idempotency-key"], body: req.postDataJSON() });
        return lostResponse ? respond(route, 503, { detail: "격리 검증: 응답 유실" }) : respond(route, 201, receipt);
      }
      if (req.method() === "GET" && url.pathname.startsWith("/api/trading/orders/request/")) {
        const key = decodeURIComponent(url.pathname.split("/").at(-1));
        lookups.push(key);
        return respond(route, key === receipts[0]?.key ? 200 : 404, receipt);
      }
      if (["GET", "HEAD"].includes(req.method())) return route.continue();
      unexpectedWrites.push(req.method() + " " + url.pathname);
      return route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + "/?release_case=normal");
    await page.locator(".broker-rankings").getByRole("button", { name: "삼성전자 상세 보기" }).first().click();
    await page.locator(".view-detail .instrument-quote strong").filter({ hasText: "72,000" }).waitFor();
    if (width < 1024) await page.locator(".mobile-ticket-trigger").click();
    await page.getByLabel("가상주문 방식").selectOption("STOP_LIMIT");
    await page.getByRole("spinbutton", { name: /감시 가격/ }).fill("71000");
    await page.getByRole("spinbutton", { name: /희망 가격/ }).fill("71000");
    const review = page.getByRole("button", { name: "모의 매수 주문 확인", exact: true });
    await review.click();
    const confirm = page.getByRole("dialog", { name: "주문 내용을 확인해 주세요" });
    await confirm.waitFor();
    const send = confirm.getByRole("button", { name: "가상매수 확정", exact: true });
    assert(await send.isDisabled(), "The confirmation action remains inactive before the required checks");
    const buttonBox = await send.boundingBox();
    assert(buttonBox && buttonBox.y >= 0 && buttonBox.y + buttonBox.height <= height && buttonBox.height >= 44,
      "Keep the confirm and edit actions in the initial viewport, outside the scrolling facts");
    assert(await confirm.getByText("감시 가격", {exact:true}).isVisible());
    assert(await confirm.getByText("희망 가격", {exact:true}).isVisible());
    assert(await confirm.getByText("표시된 기준 가격과 주문 방식을 확인했어요.", {exact:true}).isVisible());
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (output) await page.screenshot({ path:join(output,`order-review-${width}-${theme}.png`), animations:"disabled" });
    await page.keyboard.press("Escape");
    await confirm.waitFor({state:"hidden"});
    assert(await review.evaluate(button => button === document.activeElement), "Escape restores focus to the order review action");
    assert.equal(await page.getByRole("spinbutton", {name:/희망 가격/}).inputValue(), "71000");
    assert.equal(receipts.length, 0, "Opening and dismissing a review never submits an order");
    await review.press("Enter");
    const boxes = await confirm.getByRole("checkbox").all();
    assert.equal(boxes.length, 4);
    for (const box of boxes) await box.check();
    assert.equal(receipts.length, 0, "Safety checks alone never submit");
    await send.click();
    const result = page.getByRole("region", { name: "최근 주문 처리 결과" });
    if (lostResponse) {
      await result.getByText("주문 결과를 확인해 주세요", { exact: true }).waitFor();
      assert.equal(receipts.length, 1, "the client did not retry submission in the background");
      await result.getByRole("button", { name: "처리 결과 조회" }).click();
    }
    await result.getByText("모의주문 체결 대기", { exact: true }).waitFor();
    assert.match(await result.innerText(), /조건 충족 · 체결 대기/);
    assert.doesNotMatch(await result.innerText(), /체결됐어요|주문이 취소/);
    assert(await result.getByRole("link", { name: "매매 기록" }).isVisible());
    assert.equal(await result.getByRole("link", { name: "내 자산" }).count(), 0);
    assert.equal(await result.getByRole("button", { name: "처리 결과 조회" }).count(), 0);
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].body.orderType, "STOP_LIMIT");
    assert.equal(receipts[0].body.limitPrice, 71000);
    assert.equal(receipts[0].body.triggerPrice, 71000);
    assert(receipts[0].key, "idempotency key is present");
    assert.deepEqual(lookups, lostResponse ? [receipts[0].key] : []);
    assert.deepEqual(unexpectedWrites, []);
    assert.deepEqual(errors, []);
    console.log(`PASS ${width}×${height} ${theme}: ${lostResponse ? "lost acknowledgement recovered by original-key GET" : "accepted condition-limit order remains unfilled"}; no submission before confirmation`);
  } finally {
    await context.close();
  }
}

try {
  await verify(false, 360, 800, "light");
  await verify(true, 390, 844, "dark");
  await verify(false, 768, 1024, "dark");
  await verify(false, 1440, 900, "light");
} finally {
  await browser.close();
}
