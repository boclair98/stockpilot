/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS verification runner. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

const filename = path.resolve(__dirname, "../lib/practice-prediction.ts");
const code = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const helpers = {};
vm.runInNewContext(code, { exports: helpers }, { filename });
const { directionOf, summarizePredictions } = helpers;

test("direction compares raw closes even when the displayed change rounds to zero", () => {
  assert.equal(directionOf(1, 1 + Number.EPSILON), "up");
  assert.equal(directionOf(1 + Number.EPSILON, 1), "down");
  assert.equal(directionOf(42.75, 42.75), "flat");
});

test("either close must be a finite positive number without coercion", () => {
  for (const bad of [0, -1, NaN, Infinity, -Infinity, "100", null, undefined]) {
    assert.equal(directionOf(bad, 100), null);
    assert.equal(directionOf(100, bad), null);
  }
});

test("a partial session scores only valid predictions across all three directions", () => {
  const records = Object.freeze([
    { close: 100, nextClose: 101, prediction: "up" },
    { close: 101, nextClose: 101, prediction: "flat" },
    { close: 101, nextClose: 99, prediction: "down" },
    { close: 99, nextClose: 98, prediction: "flat" },
    { close: 98, nextClose: 99, prediction: null },
    { close: 99, nextClose: NaN, prediction: "down" },
    { close: 0, nextClose: 100, prediction: "up" },
  ].map(Object.freeze));
  assert.deepEqual({ ...summarizePredictions(records) }, {
    correct: 3, incorrect: 1, skipped: 1, invalid: 2, attempted: 4, accuracy: 75,
  });
});

test("no attempts yields null accuracy, distinct from a missed prediction", () => {
  const empty = { correct: 0, incorrect: 0, skipped: 0, invalid: 0, attempted: 0, accuracy: null };
  assert.deepEqual({ ...summarizePredictions([]) }, empty);
  const unscored = [
    { close: 10, nextClose: 10, prediction: null },
    { close: 10, nextClose: Infinity, prediction: "up" },
  ];
  assert.deepEqual({ ...summarizePredictions(unscored) }, { ...empty, skipped: 1, invalid: 1 });
  assert.equal(summarizePredictions([{ close: 10, nextClose: 10, prediction: "down" }]).accuracy, 0);
});

test("accuracy rounds the scored fraction to the nearest whole percent", () => {
  const hit = { close: 1, nextClose: 1 + Number.EPSILON, prediction: "up" };
  const miss = { close: 5, nextClose: 4, prediction: "up" };
  assert.equal(summarizePredictions([hit, miss, miss]).accuracy, 33);
  assert.equal(summarizePredictions([hit, hit, miss]).accuracy, 67);
  assert.equal(summarizePredictions([hit, ...Array(7).fill(miss)]).accuracy, 13);
});
