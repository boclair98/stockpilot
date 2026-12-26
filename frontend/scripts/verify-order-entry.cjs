/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

function load(name) {
  const source = readFileSync(join(__dirname, "..", "lib", name + ".ts"), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, dependency => {
    assert(dependency.startsWith("./"));
    return load(dependency.slice(2));
  });
  return exports;
}
const { evaluateOrder } = load("order-ticket");
const { isOrderReceipt } = load("trading-validation");
const kr = {
  currency: "KRW", side: "BUY", kind: "LIMIT", quantity: "2",
  limitPrice: "100000", triggerPrice: "101000", quotePrice: 99500,
  fees: { commissionRate: 0.015, krSellTaxRate: 0.2 },
};
const us = { ...kr, currency: "USD", quantity: "1", quotePrice: 222.22, limitPrice: "345.67", triggerPrice: "350" };

for (const ticket of [kr, us]) {
  test(ticket.currency + " rejects invalid fields independently and never substitutes a quote", () => {
    const badTick = ticket === kr ? "99999.5" : "220.001";
    for (const value of ["", "0", "-5", "1e2", badTick, "100000000000000"]) {
      const invalid = evaluateOrder({ ...ticket, limitPrice: value });
      assert(invalid.errors.limit);
      assert.equal(invalid.estimate, null);
      for (const kind of ["STOP", "STOP_LIMIT"]) {
        const condition = evaluateOrder({ ...ticket, kind, triggerPrice: value });
        assert(condition.errors.trigger);
        assert.equal(condition.estimate, null);
      }
    }
    for (const quantity of ["", "-1", "0", "1.5", "10001", "1.0000000000000001"]) {
      for (const kind of ["MARKET", "LIMIT", "STOP", "STOP_LIMIT"]) {
        const invalid = evaluateOrder({ ...ticket, kind, quantity });
        assert(invalid.errors.quantity);
        assert.equal(invalid.estimate, null);
      }
    }
    const both = evaluateOrder({ ...ticket, limitPrice: "-5", quantity: "1.5" });
    assert(both.errors.limit && both.errors.quantity);
    assert.equal(both.estimate, null);
    assert.equal(evaluateOrder({ ...ticket, quotePrice: undefined }).estimate, null);
    assert.equal(evaluateOrder(ticket).estimate.unitPrice, Number(ticket.limitPrice));
    assert.equal(evaluateOrder({ ...ticket, kind: "MARKET", limitPrice: "0" }).estimate.unitPrice, ticket.quotePrice);
  });
}

test("gross amount, fee, tax and net use the correct side and currency", () => {
  assert.equal(evaluateOrder(kr).estimate.net, 200030);
  const sale = evaluateOrder({ ...kr, side: "SELL" }).estimate;
  assert.deepEqual([sale.gross, sale.fee, sale.tax, sale.net], [200000, 30, 400, 199570]);
  assert.equal(evaluateOrder({ ...us, side: "SELL" }).estimate.tax, 0);
  assert.equal(evaluateOrder({ ...us, fees: undefined }).estimate.net, null);
  assert.equal(evaluateOrder({ ...us, fees: { commissionRate: 0, krSellTaxRate: 0 } }).estimate.net, 345.67);
});

test("the only fractional order closes the unreserved holding exactly", () => {
  const fractional = { ...us, quantity: "0.125", availableToSell: 0.125 };
  assert.equal(evaluateOrder(fractional).estimate, null);
  assert.equal(evaluateOrder({ ...fractional, side: "SELL", quantity: "0.1" }).estimate, null);
  assert.equal(evaluateOrder({ ...fractional, side: "SELL" }).estimate.quantity, 0.125);
});

test("legacy receipt support and exact settlement reconciliation", () => {
  const data = { id: "fixture", status: "FILLED", side: "SELL", quantity: 2, currency: "KRW", fillPrice: 100000, executionGross: "200000" };
  const amounts = { gross: "200000.0000000000", costs: "430.0000", net: "199570" };
  assert(isOrderReceipt(data));
  assert(isOrderReceipt({ ...data, executionAmounts: amounts }));
  for (const net of ["0", "200430", "199569.9999999999", "??"]) {
    assert(!isOrderReceipt({ ...data, executionAmounts: { ...amounts, net } }));
  }
});
