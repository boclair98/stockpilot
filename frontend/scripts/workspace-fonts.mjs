import assert from "node:assert/strict";

// System families do not appear in document.fonts. Probe the shipped fallback
// separately so the check also works on a machine that has Toss installed.
export async function checkWorkspaceFonts(surface, { baseline = false, fontFallback = false } = {}) {
  const { families, fallbackStatus } = await surface.evaluate(async (element, blocked) => {
    const names = getComputedStyle(element).fontFamily.split(",").map(name => name.trim().replace(/["']/g, ""));
    const fallback = [...document.fonts].find(face => face.family.includes("StockPilot Pretendard"));
    if (fallback && !blocked) await fallback.load();
    return { families: names, fallbackStatus: fallback?.status };
  }, fontFallback);
  const expected = baseline
    ? ["StockPilot Pretendard"]
    : ["Toss Product Sans", "Toss Product Sans OTF", "StockPilot Pretendard"];
  assert.deepEqual(families.slice(0, expected.length), expected, "Unexpected workspace font priority");
  assert(fallbackStatus, "Bundled Pretendard must be registered");
  assert.equal(fallbackStatus === "loaded", !fontFallback, "Unexpected bundled font availability");
  return { font: families[0], fontReady: fallbackStatus === "loaded" };
}
