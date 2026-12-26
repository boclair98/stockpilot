// Loopback only. No real orders, clipboard, accounts, or external requests.
// Set STOCKPILOT_VERIFY_URL, STOCKPILOT_PLAYWRIGHT and optionally STOCKPILOT_BROWSER_EXECUTABLE.
// --before measures the same steps without asserting the new behavior on an old build.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && new URL(origin).origin === origin);
const option = name => process.argv.find(arg => arg.startsWith("--" + name + "="))?.split("=")[1];
const output = option("screenshots");
const before = process.argv.includes("--before");
const widths = (option("widths") || "320,360,390,430,768,1024,1366,1440").split(",").map(Number);
if (output) await mkdir(output, { recursive: true });

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const closes = [
  251000, 252500, 258000, 248000, 259000, 259000, 263000, 257000, 256000, 262000,
  248500, 263500, 254000, 267000, 259500, 266000, 266500, 252000, 247000, 248000,
  241000, 252000, 258000, 268000, 257500,
];
const dates = [];
for (let d = new Date("2026-11-02T00:00:00Z"); dates.length < closes.length; d.setUTCDate(d.getUTCDate() + 1)) {
  if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.push(d.toISOString().slice(0, 10));
}
function history(params) {
  const symbol = params.get("symbol");
  const us = params.get("market") === "US";
  return {
    symbol, exchange: params.get("exchange"), market: params.get("market"), currency: us ? "USD" : "KRW",
    source: "격리 시세", items: closes.map((price, i) => {
      const close = us ? price / 1000 : price;
      return { date: dates[i], close, open: close, high: close, low: close, volume: 100 };
    }),
  };
}

// Measure each visible text node over actual composited solid backgrounds.
// Intentionally reject transparent fonts, inherited opacity and invisible contrast.
async function contrasts(locator) {
  return locator.evaluate(root => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    function paint(color) { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); }
    function luminance() {
      const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3).map(n => {
        const v = n / 255;
        return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      });
      return r * .2126 + g * .7152 + b * .0722;
    }
    const measurements = [];
    for (const el of root.querySelectorAll("*")) {
      if (!el.getClientRects().length || !el.checkVisibility()) continue;
      const sample = [...el.childNodes].find(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
      if (!sample && el.tagName !== "INPUT") continue;
      const ancestors = [];
      for (let node = el; node; node = node.parentElement) ancestors.unshift(node);
      paint("#fff");
      let alpha = 1;
      for (const node of ancestors) {
        const style = getComputedStyle(node);
        paint(style.backgroundColor);
        alpha *= Number(style.opacity);
      }
      const bg = luminance();
      ctx.globalAlpha = alpha;
      paint(getComputedStyle(el).color);
      ctx.globalAlpha = 1;
      const fg = luminance();
      const ratio = (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
      measurements.push({ label: sample?.textContent.trim().slice(0, 20) || el.tagName, ratio });
    }
    return measurements.sort((a, b) => a.ratio - b.ratio);
  });
}

async function run(browser, width, dark) {
  const height = width === 320 ? 640 : width === 360 ? 800 : width === 768 ? 1024 : width < 768 ? 844 : 900;
  const tag = [width, dark ? "dark" : "light"].join("-");
  const context = await browser.newContext({ viewport: { width, height }, locale: "ko-KR", serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const errors = [], writes = [];
    const observations = { tag };
    let scenario = "normal";
    await context.addInitScript(dark => localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark })), dark);
    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort();
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) {
        writes.push(url.pathname);
        return route.abort();
      }
      if (url.pathname.endsWith("/api/features/history")) {
        const json = history(url.searchParams);
        if (scenario === "error") return route.fulfill({ status: 503, json: { detail: "격리 조회 오류" } });
        if (scenario === "empty") json.items.length = 0;
        if (scenario === "wrong") json.symbol = "OTHER";
        if (scenario === "slow") await new Promise(resolve => setTimeout(resolve, 450));
        return route.fulfill({ json });
      }
      return route.continue();
    });
    page.on("pageerror", error => errors.push(error.message));
    const snap = async (name, marker) => {
      if (!output || ![320, 390, 1440].includes(width)) return;
      const path = join(output, name + "-" + tag + ".png");
      // Capture the actual viewport. A full-height element image stitches fixed menus over its content.
      if (marker) await marker.evaluate((node, offset) => {
        window.scrollBy({ top: node.getBoundingClientRect().top - offset, behavior: "instant" });
      }, name === "receipt" ? 112 : 140);
      await page.screenshot({ path, animations: "disabled" });
    };
    async function fits(step) {
      const excess = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert(excess <= 1, tag + " " + step + " horizontal overflow " + excess);
    }
    const press = async (locator, key = "Enter") => { await locator.press(key); };
    await page.goto(origin + "/practice", { waitUntil: "domcontentloaded" });
    const practice = page.locator(".practice-app");
    await practice.locator(".replay-head time").waitFor();
    await snap("entry");
    const buy = practice.getByRole("button", { name: "연습 매수", exact: true });
    const sell = practice.getByRole("button", { name: "연습 매도", exact: true });
    const balances = practice.locator(".replay-balance");
    const tradeList = practice.locator(".replay-trades");
    const memo = practice.locator("#practice-note");
    const privateNote = "격리 시험 메모";
    await press(buy);
    await practice.locator(".replay-notice").waitFor();
    observations.noticePx = await practice.locator(".replay-notice").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    await memo.fill(privateNote);
    await press(practice.getByRole("button", { name: "다음 거래일 공개" }));
    await press(sell, "Space");
    assert.match(await balances.innerText(), /9,985,926/);
    const receipts = await tradeList.textContent();
    observations.exact = ["39.30", "37.275", "497", "9,985,926.425"].every(t => receipts.includes(t));
    await fits("receipt");
    await snap("receipt", practice.locator(".replay-notice"));
    await press(practice.getByRole("button", { name: /Apple/ }));
    await practice.locator(".replay-head strong").filter({ hasText: /\$/ }).waitFor();
    assert(!(await practice.textContent()).includes(privateNote));
    await press(practice.getByRole("button", { name: /삼성전자/ }));
    await practice.locator(".replay-head strong").filter({ hasText: /₩/ }).waitFor();
    observations.resumed = (await balances.innerText()).includes("9,985,926") && (await practice.textContent()).includes(privateNote);
    if (!before) {
      assert(observations.noticePx >= 14 && observations.exact && observations.resumed, JSON.stringify(observations));
      if ([390, 1440].includes(width)) {
        const mobile = width < 1024;
        if (mobile) await press(page.locator(".investor-mobile-nav").getByRole("button", { name: "더보기" }));
        const options = mobile ? page.getByRole("dialog", { name: "더보기" }) : practice.locator(".practice-topbar");
        await press(options.getByRole("button", { name: "금액 가리기", exact: true }));
        if (mobile) await page.keyboard.press("Escape");
        await practice.locator(".practice-private").waitFor();
        assert.doesNotMatch(await practice.textContent(), /9,985,926|37\.275|격리 시험 메모|매수 1주/);
        await press(practice.getByRole("button", { name: "금액 가리기 해제" }));
        assert.match(await balances.innerText(), /9,985,926/);
        await press(practice.getByRole("button", { name: /처음부터 다시/ }));
        assert.doesNotMatch(await practice.textContent(), /9,985,926|격리 시험 메모/);
        await press(practice.getByRole("button", { name: "이전 연습 복구" }));
        assert.match(await balances.innerText(), /9,985,926/);
      }
      if (width === 320) {
        await page.addStyleTag({ content: "html{font-size:125% !important}" });
        const down = practice.getByRole("button", { name: "하락", exact: true });
        await press(down);
        await press(down, "Tab");
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
        const safe = await memo.evaluate(el => document.activeElement === el &&
          el.getBoundingClientRect().bottom <= document.querySelector(".investor-mobile-nav").getBoundingClientRect().top);
        assert(safe, "Memo under mobile navigation at 125% text");
        await press(practice.getByRole("button", { name: /처음부터 다시/ }));
        await page.waitForFunction(() => {
          const box = document.querySelector(".replay-head time")?.getBoundingClientRect();
          return box && box.top > 0 && box.bottom < innerHeight;
        });
      }
    }

    await page.goto(origin + "/?view=detail&market=KR&exchange=KRX&symbol=005930", { waitUntil: "domcontentloaded" });
    const tab = page.getByRole("button", { name: "과거 연습", exact: true }).last();
    await tab.click();
    const panel = page.locator(".replay-studio");
    const opener = panel.locator(".replay-studio-head");
    await opener.scrollIntoViewIfNeeded();
    const wait = panel.getByRole("button", { name: /현금 대기/ });
    const reveal = panel.getByRole("button", { name: /선택 확정하고 결과 보기/ });
    const result = panel.locator(".replay-result");
    if (!before && width === 390) {
      scenario = "error";
      await press(opener);
      await panel.getByRole("alert").waitFor();
      const retry = panel.getByRole("button", { name: "다시 불러오기" });
      scenario = "empty";
      await press(retry);
      await panel.getByText(/최소 16거래일/).waitFor();
      scenario = "wrong";
      await press(retry);
      await panel.getByRole("alert").waitFor();
      scenario = "slow";
      await press(retry);
      await panel.getByRole("status").waitFor();
    } else await press(opener);
    await wait.waitFor();
    scenario = "normal";
    assert(!await result.count());
    assert.doesNotMatch(await panel.textContent(), /263,500|267,000/);
    await fits("decision");
    await snap("decision", panel.locator(".replay-checkpoint"));
    const prompts = await contrasts(panel);
    await press(wait, "Space");
    if (!before) {
      const input = panel.getByRole("spinbutton");
      await input.fill("-5");
      assert(await reveal.isDisabled());
      await input.fill("1000000");
      assert(await reveal.isEnabled());
    }
    await press(reveal);
    await result.waitFor();
    await fits("revealed");
    if (!before) {
      await page.waitForFunction(() => document.activeElement?.id === "strategy-title");
      assert(await panel.locator("#strategy-title").evaluate(el => {
        const box = el.getBoundingClientRect();
        return box.top >= 0 && el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), "A fixed menu obscures the focused result");
    }
    await snap("cash", before ? panel.locator(".replay-result-head") : null);
    const metrics = panel.locator(".replay-result-metrics b");
    observations.cash = await metrics.allTextContents();
    if (!before) {
      assert.equal(await panel.locator("input").count(), 0);
      assert.equal(await reveal.count(), 0);
      assert.deepEqual(observations.cash, ["0.00%", "0.00%", "0.00%"]);
      assert.equal(await panel.locator(".replay-result-rate b").textContent(), "0.00%");
      assert.match(await panel.locator(".replay-stock-move").innerText(), /-3\.02%/);
      await press(panel.locator(".replay-ledger summary"));
      assert.equal(await panel.locator(".replay-ledger tbody tr").count(), 11);
      await press(panel.locator(".replay-score summary"));
      await fits("daily rows");
    }
    const ratios = [...prompts, ...await contrasts(panel)].sort((a, b) => a.ratio - b.ratio);
    observations.minimum = Number(ratios[0].ratio.toFixed(2));
    if (!before) {
      assert(ratios[0].ratio >= 4.5, JSON.stringify(ratios.filter(r => r.ratio < 4.5).slice(0, 8)));
      await press(opener);
      await press(opener);
      assert.deepEqual(await metrics.allTextContents(), ["0.00%", "0.00%", "0.00%"]);
      await press(panel.getByRole("button", { name: "다른 시점" }));
      assert.equal(await result.count(), 0);
      assert(await reveal.isDisabled());
      await press(panel.getByRole("button", { name: /3회 분할/ }));
      await press(reveal);
      await result.waitFor();
      assert((await metrics.allTextContents()).some(value => value !== "0.00%"));
      if ([390, 1440].includes(width)) {
        await page.addStyleTag({ content: "html{font-size:200% !important}" });
        await fits("200% root text");
        await snap("large", panel.locator(".replay-comparison"));
        const wrapped = await panel.locator(".replay-comparison > div > span:last-child").evaluateAll(nodes => nodes.filter(el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length > 1;
        }).map(el => el.textContent));
        assert.deepEqual(wrapped, [], "Do not break the example valuations mid-amount at 200% text");
      }
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    console.log(JSON.stringify(observations));
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE });
try {
  for (const width of widths) for (const dark of [false, true]) await run(browser, width, dark);
} finally {
  await browser.close();
}
