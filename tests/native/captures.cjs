'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const {fixture,sleep}=require('./fixture.cjs');
const {prepare}=require('./git.cjs');
const {create}=require('../../lab/create.cjs');
const widths=[[1366,820],[1440,900],[1920,1080],[2560,1440]];
// The test owns an isolated WebView2 directory and ephemeral port. Never
// attach to a running user's browser or expose the inspector to the network.
async function captureNative(dir,mode,postgres){
 const setup=mode==='agent-setup',preview=mode==='browser',matrix=mode==='sql-matrix',bot=mode==='bot-ux',ux=bot||setup||mode==='ux',tools=preview||ux||mode==='tools';
 fs.mkdirSync(dir,{recursive:true});
 const run=postgres?.fixture||fixture();
 let browser,job,child;
 try{
  if(!postgres){
   if(bot)fs.mkdirSync(path.join(run.base,'registry.fake'));
   const root=create(path.join(run.base,'lab'));
   if(tools)run.register([path.join(root,'lab.front'),path.join(root,'lab.api')]);
   else{run.register();prepare(root)}
  }
  const extra={SKIFF_TEST_BACKGROUND:'1',WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --disable-background-timer-throttling'};
  if(setup)Object.assign(extra,require('./agent-setup.cjs').environment(run.base));
  const stages=[];
  if(preview){
   extra.SKIFF_BROWSER_PORT=process.env.SKIFF_BROWSER_PORT||'5179';
   delete extra.SKIFF_TEST_BACKGROUND
  }
  if(postgres?.pass)extra.PGPASSFILE=postgres.pass;
  const app=job=run.phase(preview?extra.SKIFF_BROWSER_PORT+'@shots':matrix?'sql-shots':postgres?'pg-shots':ux?'ux':'shots',{onApp:app=>child=app,extra,timeout:140000,progress:e=>stages.push(e)});
  app.catch(()=>{});
  const testPort=path.join(run.base,'webview','EBWebView','DevToolsActivePort');
  for(let i=0;i<100&&!fs.existsSync(testPort);i++)await sleep(150);
  if(!fs.existsSync(testPort))throw Error('No ephemeral test port');
  const [port,suffix]=fs.readFileSync(testPort,'utf8').trim().split(/\r?\n/);
  if(!/^\d+$/.test(port)||!suffix.startsWith('/devtools/browser/'))throw Error('Bad test port');
  browser=await chromium.connectOverCDP('ws://127.0.0.1:'+port+suffix,{timeout:8000});
  let page;
  for(let i=0;i<120&&!page;i++){
   page=browser.contexts().flatMap(c=>c.pages()).find(page=>page.url().includes('tauri.localhost'));
   if(!page)await sleep(100);
  }

  if(!page)throw Error('Missing test page');
  const session=await page.context().newCDPSession(page);
  let size;
  const resize=async(width,height,deviceScaleFactor=1)=>{
   size=[width,height];
   await session.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor,mobile:false});
   await sleep(300)
  };
  const capture=async(name,scale=1)=>{
   const dims=await page.evaluate(()=>{
    const visible=node=>node.clientWidth>0;
    const issues=[...document.querySelectorAll('.liveLeaf,.ptyFoot,.gitLive,.toolLine,.subTabs,.toolSearch,.readBar,.gitColumns,.gitList,.gitDetails,.gitPath,.gitCommit,.gitFile,.compFoot,.liveComposer,.appbar,.hostShortcut,.hostPolicies,.hostToolTabs,#hostConnection,.dialogContent,.connLine,.pgWorkspace,.pgResultBar,.pgQuery,.pgEditor,.pgGrid,.pagePanel,.serviceRow,.pageBar,.pageTabStrip,.pageStatus,.pageView,.refList')].filter(n=>visible(n)&&n.scrollWidth>n.clientWidth+2).map(n=>n.className+' '+n.scrollWidth+' > '+n.clientWidth);
    const address=document.querySelector('.pageConnection .sourcePath');
    if(address&&address.title?.startsWith('http://127.0.0.1:')&&address.getBoundingClientRect().height>24)
     issues.push('Lab address wrapped');
    const pane=document.querySelector('.gitLive[data-git-slot=panel],.work:has(.hostShortcut,.liveLeaf,[data-service])');
    const submit=document.querySelector('#hostConnection [type=submit]');
    if(submit){
     const rect=submit.getBoundingClientRect(),popup=submit.closest('dialog,.settingsDetail,.work').getBoundingClientRect();
     if(rect.bottom>popup.bottom||rect.top<popup.top||document.elementFromPoint(rect.x+4,rect.y+4)!==submit)issues.push('save clipped')
    }
    return {size:[innerWidth,innerHeight],scale:devicePixelRatio,panel:pane?.clientWidth,history:document.querySelector('#history')?.clientWidth,issues};
   });
   console.log('layout',name,JSON.stringify(dims));
   const png=await session.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false},{timeout:4500});
   const bytes=Buffer.from(png.data,'base64');
   assert.deepEqual(dims.size,size);
   assert.equal(dims.scale,scale);
   assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],size.map(x=>Math.round(x*scale)));
   fs.writeFileSync(path.join(dir,name+'.png'),bytes,{flag:'wx'});
   if(name.endsWith('-narrow'))assert.equal(dims.panel,240);
   assert.deepEqual(dims.issues,[],name+' horizontal overflow');
  };
  if(preview){
   for(const stage of ['browser-access','browser-list','browser-mark','browser-composer','browser-draft','browser-split']){
    for(let i=0;i<300&&!stages.some(e=>e.stage===stage);i++)await sleep(100);
    assert.ok(stages.some(e=>e.stage===stage),'Missing '+stage+' checkpoint');
    if(stage==='browser-mark'){
     // Drive WebView2 through real input events as well as the deterministic
     // cross-platform canvas checks. A stroke must survive a pointer leaving
     // the original hit box and be reversible from the keyboard.
     const canvas=page.locator('.markFrame canvas');
     const bounds=await canvas.boundingBox();
     assert.ok(bounds&&bounds.width>50&&bounds.height>50,'no mark target');
     await page.locator('[data-go="page:pen:pen"]').click();
     await page.mouse.move(bounds.x+15,bounds.y+15);
     await page.mouse.down();
     await page.mouse.move(bounds.x+80,bounds.y+bounds.height+12,{steps:14});
     await page.mouse.up();
     assert.match(await page.locator('[data-page-status]').innerText(),/4/);
     await page.keyboard.press('Control+z');
     assert.match(await page.locator('[data-page-status]').innerText(),/3/);
     console.log('WebView pointer capture and keyboard undo passed')
    }
    for(const [w,h] of widths){await resize(w,h);await capture(stage+'-'+w)}
    await resize(1366,820);
    await page.evaluate(()=>{lay().ratio=240/document.querySelector('.pair').getBoundingClientRect().width;sizeLayout()});
    await sleep(220);await capture(stage+'-narrow');
    await page.evaluate(()=>{lay().ratio=null;sizeLayout()});
    await resize(1440,900,1.25);await capture(stage+'-scale125',1.25);
    await resize(1440,900,1.5);await capture(stage+'-scale150',1.5);
    await session.send('Emulation.clearDeviceMetricsOverride');
    await sleep(200);
    await page.evaluate(stage=>{const bus=new BroadcastChannel('skiff-browser-shots');bus.postMessage(stage);bus.close()},stage)
   }
   return await app
  }
  if(matrix){
   for(const stage of ['sql-db','sql-form']){
    for(let i=0;i<240&&!stages.some(e=>e.stage===stage);i++)await sleep(100);
    assert.ok(stages.some(e=>e.stage===stage),'Missing '+stage+' checkpoint');
    if(stage==='sql-db')await require('./ux.cjs').database({page,resize,capture,widths,matrix:true});
    else for(const [w,h] of widths){await resize(w,h);await capture('sql-form-'+w)}
    await page.evaluate(stage=>{const bus=new BroadcastChannel('skiff-git-test');bus.postMessage(stage);bus.close()},stage);
   }
   return await app
  }
  if(ux||postgres){
   const stage=postgres?'postgres':'ux';
   for(let i=0;i<180&&!stages.some(e=>e.stage===stage);i++)await sleep(100);
   assert.ok(stages.some(e=>e.stage===stage),'Missing '+stage+' checkpoint');
   const suite=require('./ux.cjs');
   await (postgres?suite.database:bot?suite.bots:setup?require('./agent-setup.cjs').exercise:suite.exercise)({page,resize,capture,widths});
   await page.evaluate(stage=>{const bus=new BroadcastChannel('skiff-git-test');bus.postMessage(stage);bus.close()},stage);
   return await app
  }
  for(const name of tools?['tools-form','tools-policies','tools-list','terminal-live']:['git-panel','git-wide','git-compare','git-review']){
   for(let i=0;i<220&&!stages.some(e=>e.stage===name);i++)await sleep(100);
   if(!stages.some(e=>e.stage===name))throw Error('Missing stage '+name);
   for(const [w,h] of widths){await resize(w,h);await capture(name+'-'+w)}
   if(name==='git-panel'||name==='tools-list'||name==='terminal-live'){
    for(const scale of [1.25,1.5]){
     await resize(1440,900,scale);await capture(name+'-scale-'+100*scale,scale)
    }
    await resize(1366,820);
    await page.evaluate(()=>{lay().ratio=240/document.querySelector('.pair').getBoundingClientRect().width;sizeLayout()});
    await sleep(300);await capture(name==='terminal-live'?'terminal-narrow':tools?'tools-narrow':'git-narrow');
    await page.evaluate(()=>{lay().ratio=null;sizeLayout()})
   }
   await resize(1440,900);
   if(name==='terminal-live')await require('./ux.cjs').terminal({page,capture});
   if(name==='git-panel'){
    const before=await page.evaluate(()=>{
     const box=document.querySelector('#draft');
     window._qaComposition=[];
     for(const type of ['compositionstart','compositionend','keydown']){
      box.addEventListener(type,e=>window._qaComposition.push([type,e.isComposing,e.keyCode]),{once:true})
     }
     box.focus();box.setSelectionRange(box.value.length,box.value.length);
     return {draft:box.value,count:cur().messages.length,recipient:cur().uid}
    });
    await session.send('Input.imeSetComposition',{text:'한',selectionStart:1,selectionEnd:1});
    await session.send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:229});
    await session.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:229});
    await session.send('Input.insertText',{text:'한'});
    const observed=await page.evaluate(before=>{
     const box=document.querySelector('#draft'),result={draft:box.value,count:cur().messages.length,recipient:cur().uid,events:window._qaComposition};
     box.value=before.draft;box.dispatchEvent(new Event('input',{bubbles:true}));box.blur();
     return result
    },before);
    assert.equal(observed.draft,before.draft+'한');
    assert.equal(observed.count,before.count);
    assert.equal(observed.recipient,before.recipient);
    assert.deepEqual(observed.events.map(e=>e[0]),['compositionstart','keydown','compositionend']);
    assert.ok(observed.events[1][1]||observed.events[1][2]===229);
    console.log('WebView composition and Enter',JSON.stringify(observed.events));
   }
   await page.evaluate(name=>{const bus=new BroadcastChannel('skiff-git-test');bus.postMessage(name);bus.close()},name);
  }
  await app;
 }finally{
  if(browser)await browser.close().catch(()=>{});
  if(child&&child.exitCode==null)child.kill();if(job)await job.catch(()=>{});if(!postgres)await run.cleanup()
 }
}
module.exports={captureNative};
if(require.main===module)captureNative(path.resolve(process.argv[2]||'out/Skiff-Lab-screens'),process.argv[3]).catch(e=>{console.error(e.stack);process.exitCode=1});
