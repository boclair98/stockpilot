/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS verification harness. */
// Isolated component tests: no network, production accounts, or orders.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
let states = [], cursor = 0;
const jsx = (type, props) => ({ type, props });
function load(name) {
  const source = fs.readFileSync(`components/${name}.tsx`, 'utf8');
  const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX}}).outputText;
  const exports = {};
  vm.runInNewContext(code, {exports, URLSearchParams, require: id => {
    if (id === 'react') return {memo: fn => fn, useMemo: fn => fn(), useState: initial => [states[cursor++] ?? initial, () => {}], useSyncExternalStore: () => ''};
    if (id === '@/lib/stock-comparison') return { comparisonDays: () => 20 };
    if (id === 'react/jsx-runtime') return {jsx, jsxs: jsx};
    return {default: 'mock-component', History: 'icon', Star: 'icon'};
  }});
  return exports.default;
}
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}
function render(component, props, values) { states = values; cursor = 0; return nodes(component(props)); }
const watchlist = load('MarketWatchlist');
const items = [{id:'a',name:'애플',symbol:'AAPL',exchange:'NAS',market:'US',changePercent:undefined},{id:'b',name:'삼성전자',symbol:'005930',exchange:'KRX',market:'KR',changePercent:-2},{id:'c',name:'C',symbol:'C',exchange:'NYS',market:'US',changePercent:0}];
let result = render(watchlist, {items}, ['ALL','change','']);
assert.equal(result.filter(n => n.props?.stock).map(n => n.props.stock.id).join(','), 'c,b,a');
result = render(watchlist, {items}, ['KR','name','']);
assert.equal(result.filter(n => n.props?.stock).map(n => n.props.stock.id).join(','), 'b');
assert.equal(items.map(i => i.id).join(','), 'a,b,c');
result = render(watchlist, {items}, ['ALL','decline','']);
assert.equal(result.filter(n=>n.props?.stock).map(n=>n.props.stock.id).join(','),'b,c,a');
result = render(watchlist, {items}, ['ALL','saved','삼성 전자']);
assert.equal(result.filter(n=>n.props?.stock).map(n=>n.props.stock.id).join(','),'b');
result = render(watchlist, {items}, ['ALL','saved',' aapl ']);
assert.equal(result.filter(n=>n.props?.stock).map(n=>n.props.stock.id).join(','),'a');
const history = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('lib/order-history.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:history,Intl,Date,Set,Number});
const row={id:'1',symbol:'005930',name:'삼성전자',exchange:'KRX',market:'KR',currency:'KRW',side:'BUY',orderType:'MARKET',quantity:2,status:'FILLED',fillPrice:72000,grossAmount:144000,fee:0,tax:0,realizedPnl:null,createdAt:'2026-10-21T16:00:00Z'};
const page={items:[row],hasMore:false,nextCursor:null,asOf:'2026-10-22T00:00:00Z'};
assert(history.validHistoryPage(page));
assert(history.validHistoryPage({...page,items:[{...row,status:"REJECTED",quantity:0,fillPrice:null,grossAmount:null}]}));
assert(!history.validHistoryPage({...page,items:[{...row,status:"FILLED",quantity:0}]}));
for (const bad of [{...page,items:[null]},{...page,hasMore:true},{...page,items:[{...row,quantity:NaN}]},{...page,items:[{...row,fillPrice:-1}]},{...page,items:[{...row,createdAt:'bad'}]}]) assert.equal(history.validHistoryPage(bad),false);
assert.equal(history.seoulDate(row.createdAt),'2026-10-22');
assert.equal(history.appendHistory([row],[row,{...row,id:'2'}]).length,2);
assert.equal(history.orderMoney(null,'KRW'),'—');
assert.equal(history.orderMoney(0,'KRW'),'₩0');
const csv=history.historyCsv([row,{...row,id:'2',name:' =HYPERLINK("evil")'}]);
assert(csv.startsWith('\uFEFF'));
assert(csv.includes(`"'005930"`));
assert(csv.includes(`"' =HYPERLINK(""evil"")"`));
assert(!history.historyCsv([{...row,status:'OPEN',grossAmount:144000}]).includes('"144000"'));
assert.equal(history.orderMoney(1.23,'USD'),'US$1.23');
assert.equal(history.orderMoney(22.05,'KRW'),'₩22.05');
assert.equal(history.orderMoney(.0005,'USD'),'US$0.0005');
const buy = {...row,fee:21.6,executionAmounts:{gross:"144000.0000000000",costs:"21.6000",net:"144021.6000",realized:null}};
const sell = {...row,id:"2",side:"SELL",quantity:1,fillPrice:71986,grossAmount:71986,fee:10.7979,tax:143.972,realizedPnl:-193.572,
  executionAmounts:{gross:"71986",costs:"154.7699",net:"71831.2301",realized:"-193.5720"}};
const usd = {...row,id:"3",market:"US",currency:"USD",quantity:.000001,fillPrice:.0001,grossAmount:1e-10,
  executionAmounts:{gross:"0.0000000001",costs:"0",net:"0.0000000001",realized:null}};
const trades = [buy, sell, usd, {...row,id:"4",status:"TRIGGERED",fillPrice:null,grossAmount:null}];
for (const invalid of [{...buy,fee:-1},{...sell,tax:-1},{...buy,status:"TRIGGERED"},
  {...sell,fillPrice:72000,quantity:2},{...sell,fee:0,tax:0},{...sell,realizedPnl:null},
  {...sell,realizedPnl:193.572},{...usd,grossAmount:0},{...buy,quantity:1.999999},
  {...buy,executionAmounts:{...buy.executionAmounts,net:"143978.4"}},
  {...sell,executionAmounts:{...sell.executionAmounts,net:"72140.7699"}}]) {
  assert(!history.validHistoryPage({...page,items:[invalid]}));
}
assert(history.validHistoryPage({...page,items:trades}));
assert(!history.validHistoryPage({...page,items:[buy,buy]}));
assert(!history.validHistoryPage({...page,items:[{...buy,executionAmounts:{...buy.executionAmounts,net:"NaN"}}]}));
const totals = history.summarizeFills(trades,"KRW");
assert.equal(totals.count,2);
assert.equal(history.exactMoney(totals.costs,"KRW"),"₩176.3699");
assert.equal(history.exactMoney(totals.realized,"KRW",true),"−₩193.572");
assert.equal(history.exactMoney(history.summarizeFills(trades,"USD").buy,"USD"),"US$0.0000000001");
assert.equal(history.summarizeFills([buy],"KRW").realized,null);
assert.equal(history.summarizeFills([buy,row],"KRW"),null);
assert.equal(history.exactMoney(history.units("-0.0001"),"USD"),"−US$0.0001");
console.log('PASS: watchlist search/sort, immutable inputs, response validation, KST dates, page dedupe, separate currencies, CSV safety and unfilled amounts');
