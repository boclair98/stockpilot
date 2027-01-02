// The build joins the two ES modules in a single hash-authorized document.
export function isMarketWorker(scriptURL, origin) {
  const url = new URL(scriptURL);
  return url.origin === origin && url.pathname === "/firebase-messaging-sw.js";
}

export function mount(market) {
  const $ = id => document.getElementById(id);
  const dialog = document.querySelector("dialog");
  const key = "stockpilot:synthetic-tab:v1";
  const won = value => value.toLocaleString("ko-KR") + "원";
  const signed = n => (n > 0 ? "+" : "") + won(n);
  const tone = n => n > 0 ? "up" : n < 0 ? "down" : "";
  const sideName = side => side === "buy" ? "매수" : "매도";
  const holding = item => book.held[item.code];
  const current = item => market.price(item.code, state.step);
  const codeFromURL = () => market.stock(location.hash.slice(1));
  const initial = market.stocks[0];

  const controller = navigator.serviceWorker?.controller;
  const knownWorker = !controller || isMarketWorker(controller.scriptURL, location.origin);
  if (!knownWorker || window.top !== window.self) {
    $("fallback").textContent = "이 주소에서는 체험판을 분리할 수 없어요. 체험판 전용 주소에서 열어 주세요.";
    return;
  }
  let state = market.empty();
  let book = market.replay(state);
  let selected = codeFromURL() || initial;
  let side = "buy";
  let historyOpen = false;
  let pending = null;
  let saved = null;
  let storage = "tab";
  let dark = matchMedia("(prefers-color-scheme: dark)").matches;

  function restore() {
    try {
      saved = sessionStorage.getItem(key);
      if (saved === null) {
        sessionStorage.setItem(key, JSON.stringify(state));
        saved = sessionStorage.getItem(key);
      }
    } catch {
      storage = "memory";
      return;
    }
    try {
      const candidate = JSON.parse(saved);
      const restored = market.replay(candidate);
      // Only fields reconstructed by replay may cross the storage boundary.
      const orders = restored.fills.map(({id, step, code, qty, side}) => ({id, step, code, qty, side}));
      state = { v: 1, step: candidate.step, orders };
      book = restored;
      if (typeof candidate.dark === "boolean") dark = candidate.dark;
    } catch {
      storage = "damaged";
    }
  }

  function announce(text) { $("notice").textContent = text; }
  function fail(text, target = "notice") {
    $(target).textContent = text;
    $(target).focus();
    return false;
  }
  function persist(next, reset = false, target = "notice") {
    const updated = market.replay(next);
    if (storage === "tab" || (reset && storage === "damaged")) {
      const value = JSON.stringify({ ...next, dark });
      try {
        if (sessionStorage.getItem(key) !== saved) {
          return fail("다른 화면에서 체험 기록이 바뀌었어요. 새로고침 후 다시 확인해 주세요.", target);
        }
        sessionStorage.setItem(key, value);
        saved = value;
        storage = "tab";
      } catch {
        return fail("저장하지 못해 변경하지 않았어요. 이 탭의 저장 권한과 공간을 확인하고 다시 시도해 주세요.", target);
      }
    }
    state = next;
    book = updated;
    return true;
  }

  function showTheme() {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    $("theme").setAttribute("aria-pressed", String(dark));
  }
  function showStorage() {
    const info = storage === "tab"
      ? "이 탭에만 저장해요. 새로고침해도 이어지고, 다시 시작하면 체험 거래가 지워져요."
      : storage === "damaged"
        ? "이전 체험 기록을 읽지 못했어요. 지금은 임시 체험으로, 새로고침하면 사라져요. 다시 시작하면 이전 기록을 지우고 저장을 다시 켜요."
        : "저장할 수 없어 임시로 체험해요. 새로고침하거나 나가면 기록이 사라져요.";
    $("storage").textContent = info;
    if (storage !== "tab") announce(info);
  }

  const art = [
    '<path d="M5 19 27 6 17 27 14 20 22 12 12 18Z"/>',
    '<path d="M16 4 19 12 28 16 19 19 16 28 13 19 4 16 13 12Z"/>',
    '<path d="M20 5a12 12 0 1 0 7 17A13 13 0 0 1 20 5"/>',
    '<path d="M16 22C3 22 5 10 5 10q11 0 11 12M17 25Q15 6 28 6 29 23 17 25"/>',
  ];
  function showSymbols() {
    for (const item of market.stocks) {
      const unit = current(item);
      const change = unit - market.price(item.code, state.step - 1);
      const el = $(item.code);
      el.setAttribute("aria-pressed", String(selected === item));
      el.innerHTML = `<svg class="mark" width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">${art[item.icon - 1]}</svg>
        <span>${item.name}</span><b>${won(unit)}</b>
        <small class="${tone(change)}">${change > 0 ? "+" : ""}${(change * 100 / (unit - change)).toFixed(2)}%</small>`;
    }
  }
  function showChart() {
    const unit = current(selected);
    const delta = unit - market.price(selected.code, state.step - 1);
    $("instrument").textContent = selected.name;
    $("subject").textContent = selected.name;
    $("orderPrice").textContent = "가상 " + market.clock(state.step) + " · 1주당 " + won(unit);
    $("price").textContent = won(unit);
    $("change").textContent = "5분 전보다 " + signed(delta);
    $("change").className = tone(delta);
    const tape = selected.tape.slice(state.step, state.step + 13);
    const clocks = tape.map((_, i) => market.clock(state.step - 12 + i));
    const bottom = Math.min(...tape) - 100;
    const spread = Math.ceil((Math.max(...tape) + 100 - bottom) / 200) * 200;
    const y = n => 96 - 92 * (n - bottom) / spread;
    const points = tape.map((n, i) => (1 + i * 8.15) + "," + y(n)).join(" ");
    const ticks = Array.from({ length: 5 }, (_, i) => won(bottom + (4 - i) * spread / 4));
    $("plot").innerHTML = `<div class="graph">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="${selected.name} 가상 시세, ${clocks[0]} ${won(tape[0])}에서 ${clocks[12]} ${won(unit)}">
        <defs><linearGradient id="mist" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".22"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/></linearGradient></defs>
        <path d="M0 4H100 M0 27H100 M0 50H100 M0 73H100 M0 96H100" stroke="var(--line)" vector-effect="non-scaling-stroke" fill="none"/>
        <polygon points="1,100 ${points} 98.8,100" fill="url(#mist)"/>
        <polyline points="${points}" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
        <path d="M98.8 ${y(unit)}h.001" stroke="currentColor" stroke-width="9" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
      </svg></div><div class="axis">${ticks.map(n => "<span>"+n+"</span>").join("")}</div>
      <div class="times">${[0,4,8,12].map(i => "<span>"+clocks[i]+"</span>").join("")}</div>`;
    $("points").innerHTML = tape.map((n,i) => `<div>${clocks[i]} <b>${won(n)}</b></div>`).join("");
  }

  function showTicket(afterFill = false) {
    const max = market.capacity(book, selected.code, side, state.step);
    const emptySale = side === "sell" && max === 0;
    $("quantityControls").hidden = emptySale;
    $("emptySale").hidden = !emptySale;
    $("qty").disabled = emptySale;
    if (emptySale) $("qty").value = "0";
    const raw = $("qty").value;
    const qty = /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : 0;
    $("buy").setAttribute("aria-pressed", String(side === "buy"));
    $("sell").setAttribute("aria-pressed", String(side === "sell"));
    $("max").textContent = "최대 " + max + "주";
    $("max").disabled = !max;
    $("minus").disabled = qty <= 1;
    $("plus").disabled = qty >= max;
    $("cash").textContent = won(book.cash);
    $("amountLabel").textContent = "예상 " + sideName(side) + " 금액";
    $("amount").textContent = qty && qty <= max ? won(current(selected) * qty) : "—";
    $("review").textContent = "모의 " + sideName(side) + " 확인";
    if (emptySale) {
      $("review").disabled = true;
      $("issue").textContent = "";
      $("qty").setAttribute("aria-invalid", "false");
      return;
    }
    let issue = "";
    try { market.prepare(state, selected.code, side, raw); }
    catch (e) { issue = e.message; }
    $("issue").textContent = afterFill ? "" : issue;
    $("qty").setAttribute("aria-invalid", String(!afterFill && Boolean(issue)));
    $("review").disabled = Boolean(issue);
  }
  function renderLedger() {
    const gain = book.total - market.capital;
    let prior;
    const last = state.orders.at(-1);
    $("guide").textContent = !last ? "가상 100만 원으로 모의 매수해 보세요."
      : !book.value ? "체결 기록에서 거래를 돌아보세요."
      : state.step === market.last ? "마지막 가격으로 모의 매도할 수 있어요."
      : "5분씩 진행하며 손익을 살펴보세요.";
    const justBought = last?.side === "buy" && last.step === state.step;
    const held = holding(selected);
    $("tick").hidden = !book.value || state.step === market.last;
    $("tick").textContent = justBought ? "5분 진행하고 손익 보기 →" : "5분 더 진행";
    $("prepareSale").hidden = !held || (justBought && state.step !== market.last) || state.orders.length >= market.limit;
    $("prepareSale").textContent = selected.name + " 모의 매도 준비";
    $("progress").textContent = "";
    if (state.step && last) {
      const previous = market.replay({ ...state, step:state.step - 1,
        orders:state.orders.filter(order => order.step < state.step) });
      const delta = book.total - previous.total;
      $("progress").innerHTML = `<span>가상 ${market.clock(state.step - 1)} → ${market.clock(state.step)}</span>
        <span>5분간 자산 변화 <b class="${tone(delta)}">${signed(delta)}</b></span>`;
      prior = previous.total;
    }
    $("totals").innerHTML = `<div>총 가상 자산<strong>${won(book.total)}</strong></div>
      <div>시작 대비 손익<strong class="${tone(gain)}">${signed(gain)}</strong></div>
      <div>보유 평가액<strong>${won(book.value)}</strong></div>
      <div>가상 현금<strong>${won(book.cash)}</strong></div>`;
    if (prior !== undefined) {
      $("totals").children[0].append("직전 " + won(prior));
      $("totals").children[1].append("직전 " + signed(prior - market.capital));
    }
    $("assets").setAttribute("aria-pressed", String(!historyOpen));
    $("history").setAttribute("aria-pressed", String(historyOpen));
    $("history").textContent = "체결 기록 " + book.fills.length;
    const rows = historyOpen
      ? [...book.fills].reverse().map(f => `<li><span><b>${market.stock(f.code).name}</b><small>가상 ${market.clock(f.step)} · ${sideName(f.side)} 체결</small></span>
          <span><b>${won(f.cost)}</b><small>${f.qty}주 × ${won(f.unit)}</small></span></li>`)
      : market.stocks.filter(holding).map(s => `<li><button data-code="${s.code}">${s.name} ↗</button>
          <span><b>${won(holding(s) * current(s))}</b><small>${holding(s)}주 × ${won(current(s))}</small></span></li>`);
    $("rows").innerHTML = rows.length ? "<ul>" + rows.join("") + "</ul>"
      : "<p>" + (historyOpen ? "아직 체결된 주문이 없어요." : "모의 매수를 하면 보유 종목이 여기에 표시돼요.") + "</p>";
  }

  function render(afterFill = false) {
    const end = state.step === market.last;
    $("moment").textContent = "가상 " + market.clock(state.step) + (end ? " · 종료" : "");
    $("advance").disabled = end;
    $("advance").textContent = end ? "진행 완료" : "5분 진행 →";
    showTheme();
    showSymbols();
    showChart();
    showTicket(afterFill);
    renderLedger();
    showStorage();
  }
  function clearOrder() {
    $("qty").value = "1";
    $("receipt").textContent = "";
    $("points").parentElement.open = false;
    announce("");
  }
  function select(item) {
    pending = null;
    dialog.close();
    selected = item || initial;
    clearOrder();
    render();
    if (!item) announce("체험판에 없는 종목이라 첫 종목을 열었어요.");
  }
  function choose(item) {
    history.replaceState(null, "", "#" + item.code);
    select(item);
  }
  for (const s of market.stocks) {
    const button = document.createElement("button");
    button.id = s.code;
    button.onclick = () => choose(s);
    $("symbols").append(button);
  }
  window.addEventListener("hashchange", () => select(location.hash ? codeFromURL() : initial));
  window.addEventListener("pagehide", () => {
    pending = null;
    dialog.close();
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    state = market.empty();
    book = market.replay(state);
    historyOpen = false;
    if (storage !== "memory") {
      storage = "tab";
      restore();
    }
    select(codeFromURL() || initial);
  });
  $("theme").onclick = () => {
    dark = !dark;
    showTheme();
    persist(state);
  };
  function reveal(id) {
    $(id).focus({ preventScroll:true });
    const ledger = document.querySelector(".ledger");
    ledger.scrollIntoView({ block:ledger.offsetHeight > innerHeight ? "start" : "center" });
  }
  $("prepareSale").onclick = () => {
    $("sell").click();
    $("jump").click();
  };
  $("tick").onclick = $("advance").onclick = () => {
    if (dialog.open || state.step === market.last) return;
    if (persist(market.advance(state))) {
      announce("");
      $("receipt").textContent = "";
      render();
      if (state.step === market.last) {
        announce("마지막 가상 시각이에요. 이 가격으로 거래하거나 다시 시작할 수 있어요.");
        if (!book.value) $("reset").focus();
      }
      if (book.value) reveal("progress");
    }
  };
  $("jump").onclick = () => {
    document.querySelector(".ticket").scrollIntoView({ block: "start" });
    if ($("qty").disabled) {
      $("switchBuy").focus({ preventScroll:true });
      return;
    }
    $("qty").focus({ preventScroll: true });
    $("qty").select();
  };
  $("switchBuy").onclick = () => {
    side = "buy";
    $("qty").value = "1";
    showTicket();
    $("jump").click();
  };
  function editOrder() {
    $("receipt").textContent = "";
    showTicket();
  }
  for (const id of ["buy","sell"]) {
    $(id).onclick = () => {
      side = id;
      $("qty").value = "1";
      editOrder();
    };
  }
  $("qty").oninput = editOrder;
  $("qty").onkeydown = event => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    if (!event.repeat) $("review").click();
  };
  for (const id of ["minus","plus","max"]) {
    $(id).onclick = () => {
      const value = Number($("qty").value);
      $("qty").value = String(id === "max" ? market.capacity(book, selected.code, side, state.step)
        : !Number.isSafeInteger(value) || value < 1 ? 1 : value + (id === "plus" ? 1 : -1));
      editOrder();
    };
  }
  $("assets").onclick = () => { historyOpen = false; renderLedger(); };
  $("history").onclick = () => { historyOpen = true; renderLedger(); };
  $("rows").onclick = event => {
    const item = market.stock(event.target.dataset.code);
    if (item) { choose(item); $(item.code).focus(); }
  };
  function ask(title, description, action, intent) {
    if (dialog.open) return;
    pending = intent;
    $("heading").textContent = title;
    $("explain").textContent = description;
    $("confirm").textContent = action;
    dialog.showModal();
  }
  $("review").onclick = () => {
    $("receipt").textContent = "";
    try {
      const order = market.prepare(state, selected.code, side, $("qty").value);
      ask(selected.name + " " + order.qty + "주 모의 " + sideName(side),
        "테스트용 가상 시세 · 가상 " + market.clock(order.step) + "\n1주당 " + won(order.unit) +
        " × " + order.qty + "주\n총 " + won(order.unit * order.qty) + "에 즉시 체결돼요.",
        "모의 " + sideName(side) + " 확정", order);
    } catch (e) { fail(e.message, "receipt"); }
  };
  $("reset").onclick = () => ask("다시 시작할까요?",
    "이 탭의 체험 거래와 보유 종목을 지우고 가상 10시, 현금 100만 원부터 시작해요. 일반 계좌와 다른 탭은 바뀌지 않아요.",
    "초기화", "reset");
  $("cancel").onclick = () => { pending = null; dialog.close(); };
  dialog.oncancel = () => { pending = null; };
  $("confirm").onclick = () => {
    const intent = pending;
    if (!intent || !dialog.open) return;
    pending = null;
    dialog.close();
    if (intent === "reset") {
      if (!persist(market.empty(), true)) return;
      historyOpen = false;
      side = "buy";
      choose(initial);
      announce(storage === "memory" ? "임시 체험을 다시 시작했어요. 새로고침하면 사라져요." : "가상 현금 100만 원으로 다시 시작했어요.");
      $(initial.code).focus();
      return;
    }
    try {
      if (intent.code !== selected.code || intent.side !== side || Number($("qty").value) !== intent.qty) {
        throw Error("주문 내용이 바뀌었어요. 다시 확인해 주세요.");
      }
      if (!persist(market.commit(state, intent), false, "receipt")) return;
      historyOpen = true;
      $("qty").value = "1";
      announce("");
      render(true);
      $("receipt").textContent = "가상 " + market.clock(intent.step) + " · " + selected.name + " " +
        intent.qty + "주 " + sideName(side) + " 체결 · " + won(intent.unit * intent.qty);
      reveal("receipt");
    } catch (e) { fail(e.message, "receipt"); }
  };
  restore();
  render();
  if (location.hash && !codeFromURL()) announce("체험판에 없는 종목이라 첫 종목을 열었어요.");
  $("fallback").hidden = true;
  $("workspace").hidden = false;
}
