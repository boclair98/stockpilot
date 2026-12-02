// Isolated browser contract. Start the stockpilot local preview-functional.mjs
// after building and set STOCKPILOT_VERIFY_URL=http://127.0.0.1:<preview-port>.
// No production origins, external requests, real accounts, or network writes.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const origin = process.env.STOCKPILOT_VERIFY_URL;
assert(/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin ?? ""), "Set a literal loopback fixture URL");
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const before = process.argv.includes("--before");
const dest = process.env.STOCKPILOT_SCREENSHOTS ? resolve(process.env.STOCKPILOT_SCREENSHOTS) : null;
if (dest) await mkdir(dest, {recursive: true});
const browser = await chromium.launch();
const widths = [[390,844],[1440,900],[360,800],[768,1024]];
const runAt = (symbol) => "/?view=detail&market=" + (symbol === "AAPL" ? "US&exchange=NAS" : "KR&exchange=KRX") +
  "&symbol=" + symbol + "#instrument-workspace";
const names = ["[기재정정] 단일판매ㆍ공급계약체결 관련 계약기간 변경에 관한 정정 제출 안내 (격리 시험용)", "분기보고서 (격리 시험용)"];
const doc = (symbol, amendment, n) => {
  const us = symbol === "AAPL";
  const id = us ? "0000320193-26-00000" + n : "2026120200000" + n;
  return {
    title: us ? (amendment ? "10-K/A · Annual report amendment (fixture)" : "10-Q · Quarterly report (fixture)") : names[amendment ? 0 : 1],
    receiptNo: id, date:"20261202", submitter: us ? "Apple Inc." : "격리 제출 기업",
    url: us ? "https://www.sec.gov/Archives/edgar/data/320193/"+id.replaceAll("-","")+"/example.htm" :
      "https://dart.fss.or.kr/dsaf001/main.do?rcpNo=" + id,
    isAmendment: amendment,
  };
};
function payload(symbol, scenario) {
  const docs=scenario==="empty" || scenario==="partial" ? [] : [ ...(scenario==="no-match" ? [] : [doc(symbol,true,1)]),doc(symbol,false,2) ];
  if(scenario==="bad-document"){
    docs[0]={...docs[0],url:docs[1].url,date:"20260230"};
    docs.push({...doc(symbol,true,3),url:"/unverified-document"});
  }
  return {configured:true, available:true, symbol, source:symbol === "AAPL" ? "SEC EDGAR" : "OpenDART",
    asOf:"2026-12-02T00:10:00Z", profile:{name:symbol === "AAPL" ? "Apple Inc." : "격리 검증 기업"},
    sectionStatus:{profile:"ready",disclosures:scenario==="partial"?"unavailable":!docs.length?"empty":"ready",financials:"empty"},
    disclosures:docs};
}
async function snap(locator, name) {
  if(!dest)return;
  // Leave clearance for the detail tabs and the mobile order/action dock.
  await locator.evaluate(e=>e.scrollIntoView({block:"center",behavior:"instant"}));
  await locator.screenshot({path:resolve(dest,name+".png"),animations:"disabled",timeout:15000});
}
async function run(width,height,theme,scenario="normal",symbol="005930") {
  const ctx = await browser.newContext({viewport:{width,height},colorScheme:theme,locale:"ko-KR",reducedMotion:"reduce",serviceWorkers:"block"});
  try {
    await ctx.addInitScript(dark=>{localStorage.setItem("stockpilot:display:v1",JSON.stringify({dark}));},theme==="dark");
    const attempts=[], errors=[], writes=[];
    let releaseFirst, finishFirst;
    const hold = new Promise(resolve => {releaseFirst=resolve;});
    const oldDone = new Promise(resolve => {finishFirst=resolve;});
    await ctx.routeWebSocket("**/*",socket=>socket.close());
    await ctx.route("**/*", async route=>{
      const req=route.request(), u=new URL(req.url());
      if(!["GET","HEAD"].includes(req.method())){writes.push(req.method()+" "+u.pathname); return route.abort();}
      if(u.origin!==origin)return route.abort();
      if(u.pathname==="/api/me")return route.fulfill({status:401,json:{}});
      if(u.pathname.startsWith("/api/company/")){
        const target=u.pathname.split("/").at(-1);
        attempts.push(target);
        if(scenario==="switch" && target!==symbol) await hold;
        if(scenario==="retry" && attempts.length===1) return route.fulfill({status:503,json:{detail:"격리 검증: 일시 중단"}});
        if((scenario==="retain" && attempts.length===2)||(scenario==="switch-failure" && target===symbol))
          return route.fulfill({status:503,json:{detail:"격리 검증: 재조회 실패"}});
        const phase=scenario==="switch-failure"?"partial":scenario==="retain"?(attempts.length===1?"partial":"normal"):scenario==="partial" && attempts.length>1?"normal":scenario;
        return route.fulfill({json:payload(target,phase)}).catch(err=>{
          if(scenario!=="switch" || target===symbol)throw err;
        }).finally(()=>{if(scenario==="switch" && target!==symbol)finishFirst();});
      }
      return route.continue();
    });
    const pg=await ctx.newPage();pg.setDefaultTimeout(20000);
    pg.on("pageerror",err=>errors.push(err.message));
    if(scenario==="switch" || scenario==="switch-failure"){
      // A pending read for the domestic symbol must not overwrite the US one
      // after a same-document instrument navigation. Dispatch the same event
      // that the application handles on browser back/forward.
      const startRequest=pg.waitForRequest(r=>new URL(r.url()).pathname==="/api/company/005930");
      await pg.goto(origin+runAt("005930"),{waitUntil:"domcontentloaded"});
      await startRequest;
      if(scenario==="switch-failure"){
        await pg.locator(".company-insight").getByRole("heading",{name:"격리 검증 기업"}).waitFor();
      }
      await pg.evaluate(path=>{history.pushState(null,"",path);dispatchEvent(new PopStateEvent("popstate"));},runAt(symbol));
    }else await pg.goto(origin+runAt(symbol),{waitUntil:"domcontentloaded"});
    const panel=pg.locator(".company-insight");
    await panel.getByRole("heading",{name:symbol==="AAPL"?"미국 기업공시":"기업정보와 공시",exact:true}).waitFor();
    if(scenario==="switch-failure"){
      await panel.getByRole("button",{name:"다시 불러오기",exact:true}).waitFor();
      const secFallback=new URL(await panel.getByRole("link",{name:/직접 찾기/}).getAttribute("href"));
      const search=new URLSearchParams(secFallback.hash.slice(2));
      assert.equal(secFallback.origin,"https://www.sec.gov");assert.equal(secFallback.pathname,"/edgar/search/");
      assert.equal(search.get("q"),symbol);assert.equal(search.get("dateRange"),"all");
      assert.equal(await panel.getByRole("heading",{name:"격리 검증 기업"}).count(),0,"never retain another company's verified data");
      assert.equal(await panel.getByText(/이전 조회 결과/).count(),0,"not stale when changing symbol");
      assert.deepEqual(attempts,["005930",symbol]);
      assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
      console.log(JSON.stringify({width,height,theme,scenario,symbol,requests:attempts,writes:writes.length}));
      return;
    }
    if(["retry","partial","retain"].includes(scenario)){
      const retry=panel.getByRole("button",{name:scenario==="retry"?"다시 불러오기":"공시 다시 조회",exact:true});
      await retry.waitFor();
      assert((await retry.boundingBox()).height>=44,"mobile retry target is below 44px");
      if(scenario!=="retry"){
        assert.match(await panel.innerText(),/공시 목록을 확인하지 못했어요/);
        assert.equal(await panel.getByRole("heading",{name:symbol==="AAPL"?"Apple Inc.":"격리 검증 기업"}).count(),1);
      }
      const portal=panel.getByRole("link",{name:/직접 찾기/});
      const href=new URL(await portal.getAttribute("href"));
      assert.equal(href.origin,"https://dart.fss.or.kr");assert.equal(href.pathname,"/dsab001/main.do");
      assert.equal(href.searchParams.get("autoSearch"),"Y");assert.equal(href.searchParams.get("textCrpNm"),symbol);
      assert.equal(await portal.getAttribute("target"),"_blank");
      await snap(scenario==="partial"?panel.locator(".filing-reader"):panel,"filings-"+scenario+"-"+width+"-"+theme);
      await retry.focus();await pg.keyboard.press("Enter");
      if(scenario==="retain"){
        const stale=panel.getByText(/이전 조회 결과/).first();
        await panel.getByText(/새 자료를 받지 못했어요.*이전 조회 결과/).waitFor();
        assert.equal(await panel.getByRole("heading",{name:"격리 검증 기업"}).count(),1,"keep verified data for the same company");
        assert.equal(await panel.locator(".filing-reader__list li").count(),0,"do not invent filings during failure");
        const again=panel.getByRole("button",{name:/다시.*(?:조회|불러오기)|재시도/}).first();
        await snap(stale,"filings-prior-data-"+width+"-"+theme);
        await again.focus();await pg.keyboard.press("Enter");
        await panel.locator(".filing-reader__list li").first().waitFor();
        assert.equal(await stale.count(),0,"after recovering, stale-data copy must disappear");
        assert.deepEqual(attempts,[symbol,symbol,symbol]);
      }
      await panel.locator(".filing-reader__list li").first().waitFor();
    }
    const reader=panel.locator(before ? ".disclosure-block" : ".filing-reader");
    await reader.waitFor();
    assert.equal(await pg.locator("html").getAttribute("data-theme"),theme);
    if(scenario==="empty"){
      assert.equal(await reader.getByRole("link").count(),0);
      assert.match(await reader.innerText(),/없|아직/);
    }else if(scenario==="bad-document"){
      assert.match(await reader.innerText(),/날짜 미확인/);
      assert.match(await reader.innerText(),/원문 주소 미확인/);
      assert.equal(await reader.getByRole("link").count(),1);
      assert.equal(await reader.locator("time").count(),2);
      assert.equal(await reader.locator(".filing-reader__unknown").count(),2);
    }else{
      const links=reader.getByRole("link");
      await links.first().waitFor();assert.equal(await links.count(),scenario==="no-match"?1:2);
      if(scenario==="switch"){
        releaseFirst();
        await Promise.race([oldDone,new Promise((_,reject)=>{
          const timer=setTimeout(()=>reject(new Error("Old fixture response did not settle")),8000);
          timer.unref();
        })]);
        await pg.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        assert.deepEqual(attempts,["005930",symbol]);
      }
      const sourceLinks=await links.evaluateAll(items=>items.map(a=>({href:a.href,target:a.target,text:a.innerText})));
      for(const link of sourceLinks){
        assert.equal(new URL(link.href).hostname,symbol==="AAPL"?"www.sec.gov":"dart.fss.or.kr");
        assert.equal(link.target,"_blank");
      }
      if(!before){
        const atRest=attempts.length;
        const amended=reader.getByRole("button",{name:/정정/});
        await amended.focus();await pg.keyboard.press("Space");
        assert.equal(await amended.getAttribute("aria-pressed"),"true");
        if(scenario==="no-match"){
          assert.equal(await links.count(),0);assert.match(await reader.innerText(),/없|없어요|없습니다/);
        }else{
          assert.equal(await links.count(),1);assert.match(await links.first().getAttribute("aria-label"),symbol==="AAPL"?/10-K\/A/:/기재정정/);
        }
        if(scenario==="no-match"){
          const reset=reader.getByRole("button",{name:"전체 공시 보기",exact:true});
          await reset.focus();await pg.keyboard.press("Enter");
          assert(await reader.getByRole("button",{name:"전체",exact:true}).evaluate(e=>e===document.activeElement),"reset must restore keyboard focus");
        }else{
          await pg.keyboard.press("Tab");assert(await links.first().evaluate(a=>a===document.activeElement));
          await pg.keyboard.press("Shift+Tab");assert(await amended.evaluate(b=>b===document.activeElement));
          await reader.getByRole("button",{name:"전체",exact:true}).click();
        }
        assert.equal(await links.count(),sourceLinks.length);
        assert.equal(attempts.length,atRest,"a local filter must not call an upstream API");
        const dates=await reader.locator("time").evaluateAll(nodes=>nodes.map(t=>t.dateTime));
        assert(dates.length===sourceLinks.length && dates.every(d=>d==="2026-12-02"),"dates must keep their calendar identity");
      }
      const geometry=await reader.evaluate(e=>({viewport:document.documentElement.clientWidth,document:document.documentElement.scrollWidth,
        width:e.clientWidth,content:e.scrollWidth,links:[...e.querySelectorAll("a")].map(a=>({height:a.getBoundingClientRect().height,clipped:a.scrollWidth>a.clientWidth+1}))}));
      assert(geometry.document<=geometry.viewport+1 && geometry.content<=geometry.width+1,"horizontal overflow "+JSON.stringify(geometry));
      assert(geometry.links.every(a=>!a.clipped),"source link text clipped");
      if(!before && width<=390)assert(geometry.links.every(a=>a.height>=44),"mobile source target below 44px");
      if(!before){
        const contrast=await reader.evaluate(e=>{
          const nums=css=>css.match(/[\d.]+/g)?.map(Number) ?? [];
          const luminance=rgb=>rgb.slice(0,3).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4)
            .reduce((y,v,i)=>y+v*[.2126,.7152,.0722][i],0);
          return [...e.querySelectorAll(".filing-reader__list :is(strong,a,time), button[aria-pressed=true]")].map(n=>{
            const fg=nums(getComputedStyle(n).color);let bg=[255,255,255];
            for(let p=n;p;p=p.parentElement){
              const c=nums(getComputedStyle(p).backgroundColor);
              if(c.length>=3 && (c.length===3 || c[3]===1)){bg=c;break;}
            }
            const l=luminance(fg),b=luminance(bg);
            return {selector:n.tagName,ratio:(Math.max(l,b)+.05)/(Math.min(l,b)+.05)};
          });
        });
        assert(contrast.every(({ratio})=>ratio>=4.5),"Insufficient solid text contrast: "+JSON.stringify(contrast));
      }
    }
    if(scenario==="normal") await snap(reader,(before?"before":"after")+"-filings-"+symbol+"-"+width+"-"+theme);
    if(!before && scenario==="normal")assert.deepEqual(attempts,[symbol],"direct company links must read only the requested symbol");
    assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
    console.log(JSON.stringify({width,height,theme,scenario,symbol,requests:attempts,writes:writes.length}));
  } finally {await ctx.close();}
}
try {
  if(!process.argv.includes("--us-only")){
    for (const [w,h] of (before ? widths.slice(0,2) : widths)) {
      for(const theme of ["light","dark"])await run(w,h,theme);
    }
    if(!before)for(const scenario of ["retry","partial","retain","empty","no-match","bad-document"])await run(390,844,"light",scenario);
  }
  if(!before){
    await run(390,844,"dark","normal","AAPL");
    await run(390,844,"light","switch","AAPL");
    await run(390,844,"light","switch-failure","AAPL");
  }
} finally {await browser.close();}
