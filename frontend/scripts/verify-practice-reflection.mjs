// Browser-level, read-only contract test. Requires a local static StockPilot build.
// STOCKPILOT_VERIFY_URL=http://127.0.0.1:<port> node scripts/verify-practice-reflection.mjs
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL || "";
assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && new URL(origin).origin === origin, "Use a loopback preview");
const output = process.argv.find(arg => arg.startsWith("--screenshots="))?.slice("--screenshots=".length);
if (output) await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({ executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE, args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
const closes = [9780, 9780, 9890, 9850, 9880, 10000, 10100, 10200, 10100, 10000, 12500, 10000, 10000];
const dates = ["02","03","04","05","06","09","10","11","12","13","16","17","18"].map(day => "2026-11-" + day);
const journalText = "제품 발표 뒤 움직임을 하루 더 지켜본다.";
const waitForFit = async (page, label) => {
  const size = await page.evaluate(() => [document.documentElement.clientWidth, Math.max(document.body.scrollWidth, document.documentElement.scrollWidth)]);
  assert(size[1] <= size[0] + 1, label + ": horizontal overflow " + size.join("/"));
};

// Regression check for the theme's solid text surfaces, not a full accessibility audit.
async function checkContrast(element, minimum, label) {
  const ratio = await element.evaluate(node => {
    const ctx = document.createElement("canvas").getContext("2d",{willReadFrequently:true});
    const ancestors = [];
    for (let el = node; el; el = el.parentElement) ancestors.unshift(el);
    const paint = color => { ctx.fillStyle = color; ctx.fillRect(0,0,1,1); };
    const luminance = () => {
      const [r,g,b] = [...ctx.getImageData(0,0,1,1).data].slice(0,3).map(n => { const v = n/255; return v<=0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4; });
      return r*0.2126 + g*0.7152 + b*0.0722;
    };
    paint("white"); ancestors.forEach(el => paint(getComputedStyle(el).backgroundColor));
    const background = luminance(); paint(getComputedStyle(node).color);
    const foreground = luminance();
    return (Math.max(background,foreground)+0.05)/(Math.min(background,foreground)+0.05);
  });
  assert(ratio >= minimum, label+": expected contrast ≥"+minimum+", measured "+ratio.toFixed(2));
  return ratio.toFixed(2);
}

async function run(width, height, theme) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme, locale: "ko-KR", reducedMotion: "reduce", serviceWorkers: "block" });
  let skAttempt = 0;
  const writes = [], errors = [];
  try {
    await context.addInitScript(dark => localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark, compact: false, privateMode: false })), theme === "dark");
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", route => {
      const req = route.request(), url = new URL(req.url());
      if (!["GET","HEAD"].includes(req.method())) { writes.push(req.method()); return route.abort(); }
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/api/features/history") {
        const symbol = url.searchParams.get("symbol"), market = url.searchParams.get("market"), exchange = url.searchParams.get("exchange");
        if (symbol === "000660" && ++skAttempt === 1) return route.fulfill({ status: 503, json: { detail: "격리 시험: 재시도 필요" } });
        const prices = symbol === "AAPL" ? [125.25,100.20] : symbol === "000660" ? [81000] : symbol === "TSLA" ? [] : closes;
        const items = prices.map((close,i) => ({ date: dates[i], close, open: close, low: close, high: close, volume: 125 }));
        return route.fulfill({ json: { symbol, market, exchange, currency: market === "US" ? "USD" : "KRW", items } });
      }
      if (url.pathname.startsWith("/api/")) return route.fulfill({ status: 401, json: {} });
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(30000);
    page.on("pageerror", e => errors.push(e.message));
    const snap = async (label, element) => {
      if (!output) return;
      await page.evaluate(() => document.fonts.ready);
      if (element) await element.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(output, label + "-" + width + "-" + theme + ".png"), animations:"disabled" });
    };
    await page.goto(origin + "/practice", { waitUntil:"commit" });
    if (width === 320) await page.addStyleTag({content:"html { font-size: 125% }"});
    const field = page.getByRole("textbox",{name:/판단 메모/}), next = page.getByRole("button",{name:/다음 거래일 공개/});
    const rows = page.locator(".replay-review ol > li");
    const choices = page.locator(".replay-prediction");
    const pick = name => choices.getByRole("button", { name, exact: true });
    const score = page.locator(".prediction-score");
    const misses = page.locator(".prediction-filters").getByRole("button", { name:/빗나감/ });
    const day = page.locator(".replay-head time");
    const balance = page.locator(".replay-balance");
    const buy = page.getByRole("button",{name:"연습 매수",exact:true});
    const sell = page.getByRole("button",{name:"연습 매도",exact:true});
    await field.waitFor();
    assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
    assert.equal(await day.getAttribute("datetime"), dates[9]);
    const line = page.locator(".replay-chart polyline");
    const prices = page.locator(".replay-prices");
    const priceRows = prices.locator("tbody tr");
    assert.equal(await priceRows.count(),10);
    assert.doesNotMatch(await prices.textContent(), /12,500|2026-11-16/);
    await prices.locator("summary").press("Enter");
    assert.match(await priceRows.first().innerText(),/2026-11-13\s*₩10,000/);
    await prices.locator("summary").press("Enter");
    assert.equal((await line.getAttribute("points")).trim().split(/\s+/).length,10,"Chart may only draw revealed sessions");
    assert.equal(await rows.count(),0);
    assert.equal(await page.getByText("0.00%", {exact:true}).getAttribute("class"), "flat", "Flat return should not be marked as gain/loss");
    assert.doesNotMatch(await page.locator("main").innerText(), /12,500|25\.00%/);
    const before = await balance.innerText();
    await waitForFit(page, "entry");
    assert.equal(await page.locator(".global-display-controls").count(),0,"Floating controls may not cover the replay");
    const top = page.locator(".practice-topbar");
    const mobileMenu = page.locator(".investor-mobile-nav");
    const more = mobileMenu.getByRole("button", { name: "더보기", exact: true });
    const usesMobileMenu = width < 1024;
    if (usesMobileMenu) await more.press("Enter");
    const viewSettings = usesMobileMenu ? page.getByRole("dialog", { name: "더보기" }) : top;
    const themeButton = mode => viewSettings.getByRole("button", { name: usesMobileMenu && mode === "light" ? "라이트 모드" : "다크 모드", exact: true });
    await themeButton(theme === "dark" ? "light" : "dark").press("Space");
    await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme === "dark" ? "light" : "dark");
    await themeButton(theme).press("Space");
    await page.waitForFunction(expected => document.documentElement.dataset.theme === expected, theme);
    if (usesMobileMenu) {
      await page.keyboard.press("Escape");
      await viewSettings.waitFor({ state: "hidden" });
      assert(await more.evaluate(el => document.activeElement === el), "Closing settings must restore focus");
    }
    const headerClips = await top.evaluate(header => {
      const bounds = header.getBoundingClientRect();
      const boxes = [...header.querySelectorAll("a,button")].map(el=>el.getBoundingClientRect()).filter(r=>r.width>0 && r.height>0);
      return boxes.some((r,i)=>r.left<bounds.left-1 || r.right>bounds.right+1 ||
        boxes.slice(i+1).some(q=>Math.min(q.right,r.right)-Math.max(q.left,r.left)>1 && Math.min(q.bottom,r.bottom)-Math.max(q.top,r.top)>1));
    });
    assert(!headerClips, "Header action overlaps or clips");
    await snap("practice-entry");
    const ratios = [
      await checkContrast(page.locator(".replay-result strong.flat"),3,"Neutral account return"),
      await checkContrast(page.locator(".replay-result > span"),4.5,"Account total caption"),
      await checkContrast(page.locator(".replay-chart > span"),4.5,"Historical chart disclosure"),
    ];
    const jump = page.getByRole("link",{name:"판단 노트로"});
    if (width < 900) {
      await jump.focus();
      await page.keyboard.press("Enter");
      assert.equal(new URL(page.url()).hash,"#replay-review-title");
    }
    assert.equal(await score.count(),0);
    await pick("상승").press("Space");
    assert.equal(await pick("상승").getAttribute("aria-pressed"), "true");
    await pick("상승").press("Space");
    assert.equal(await choices.locator("[aria-pressed=true]").count(), 0);
    await pick("보합").click();
    await pick("하락").click();
    assert.deepEqual(await choices.locator("[aria-pressed=true]").allTextContents(), ["하락"]);
    assert.doesNotMatch(await page.locator("main").innerText(), /12,500|25\.00%|2026-11-16/);
    assert(await choices.locator("button").evaluateAll(buttons=>buttons.every(b=>{
      const rect=b.getBoundingClientRect();
      return rect.height>=44 && rect.width>=44 && rect.right<=document.documentElement.clientWidth;
    })));
    await checkContrast(pick("하락"),4.5,"Selected direction");
    await pick("하락").press("Tab");
    await page.waitForFunction(() => {
      const field = document.querySelector("#practice-note");
      const rect = field.getBoundingClientRect();
      return field === document.activeElement && rect.top >= 0 &&
        rect.bottom <= (document.querySelector(".investor-mobile-nav")?.getBoundingClientRect().top || innerHeight);
    });
    await field.fill(journalText);
    await snap("prediction",choices);
    await next.focus();
    await page.keyboard.press("Enter");
    await rows.first().waitFor();
    assert.equal(await day.getAttribute("datetime"), dates[10]);
    assert.equal((await line.getAttribute("points")).trim().split(/\s+/).length,11);
    assert.equal(await priceRows.count(),11);
    assert.match(await priceRows.first().textContent(), /2026-11-16₩12,500/);
    assert.equal(await rows.count(),1);
    await page.waitForFunction(()=>document.activeElement?.classList.contains("prediction-report"));
    assert.match(await rows.first().innerText(),/빗나감\s*예상 하락\s*실제 상승/);
    assert.match(await score.innerText(),/0%/);
    assert.equal(await choices.locator("[aria-pressed=true]").count(), 0);
    await snap("prediction-result",score);
    const review = await rows.first().innerText();
    for (const token of [journalText,"거래 없이 관망","10,000","12,500","+25.00%"]) assert(review.includes(token), "Missing historical observation: "+token);
    for (const date of dates.slice(9,11)) assert(review.includes(date), "Missing visible date "+date);
    assert.equal(await field.inputValue(),"");
    assert.equal(await balance.innerText(), before, "Waiting is a decision, not a trade");
    await snap("practice-decision",rows.first());
    await next.click();
    assert.equal(await rows.count(),2);
    assert.match(await score.innerText(),/예측 1회 중 0회 적중 · 건너뜀 1회/);
    assert.match(await rows.first().innerText(),/건너뜀\s*실제 하락/);
    assert.equal(await rows.filter({hasText:journalText}).count(),1);
    assert.match(await rows.first().innerText(), /-20\.00%/);
    await waitForFit(page, "review");
    await snap("practice-review", rows.first());
    await pick("보합").press("Enter");
    await next.click();
    assert.equal(await rows.count(),3);
    assert.match(await rows.first().innerText(), /적중\s*예상 보합\s*실제 보합/);
    assert.match(await score.innerText(), /50%\s*예측 2회 중 1회 적중 · 건너뜀 1회/);
    assert.equal(await choices.count(),0);
    await snap("session-report",score);
    await misses.click();
    assert.equal(await rows.count(),1);
    assert((await rows.first().innerText()).includes(journalText));
    assert.match(await score.innerText(),/50%/);
    await waitForFit(page,"missed decisions");
    await snap("missed-only",rows.first());
    await page.getByRole("button",{name:"전체 3건"}).click();
    assert.equal(await rows.count(),3);
    await misses.click();
    assert(!(await next.count()) || await next.isDisabled());
    assert(await buy.isDisabled() && await sell.isDisabled(), "Final candle cannot accept new practice orders");
    await page.getByRole("button",{name:/처음부터 다시/}).click();
    await field.waitFor();
    await page.waitForFunction(() => {
      const head = document.querySelector(".replay-head");
      return head === document.activeElement && head.getBoundingClientRect().top >= 0;
    });
    assert.equal(await priceRows.count(),10);
    assert.equal(await rows.count(),0);
    assert.equal(await score.count(),0);
    assert.equal(await choices.locator("[aria-pressed=true]").count(),0);
    assert.equal(await day.getAttribute("datetime"),dates[9]);
    await page.getByRole("spinbutton",{name:/수량/}).fill("2");
    await page.getByRole("button",{name:"연습 매수", exact:true}).click();
    await page.getByRole("spinbutton",{name:/수량/}).fill("1");
    await page.getByRole("button",{name:"연습 매도", exact:true}).click();
    await field.fill(journalText);
    await next.click();
    await rows.first().waitFor();
    const sameDay = await rows.first().innerText();
    assert.match(sameDay, /매수 2주/);
    assert.match(sameDay, /매도 1주/);
    assert.doesNotMatch(sameDay, /거래 없이 관망/);
    assert.match(await score.innerText(), /방향 적중률\s*—/);
    await misses.click();
    assert.equal(await rows.count(),0);
    await page.getByText("빗나간 예측이 없어요.").waitFor();
    await pick("상승").click();
    await field.fill("이 초안은 다른 종목으로 옮겨가지 않아야 해요.");
    await page.getByRole("button",{name:/Apple/}).click();
    await page.getByText(/125\.25/).first().waitFor();
    assert.equal(await field.inputValue(),"");
    assert.equal(await choices.locator("[aria-pressed=true]").count(),0);
    assert.equal(await score.count(),0);
    assert.equal(await rows.count(),0);
    await pick("하락").click();
    await next.click();
    await rows.first().waitFor();
    assert.match(await score.innerText(), /100%/);
    assert.equal(await misses.getAttribute("aria-pressed"), "false");
    assert.match(await rows.first().innerText(), /-20\.00%/);
    assert(!(await rows.first().innerText()).includes(journalText));
    await page.getByRole("button",{name:/SK하이닉스/}).click();
    await page.getByRole("main").getByRole("alert").waitFor();
    assert.equal(await field.count(),0);
    assert.equal(await score.count(),0);
    assert.equal(await choices.count(),0);
    assert.equal(await rows.count(),0);
    await page.getByRole("button",{name:/다시 불러오기/}).click();
    await page.getByText(/81,000/).first().waitFor();
    assert(!(await next.count()) || await next.isDisabled(), "One session date cannot reveal a successor");
    assert(await buy.isDisabled() && await sell.isDisabled(), "A single candle cannot settle a decision");
    assert.equal(await rows.count(),0);
    await page.getByRole("button",{name:/Tesla/}).click();
    await page.getByText(/과거 시세가 아직 없어요/).waitFor();
    assert.equal(await rows.count(),0);
    assert.equal(await next.count(),0);
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
    console.log(width+"×"+height+" "+theme+": prediction, skip, 50%, missed filter, reset, replay, 503 recovery and overflow passed; contrast ratios (return/caption/chart): "+ratios.join("/"));
  } finally { await context.close(); }
}

try {
  const failures = [];
  for (const [width,height] of [[320,740],[360,800],[390,844],[768,1024],[1440,900]])
    for (const theme of ["light","dark"]) {
      try { await run(width,height,theme); }
      catch (error) { failures.push(error); console.error(width+"×"+height+" "+theme+":", error.message); }
    }
  if (failures.length) throw new AggregateError(failures, failures.length+" replay scenario(s) failed");
} finally { await browser.close(); }
