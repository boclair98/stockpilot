import test from "node:test";
import assert from "node:assert/strict";
import { market as m } from "./market.mjs";
import { isMarketWorker } from "./app.mjs";

test("Market worker versions are accepted only on the exact same-origin path", () => {
  const origin = "https://stockpilot.coders.kr";
  const path = "/firebase-messaging-sw.js";
  assert(isMarketWorker(origin + path, origin));
  assert(isMarketWorker(origin + path + "?v=20260920-1", origin));
  assert(!isMarketWorker("https://example.org" + path, origin));
  assert(!isMarketWorker(origin + path + ".other", origin));
  assert(!isMarketWorker(origin + "/another.js?v=" + path, origin));
});

const buy = (state, q = "1") => m.prepare(state, "T01", "buy", q);
test("All charts, trade prices and times have the same finite tape", () => {
  let state = m.empty();
  assert.equal(m.clock(0), "10:00");
  assert.equal(m.clock(-12), "09:00");
  assert.equal(m.clock(m.last), "14:00");
  for (let i = 0; i <= m.last; i++) {
    for (const stock of m.stocks) {
      const slice = stock.tape.slice(i, i + 13);
      assert.equal(slice.length, 13);
      assert(slice.every(n => Number.isSafeInteger(n) && n > 0));
      assert.equal(m.prepare(state, stock.code, "buy", "1").unit, slice.at(-1));
    }
    if (i < m.last) state = m.advance(state);
  }
  assert.throws(() => m.advance(state));
});

test("A confirmation cannot survive a fill, a clock change or a restart", () => {
  const current = m.empty();
  const order = buy(current);
  assert.throws(() => m.commit(m.advance(current), order));
  assert.throws(() => m.commit(m.empty(), order));
  const filled = m.commit(current, order);
  assert.throws(() => m.commit(filled, order));
  assert.throws(() => m.commit(current, {...order, unit: 1}));
  assert.equal(m.replay(filled).fills.length, 1);
});

test("Holdings, total value and cash reconcile before and after restoring partial sells", () => {
  let state = m.empty();
  state = m.commit(state, buy(state, "3"));
  state = m.commit(state, m.prepare(state, "T04", "buy", "2"));
  assert.equal(m.replay(state).total, m.capital);
  state = m.advance(state);
  const before = m.replay(state);
  assert.equal(before.total, m.capital + 3 * 400 - 2 * 350);
  state = m.commit(state, m.prepare(state, "T01", "sell", "2"));
  const book = m.replay(JSON.parse(JSON.stringify(state)));
  assert.equal(book.held.T01, 1);
  assert.equal(book.cash, before.cash + 2 * 24300);
  assert.equal(book.total, before.total);
  assert.throws(() => m.prepare(state, "T01", "sell", "2"));
});

test("Rejects invalid shares, excessive value and unknown symbols", () => {
  const s = m.empty();
  for (const q of ["", "0", "-1", "01", "1.1", "1e2", "NaN", " 2", "1".repeat(128), "42"]) {
    assert.throws(() => buy(s, q));
  }
  assert.throws(() => m.prepare(s, "005930", "buy", "1"));
  assert.throws(() => m.prepare(s, "T01", "sell", "1"));
  assert.equal(m.replay(m.commit(s, buy(s, "41"))).cash, 20100);
});

test("Cannot restore fabricated balances, duplicated, future or unordered fills", () => {
  const base = m.empty();
  const state = m.commit(base, buy(base));
  const first = state.orders[0];
  for (const patch of [{qty:0}, {qty:1.1}, {qty:45}, {qty:"1"}, {side:"sell"}, {step:1}, {id:9}, {code:"AAPL"}]) {
    assert.throws(() => m.replay({...state, orders:[{...first,...patch}]}));
  }
  assert.throws(() => m.replay({...state, orders:[first, first]}));
  assert.throws(() => m.replay({...state, step:1, orders:[{...first,step:1}, {...first,id:2}]}));
  assert.throws(() => m.replay({...state,v:2}));
  assert.equal(m.replay({...state,cash:0}).cash, m.capital - first.qty * 23900);
});

test("Bounded history stops at 200 actions without dropping early fills", () => {
  let s = m.empty();
  for (let i=0; i<100; i++) {
    s = m.commit(s,buy(s));
    s = m.commit(s,m.prepare(s,"T01","sell","1"));
  }
  assert.equal(m.replay(s).cash,m.capital);
  assert.throws(() => buy(s));
});
