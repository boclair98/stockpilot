// Read-only Playwright checks against preview-functional.mjs with UPGRADE_FIXTURE=1.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const base = process.env.STOCKPILOT_VERIFY_URL;
assert.match(base, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (output) await mkdir(output, { recursive:true });
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({
  executablePath:process.env.STOCKPILOT_BROWSER_EXECUTABLE || undefined,
  args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
});

async function verify(width, height, dark) {
  const context = await browser.newContext({
    viewport:{width,height}, hasTouch:width<768, locale:"ko-KR",
    reducedMotion:"reduce", serviceWorkers:"block",
  });
  const errors = [];
  const page = await context.newPage();
  page.on("pageerror", e => errors.push(e.message));
  await context.routeWebSocket("**/*", ws=>ws.close());
  await context.route("**/*", route => {
    const req = route.request();
    if (new URL(req.url()).origin !== base) return route.abort();
    if (!["GET","HEAD"].includes(req.method())) {
      errors.push(req.method());
      return route.abort();
    }
    return route.continue();
  });
  await context.addInitScript(theme=>{
    localStorage.setItem("stockpilot:display:v1",JSON.stringify({dark:theme,privateMode:false,compact:false}));
    localStorage.setItem("stockpilot_onboarding_v2","done");
  },dark);
  async function check(state) {
    const overflow = await page.evaluate(()=>document.documentElement.scrollWidth - innerWidth);
    assert(overflow <= 1, state + " overflow " + overflow);
    if (output) await page.screenshot({path:join(output, "fills-"+state+"-"+width+(dark?"-dark":"-light")+".png"),animations:"disabled"});
  }
  const summary = page.locator(".execution-summary");
  const rows = page.locator(".history-list li");
  const filter = page.getByRole("button",{name:/검색·필터/});
  async function search(query) {
    if (await filter.getAttribute("aria-expanded") !== "true") await filter.press("Enter");
    const field = page.locator(".history-query input");
    await field.fill(query);
    await field.press("Enter");
  }
  try {
    await page.goto(base+"/?release_case=normal#decision-review",{waitUntil:"domcontentloaded"});
    await summary.waitFor();
    assert.equal(await rows.count(),20);
    assert.match(await summary.innerText(),/₩/);
    await check("summary");
    const dollar = summary.getByRole("button",{name:"달러"});
    await dollar.press("Space");
    assert.match(await summary.locator("h3").innerText(),/달러 체결 요약/);
    assert.match(await page.locator(".history-scope").innerText(),/전체 시장 주문 20건/);
    assert.equal(await rows.count(),20, "The summary currency does not filter the order ledger");
    assert.match(await summary.innerText(),/US\$/);
    assert.doesNotMatch(await summary.innerText(),/₩/);
    const before = await summary.innerText();
    const more = page.locator(".history-more");
    await more.click();
    await rows.nth(39).waitFor();
    assert.notEqual(await summary.innerText(),before);
    await more.click();
    await rows.nth(42).waitFor();
    assert.equal(await rows.count(),43);
    assert(await more.isHidden());
    await page.evaluate(()=>document.documentElement.setAttribute("data-private","true"));
    assert(await summary.locator(".execution-mix").isHidden());
    assert(await summary.locator("dd").first().isHidden());
    await page.evaluate(()=>document.documentElement.removeAttribute("data-private"));
    await filter.press("Enter");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert(await filter.evaluate(el=>el===document.activeElement));
    await check("filters");
    if (width === 390 || width === 1440) {
      await search("없는종목000");
      await page.getByText("조건에 맞는 주문이 없어요").waitFor();
      assert(await summary.isHidden());
      await search("error");
      await page.locator(".history-error").waitFor();
      assert(await summary.isHidden());
      await search("slow");
      await page.locator(".history-scope").getByText(/불러오고/).waitFor();
      await search("삼성전자");
      await summary.waitFor();
      await page.waitForTimeout(1300);
      assert.match(await rows.first().innerText(),/삼성전자/);
      await search("expired");
      await page.locator(".account-expired [role=alert]").filter({hasText:/로그인 계정이 달라졌거나 만료됐어요/}).waitFor();
      assert.equal(await page.locator(".private-value").count(),0);
      assert(await summary.isHidden());
      assert.equal(await rows.count(),0);
    }
    assert.deepEqual(errors,[]);
    console.log("PASS",width,dark?"dark":"light","currencies, 20/40/43, private, keyboard, overflow");
  } finally {
    await context.close();
  }
}
try {
  for (const [w,h] of [[390,844],[1440,900],[360,800],[768,1024],[829,713],[320,720]]) {
    for (const dark of [true,false]) await verify(w,h,dark);
  }
} finally {
  await browser.close();
}
