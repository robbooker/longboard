import {signIn} from "./browser-login.mjs";
import assert from "node:assert/strict";
import {randomUUID,createHash,randomBytes} from "node:crypto";
import {mkdirSync} from "node:fs";
import {join} from "node:path";
import puppeteer from "puppeteer";

const base=process.env.CHAT_TEST_URL||"http://localhost:3878";
const fixture=process.env.CHAT_FIXTURE_URL||"http://127.0.0.1:55078";
for(const u of [base,fixture])assert(["localhost","127.0.0.1"].includes(new URL(u).hostname));
const shots=process.env.SCREENS||process.env.CHAT_SHOT_DIR||"SCREENS";
mkdirSync(shots,{recursive:true});
const sql=async(sql,args=[])=>{
  const r=await fetch(fixture+"/test/sql",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({sql,args})});
  const body=await r.json();
  assert.equal(r.status,200,JSON.stringify(body));
  return body.rows;
};
const path="/chat?page=rockwell-journal";
const api="/api/chat/rockwell-journal";
const session=async key=>{
  const id=randomUUID(),token=randomBytes(32).toString("base64url");
  await sql("insert into chat_accounts(id) values($1)",[id]);
  const [{id:person}]=await sql("insert into member_people(email,name,chat_account_id) values($1,$2,$3) returning id",[id+"@example.test","Fixture "+key,id]);
  await sql("insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,$2,'admin')",[person,key]);
  await sql("select longboard_chat_link_member($1,$2,null)",[id,"Fixture "+key]);
  await sql("insert into chat_sessions(token_hash,account_id,expires_at) values($1,$2,now()+interval '1 day')",[createHash("sha256").update(token).digest("hex"),id]);
  return token;
};
const outsider=await session("ic"),member=await session("rockwell");
const [{email}]=await sql("select email from profiles where role='admin' order by id limit 1");
await sql("insert into rockwell_journal_trades(symbol,meeting_date,expiration,strike,premium,status,notes,raw_transcript) values('AAAA','2026-01-06','2026-01-09',95,3.70,'assigned','Sample notes','Private sample')");
const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||"/usr/bin/chromium",args:["--no-sandbox"]});
const open=async(token,theme="juniper",width=1440)=>{
  const ctx=await browser.createBrowserContext();
  const p=await ctx.newPage();
  p.setDefaultTimeout(90000*Number(process.env.CHAT_TIMING_SCALE||1));
  await p.setViewport({width,height:width===390?844:1050});
  await p.evaluateOnNewDocument(theme=>{
    localStorage.setItem("longboard-public-chat-theme-v1",theme);
    navigator.mediaDevices.getUserMedia=async()=>{
      const ctx=new AudioContext(),stream=ctx.createMediaStreamDestination().stream;
      window.testStream=stream;
      return stream;
    };
    window.MediaRecorder=class {
      static isTypeSupported(){return true;}
      mimeType="audio/webm";
      start(){this.state="recording";}
      stop(){this.state="inactive";this.ondataavailable({data:new Blob(["sample"])});this.onstop();}
    };
  },theme);
  if(token)await ctx.setCookie({name:"lb-chat-session",value:token,url:base,httpOnly:true});
  return p;
};
const has=(p,s)=>p.waitForFunction(text=>document.querySelector("[data-journal]")?.innerText.includes(text),{},s);
const overflow=async p=>assert(await p.evaluate(()=>[document.documentElement,document.querySelector("[data-journal]"),...document.querySelectorAll("dialog[open]")].every(el=>el.scrollWidth<=el.clientWidth+1)));
try{
  const out=await open(outsider);
  await out.goto(base+path);
  await out.waitForSelector("#chat-room-navigation [data-sidebar-fold]");
  assert.equal(await out.$('a[href="/chat?page=rockwell-journal"]'),null);
  assert.equal(await out.evaluate(async api=>(await fetch(api)).status,api),404);
  await out.close();
  for(const theme of ["juniper","dark"])for(const width of [1440,390]){
    const p=await open(member,theme,width);
    await p.goto(base+"/chat?room=rockwell");
    await p.evaluate(t=>fetch("/api/chat/theme",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({theme:t,palette:null})}).then(r=>r.status),theme);
    await p.goto(base+path);
    await has(p,"$91.30");
    await has(p,"$90.00");
    await p.waitForSelector('main[data-theme="'+theme+'"]');
    if(width>390)await p.waitForSelector('a[href="/chat?page=rockwell-journal"]',{visible:true});
    assert.equal(await p.$('[aria-label="Add a trade"]'),null);
    assert(!JSON.stringify(await p.evaluate(async api=>(await fetch(api)).json(),api)).includes("raw_transcript"));
    await overflow(p);
    await p.screenshot({path:join(shots,"journal-"+theme+"-"+width+".png")});
    await p.click("[data-journal] article button");
    await has(p,"Lots held");
    assert(!/Sell shares|Remove|Edit/.test(await p.$eval("[data-journal]",el=>el.innerText)));
    await overflow(p);
    await p.close();
  }
  const p=await open(null);
  await signIn(p,base,email,{next:path,landed:'[aria-label="Add a trade"]'});
  await has(p,"$90.00");
  // Keyboard navigation through the real focus order, including the modal focus trap.
  const press=async(label,key="Enter")=>{
    for(let i=0;i<160;i++){ // room for every link in the sidebar before the journal
      if(await p.evaluate(label=>{
        const el=document.activeElement;
        return el?.matches("[data-journal] :is(button,input)")&&
          (el.getAttribute("aria-label")===label||el.innerText?.trim()===label||(label==="First row"&&el.matches("article > button")));
      },label)){await p.keyboard.press(key);return;}
      await p.keyboard.press("Tab");
    }
    assert.fail("Unreachable by keyboard: "+label+", at "+await p.evaluate(()=>document.activeElement?.outerHTML.slice(0,160)));
  };
  await p.focus("[data-journal]");
  await press("Add a trade");
  await press("Start recording");
  await p.waitForSelector('[aria-label="Stop recording"]');
  await press("Stop recording");
  await has(p,"Check the cents.");
  assert(await p.evaluate(()=>window.testStream.getTracks().every(t=>t.readyState==="ended")));
  await press("Premium per share","Home");
  await p.evaluate(()=>document.activeElement.select());
  await p.keyboard.type("2.80");
  await has(p,"$88.50");
  await has(p,"$86.75");
  await press("Add more");
  await press("Type instead");
  await p.waitForSelector("dialog textarea");
  await p.focus("dialog textarea");
  await p.keyboard.type("Extra sample");
  await press("Fill it in");
  await has(p,"$88.50");
  await p.keyboard.press("Escape");
  await has(p,"Discard unsaved changes?");
  await press("Keep editing");
  await p.reload({waitUntil:"domcontentloaded"});
  await has(p,"Resume unsaved draft");
  await p.focus("[data-journal]");
  await press("Resume unsaved draft");
  await has(p,"$88.50");
  await p.setViewport({width:390,height:844});
  await overflow(p);
  await p.screenshot({path:join(shots,"journal-review.png")});
  const expires=value=>p.$eval('dialog input[aria-label="Expires"]',(el,value)=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,value);
    el.dispatchEvent(new Event("input",{bubbles:true}));
  },value);
  await expires("2099-12-26");
  await has(p,"The market is closed that day.");
  assert(await p.evaluate(()=>[...document.querySelectorAll("dialog[open] button")].find(b=>b.innerText.trim()==="Save trade").disabled));
  await p.screenshot({path:join(shots,"journal-closed-day.png")});
  await press("Use Fri, Dec 25, 2099");
  await p.waitForFunction(()=>!document.querySelector("dialog[open]").innerText.includes("The market is closed that day."));
  await press("Save trade");
  await p.waitForSelector("dialog[open]",{hidden:true});
  await has(p,"$280.00");
  await press("First row");
  await has(p,"I was assigned");
  assert(!(await p.$eval("[data-journal]",el=>el.innerText)).includes("It expired"),"not offered before the expiration date");
  await sql("update rockwell_journal_trades set meeting_date='2026-01-13',expiration='2026-01-16' where status='open'");
  await p.reload({waitUntil:"domcontentloaded"});
  await has(p,"Waiting for the closing price");
  await has(p,"It expired");
  await p.focus("[data-journal]");
  await press("It expired");
  await press("Confirm it expired");
  await p.waitForSelector("dialog[open]",{hidden:true});
  await has(p,"$88.50");
  await press("First row");
  await has(p,"Sell shares");
  // A sold call: its premium lowers break-even, it takes the shares at the strike, and undoing it brings them back.
  await press("Add a sold call");
  const choose=(label,value)=>p.$eval('dialog [aria-label="'+label+'"]',(el,value)=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,value);
    el.dispatchEvent(new Event(el.matches("select")?"change":"input",{bubbles:true}));
  },value);
  assert.equal(await p.$eval('dialog [aria-label="Put or call"]',el=>el.value),"call");
  const covered=await p.$eval('dialog [aria-label="Contracts"]',el=>Number(el.value));
  await choose("Contracts",String(covered+1));
  await has(p,"Your shares cover "+covered+" more contract");
  await choose("Contracts",String(covered));
  await choose("Strike","95");await choose("Premium per share","0.50");
  await choose("Meeting date","2026-01-20");await choose("Expires","2026-01-23");
  await has(p,"If they are called away");
  await has(p,"No shares left");
  assert(await p.evaluate(()=>[...document.querySelectorAll("dialog[open] button")].find(b=>b.innerText.trim()==="Save trade").disabled)===false);
  await overflow(p);
  await p.screenshot({path:join(shots,"journal-call-review.png")});
  await press("Save trade");
  await p.waitForSelector("dialog[open]",{hidden:true});
  await has(p,"Open calls");
  await p.setViewport({width:1440,height:1050});
  await p.screenshot({path:join(shots,"journal-open-call.png")});
  assert(!(await p.$eval("[data-journal]",el=>el.innerText)).includes("Add a sold call"),"every share already has a call");
  await p.evaluate(()=>[...document.querySelectorAll("[data-journal] h2")].find(h=>h.innerText==="Open calls").closest("header").parentElement.querySelectorAll("article")[0].querySelector("button").click());
  await has(p,"a share if called away");
  await p.screenshot({path:join(shots,"journal-open-call-detail.png")});
  await press("Shares were called away");
  await has(p,"The oldest shares are recorded as sold at the strike.");
  await press("Confirm shares were called away");
  await p.waitForSelector("dialog[open]",{hidden:true});
  await has(p,"No shares held.");
  await press("Finished");
  await has(p,"Called away");
  await has(p,"Calls (1)");
  await p.screenshot({path:join(shots,"journal-called-away.png")});
  await p.evaluate(()=>[...document.querySelectorAll("[data-journal] article button")].find(b=>b.innerText.includes("Called away")).click());
  await press("Undo this result");
  await press("Confirm undo this result");
  await p.waitForSelector("dialog[open]",{hidden:true});
  await press("Portfolio");
  await has(p,"Open calls");
  await sql("update rockwell_journal_trades set deleted_at=now() where side='call'");
  await p.reload({waitUntil:"domcontentloaded"});
  // The sale starts from the price now.
  await has(p,"$90.00");
  await p.setViewport({width:390,height:844});
  await p.focus("[data-journal]");
  await press("First row");
  await has(p,"Sell shares");
  await press("Sell shares");
  await press("Confirm sell shares");
  await p.waitForSelector("dialog[open]",{hidden:true});
  await has(p,"No shares held.");
  await press("Finished");
  await has(p,"Shares sold");
  await press("First row");
  await has(p,"Remove");
  await press("Remove");
  await press("Confirm remove");
  await p.waitForSelector("dialog[open]",{hidden:true});
  await has(p,"Trade removed.");
  await press("Undo");
  await p.waitForSelector("[data-journal] aside",{hidden:true});
  assert.equal((await sql("select id from rockwell_journal_trades where deleted_at is null")).length,2);
  assert.deepEqual(await sql("select side,status,called_by from rockwell_journal_trades where side='call' or called_by is not null"),[{side:"call",status:"open",called_by:null}]);
}catch(error){
  for(const [i,page] of (await browser.pages()).entries()){
    console.error("Failed at",page.url(),await page.evaluate(()=>document.querySelector("dialog[open]")?.innerText??document.querySelector("[data-journal]")?.innerText.slice(0,1500)).catch(()=>""));
    await page.screenshot({path:join(shots,"failed-"+i+".png")}).catch(()=>{});
  }
  throw error;
}finally{await browser.close();}
