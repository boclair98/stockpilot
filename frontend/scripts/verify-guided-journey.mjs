// No external traffic, billing or production writes. Requires separate local previews.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)(process.env.STOCKPILOT_PLAYWRIGHT || "playwright");
const home = process.env.STOCKPILOT_VERIFY_URL;
const visitor = process.env.STOCKPILOT_VISITOR_URL;
for (const url of [home, visitor]) assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(url) && new URL(url).origin === url);
assert.notEqual(home, visitor);
const before = process.argv.includes("--before");
const folder = process.env.STOCKPILOT_VERIFY_OUTPUT;
if (folder) await mkdir(folder, {recursive:true});
const widths = (process.env.STOCKPILOT_WIDTHS || "320,360,390,430,768,1024,1366,1440").split(",").map(Number);
const examples = [["005930","삼성전자"],["000660","SK하이닉스"],["AAPL","애플"]].map(([symbol,name],index) => {
  const market = index === 2 ? "US" : "KR", exchange = market === "US" ? "NAS" : "KRX";
  return { id:[market,exchange,symbol].join(":"), symbol, name, market, exchange, currency:market==="KR"?"KRW":"USD" };
});
const aggregate = [], issues = [];
const browser = await chromium.launch({args:["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"]});
const summary = () => JSON.stringify({before, aggregate, issues},null,2);
async function test(width, dark) {
  const height = ({320:740,360:800,390:844,430:932,768:1024,1024:768,1366:768,1440:900})[width];
  const c = await browser.newContext({viewport:{width,height}, reducedMotion:"reduce", locale:"ko-KR", colorScheme:dark?"dark":"light", serviceWorkers:"block"});
  const p = await c.newPage();
  p.setDefaultTimeout(20000);
  const row={width, theme:dark?"dark":"light", views:[], failures:[]};
  const verify=(condition,issue)=>{if(!condition)row.failures.push(issue);};
  const record=async (view, capture=false)=>{
    await p.evaluate(()=>document.fonts.ready);
    await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const bounds=await p.evaluate(()=>({
      width:innerWidth, actual:document.documentElement.scrollWidth, theme:document.documentElement.dataset.theme,
      heading:document.querySelector("h1")?.innerText, hash:location.hash
    }));
    verify(bounds.actual <= bounds.width+1,view+" overflow "+bounds.actual);
    verify(bounds.theme===row.theme,view+" theme");
    verify(bounds.hash.split("#").length<=2,view+" double hash");
    row.views.push(view);
    if (capture && folder && [320,390,1440].includes(width)) await p.screenshot({path:join(folder,[view,width,row.theme].join("-")+".png"),animations:"disabled"});
  };
  await c.addInitScript(({dark,examples})=>{
    localStorage.setItem("stockpilot:display:v1",JSON.stringify({dark,compact:false,privateMode:false}));
    localStorage.setItem("stockpilot_onboarding_v2","done");
    localStorage.setItem("stockpilot_favorite_stocks_v1",JSON.stringify(examples));
  },{dark,examples});
  let news, offline=false;
  await c.routeWebSocket("**/*",s=>s.close());
  await c.route("**/*",async r=>{
    const u=new URL(r.request().url()), path=u.pathname;
    if(![visitor,home].includes(u.origin))return r.abort();
    if(!["GET","HEAD"].includes(r.request().method()) || path.startsWith("/api/auth")){verify(false,"unexpected write or auth "+path);return r.abort();}
    if(path==="/api/features/news")news=u.searchParams.get("symbol");
    if(path==="/api/trading/search" && u.searchParams.get("q")==="에러"){
      if(offline)return r.abort("internetdisconnected");
      return r.fulfill({json:{items:[examples[0]]}});
    }
    if(path==="/api/trading/search" && u.searchParams.get("q")==="두종목")return r.fulfill({json:{items:examples.slice(0,2)}});
    if(path==="/api/trading/dow")return r.fulfill({json:{name:"다우존스",value:105,change:5,changePercent:5,source:"격리 지수",asOf:new Date().toISOString(),points:[{date:"2026-11-09",close:100},{date:"2026-11-10",close:105}]}});
    if(path==="/api/features/dashboard")await new Promise(r=>setTimeout(r,450));
    return r.continue().catch(()=>{});
  });
  p.on("pageerror",e=>row.failures.push("pageerror "+e.message));
  const btn=(name)=>p.getByRole("button",{name,exact:true});
  const open=async(path,selector,url=visitor)=>{
    await p.goto(url+path,{waitUntil:"domcontentloaded",timeout:45000});
    await p.locator(selector).first().waitFor();
  };
  let step="home";
  try {
    await open("/",".ranked-list li");
    const first=p.locator(".ranked-list li").first();
    await p.locator(".index-scrubber").waitFor({state:"attached"});
    await p.evaluate(()=>window.scrollTo(0,0));
    await record("market",true);
    row.firstRank=Math.round((await first.boundingBox()).y);
    verify(row.firstRank+44<height-60,"first rank obscured");
    const compare=p.locator(".ranked-list-tools > .start-comparison");
    verify(await compare.isVisible(),"comparison hidden under conditions");
    const deep=width===390||width===1440;
    if(deep) {
      step="keyboard";
      await p.keyboard.press("/");
      const field=p.locator("#market-instrument-query");
      await field.fill("두종목");
      const hits=p.locator("#search-results button");
      await hits.nth(1).waitFor();
      await field.press("ArrowDown"); await p.keyboard.press("ArrowDown");
      verify(await hits.nth(1).evaluate(el=>el===document.activeElement),"ArrowDown");
      await p.keyboard.press("ArrowUp"); await p.keyboard.press("Escape");
      verify(await field.evaluate(el=>el===document.activeElement),"Escape");
      await field.fill("empty");
      await p.locator("#search-results .search-state button").waitFor();
      verify(await p.locator("#search-results [role=alert]").count()===0,"empty presented as error");
      offline=true;
      await c.setOffline(true);
      await field.fill("에러");
      await p.locator("#search-results [role=alert]").waitFor();
      offline=false;
      await c.setOffline(false);
      await p.locator("#search-results button").first().click();
      await p.locator("#search-results button").filter({hasText:"삼성전자"}).waitFor();
      await field.fill("slow");
      await p.waitForResponse(r=>r.url().includes("q=slow"),{timeout:2500}).catch(()=>{});
      await field.fill("AAPL"); await p.locator("#search-results button").filter({hasText:"AAPL"}).waitFor();
      await field.press("Enter");
      await p.locator(".instrument-heading").filter({hasText:"AAPL"}).waitFor();
      await p.goBack(); await p.locator(".view-market .ranked-list li").first().waitFor();
      await field.press("Escape");
      await p.locator(".ranked-market-switch").getByText("미국",{exact:true}).click();
      await p.locator(".ranked-list").getByText("애플",{exact:true}).first().waitFor();
      verify((await p.locator("#market-indices").textContent()).includes("다우존스"),"US index");
      await record("us-market",true);
    }
    step="watch";
    await open("/#favorite-board-title",".company-rows li");
    await p.locator(".company-rows li").nth(2).waitFor();
    const start=p.locator(".watchlist-toolbar .start-comparison");
    if(await start.isVisible()) {
      await start.press("Enter");
      for(const ex of examples)await btn(ex.name+" 비교 추가").press("Space");
      await record("watch-selection",true);
      await p.locator(".watch-compare-choice a").click();
      await p.locator(".comparison-period").getByText("3개월",{exact:true}).click();
      await p.waitForFunction(()=>new URLSearchParams(location.search).get("days")==="60");
      await p.locator(".comparison-period-table tbody tr").nth(2).waitFor();
      await p.reload({waitUntil:"domcontentloaded"});
      await p.locator(".comparison-period-table tbody tr").nth(2).waitFor();
      await record("comparison",true);
      const mobile=p.locator(".investor-mobile-nav").getByRole("link",{name:"관심",exact:true});
      const back=await mobile.isVisible()?mobile:p.locator('a[href*="favorite-board-title"]').filter({visible:true}).first();
      await back.click();
      await p.locator(".view-watch .company-rows li").nth(2).waitFor();
      verify(new URL(p.url()).hash==="#favorite-board-title","watch hash");
      verify(await p.locator(".company-compare[aria-pressed=true]").count()===3,"watch selection");
      await p.reload({waitUntil:"domcontentloaded"});
      await p.locator(".company-compare[aria-pressed=true]").nth(2).waitFor();
      await p.goBack();
      await p.locator(".comparison-period-table tbody tr").nth(2).waitFor();
      verify(new URL(p.url()).searchParams.get("days")==="60","period lost after back");
    } else {
      verify(false,"no watch selection");
      await open("/compare?days=60&items="+encodeURIComponent(examples.map(i=>i.id).join(",")),".comparison-period");
      await record("comparison",true);
    }
    step="alert";
    const url="/?view=detail&market=KR&exchange=KRX&symbol=005930";
    await open(url,".instrument-heading .instrument-actions button[aria-label='가격 알림']:enabled",home);
    await p.locator(".broker-chart").first().waitFor();
    await record("detail",true);
    await btn("가격 알림").click();
    await p.waitForFunction(()=>document.activeElement.id==="price-alerts-title",null,{timeout:before?2000:10000}).catch(()=>{});
    const target=await p.evaluate(()=>{
      const el=document.getElementById("price-alerts-title");
      if(!el)return null;
      const r=el.getBoundingClientRect();
      return {top:r.top,bottom:r.bottom,focused:document.activeElement===el,visible:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el};
    });
    verify(target && target.focused && target.visible && target.top>0 && target.bottom<height-58,"first click alert "+JSON.stringify(target));
    await record("alert",true);
    if(deep) {
      step="guest";
      await open(url,".instrument-heading .instrument-actions button[aria-label='가격 알림']:enabled");
      await btn("가격 알림").click();
      if(!before) {
        await p.locator("#alert-login-title").waitFor();
        verify((await p.locator(".tools-login a").getAttribute("href")).includes("005930"),"sign-in return");
        await p.locator(".tool-tabs button").filter({hasText:"종목 뉴스"}).click();
        await p.locator(".stock-news .tool-empty").waitFor();
        verify(news==="005930","stock news identity");
      }
      await open("/?view=detail&market=US&exchange=NAS&symbol=AAPL#instrument-review",".instrument-heading");
      if(!before) {
        const input=p.locator("#decision-note:enabled");
        await input.waitFor();
        await input.fill("격리 검증");
        await p.locator(".notebook-actions button").click();
        await p.locator(".decision-notebook [role=status]").waitFor();
        verify(await p.evaluate(()=>localStorage.getItem("stockpilot:decision:v1:NAS:AAPL")==="격리 검증"),"wrong note scope");
      }
      await record("review",true);
    }
    if(width===320||deep) {
      step="directory";
      await open("/?browse=all#market-rankings",".directory-list li");
      await p.evaluate(()=>window.scrollTo(0,0));
      await record("directory",true);
      row.firstListing=Math.round((await p.locator(".directory-list li").first().boundingBox()).y);
    }
  } catch(e) {
    row.failures.push(step+": "+String(e.message).slice(0,230));
    if(folder)await p.screenshot({path:join(folder,"issue-"+width+"-"+row.theme+".png"),timeout:6000}).catch(()=>{});
  } finally {
    await c.close();
    aggregate.push(row);
    if(row.failures.length)issues.push(row);
    if(folder)await writeFile(join(folder,"results.json"),summary());
    console.log(JSON.stringify(row));
  }
}
try {
  for(const width of widths)for(const dark of [false,true])await test(width,dark);
} finally { await browser.close(); }
if(!before)assert.equal(issues.length,0,"Failures shown above");
