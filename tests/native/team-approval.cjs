'use strict';
// node tests/native/team-approval.cjs <v0.4.3 Skiff.html> [--probe]
// Headless component measurement. The desktop application and its daemons
// never take part. All HTML is served in memory from the two local bundles.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const wait=n=>new Promise(r=>setTimeout(r,n));
const bundles=[process.argv[2],path.resolve(__dirname,'../../Skiff.html')];
if(!bundles[0]||bundles[0].startsWith('--'))throw Error('Pass a baseline Skiff.html file');
async function measure(browser,index,probe){
 // The in-memory queue fixture changes the bundle's inline script hash.
 // This context cannot fetch external resources and does not persist.
 const context=await browser.newContext({bypassCSP:true,viewport:{width:1366,height:820},reducedMotion:'no-preference'});
 try{
 const page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(String(e)));
 const html=fs.readFileSync(bundles[index],'utf8').replace('return {start,spare,submit,request,lead','return {fixture:(id,list)=>{lists.set(id,list);on=true},start,spare,submit,request,lead');
 await page.route('**/*',route=>route.request().isNavigationRequest()?route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:html}):route.abort());
 await page.goto('http://127.0.0.1/test/');
 await page.evaluate(async()=>{
  await workspaceReady;
  const s=cur();
  state.sessions=[s];state.current=0;
  const text='업무 카드에 댓글을 추가해 줘';
  Object.assign(s,{uid:'sample',parent:null,provider:'codex',project:'sample',name:'댓글',team:{phase:'starting',goal:text,requestId:'a'},messages:[],queue:[],refs:[],status:'대기',draft:''});
  testDecisions.set(s.team,{approval:{command:'node verify.mjs',repos:['app','api'],executable:'node'}});
  hostQueue.fixture(s.uid,{version:2,session:s.uid,held:true,items:[{state:'window',id:'a',text,at:Date.now(),refs:[],live:{files:[]}}]});
  const dock=pendingQueue(queueOf(s)),hint=teamBar(s);
  document.body.innerHTML='<div class="column" style="width:680px;margin:70px auto"><div id="history" style="height:350px"><div class="chatInner"></div></div><div id="ask"></div><div id="pendingQueue"></div></div>';
  document.querySelector('#ask').innerHTML=hint;document.querySelector('#pendingQueue').innerHTML=dock;
  updateHistory(s,document.querySelector('#history>div'));
 });
 const describe=async()=>page.evaluate(()=>({content:document.body.innerText.slice(-240),spinners:document.querySelectorAll('.spin').length,animated:document.getAnimations().filter(a=>a.playState==='running'&&a.effect?.getTiming?.().iterations===Infinity).length,mine:document.querySelectorAll('article.mine').length,questions:document.querySelectorAll('[data-go="team:allowTest"]').length}));
 await wait(500);
 const d=await describe();
 console.log(index?'after':'before',JSON.stringify(d),errors);
 assert.equal(d.spinners,1-index);assert.equal(d.animated,1-index);assert.equal(d.mine,index);assert.equal(d.questions,1);
 assert.equal(errors.length,0);
 if(index){
  await page.evaluate(()=>{updateHistory(cur(),document.querySelector('#history>div'))});
  const x=await describe();assert.equal(x.mine,1);
 }
 if(probe){
  if(index)for(const [width,height,pane] of [[1366,820,304],[1440,900,480],[1920,1080,680],[2560,1440,860]]){
   await page.setViewportSize({width,height});
   const size=await page.evaluate(pane=>{
    const body=document.querySelector('.column');
    body.style.width=pane+'px';
    const confirm=document.querySelector('[data-go="team:allowTest"]').getBoundingClientRect();
    return {overflow:body.scrollWidth-body.clientWidth,visible:confirm.width>0&&confirm.height>0&&confirm.right<=body.getBoundingClientRect().right+1}
   },pane);
   assert.ok(size.overflow<=1&&size.visible,JSON.stringify({width,height,pane,...size}));
   assert.equal((await describe()).mine,1)
  }
  return
 }
 const cdp=await browser.newBrowserCDPSession();
 async function snapshot(){return {list:(await cdp.send('SystemInfo.getProcessInfo')).processInfo,t:performance.now()}}
 await snapshot();await wait(1200);
 const a=await snapshot();await wait(10000);const b=await snapshot();
 let total=0;const by={};
 for(const p of b.list){
  const prev=a.list.find(v=>v.id===p.id);if(!prev)continue;
  assert.ok(p.cpuTime>=prev.cpuTime,'CPU counter reset');
  const v=(p.cpuTime-prev.cpuTime)*100000/(b.t-a.t);total+=v;by[p.type]=(by[p.type]||0)+v
 }
 assert.deepEqual(d,await describe());
 await cdp.detach();return {index,total,by,elapsed:b.t-a.t};
 }finally{await context.close()}
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH}),probe=process.argv.includes('--probe');
 try{
 const samples=[];
 for(const i of probe?[0,1]:[0,1,1,0,0,1])samples.push(await measure(browser,i,probe));
 if(!probe){console.log(JSON.stringify(samples));for(const j of [0,1])console.log('median',j,samples.filter(s=>s.index===j).map(s=>s.total).sort((a,b)=>a-b)[1]);}
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
