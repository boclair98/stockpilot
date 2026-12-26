/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS verification harness. */
// Executes the production handlers and component with deterministic reads only.
// No production API, account, market data, or order mutation is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const options = {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX};
const terminalText = fs.readFileSync('components/TradingTerminal.tsx', 'utf8');
const terminal = ts.createSourceFile('TradingTerminal.tsx', terminalText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const all = [];
function visit(node) { all.push(node); ts.forEachChild(node, visit); }
visit(terminal);
function declaration(name) {
  const node = all.find(n => (ts.isVariableDeclaration(n) || ts.isFunctionDeclaration(n)) && n.name?.getText(terminal) === name);
  assert(node, `Missing production declaration: ${name}`);
  return node;
}
function execute(expression, context) {
  const source = `__result = (${typeof expression === 'string' ? expression : expression.getText(terminal)});`;
  vm.runInContext(ts.transpileModule(source, {compilerOptions: options}).outputText, context);
  return context.__result;
}
function effectContaining(name) {
  return all.find(n => ts.isCallExpression(n) && n.expression.getText(terminal) === 'useEffect' && n.arguments[0]?.getText(terminal).includes(`const ${name} =`)).arguments[0];
}
function attributeHandler(element, name) {
  return element.attributes.properties.find(p => p.name?.getText(terminal) === name).initializer.expression;
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const instrument = (symbol, market = 'KR') => ({id: `${market}:${market === 'KR' ? 'KRX' : 'NAS'}:${symbol}`, symbol, name: `종목 ${symbol}`, englishName: `Company ${symbol}`, market, exchange: market === 'KR' ? 'KRX' : 'NAS', currency: market === 'KR' ? 'KRW' : 'USD',asOf:'2026-10-27T00:00:00Z'});
const a = instrument('005930'), b = instrument('000660');

async function navigationTests() {
  const listeners = new Map(), reads = [], pushes = [], notices = [];
  const ctx = vm.createContext({
    URL, URLSearchParams, AbortController, Error, Set,
    useCallback: fn => fn, document: {getElementById: () => null},
    startDetailReads() {}, cancelDetailReads() {}, quoteAttempt: 0,
    selectedIdentity: {current: a.id}, selectionRequest: {current: 0}, searchRequest: {current: 0},
    orderPriceEdited: {current: {limit:true, trigger:true}},
    observedQuotes: {current: new Map()}, returnQuotePending:null, returnedToOrder:null,
    setReturnQuotePending(next){ctx.returnQuotePending=typeof next==='function'?next(ctx.returnQuotePending):next;},
    setReturnedToOrder(next){ctx.returnedToOrder=next;},
    selected: a.id, searchQuery: '', searchResults: [], searchMarket: 'ALL', composingSearch: {current: false}, searching: false, searchFailed: false,
    location: new URL('https://example.test/'),
    history: {pushState: (...args) => pushes.push(args)},
    window: {innerWidth: 390, matchMedia: () => ({matches:true}), addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name), scrollTo: () => {}},
    requestAnimationFrame: fn => fn(), rememberStock: () => {}, notify: message => notices.push(message),
    loadQuote: item => { const pending = deferred(); reads.push({item, ...pending}); return pending.promise; },
    quotes: [],
  });
  const quoteModule={exports:{}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('lib/quote-snapshots.ts','utf8'),{compilerOptions:options}).outputText,{exports:quoteModule.exports});
  ctx.mergeQuoteSnapshots=quoteModule.exports.mergeQuoteSnapshots;
  for (const name of ['ChosenInstrument','DetailTab','DetailFromWatch','Selected','Side','Kind','Quantity','LimitPrice','TriggerPrice','ProtectionQuantity','TakeProfitPrice','StopLossPrice','ConfirmingOrder','MobileOrderOpen','OrderSafetyChecks','Searching','Quotes','WorkspaceView','SearchQuery','SearchResults','SearchFailed','SearchMarket','SearchAttempt','QuoteReadError']) {
    const state = name[0].toLowerCase() + name.slice(1);
    ctx[`set${name}`] = next => { ctx[state] = typeof next === 'function' ? next(ctx[state]) : next; };
  }
  ctx.activateInstrument = execute(declaration('activateInstrument').initializer, ctx);
  ctx.readTerminalRoute = execute(declaration('readTerminalRoute'), ctx);
  const identity = {exports:{}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('lib/instrument-identity.ts','utf8'),{compilerOptions:options}).outputText, {exports:identity.exports});
  ctx.isInstrument = identity.exports.isInstrument;
  ctx.terminalDetailUrl = execute(declaration('terminalDetailUrl'), ctx);
  ctx.readInstrumentQuote = execute(declaration('readInstrumentQuote').initializer, ctx);
  ctx.chooseSearchResult = execute(declaration('chooseSearchResult'), ctx);
  ctx.activateInstrument(a.id, 100);
  const cleanup = execute(effectContaining('restoreInstrument'), ctx)();
  const pendingChoice = ctx.chooseSearchResult(b);
  assert.equal(ctx.selected, b.id, 'Open the selected instrument before a quote arrives');
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0][2].searchParams.get("symbol"), b.symbol);
  ctx.location = new URL(`https://example.test/?view=detail&symbol=${a.symbol}&market=KR&exchange=KRX`);
  listeners.get('popstate')();
  reads[0].resolve({...b, price: 200});
  await pendingChoice;
  assert.equal(ctx.selected, a.id, 'A late B response must not undo browser Back');
  assert.equal(pushes.length, 1, 'A late quote must not push a second history entry after Back');
  assert.equal(ctx.quotes.length, 0);
  reads[1].resolve({...a, price: 100});
  await flush();

  ctx.activateInstrument(b.id, 200);
  ctx.quantity = '91'; ctx.kind = 'LIMIT'; ctx.side = 'SELL'; ctx.confirmingOrder = true;
  ctx.protectionQuantity = '40'; ctx.takeProfitPrice = '700'; ctx.stopLossPrice = '3';
  listeners.get('popstate')();
  assert.equal(ctx.selected, a.id);
  assert.equal(ctx.quantity, '1'); assert.equal(ctx.kind, 'MARKET'); assert.equal(ctx.side, 'BUY');
  assert.equal(ctx.limitPrice, ''); assert.equal(ctx.triggerPrice, '');
  assert.equal(ctx.protectionQuantity, '1'); assert.equal(ctx.takeProfitPrice, ''); assert.equal(ctx.stopLossPrice, '');
  assert.equal(ctx.confirmingOrder, false); assert.equal(ctx.mobileOrderOpen, false);
  ctx.limitPrice = '123';
  reads[2].resolve({...a, price: 100});
  await flush();
  assert.equal(ctx.limitPrice, '123', 'A delayed quote cannot overwrite a price being typed');

  ctx.quantity = '7';
  ctx.location.hash = 'order-ticket';
  listeners.get('hashchange')();
  assert.equal(ctx.quantity, '7', 'Navigation inside the same instrument preserves the draft');
  assert.equal(ctx.mobileOrderOpen, true, 'Direct mobile order entry remains available');
  reads[3].resolve({...a, price: 101});
  await flush();
  assert.equal(ctx.limitPrice, '123');

  const input = all.find(n => ts.isJsxSelfClosingElement(n) && n.tagName.getText(terminal) === 'input' && n.attributes.getText(terminal).includes('id="market-instrument-query"'));
  const change = execute(attributeHandler(input, 'onChange'), ctx);
  const key = execute(attributeHandler(input, 'onKeyDown'), ctx);
  const selectedByEnter = [];
  ctx.chooseSearchResult = item => selectedByEnter.push(item);
  ctx.searchResults = [a];
  change({target: {value: 'SK'}});
  assert.equal(ctx.searchResults.length, 0, 'Typing invalidates old visible results immediately');
  assert.equal(ctx.searching, true);
  ctx.searchResults = [a]; // Even an interrupted old render cannot select a stale result while loading.
  const enter = composing => ({key: 'Enter', nativeEvent: {isComposing: composing}, preventDefault: () => {}});
  key(enter(false)); assert.equal(selectedByEnter.length, 0);
  ctx.searching = false;
  key(enter(true)); assert.equal(selectedByEnter.length, 0, 'Korean IME confirmation is not selection');
  ctx.composingSearch.current = true;
  key(enter(false)); assert.equal(selectedByEnter.length, 0, 'An active composition also guards Enter without the native flag');
  ctx.composingSearch.current = false;
  key(enter(false)); assert.equal(selectedByEnter[0].id, a.id);
  const marketButton = all.find(n => ts.isJsxOpeningElement(n) && n.tagName.getText(terminal) === 'button' && n.attributes.getText(terminal).includes('searchMarket === item'));
  const marketClick = execute(attributeHandler(marketButton, 'onClick'), ctx);
  ctx.item = 'ALL'; ctx.searchMarket = 'ALL'; ctx.searching = false;
  marketClick();
  assert.equal(ctx.searching, false, 'Clicking the active market does not start an endless loading state');
  ctx.location = new URL('https://example.test/?view=detail&symbol=BRK%2FB&market=US&exchange=NYS');
  listeners.get('popstate')();
  assert.equal(reads[4].item.symbol, 'BRK/B', 'A slash share-class ticker must not be silently rejected or normalized');
  assert.equal(reads[4].item.exchange, 'NYS');
  reads[4].resolve({...instrument('BRK/B','US'),exchange:'NYS',id:'US:NYS:BRK/B',price:500});
  await flush();
  assert.equal(ctx.selected, 'US:NYS:BRK/B');
  assert.equal(notices.length,0,'Successful navigation and canceled old reads must not show an error');
  ctx.location = new URL('https://example.test/?view=detail&symbol=ABR%2FD&market=US&exchange=NYS');
  listeners.get('popstate')();
  reads[5].reject(new Error('offline'));await flush();
  assert.equal(ctx.quoteReadError.id,'US:NYS:ABR/D','A failed detail read has a durable recoverable error, not an endless loading label');
  listeners.get('popstate')();
  assert.equal(ctx.quoteReadError,null,'Explicit read retry clears the old error without replaying an order');
  reads[6].resolve({...instrument('ABR/D','US'),exchange:'NYS',id:'US:NYS:ABR/D',price:20});await flush();
  assert.equal(ctx.quotes.some(q=>q.id==='US:NYS:ABR/D'),true);
  assert.equal(ctx.quoteReadError,null,'A successful retry leaves the quote header recovered');
  const usDetail = '?view=detail&symbol=AAPL&market=US&exchange=NAS';
  assert.equal(ctx.readTerminalRoute(usDetail,'#instrument-workspace').instrument.id,'US:NAS:AAPL');
  for (const [hash,view] of [['#holdings','ASSETS'],['#decision-review','RECORDS'],['#favorite-board-title','WATCH'],['#market-rankings','MARKET'],['#search-card','MARKET']]) {
    ctx.location = new URL('https://example.test/'+usDetail+hash);
    assert.equal(ctx.readTerminalRoute(ctx.location.search,hash).view,view);
    listeners.get('popstate')();
  }
  assert.equal(reads.length,7,'Returning to another workspace with stale detail parameters must not fetch an instrument');
  assert.equal(ctx.readTerminalRoute('?view=detail&symbol=NOT!','#order-ticket').view,'MARKET','Do not substitute a default company for a malformed order URL');
  cleanup();
  assert.equal(listeners.size, 0);
  assert.equal(notices.length, 0, 'A detail read failure is handled inline without a duplicate toast');
}

async function searchTests() {
  const timers = [], reads = [];
  const ctx = vm.createContext({
    AbortController, Error, searchQuery: '삼성', searchMarket: 'KR', searchComposing: true, searchRequest: {current: 0},
    searchResults: [], searchFailed: false, searching: true,
    window: {setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: () => {}},
    requestJson: (url, options) => { const pending = deferred(); reads.push({url, options, ...pending}); return pending.promise; },
    isInstrument: value => value && typeof value.id === 'string',
  });
  for (const name of ['SearchResults','SearchFailed','Searching','SearchCoverage']) {
    const state = name[0].toLowerCase() + name.slice(1);
    ctx[`set${name}`] = value => { ctx[state] = value; };
  }
  const searchEffect = all.find(n => ts.isCallExpression(n) && n.expression.getText(terminal) === 'useEffect' && n.arguments[1]?.getText(terminal).includes('searchAttempt')).arguments[0];
  const run = execute(searchEffect, ctx);
  run();
  assert.equal(timers.length, 0, 'An uncommitted composition does not schedule a read');
  ctx.searchComposing = false;
  const stopFirst = run(); const first = timers.shift()();
  ctx.searchRequest.current++; ctx.searchQuery = 'SK';
  stopFirst();
  const stopSecond = run(); const second = timers.shift()();
  reads[1].resolve({items: [b]}); await second;
  reads[0].resolve({items: [a]}); await first;
  assert.equal(ctx.searchResults[0].id, b.id, 'Late search responses cannot replace the current query');
  assert.equal(ctx.searchResults[0].englishName, b.englishName);
  assert.equal(reads[0].options.signal.aborted, true);
  stopSecond();
  const stopThird = run(); const third = timers.shift()();
  reads[2].reject(new Error('timeout')); await third;
  assert.equal(ctx.searchFailed, true); assert.equal(ctx.searching, false);
  stopThird();
  const stopFourth = run();const fourth = timers.shift()();
  reads[3].resolve({partial:true,items:[],total:0});await fourth;
  assert(ctx.searchFailed && ctx.searchCoverage.partial);stopFourth();
  const stopFifth = run();const fifth = timers.shift()();
  reads[4].resolve({partial:false,items:[a],total:80});await fifth;
  assert(!ctx.searchFailed && ctx.searchCoverage.total===80 && !ctx.searchCoverage.partial);stopFifth();
}

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
async function catalogTests() {
  const slots = [], refs = [], reads = [];
  let cursor = 0, refCursor = 0;
  const jsx = (type, props) => ({type, props});
  const exported = {};
  const context = {exports: exported, AbortController, URLSearchParams, Error, Set, require: name => {
    if (name === 'react') return {
      useState: initial => { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
      useRef: initial => { const index = refCursor++; return refs[index] ||= {current: initial}; },
      useEffect: () => {}, useCallback: fn => fn,
    };
    if (name === 'react/jsx-runtime') return {jsx, jsxs: jsx};
    if (name === '@/lib/instrument-identity') return {isInstrument: item => item && typeof item.id === 'string'};
    if (name === '@/lib/reliable-request') return {requestJson: (url, options) => { const pending = deferred(); reads.push({url, options, ...pending}); return pending.promise; }};
    return {default: 'StockRow', ChevronDown: 'icon', RefreshCw: 'icon'};
  }};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('components/FullMarketCatalog.tsx', 'utf8'), {compilerOptions: options}).outputText, context);
  const render = () => { cursor = 0; refCursor = 0; return nodes(exported.default({selectedId: '', savedIds: new Set(), onSelect: async () => {}, onSave: () => {}})); };
  const rows = tree => tree.filter(n => n.props?.stock);
  const page = (offset, market = 'KR') => ({items: Array.from({length: 20}, (_, index) => instrument(String(offset + index).padStart(6, '0'), market)), total: 100, hasMore: true, nextOffset: offset + 20, partial: false});
  render()[0].props.onToggle({currentTarget: {open: true}});
  reads[0].resolve(page(0)); await flush();
  let tree = render(); assert.equal(rows(tree).length, 20);
  const more = tree.find(n => n.props?.className === 'ranked-more');
  more.props.onClick(); more.props.onClick();
  assert.equal(reads.length, 2, 'Repeated More clicks are coalesced before the next render');
  reads[1].reject(new Error('잠시 연결할 수 없어요')); await flush();
  tree = render(); assert.equal(rows(tree).length, 20, 'Next-page errors retain loaded rows');
  const retry = tree.find(n => n.type === 'button' && n.props.children === '다음 종목 다시 조회');
  assert(retry); retry.props.onClick();
  assert.equal(new URL(reads[2].url, 'https://example.test').searchParams.get('offset'), '20');
  reads[2].resolve(page(20)); await flush();
  tree = render(); assert.equal(rows(tree).length, 40);
  tree.find(n => n.props?.className === 'ranked-more').props.onClick();
  tree = render();
  tree.find(n => n.type === 'button' && n.props.children === '미국').props.onClick();
  assert.equal(reads[3].options.signal.aborted, true);
  reads[4].resolve(page(0, 'US')); await flush();
  reads[3].resolve(page(40)); await flush();
  tree = render(); assert.equal(rows(tree).length, 20);
  assert(rows(tree).every(n => n.props.stock.market === 'US'), 'Old-market pages cannot leak into the new filter');
  tree.find(n => n.props?.className === 'ranked-more').props.onClick();
  reads[5].resolve(page(0, 'US')); await flush();
  tree = render();
  assert.equal(rows(tree).length, 20);
  assert(!tree.some(n => n.props?.className === 'ranked-more'), 'Changed page boundaries stop repeated duplicate requests');
  const refresh = tree.find(n => n.type === 'button' && n.props.children === '다시 조회');
  assert(refresh); refresh.props.onClick();
  assert.equal(new URL(reads[6].url, 'https://example.test').searchParams.get('offset'), '0');
  reads[6].resolve({items: null, total: 100}); await flush();
  tree = render();
  assert(tree.some(n => n.props?.role === 'alert'), 'Malformed responses produce a recoverable error');
  assert.equal(rows(tree).length, 20);
}

async function boundedReadTest() {
  const exported = {}, timers = [];
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('lib/reliable-request.ts', 'utf8'), {compilerOptions: options}).outputText, {
    exports: exported, AbortController, Error,
    setTimeout: (fn, ms) => { timers.push({fn, ms}); return timers.length; }, clearTimeout: () => {},
    fetch: (_url, {signal}) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), {once: true})),
  });
  const read = exported.requestJson('/read-only-test');
  assert.equal(timers[0].ms, 15000, 'Search and catalog use the common 15-second read bound');
  timers[0].fn();
  await assert.rejects(read, /응답이 늦어/);
}

async function browserRouteTests() {
  // Opt-in: use the loopback preview-functional fixture, never a real account.
  const url=new URL(process.env.STOCKPILOT_VERIFY_URL);
  assert.equal(url.protocol,'http:'); assert.equal(url.hostname,'127.0.0.1');
  const {chromium}=require(process.env.STOCKPILOT_PLAYWRIGHT || 'playwright');
  const browser=await chromium.launch();
  const detail='/?view=detail&symbol=AAPL&market=US&exchange=NAS';
  try { for (const width of [390,1440]) {
    const ctx=await browser.newContext({viewport:{width,height:width===390?844:900},reducedMotion:'reduce',serviceWorkers:'block'});
    try {
      const requests=[],writes=[],errors=[];
      const delayedQuote=deferred();
      if(width===390) await ctx.addInitScript(()=>{delete window.IntersectionObserver;});
      await ctx.routeWebSocket('**/*',ws=>ws.close());
      await ctx.route('**/*',async route=>{
        const req=route.request(), u=new URL(req.url());
        if (!['GET','HEAD'].includes(req.method())) { writes.push(req.method());return route.abort(); }
        if (u.origin!==url.origin) return route.abort();
        if (u.pathname.startsWith('/api/company/')) requests.push(['company',u.pathname.split('/').at(-1)]);
        if (u.pathname==='/api/features/history') requests.push(['history',u.searchParams.get('symbol')]);
        if (u.pathname==='/api/trading/quote' && u.searchParams.get('symbol')==='AAPL') await delayedQuote.promise;
        return route.continue();
      });
      const page=await ctx.newPage();
      page.setDefaultTimeout(20000); page.on('pageerror',e=>errors.push(e.message));
      const observedDetail=async()=>{
        await page.locator('.view-detail .instrument-heading .workspace-eyebrow').filter({hasText:'AAPL'}).waitFor();
        await page.locator('#news-panel').scrollIntoViewIfNeeded();
        await page.locator('#news-panel .company-insight').waitFor();
      };
      const filings=page.waitForRequest(r=>new URL(r.url()).pathname==='/api/company/us/AAPL');
      try {
        await page.goto(url.origin+detail,{waitUntil:'domcontentloaded'});
        await observedDetail(); await filings;
      } finally {delayedQuote.resolve();}
      assert(requests.some(([kind])=>kind==='history'),'Expected an AAPL chart read');
      assert(requests.every(([,symbol])=>symbol==='AAPL'),'Unselected company on initial deep link: '+JSON.stringify(requests));
      await page.locator('.back-to-market').click();
      await page.locator('.view-market').waitFor(); assert.equal(await page.locator('#news-panel').count(),0);
      await page.goBack(); await observedDetail();
      await page.goForward(); await page.locator('.view-market').waitFor();
      assert.equal(await page.locator('#news-panel').count(),0);
      const before=requests.length;
      await page.goto(url.origin+'/'); await page.locator('.view-market').waitFor();
      await page.evaluate(()=>location.hash='holdings'); await page.locator('.view-assets').waitFor();
      await page.evaluate(()=>location.hash='decision-review'); await page.locator('.view-records').waitFor();
      await page.evaluate(()=>location.hash='favorite-board-title'); await page.locator('.view-watch').waitFor();
      assert.equal(requests.length,before,'Market and personal tabs must not request a hidden company or history');
      await page.goto(url.origin+detail+'#order-ticket');
      const order=page.locator('#order-ticket'); await order.getByText(/AAPL ·/).waitFor({state:'visible'});
      if (width===390) {
        assert.equal(await order.getAttribute('aria-modal'),'true'); await order.locator('.ticket-title button').click();
        await page.locator('.view-detail:not(.mobile-order-open)').waitFor();
      } else assert.equal(await order.getAttribute('aria-modal'),null);
      assert(requests.every(([,symbol])=>symbol==='AAPL'),JSON.stringify(requests));
      assert.deepEqual(writes,[]); assert.deepEqual(errors,[]);
      console.log('PASS '+width+'px: AAPL-only chart/filings, market → Back → Forward, personal tabs, selected order ticket; zero writes');
    } finally { await ctx.close(); }
  }} finally { await browser.close(); }
}

(async () => {
  await navigationTests(); await searchTests(); await catalogTests(); await boundedReadTest();
  if(process.argv.includes('--browser')) await browserRouteTests();
  console.log('PASS: stale search/IME, Back/forward draft isolation, delayed quote typing, catalog cursor retry/cancellation, duplicate-page recovery and bounded reads');
})().catch(error => { console.error(error); process.exitCode = 1; });
