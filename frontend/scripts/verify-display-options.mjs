// Opt-in, guest-only display checks. Use a loopback fixture or --production.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const production = process.argv.includes("--production");
const origin = production ? "https://stockpilot.coders.kr" : process.env.STOCKPILOT_VERIFY_URL;
if (!production) assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const output = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (output) await mkdir(output, { recursive: true });
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const browser = await chromium.launch();

async function verify(width, blocked = false) {
  const mobile = width < 1024;
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 844 : 900 },
    locale: "ko-KR", reducedMotion: "reduce", serviceWorkers: "block",
  });
  const errors = [];
  try {
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", route => {
      const request = route.request(), url = new URL(request.url());
      if (!["GET", "HEAD"].includes(request.method())) {
        if (url.origin === origin) errors.push(request.method() + " " + url.pathname);
        return route.abort();
      }
      if (url.origin !== origin || url.pathname.startsWith("/api/auth/")) return route.abort();
      return route.continue();
    });
    await context.addInitScript(blocked => {
      const key = "stockpilot:display:v1";
      if (blocked) {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          if (name === key && !window.storageRestored) throw new DOMException("Storage full", "QuotaExceededError");
          write.call(this, name, value);
        };
      } else if (!localStorage.getItem(key)) {
        localStorage.setItem(key, JSON.stringify({ dark: true, privateMode: true, compact: false }));
      }
    }, blocked);
    const page = await context.newPage();
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(production ? 30000 : 7000);
    const options = page.locator(".display-options:visible");
    const button = name => options.getByRole("button", { name, exact: true });
    const trigger = mobile ? page.locator(".investor-mobile-nav").getByRole("button", { name: "더보기" })
      : page.locator(".workspace-account-menu > summary");
    const row = page.locator(".ranked-list .rank-identity b").first();
    const font = () => row.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    async function check(theme, size) {
      await page.waitForFunction(({ theme, size }) => {
        const root = document.documentElement;
        const style = getComputedStyle(root);
        return root.dataset.theme === theme && root.dataset.text === size && style.colorScheme === theme &&
          style.fontSize === (size === "large" ? "18px" : "16px");
      }, { theme, size });
      await page.evaluate(() => document.fonts.ready);
      assert(await page.evaluate(() => {
        const root = document.documentElement;
        return root.scrollWidth <= root.clientWidth + 1;
      }), `${width}: page overflow`);
      if (!blocked) assert.equal(await page.locator("html").getAttribute("data-private"), "true");
    }
    async function capture(name) {
      if (!output || blocked) return;
      await page.screenshot({
        path: join(output, `${width}-${name}.png`), animations: "disabled",
        maskColor: name === "dark" ? "#1a2743" : "#e1e7f4",
        mask: [page.locator(".private-value:visible, .stockpilot-account-identity:visible, .replay-account:visible")],
      });
    }
    await page.goto(origin + (production ? "/" : "/?release_case=normal"), { waitUntil: "domcontentloaded" });
    await row.waitFor();
    await check("dark", "standard");
    const before = await font();
    await capture("dark");
    const shortcut = page.locator(".theme-shortcut");
    if (width >= 360) {
      await shortcut.press("Enter");
      await check("light", "standard");
      await capture("light");
    }
    await trigger.press("Enter");
    await button("라이트 모드").press("Space");
    await check("light", "standard");
    await button("큰 글자").press("Space");
    await check("light", "large");
    const large = await font();
    assert(large > before, `${width}: ranking label did not grow`);
    assert.equal(await button("큰 글자").getAttribute("aria-pressed"), "true");
    assert.equal(await options.locator(".theme-pair button[aria-pressed=true]").count(), 1);
    assert(await options.locator("button").evaluateAll(nodes => nodes.length === 5 && nodes.every(el => {
      const r = el.getBoundingClientRect();
      return r.width >= 44 && r.height >= 44 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    })), `${width}: settings clipped`);
    await capture("settings");
    if (blocked) {
      const second = await context.newPage();
      await second.goto(origin + "/guide");
      await second.evaluate(() => {
        window.storageRestored = true;
        localStorage.setItem("stockpilot:display:v1", JSON.stringify({ dark: true, privateMode: true }));
      });
      await page.waitForFunction(() => document.documentElement.dataset.private === "true");
      await page.evaluate(() => { window.storageRestored = true; });
      await second.close();
    }
    await button("다크 모드").press("Enter");
    await check("dark", "large");
    if (blocked) assert(await page.evaluate(() => JSON.parse(localStorage.getItem("stockpilot:display:v1")).privateMode));
    await button("라이트 모드").press("Enter");
    await page.keyboard.press("Escape");
    await options.waitFor({ state: "hidden" });
    await check("light", "large");
    await capture("large");
    if (!blocked) {
      await page.goto(origin + "/practice", { waitUntil: "domcontentloaded" });
      await page.locator(".replay-prediction").waitFor();
      await check("light", "large");
      await capture("practice");
      await page.goto(origin + "/guide", { waitUntil: "domcontentloaded" });
      await check("light", "large");
      await page.locator(".pilot-hero").waitFor();
      await capture("guide");
    }
    assert.deepEqual(errors, []);
    console.log(`${width}px: dark/light, ${before.toFixed(1)} → ${large.toFixed(1)}px, ${blocked ? "storage denied" : "preferences retained"}, writes/errors 0`);
  } finally {
    await context.close();
  }
}

try {
  for (const width of production ? [390, 1440] : [320, 360, 390, 768, 1024, 1200, 1440]) await verify(width);
  if (!production) await verify(390, true);
} finally {
  await browser.close();
}
