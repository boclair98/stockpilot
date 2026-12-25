/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS safety-test harness. */
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),test=require('node:test'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),identity={symbol:'AAPL',market:'US',exchange:'NAS',currency:'USD',name:'애플'};
const jsx=(type,props)=>({type,props});
const nodes=tree=>Array.isArray(tree)?tree.flatMap(nodes):tree&&typeof tree==='object'?[tree,...nodes(tree.props?.children)]:[];
const text=tree=>Array.isArray(tree)?tree.map(text).join(''):tree&&typeof tree==='object'?text(tree.props?.children):typeof tree==='string'||typeof tree==='number'?String(tree):'';
const point=(date,extra={})=>({date,open:100,high:110,low:95,close:105,volume:1000,...extra});
const payload=(items=[point('2026-10-01'),point('2026-10-02'),point('2026-10-05')],extra={})=>({...identity,items,source:'격리 검증',...extra});
function harness(file='components/StockTrendPanel.tsx'){
 const slots=[],requests=[],modules=new Map(),timers=new Map();let cursor=0,effects=[],dirty=false,tree,props=identity,timerId=0;
 const react={useId:()=>':chart:',useMemo:fn=>fn(),useState(initial){const i=cursor++;if(!slots[i])slots[i]={value:typeof initial==='function'?initial():initial};return[slots[i].value,next=>{const value=typeof next==='function'?next(slots[i].value):next;if(!Object.is(value,slots[i].value)){slots[i].value=value;dirty=true;}}];},useEffect(fn,deps){const i=cursor++,prev=slots[i];if(!prev||prev.deps.some((d,n)=>!Object.is(d,deps[n])))effects.push(()=>{prev?.cleanup?.();slots[i]={deps,cleanup:fn()};});}};
 const context=vm.createContext({AbortController,Intl,URLSearchParams,setTimeout(fn,ms){const id=++timerId;timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),fetch(url,init){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});requests.push({url,init,resolve,reject});init.signal.addEventListener('abort',()=>reject(new Error('abort')),{once:true});return promise;}});
 function load(file){if(modules.has(file))return modules.get(file);const out={};modules.set(file,out);const code=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;vm.runInContext(`(function(require,exports){${code}\n})`,context)(id=>{if(id==='react')return react;if(id==='react/jsx-runtime')return{jsx,jsxs:jsx,Fragment:'fragment'};if(id==='lucide-react')return new Proxy({},{get:()=> 'icon'});if(id.endsWith('.css'))return {};if(id.startsWith('@/lib/'))return load(id.replace('@/','')+'.ts');if(id.startsWith('./'))return load(path.posix.join(path.posix.dirname(file),id)+'.tsx');throw new Error(id);},out);return out;}
 react.useRef=initial=>slots[cursor++]??={current:initial};
 Object.assign(context,{document:{activeElement:null},HTMLElement:class {}});
 const component=load(file).default;
 const render=(next=props)=>{props=next;cursor=0;effects=[];dirty=false;tree=component(props);effects.forEach(fn=>fn());return tree;};
 const flush=async()=>{for(let i=0;i<6;i++){await new Promise(resolve=>setImmediate(resolve));if(dirty)render();}};
 return{load,render,flush,requests,text:()=>text(tree),nodes:()=>nodes(tree),respond(i,data,status=200){requests[i].resolve({ok:status>=200&&status<300,status,json:async()=>data});},click(label){const button=nodes(tree).find(n=>n.type==='button'&&(n.props['aria-label']===label||text(n).trim()===label));assert(button,label);assert(!button.props.disabled,label);button.props.onClick();},expire(){[...timers.values()].forEach(t=>t.fn());},unmount(){slots.forEach(s=>s.cleanup?.());}};
}
test('history validates exact identity, dates and closes without fabricating OHLC or missing volume',t=>{
 const h=harness();t.after(h.unmount);const lib=h.load('lib/stock-chart.ts');
 assert.equal(lib.normalizeChartDate('20240229'),'2024-02-29');for(const date of ['20260230','2026-02-30','bad','2026-13-01'])assert.equal(lib.normalizeChartDate(date),null);
 for(const bad of [null,{...payload(),symbol:'NVDA'},{...payload(),currency:'KRW'},payload([point('2026-10-01'),point('2026-10-01')]),payload([point('2026-10-01',{close:NaN})]),payload(Array.from({length:81},()=>point('2026-10-01')))])assert.throws(()=>lib.parseStockHistory(bad,identity));
 const parsed=lib.parseStockHistory(payload([point('2026-10-02',{open:null,volume:null}),point('2026-10-01',{high:90,volume:0})]),identity);
 assert.equal(parsed.points[0].date,'2026-10-01');assert.equal(parsed.points[0].candleValid,false);assert.equal(parsed.points[0].high,null);assert.equal(parsed.points[0].volume,0);assert.equal(parsed.points[1].volume,null);
});
test('chart preserves calendar gaps and uses real MA20 values; incomplete candles fall back to line',t=>{
 const h=harness();t.after(h.unmount);const lib=h.load('lib/stock-chart.ts');const data=lib.parseStockHistory(payload(),identity);
 const chart=lib.buildStockChart(data.points,20,'candle',false);assert.equal(chart.mode,'candle');assert.equal((chart.coords[2].x-chart.coords[1].x)/(chart.coords[1].x-chart.coords[0].x),3);assert.equal(chart.changePercent,0);
 const damaged=lib.parseStockHistory(payload([point('2026-10-01',{low:null})]),identity);assert.equal(lib.buildStockChart(damaged.points,20,'candle',false).mode,'line');assert.equal(lib.buildStockChart(damaged.points,20,'line',false).changePercent,null);
 const full=lib.parseStockHistory(payload(Array.from({length:25},(_,i)=>point(`2026-09-${String(i+1).padStart(2,'0')}`,{close:100+i,open:100+i,high:130,low:95}))),identity);
 const ma=lib.buildStockChart(full.points,5,'line',true);assert.equal(ma.averageAvailable,true);assert.ok(ma.averagePath.includes('M'));assert.ok(ma.coords.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)));
 assert.equal(lib.nearestChartPoint(chart.coords,chart.coords[1].x),1);
});
test('range uses observed prices only, separate from padded axes, MA20 and first-to-last change',t=>{
  const h=harness();t.after(h.unmount);
  const {buildStockChart,parseStockHistory}=h.load('lib/stock-chart.ts');
  const history=Array.from({length:22},(_,i)=>point('2026-10-'+String(i+1).padStart(2,'0'),
    i<19 ? {high:1010,close:1000} : {high:120,low:90,close:i===20?99:105}));
  const {points}=parseStockHistory(payload(history),identity);
  const line=buildStockChart(points,3,'line',true);
  assert(line.scaleMax>120);
  assert.equal(line.range.low.index,1);
  assert.equal(line.range.high.index,2);
  assert.equal(line.range.spread,6);
  assert.equal(line.changePercent,0);
  assert.equal(buildStockChart(points,3,'candle',false).range.spread,30);
  assert.equal(buildStockChart(points,1,'line',false).range,null);
  assert.equal(buildStockChart(points,1,'candle',false).range.spread,30);
  assert.equal(buildStockChart(points.slice(0,19),5,'line',false).range.spread,0);
  const incomplete=parseStockHistory(payload([point('2026-10-01',{high:null}),point('2026-10-02')]),identity);
  assert.equal(buildStockChart(incomplete.points,2,'candle',false).range.spread,0);
});

test('jump to an extreme selects its trading day and volume, switching period resets to latest',async t=>{
  const h=harness();t.after(h.unmount);
  h.render();await h.flush();
  h.respond(0,payload([point('2026-10-01',{close:99,volume:42}),point('2026-10-02',{high:120}),point('2026-10-05')]));
  await h.flush();
  const jump=async side=>{h.nodes().find(n=>n.props['data-bound']===side).props.onClick();await h.flush();};
  const slider=()=>h.nodes().find(n=>n.props.type==='range').props;
  await jump('low');
  assert.equal(slider().value,0);
  assert.match(slider()['aria-valuetext'],/2026-10-01.*42주/);
  h.click('일봉');await h.flush();await jump('high');
  assert.equal(slider().value,1);
  h.click('1주');await h.flush();
  assert.equal(slider().value,2);
});

test('actual chart switches line and candles, exposes OHLCV table and keyboard date control',async t=>{
 const h=harness();t.after(h.unmount);h.render();await h.flush();h.respond(0,payload());await h.flush();
 assert(h.text().includes('거래량'));h.click('일봉');await h.flush();assert(h.nodes().some(n=>n.type==='svg'&&n.props['aria-label'].includes('일봉')));assert.equal(h.nodes().filter(n=>n.type==='g'&&n.props.className==='broker-chart-candle').length,3);
 const slider=h.nodes().find(n=>n.type==='input'&&n.props.type==='range');assert.equal(slider.props['aria-label'],'차트 날짜 선택');slider.props.onChange({target:{value:'0'}});await h.flush();assert(h.nodes().some(n=>n.type==='input'&&n.props['aria-valuetext']?.includes('2026-10-01')));
 assert(h.nodes().some(n=>n.type==='table'));h.click('선');await h.flush();assert(h.nodes().some(n=>n.type==='svg'&&n.props['aria-label'].includes('종가 선')));assert(h.requests.every(r=>!r.init.method&&!r.init.body&&r.init.cache==='no-store'));
});
test('chart timeout, malformed data, empty response and instrument races stay recoverable',async t=>{
 const h=harness();t.after(h.unmount);h.render();await h.flush();h.expire();await h.flush();assert(h.requests[0].init.signal.aborted);assert(h.text().includes('응답이 늦어'));h.click('다시 조회');await h.flush();h.respond(1,null);await h.flush();assert(h.text().includes('응답을 확인하지'));
 h.click('다시 조회');await h.flush();h.respond(2,payload([]));await h.flush();assert(h.text().includes('아직 표시할'));h.click('다시 조회');await h.flush();h.respond(3,payload());await h.flush();assert(h.text().includes('2026-10-05'));
 h.render({...identity,symbol:'NVDA',name:'엔비디아'});assert(!h.text().includes('2026-10-05'));await h.flush();h.render({...identity,symbol:'MSFT',name:'마이크로소프트'});await h.flush();assert(h.requests[4].init.signal.aborted);h.respond(4,payload(undefined,{symbol:'NVDA'}));h.respond(5,payload(undefined,{symbol:'MSFT'}));await h.flush();assert(h.text().includes('마이크로소프트'));assert(!h.text().includes('엔비디아'));
});

test('volume compares the immediately preceding record, including zero and the date before a short view',t=>{
  const h=harness();t.after(h.unmount);
  const {explorerSeriesData}=h.load('lib/chart-explorer.ts');
  const {points}=h.load('lib/stock-chart.ts').parseStockHistory(payload(
    [1200,0,1500,1500,null,5,12].map((volume,i)=>point(`2026-10-0${i+1}`,{volume}))
  ),identity);
  const data=explorerSeriesData(points,5);
  assert.equal(data.points[0].date,'2026-10-03');
  assert.deepEqual(points.map(p=>data.readings.get(p.date).volumeChange),[null,-1200,1500,0,null,null,7]);
  assert.equal(data.readings.get(data.points[0].date).previousDate,'2026-10-02');
});

test('expanded date controls return to latest without losing zoom or indicators, and identify the volume basis',async t=>{
  const h=harness('components/ChartExplorer.tsx');t.after(h.unmount);
  const points=Array.from({length:35},(_,i)=>point(new Date(Date.UTC(2026,8,i+1+(i===34?5:0))).toISOString().slice(0,10),
    {candleValid:true,volume:i===32?null:i===33?0:i===34?2500:1000}));
  h.render({...identity,points,initialDays:60,onDismiss(){}});
  const slider=()=>h.nodes().find(n=>n.type==='input').props;
  const chart=()=>h.nodes().find(n=>n.props?.selectedDate).props;
  const latest=()=>h.nodes().find(n=>n.type==='button'&&(n.props['aria-label']??text(n))==='최신 거래일').props;
  const coverage=()=>text(h.nodes().find(n=>n.type==='footer'));
  const select=async value=>{slider().onChange({target:{value}});await h.flush();};
  assert(coverage().includes('2026-09-01 ~ 2026-10-10 · 일별 기록 35개'));
  assert(latest().disabled);
  assert(slider()['aria-valuetext'].includes('거래량 2,500주, 2026-10-04 기록 대비 +2,500주'));
  assert(h.text().includes('+2,500주'));
  h.click('이전 거래일');await h.flush();
  assert(!latest().disabled);
  assert(slider()['aria-valuetext'].includes('거래량 0주, 직전 거래일 대비 거래량 자료 부족'));
  await select(32);
  assert(slider()['aria-valuetext'].includes('거래량 자료 없음'));
  await select(0);
  assert(slider()['aria-valuetext'].includes('이전 기록 없음'));
  h.click('차트 확대');h.click('RSI');await h.flush();
  const zoom=chart().zoom;
  h.click('최신 거래일');await h.flush();
  assert.equal(chart().selectedDate,points.at(-1).date);
  assert.equal(slider().value,34);assert(latest().disabled);
  assert.equal(chart().zoom,zoom);assert.equal(chart().oscillator,'rsi');
  chart().onInspect(points[31].date);await h.flush();
  h.click('1주');await h.flush();assert.equal(chart().selectedDate,points[31].date);
  assert(coverage().includes('2026-10-01 ~ 2026-10-10 · 일별 기록 5개'));
  assert(slider()['aria-valuetext'].includes('직전 거래일 대비 0주'));
  h.click('3개월');await h.flush();await select(0);
  h.click('1주');await h.flush();h.click('3개월');await h.flush();
  assert.equal(chart().selectedDate,points.at(-1).date);
  assert.equal(h.requests.length,0);
});

test('calendar zoom follows both endpoints without changing scale or panning inside the viewport',t=>{
  const h=harness();t.after(h.unmount);
  const {zoomExplorerRange}=h.load('lib/chart-explorer.ts');
  const first=zoomExplorerRange({from:0,to:39},40,'in',0);
  assert.equal(first.from,0);
  assert.equal(zoomExplorerRange(first,40,'pan',3),null);
  const last=zoomExplorerRange(first,40,'pan',39);
  assert.equal(last.to,39);
  assert.equal(last.to-last.from,first.to-first.from);
  assert.equal(zoomExplorerRange(last,40,'pan',0).from,0);
  const pinch=zoomExplorerRange({from:12,to:14},40,'in',13);
  assert.equal(pinch.to-pinch.from,2);
  assert.equal(zoomExplorerRange(null,40,'pan',39),null);
});
