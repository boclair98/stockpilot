// Run against preview-functional.mjs with UPGRADE_FIXTURE=1.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL ?? "";
assert(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && new URL(origin).origin === origin);
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const routes = [
  "/", "/?view=detail&market=KR&exchange=KRX&symbol=005930", "/#favorite-board-title",
  "/#holdings", "/#decision-review", "/stocks", "/compare", "/growth", "/learn",
  "/practice", "/league", "/lounge", "/account-tools", "/notifications", "/profile",
  "/guide", "/pricing", "/support", "/terms", "/privacy", "/account-deletion",
  "/operations", "/operations/personal", "/operations/workers", "/offline.html", "/404.html",
];
const output = process.env.STOCKPILOT_CAPTURE_DIR;
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.STOCKPILOT_BROWSER_EXECUTABLE });
const failures = [];
async function check(route, width, dark, largeText) {
  const page = await browser.newPage({ viewport: { width, height: width < 700 ? 844 : 900 }, serviceWorkers: "block" });
  const label = [routes.indexOf(route), width, dark ? "dark" : "light", largeText ? "large" : "standard"].join("-");
  try {
    await page.route("**/*", r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
    await page.addInitScript(v => localStorage.setItem("stockpilot:display:v1", JSON.stringify(v)), { dark, largeText });
    const response = await page.goto(origin + route, { waitUntil: "domcontentloaded" });
    assert(response.ok());
    await page.locator("h1:visible, h2:visible").first().waitFor({ timeout: 6000 });
    const ready = {
      "/": ".ranked-row-values",
      "/#holdings": ".holding-basis small",
      "/#decision-review": ".history-row",
      "/#favorite-board-title": ".view-watch .company-board .company-open",
      "/stocks": ".market-directory",
    }[route];
    if (ready) await page.locator(ready).first().waitFor({ timeout: 10000 });
    await page.waitForLoadState("load");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(650);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    const errors = await page.evaluate(() => {
      const issues = [];
      if (document.documentElement.scrollWidth > innerWidth) issues.push("horizontal overflow");
      for (const [selector, min] of [[".holding-basis small", 13], [".pilot-hero h1 + p", 16], [".ranked-row-values", 8]]) {
        for (const el of document.querySelectorAll(selector)) {
          if (!el.getClientRects().length) continue;
          const style = getComputedStyle(el);
          const actual = parseFloat(selector === ".ranked-row-values" ? style.columnGap : style.fontSize);
          if (actual < min) { issues.push(selector + " " + actual + " < " + min); break; }
        }
      }
      return issues;
    });
    if (output) await page.screenshot({ path: join(output, label + ".png"), animations: "disabled" });
    if (errors.length) failures.push([label, route, ...errors]);
  } catch (error) {
    failures.push([label, route, error.message]);
  } finally {
    await page.close();
  }
}
try {
  const jobs = routes.flatMap(route => [[route, 390, true, false], [route, 1440, false, false]]);
  for (const route of routes.slice(0, 6)) jobs.push([route, 360, false, true], [route, 768, true, false]);
  const count = jobs.length;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (jobs.length) await check(...jobs.shift());
  }));
  console.log(count - failures.length, "of", count, "views passed");
  assert.deepEqual(failures, []);
} finally {
  await browser.close();
}
