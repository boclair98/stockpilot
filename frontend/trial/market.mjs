// The tape is fictional. Integer won, whole shares, no fees or settlement delay.
export const market = (() => {
  const capital = 1_000_000;
  const last = 48;
  const limit = 200;
  const stocks = [
    ["T01", "구름항로", 24800, 12, 1],
    ["T02", "별숲연구소", 38200, 47, 2],
    ["T03", "달빛공방", 15600, 94, 3],
    ["T04", "새벽정원", 52100, 21, 4],
  ].map(([code, name, start, seed, icon]) => {
    const tape = [start];
    // Twelve intervals precede the first tradable point.
    for (let i = 0; i < last + 12; i++) {
      seed = (seed * 71 + 37) % 997;
      tape.push(tape[i] + (seed % 21 - 10) * 50);
    }
    return { code, name, icon, tape };
  });
  const stock = code => stocks.find(s => s.code === code);
  const price = (code, step) => stock(code).tape[step + 12];
  function clock(step) {
    const minutes = 600 + step * 5;
    return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, "0")).join(":");
  }

  function empty() {
    return { v: 1, step: 0, orders: [] };
  }

  function capacity(book, code, side, step) {
    return side === "buy" ? Math.floor(book.cash / price(code, step)) : book.held[code];
  }

  function replay(state) {
    if (state?.v !== 1 || !Number.isInteger(state.step) || state.step < 0 || state.step > last ||
        !Array.isArray(state.orders) || state.orders.length > limit) throw Error("체험 기록 형식 오류");
    const book = {
      cash: capital, held: Object.fromEntries(stocks.map(s => [s.code, 0])),
      fills: [], value: 0, total: 0,
    };
    let previous = 0;
    for (const [i, trade] of state.orders.entries()) {
      const { id, code, side, qty, step } = trade;
      if (id !== i + 1 || !stock(code) || !["buy", "sell"].includes(side) ||
          !Number.isInteger(step) || step < previous || step > state.step ||
          !Number.isSafeInteger(qty) || qty < 1 || qty > capacity(book, code, side, step)) {
        throw Error("체험 거래 내역 오류");
      }
      const unit = price(code, step);
      const shares = side === "buy" ? qty : -qty;
      book.cash -= shares * unit;
      book.held[code] += shares;
      book.fills.push({ id, code, side, step, qty, unit, cost: unit * qty });
      previous = step;
    }
    for (const s of stocks) book.value += book.held[s.code] * price(s.code, state.step);
    book.total = book.cash + book.value;
    return book;
  }

  function prepare(state, code, side, input) {
    if (state.orders.length >= limit) throw Error("체결 200건을 채웠어요. 기록을 확인하고 다시 시작해 주세요.");
    if (!stock(code) || !["buy","sell"].includes(side)) throw Error("체험 종목과 주문 방향을 확인해 주세요.");
    if (!/^[1-9][0-9]{0,8}$/.test(input)) throw Error("수량은 1주부터 정수로 입력해 주세요.");
    const qty = Number(input);
    const available = capacity(replay(state), code, side, state.step);
    if (qty > available) {
      if (!available) throw Error(side === "sell" ? "보유한 주식이 없어요. 먼저 모의 매수해 주세요." : "가상 현금이 부족해요. 보유 주식을 팔거나 다시 시작해 주세요.");
      throw Error("지금은 최대 " + available + "주까지 가능해요.");
    }
    return Object.freeze({ base: state, code, side, qty, step: state.step, unit: price(code, state.step) });
  }

  function commit(state, intent) {
    if (!intent || intent.base !== state || intent.step !== state.step ||
        intent.unit !== price(intent.code, state.step)) throw Error("시세나 거래가 바뀌었어요. 다시 확인해 주세요.");
    const { code, side, qty, step } = intent;
    const order = { id: state.orders.length + 1, code, side, qty, step };
    const next = { ...state, orders: [...state.orders, order] };
    replay(next);
    return next;
  }
  function advance(state) {
    if (state.step >= last) throw Error("마지막 시각이에요.");
    return { ...state, step: state.step + 1 };
  }
  return { capital, last, limit, stocks, stock, price, clock, empty, capacity, replay, prepare, commit, advance };
})();
