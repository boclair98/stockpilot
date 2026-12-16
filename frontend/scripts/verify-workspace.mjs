// Local visual fixtures only. No production orders, credentials or data mutations.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {checkWorkspaceFonts} from './workspace-fonts.mjs';
const require=createRequire(import.meta.url);
const pw=require(process.env.STOCKPILOT_PLAYWRIGHT||'playwright');
const base=process.env.STOCKPILOT_VERIFY_URL||'http://127.0.0.1:5190';
assert.match(base,/^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
const output=process.env.STOCKPILOT_VERIFY_OUTPUT||'artifacts/workspace';
await mkdir(output,{recursive:true});
const launchOptions=process.env.STOCKPILOT_BROWSER_EXECUTABLE?{executablePath:process.env.STOCKPILOT_BROWSER_EXECUTABLE}:{};
const browser=await pw[process.env.STOCKPILOT_UI_BROWSER||'chromium'].launch(launchOptions);
const report=[];let checks=0;
const supportedWidths=[320,360,390,430,768,1024,1440,1920];
const widths=process.env.STOCKPILOT_VERIFY_WIDTHS?.split(',').map(Number)||supportedWidths;
assert.ok(widths.length&&widths.every(width=>supportedWidths.includes(width)), 'Unsupported QA viewport');
const quotes=[['005930','삼성전자','KR','KRX',72000],['000660','에스케이하이닉스','KR','KRX',175000],['AAPL','애플','US','NAS',220],['NVDA','엔비디아','US','NAS',135]].map(([symbol,name,market,exchange,price],i)=>({id:`${market}:${exchange}:${symbol}`,symbol,name,market,exchange,price,currency:market==='KR'?'KRW':'USD',change:100,changePercent:i%2?-1.25:1.38,isTop:true,asOf:new Date().toISOString(),source:'격리된 UI 검증 자료',marketState:'OPEN',venue:exchange}));
const points=Array.from({length:60},(_,i)=>({date:new Date(Date.UTC(2026,6,1+i)).toISOString().slice(0,10),open:70000+i*20,high:70500+i*20,low:69700+i*20,close:70000+i*20+Math.sin(i)*100,volume:1000000+i*1000}));
const kospi={name:'KOSPI',value:2800,change:20,changePercent:.7,asOf:new Date().toISOString(),source:'격리된 검증 자료',points:points.map(p=>({...p,open:p.open/25,high:p.high/25,low:p.low/25,close:p.close/25}))};
try{
for(const width of widths){
  const before=checks;
  const page=await browser.newPage({viewport:{width,height:width<500?844:900},serviceWorkers:'block'});
  page.setDefaultTimeout(7500);
  const saved=new Map();const owner='local-qa';const errors=[];const intercepted=[];const unexpectedWrites=[];let orders=[];let positions=[];let writes=0;let authenticated=true;
  const status=(route,code,body)=>route.fulfill({status:code,contentType:'application/json',body:JSON.stringify(body)});
  // Catch all requests, not just HTTP API calls: no unmocked writes or outside traffic.
  await page.route('**/*',route=>new URL(route.request().url()).origin===base&&['GET','HEAD'].includes(route.request().method())?route.continue():route.abort());
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket('**/*',ws=>{
    if(ws.url().replace(/^ws:/,'http:')!==base+'/api/trading/ws')return ws.close();
    ws.send(JSON.stringify({type:'quotes',data:quotes,status:{configured:true,connected:true,quoteCount:quotes.length}}));
  });
  await page.addInitScript(()=>localStorage.setItem('stockpilot_onboarding_v2','done'));
  await page.route('**/api/**',async route=>{
    const u=new URL(route.request().url());const path=u.pathname;intercepted.push(`${route.request().method()} ${path}`);let data={};
    const method=route.request().method();
    if(u.origin!==base)return route.abort();
    if(!['GET','HEAD'].includes(method)&&!(path==='/api/trading/orders'&&method==='POST')&&!(path.startsWith('/api/personal/saved/')&&['PUT','DELETE'].includes(method))){
      unexpectedWrites.push(method+' '+path);return status(route,403,{detail:'Unapproved fixture write'});
    }
    if(path==='/api/trading/bootstrap')data={quotes,status:{configured:true,connected:true,quoteCount:quotes.length},kospi};
    else if(path==='/api/trading/kospi')data=kospi;
    else if(path==='/api/trading/portfolio')data=authenticated?{authenticated,webOwner:owner,cash:{KRW:100000000-orders.filter(o=>o.currency==='KRW').reduce((sum,o)=>sum+o.grossAmount,0),USD:100000},positions,orders,estimatedPositions:0,protections:[]}:{authenticated:false,cash:{KRW:0,USD:0},positions:[],orders:[],protections:[]};
    else if(path==='/api/me'){if(!authenticated)return status(route,401,{});data={id:'test-local',coders_id:owner,display_name:'검증 계정',email:null,picture:null};}
    else if(path==='/api/personal/saved'&&method==='GET'){
      if(!authenticated)return status(route,401,{});
      const kind=u.searchParams.get('kind');data={owner,items:[...saved.values()].filter(row=>row.kind===kind)};
    }
    else if(path.startsWith('/api/personal/saved/')&&['PUT','DELETE'].includes(method)){
      if(!authenticated||route.request().headers()['x-stockpilot-owner']!==owner)return status(route,403,{});
      const [, , , , kind,key]=decodeURIComponent(path).split('/');const id=kind+'/'+key;
      const prior=saved.get(id);const body=method==='PUT'?route.request().postDataJSON():{version:Number(u.searchParams.get('version'))};
      if((prior?.version??0)!==body.version)return status(route,409,{});
      data={kind,key,data:body.data??{},deleted:method==='DELETE',version:body.version+1,updatedAt:new Date().toISOString()};saved.set(id,data);
    }
    else if(path==='/api/trading/orders/history'){if(!authenticated)return status(route,401,{});data={items:orders,hasMore:false,nextCursor:null,asOf:quotes[0].asOf};}
    else if(path==='/api/trading/search'){
      if(u.searchParams.get('q')==='fail')return route.fulfill({status:503,contentType:'application/json',body:'{}'});
      const query=(u.searchParams.get('q')||'').trim().toLowerCase();
      data={items:quotes.filter(q=>(q.name+' '+q.symbol).toLowerCase().includes(query)).map(q=>({...q,englishName:q.symbol}))};
    }
    else if(path==='/api/trading/quote')data=quotes.find(q=>q.symbol===u.searchParams.get('symbol'))||quotes[0];
    else if(path==='/api/toss-market/browse-rankings'){
      const market=u.searchParams.get('market'),offset=Number(u.searchParams.get('offset'));
      const q=quotes.find(item=>item.market===market);
      data={market,metric:u.searchParams.get('metric'),asOf:quotes[0].asOf,items:Array.from({length:20},(_,i)=>{
        const symbol=market==='KR'?String(900000+offset+i):`TEST${offset+i}`;
        return {...q,id:`${market}:${q.exchange}:${symbol}`,symbol,name:i===1?'아주긴한국어종목이름과영문CompanyHolding':`검증 종목 ${offset+i+1}`,englishName:'Fixture',volume:100000-offset-i,marketCapEok:50000-offset-i,marketCapUsd:100000000000-offset-i};
      }),total:80,hasMore:offset<60,nextOffset:offset<60?offset+20:null,partial:false};
    }
    else if(path==='/api/market/instruments'){
      const market=u.searchParams.get('market'),exchange=u.searchParams.get('exchange'),offset=Number(u.searchParams.get('offset')),limit=Number(u.searchParams.get('limit')),query=u.searchParams.get('q')||'';
      const venues=market==='KR'?['KOSPI','KOSDAQ']:['NAS','NYS','AMS'];
      const universe=Array.from({length:market==='KR'?45:27},(_,n)=>{
        const symbol=market==='KR'?String(950000+n):`TST${n}`,listingMarket=venues[n%venues.length],ex=market==='KR'?'KRX':listingMarket;
        return {id:`${market}:${ex}:${symbol}`,symbol,name:`${market==='KR'?'검증 국내':'Verified US'} ${n+1}`,englishName:`Fixture ${n+1}`,market,currency:market==='KR'?'KRW':'USD',exchange:ex,listingMarket,logoUrl:null};
      }).filter(row=>exchange==='ALL'||row.listingMarket===exchange);
      const rows=universe.filter(row=>(row.name+' '+row.symbol).includes(query));
      data={market,exchange,query,offset,limit,total:rows.length,universeTotal:universe.length,items:rows.slice(offset,offset+limit),snapshot:'local-workspace-v1',partial:false,coverage:venues.filter(v=>exchange==='ALL'||v===exchange).map(exchange=>({exchange,available:true,loadedAt:quotes[0].asOf}))};
    }
    else if(path==='/api/features/history'){
      const market=u.searchParams.get('market');data={symbol:u.searchParams.get('symbol'),exchange:u.searchParams.get('exchange'),market,currency:market==='KR'?'KRW':'USD',items:points};
    }
    else if(path.includes('/company'))data={available:false,configured:true};
    else if(path==='/api/features/dashboard')data={authenticated:true,watchlist:[],alerts:[],unreadAlerts:0,push:{configured:false,deviceCount:0},missions:[],report:{returnRate:{combined:0,KRW:0,USD:0},tradeCount:orders.length,allocation:[]}};
    else if(path.includes('news'))data={items:[],asOf:new Date().toISOString()};
    else if(path==='/api/trading/orders'&&method==='POST'){
      writes++;const body=route.request().postDataJSON();const q=quotes.find(q=>q.symbol===body.symbol)||quotes[0];
      data={...body,id:'local-order-'+writes,name:q.name,status:'FILLED',fillPrice:q.price,currency:q.currency,grossAmount:q.price*body.quantity,fee:null,tax:null,realizedPnl:null,createdAt:new Date().toISOString()};orders=[data,...orders];positions=[{...q,quantity:body.quantity,averagePrice:q.price,costBasis:q.price*body.quantity,currentPrice:q.price,marketValue:q.price*body.quantity,profit:0,returnRate:0}];
    }
    else if(method!=='GET'){unexpectedWrites.push(method+' '+path);return status(route,403,{detail:'Unexpected request'});}
    else return route.fulfill({status:404,contentType:'application/json',body:'{}'});
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
  });
  const started=performance.now();await page.goto(base,{waitUntil:'domcontentloaded'});
  try{await page.locator('.ranked-list li').nth(19).waitFor({timeout:12000});}
  catch(error){await page.screenshot({path:`${output}/initial-failure-${width}.png`});console.log(JSON.stringify({width,pageErrors:errors,intercepted,text:(await page.locator('body').innerText()).slice(0,2400)}));throw error;}
  await page.evaluate(()=>document.fonts.ready);
  await checkWorkspaceFonts(page.locator('.ranked-list .rank-price b').first());checks++;
  const tabs=page.locator('.ranked-metric-tabs');const marketSwitch=page.locator('.ranked-market-switch').first();
  async function metric(label,value){
    const tab=tabs.getByRole('button',{name:label,exact:true});
    if(await tab.isVisible())await tab.click();else await page.getByLabel('종목 정렬 기준').selectOption(value);
  }
  await metric('거래량','VOLUME');await page.locator('.ranked-list li').nth(19).waitFor();
  await page.waitForFunction(()=>location.search.includes('browse=volume'));
  await metric('시가총액','CAP');await page.locator('.ranked-list li').nth(19).waitFor();
  assert.match(await page.locator('.ranked-list li').first().textContent(),/50,000|5조/);checks++;
  await metric('전체 종목','ALL');
  const directory=page.getByRole('region',{name:'전체 종목 탐색'});
  const directoryRows=directory.locator('.directory-list li');
  await directoryRows.nth(19).waitFor();assert.equal(await directoryRows.count(),20);checks++;
  const nextPage=directory.getByRole('button',{name:'다음 종목 페이지'});
  await nextPage.click();await directoryRows.first().getByText('검증 국내 21',{exact:true}).waitFor();checks++;
  await nextPage.click();await directoryRows.first().getByText('검증 국내 41',{exact:true}).waitFor();assert.equal(await directoryRows.count(),5);assert.equal(await nextPage.isDisabled(),true);checks++;
  await marketSwitch.getByRole('button',{name:'미국',exact:true}).click();await directoryRows.first().getByText('Verified US 1',{exact:true}).waitFor();assert.equal(await directoryRows.count(),20);
  await directory.getByRole('button',{name:'뉴욕',exact:true}).click();await directoryRows.first().getByText('Verified US 2',{exact:true}).waitFor();assert.equal(await directoryRows.count(),9);checks++;
  await marketSwitch.getByRole('button',{name:'한국',exact:true}).click();await directoryRows.first().getByText('검증 국내 1',{exact:true}).waitFor();await metric('시가총액','CAP');await page.locator('.ranked-list li').nth(19).waitFor();
  await page.locator('.ranked-market-switch').getByRole('button',{name:'한국',exact:true}).click();assert.equal(await page.locator('.ranked-list li').count(),20);checks++;
  await page.getByPlaceholder('회사명 · 종목코드 · 티커 검색').fill('삼성');await page.locator('.search-results button').first().waitFor();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);await page.getByPlaceholder('회사명 · 종목코드 · 티커 검색').fill('');await page.getByPlaceholder('회사명 · 종목코드 · 티커 검색').blur();checks++;
  await page.screenshot({path:`${output}/after-${width}.png`});
  const marketChecksMs=Math.round(performance.now()-started);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`overflow ${width}`);checks++;
  await page.getByRole('button',{name:/20개 더 보기/}).click();await page.locator('.ranked-list li').nth(39).waitFor();checks++;
  await page.getByRole('button',{name:/20개 더 보기/}).click();await page.locator('.ranked-list li').nth(59).waitFor();checks++;
  await page.getByRole('button',{name:/20개 더 보기/}).click();await page.waitForFunction(()=>document.querySelectorAll('.ranked-list li').length===80);assert.equal(await page.locator('.ranked-list li').count(),80);assert.equal(await page.getByRole('button',{name:/20개 더 보기/}).count(),0);checks++;
  const rank23=await page.locator('.rank-number').nth(22).evaluate(el=>({h:el.offsetHeight,line:parseFloat(getComputedStyle(el).lineHeight)}));assert.ok(rank23.h<=rank23.line+1);checks++;
  await page.getByRole('button',{name:'빠른 종목 검색',exact:true}).click();await page.getByLabel('빠른 검색어',{exact:true}).fill('삼성');
  await page.locator('.command-results button').first().waitFor();await page.keyboard.press('Enter');await page.locator('.command-dialog').waitFor({state:'hidden'});checks++;
  const instrumentTitle = page.locator('.view-detail .instrument-identity').getByRole('heading', { name: '삼성전자', exact: true });
  await instrumentTitle.waitFor({state:'visible'});checks++;
  await page.getByRole('img',{name:/삼성전자.*거래량 그래프/}).waitFor();await page.evaluate(()=>scrollTo(0,0));await page.screenshot({path:`${output}/instrument-${width}.png`});
  const opener=page.locator('.mobile-ticket-trigger');const mobileTicket=await opener.isVisible();
  if(mobileTicket)await opener.click();
  await page.getByRole('button',{name:'삼성전자 관심종목 추가',exact:true}).first().click();
  try{await page.getByRole('button',{name:'삼성전자 관심종목 제거',exact:true}).waitFor();}
  catch(error){await page.screenshot({path:`${output}/save-failure-${width}.png`});console.log(JSON.stringify({width,favorites:await page.evaluate(()=>localStorage.getItem('stockpilot_favorite_stocks_v1')),order:await page.locator('.order-card').innerText()}));throw error;}
  checks++;
  await page.getByLabel('주문 수량',{exact:true}).fill('3');
  await page.getByLabel('주문 수량',{exact:true}).blur();
  await page.locator('.submit.buy').click();
  try{await page.getByRole('heading',{name:'주문 내용을 확인해 주세요'}).waitFor();}
  catch(error){await page.screenshot({path:`${output}/order-failure-${width}.png`});console.log(JSON.stringify({width,order:await page.locator('.order-card').innerText(),inputs:await page.locator('.order-card input').evaluateAll(els=>els.map(e=>({value:e.value,valid:e.checkValidity(),message:e.validationMessage}))),dialog:await page.locator('.order-confirm').count()}));throw error;}
  for(const box of await page.locator('.confirm-check input:not([disabled])').all())await box.check();
  await page.locator('.confirm-actions button').last().click();
  await page.getByRole('region',{name:'최근 주문 처리 결과'}).getByText(/체결/).first().waitFor();
  assert.equal(writes,1);assert.equal(orders[0].symbol,'005930');assert.equal(orders[0].side,'BUY');assert.equal(orders[0].quantity,3);assert.equal(orders[0].grossAmount,216000);checks++;
  if(mobileTicket)await page.locator('#order-ticket').waitFor({state:'hidden'});
  if(width<=1023)await page.locator('.mobile-service-nav').getByRole('link',{name:'관심',exact:true}).click();else await page.locator('.workspace-primary').getByRole('link',{name:'관심종목',exact:true}).click();
  await page.locator('.view-watch').waitFor();
  try{await page.locator('.favorite-strip').getByRole('button',{name:'삼성전자 상세 보기',exact:true}).click();}
  catch(error){await page.screenshot({path:`${output}/favorite-failure-${width}.png`});console.log(JSON.stringify({width,favorites:await page.evaluate(()=>localStorage.getItem('stockpilot_favorite_stocks_v1')),watchlist:await page.locator('.favorite-board').innerText()}));throw error;}
  await page.locator('.view-detail').waitFor();checks++;
  await page.getByRole('button',{name:'판단 기록',exact:true}).click();await page.getByLabel('이 종목을 살펴본 이유').fill('격리된 UI 검증 메모');await page.getByRole('button',{name:'기록 저장'}).click();
  await page.getByRole('button',{name:'저장됨',exact:true}).waitFor();assert.equal(await page.getByLabel('이 종목을 살펴본 이유').inputValue(),'격리된 UI 검증 메모');assert.ok(await page.locator('.decision-events').innerText());checks++;
  const theme=page.getByRole('button',{name:'다크 모드',exact:true});
  await theme.click();await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');await theme.click();await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');checks++;
  await page.screenshot({path:`${output}/dark-${width}.png`});
  await page.getByRole('button',{name:'금액 가리기',exact:true}).click();assert.equal(await page.locator('html').getAttribute('data-private'),'true');checks++;
  await page.goBack();await page.locator('.view-watch').waitFor();await page.goForward();await page.locator('.view-detail').waitFor();checks++;
  await page.getByRole('button',{name:'빠른 종목 검색',exact:true}).click();await page.getByLabel('빠른 검색어',{exact:true}).fill('empty');await page.getByText('일치하는 종목이 없어요.',{exact:true}).waitFor();checks++;
  await page.getByLabel('빠른 검색어',{exact:true}).fill('fail');await page.locator('.command-results').getByRole('alert').getByRole('button',{name:'다시 검색'}).waitFor();await page.keyboard.press('Escape');checks++;
  // Browser page zoom reduces the CSS viewport (and re-evaluates media queries).
  // body.style.zoom instead magnifies the body without changing those queries.
  // 320 CSS px is the supported reflow floor; test text enlargement at that width too.
  const originalViewport=page.viewportSize();
  const zoomWidth=Math.max(320,Math.floor(width/1.25));
  await page.setViewportSize({width:zoomWidth,height:Math.floor(originalViewport.height/1.25)});
  async function reflow(label){
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const measure=await page.evaluate(()=>({viewport:innerWidth,document:document.documentElement.scrollWidth}));
    if(measure.document>measure.viewport){
      console.log(label,measure,await page.locator('body *').evaluateAll(nodes=>nodes.filter(el=>{
        const rect=el.getBoundingClientRect();if(rect.width===0||rect.right<=innerWidth+1)return false;
        for(let p=el.parentElement;p&&p!==document.body;p=p.parentElement)if(['auto','scroll','hidden','clip'].includes(getComputedStyle(p).overflowX))return false;
        return true;
      }).slice(0,10).map(el=>({tag:el.tagName,cls:el.className,right:Math.round(el.getBoundingClientRect().right)}))));
      await page.screenshot({path:`${output}/${label}-overflow-${width}.png`});
      assert.fail(`${label} at ${width}: viewport ${measure.viewport}, document ${measure.document}`);
    }
  }
  await reflow('zoom-reflow');
  await page.setViewportSize(originalViewport);
  // Enlarge text independently of boxes, using the computed size before any mutation.
  await page.evaluate(()=>{
    const nodes=[...document.querySelectorAll('body *')].filter(el=>el instanceof HTMLElement&&el.getClientRects().length&&([...el.childNodes].some(node=>node.nodeType===Node.TEXT_NODE&&node.textContent?.trim())||el.matches('button,input,select,textarea')));
    const sizes=nodes.map(el=>parseFloat(getComputedStyle(el).fontSize)*1.25);
    nodes.forEach((el,i)=>{el.dataset.qaOriginalFontSize=el.style.fontSize;el.style.fontSize=sizes[i]+'px';});
  });
  await reflow('large-text');
  await page.evaluate(()=>document.querySelectorAll('[data-qa-original-font-size]').forEach(el=>{el.style.fontSize=el.dataset.qaOriginalFontSize;delete el.dataset.qaOriginalFontSize;}));checks++;
  const nav=page.locator(width<1024?'.mobile-service-nav':'.workspace-primary');
  await nav.getByRole('link',{name:'내 자산',exact:true}).click();await page.locator('.view-assets').waitFor();
  await nav.getByRole('link',{name:/투자 기록|매매 기록/}).click();
  const recorded=page.locator('.history-list li').filter({hasText:'삼성전자'});await recorded.getByText('체결',{exact:true}).waitFor();
  assert.match(await recorded.innerText(),/매수/);assert.match(await recorded.innerText(),/3주/);
  await nav.getByRole('link',{name:'시장',exact:true}).click();await page.locator('.view-market').waitFor();await page.goBack();await page.locator('.view-records').waitFor();checks++;
  authenticated=false;await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('.view-records').getByRole('link',{name:'로그인하고 확인하기'}).waitFor();
  assert.equal(await page.locator('.history-list li').count(),0,'The visitor must not see the signed-in account’s orders');assert.equal(writes,1);checks++;
  assert.deepEqual(errors,[]);assert.deepEqual(unexpectedWrites,[]);checks++;
  report.push({width,marketChecksMs,checks:checks-before,pageErrors:errors.length,productionWrites:0});console.log('PASS viewport',width,checks-before);await page.close();
}
}finally{await browser.close();}
await writeFile(`${output}/report.json`,JSON.stringify(report,null,2));
console.log(JSON.stringify({checks,report}));
