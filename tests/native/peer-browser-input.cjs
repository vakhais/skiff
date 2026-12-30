'use strict';
// Pointer and keyboard routing in the real panel. Controlled replies exercise
// timing cases without browser credentials or a running host. See browser-peer
// for tests against two live Skiff daemons.
const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {chromium}=require('playwright-core');
async function main(){
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:820}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.goto(pathToFileURL(path.resolve(__dirname,'../../prototype/index.html')).href);
  await page.evaluate(()=>{
   const stage=document.createElement('div');
   stage.className='sharedPair col';
   stage.style.cssText='position:fixed;inset:0 auto 0 0;height:600px;z-index:9999;background:var(--base);';
   stage.innerHTML='<div class="col" id="peerBrowser"></div>';
   document.body.appendChild(stage);
   const canvas=document.createElement('canvas');
   canvas.width=840;canvas.height=520;
   const ctx=canvas.getContext('2d');
   ctx.fillStyle='#fff';ctx.fillRect(0,0,840,520);
   ctx.fillStyle='#337';ctx.fillRect(270,160,300,200);
   const image=canvas.toDataURL('image/jpeg').split(',')[1];
   window.testMount=(mode,width)=>{
     stage.classList.toggle('pair',mode==='tray');
     stage.classList.toggle('trayClosed',mode==='tray');
    stage.style.width=width+'px';
    window.requests=[];
    let owner=false,busy=mode==='busy',version=4;
    const room={key:mode,host:'QA',name:'Lab',start:1,browserAccess:true,attach:data=>{window.marked=data}};
    const web={name:'Lab',page:'p',actor:'main',interact:mode==='deny'?'deny':'auto',navigate:'auto',submit:'ask'};
    const button={role:'a',ref:'fresh',label:'업무 보드',box:[270,160,570,360]};
    if(mode==='field')button.editable=true;
    if(mode==='submit')button.submit=button.canSubmit=true;
    if(['choice','plain','blocked'].includes(mode))button.canSubmit=true;
    if(mode==='choice')web.interact='ask';
    if(mode==='ask')web.interact='ask';
    const rpc=async req=>{
     const {action}=req;
     requests.push(req);
     if(mode==='first'){
      if(action==='list')return {pages:owner?[{...web,actor:'user'}]:[],connections:[{name:'Lab',connection:'site',revision:1,interact:'auto',navigate:'auto',submit:'ask'}]};
      if(action==='open'){owner=true;button.editable=true;button.private=true;return {control:'local',page:'starting',version}}
     }
     if(action==='list')return {connections:[],pages:[web]};
     if(action==='take'){
      if(mode==='offline')throw Error('remote_offline: test');
      if(busy){busy=false;return {busy:true}}
      if(mode==='hold')await new Promise(r=>window.unblock=r);
      owner=true;
      if(mode==='version')version+=2;
      return {control:'seat',version:++version}
     }
     if(action==='watch'){
      if(mode.startsWith('wheel-'))return new Promise(()=>{});
      if(req.after!==5)throw Error('unexpected paint sequence');
      if(!window.startPaint)return new Promise(()=>{});
      window.startPaint=false;
      return {changed:true}
     }
     if(action==='frame'){
      if(owner&&mode.startsWith('wheel-')){
       if(req.latest&&mode==='wheel-edge')return {changed:false};
       const stale=req.latest&&mode==='wheel-stale';
       const stream=stale?0:version-5;
       return {width:840,height:520,content:'paint'+stream,version,jpeg:image,stream,
        controls:[{...button,ref:stale?'stale':'ref'+version}]}
      }
      if(owner&&mode.startsWith('stream')){
       const changed=req.latest;
       if(changed)await new Promise(r=>window.finishPaint=r);
       const continuity=changed&&mode==='stream-replaced'?'different':'same';
       return {width:840,height:520,content:changed?'changed':'first',version,jpeg:image,
        stream:5,controls:[{...button,ref:changed?'updated':'first',continuity}]}
      }
      if(mode==='finished'&&!owner&&req.previous)return {finished:true};
      if(mode==='poll'&&!owner&&req.previous)await new Promise(r=>window.unblock=r);
      const content=owner&&mode==='changed'?'second':'first';
      return {width:840,height:520,content,version,jpeg:req.previous===content?undefined:image,
        controls:owner?(mode==='overlap'?[button,{...button,ref:'other'}]:[button]):undefined}
     }
     if(action==='input'){
      if(mode==='wheel'&&req.input.delta===160)await new Promise(r=>window.releaseWheel=r);
      if(mode==='wheel-busy'&&req.input.action==='scroll')return {busy:true};
      if(mode==='blocked'&&req.input.action==='click')throw Error('제출이 차단됐습니다.');
      version++;return {applied:true}
     }
     if(action==='keep')return {version};
     if(action==='release')return {released:true};
     throw Error('Unexpected operation '+action)
    };
    if(mode==='local'||mode==='first'){
     stage.className='col';stage.innerHTML='';
     const rows=[{actors:'메인',name:'Lab',enabled:true,ref:{id:'site',revision:1,repo:'r'},rules:{},driver:'http',address:'localhost',port:1234}];
     const command=(kind,args)=>{
      if(args.op==='browser'&&args.action==='access')return {capture:'auto'};
      if(kind!=='tools'||args.op!=='pageView'||args.session!=='s'||args.repo!=='r')throw Error('wrong local context');
      return rpc(args)
     };
     const local=Function('toolSurface','cur','localHost','webPanel',window.liveSource+';return liveBrowser')(
       {live:()=>true,repo:()=>'r',heading:()=>'',entries:()=>rows},()=>({uid:'s'}),()=>({command}),()=>local.panel(rows));
     stage.onclick=e=>{
      const go=e.target.closest('[data-go]')?.dataset.go;
      if(go){e.stopPropagation();local.action(...go.split(':').slice(1))}
     };
     stage.innerHTML=local.panel(rows)
    }else peerBrowser.mount(stage.firstChild,room,rpc)
   }
  });
  const image=page.locator('#peerBrowser .peerImage img');
  const tool=key=>page.locator('#peerBrowser [data-web="'+key+'"]');
  const ready=()=>page.waitForSelector('#peerBrowser:not([aria-busy])',{state:'attached'});
  const actions=()=>page.evaluate(()=>requests.filter(r=>r.action==='input').map(r=>[r.input.action,r.input.ref,r.input.value??null]));
  const takes=()=>page.evaluate(()=>requests.filter(r=>r.action==='take').length);
  async function open(mode,width=440){
   await page.evaluate(([m,w])=>testMount(m,w),[mode,width]);
   await tool('show-0').click();await ready();
   await image.waitFor();
   assert.equal(await tool('take').count(),0);
   assert.equal(await page.locator('.peerTarget').count(),0);
   assert.equal(await takes(),0)
  }
  async function fits(){
   const overflowing=await page.locator('#peerBrowser,.peerPageHead,.peerPageStatus,.peerInput,.peerMark,.peerMark .pageDraw').evaluateAll(nodes=>
    nodes.filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+1).map(n=>n.className));
   assert.deepEqual(overflowing,[])
  }
  // The last tool can be a remote browser even while the tray is hidden.
  // No background read or replay of an input, and no lost address draft.
  const closeTray=hidden=>page.locator('#peerBrowser').evaluate((b,h)=>b.parentElement.classList.toggle('trayClosed',h),hidden);
  await page.evaluate(()=>testMount('tray',440));
  await page.waitForTimeout(60);
  assert.equal(await page.evaluate(()=>requests.length),0);
  await closeTray(false);await tool('show-0').waitFor();await ready();
  const address=page.locator('#peerBrowser [data-web-address]');
  await address.fill('localhost:4123/work');
  await closeTray(true);
  const reads=await page.evaluate(()=>requests.length);
  await page.waitForTimeout(1650);
  assert.equal(await page.evaluate(()=>requests.length),reads);
  await closeTray(false);
  await page.waitForFunction(n=>requests.length>n,reads);await ready();
  assert.equal(await address.inputValue(),'localhost:4123/work');
  assert.deepEqual(await actions(),[]);
  for(const [i,width] of [220,240,326,659,1140].entries()){
   await open('link'+i,width);await fits();
   await tool('mark').click();await ready();await fits();
   const canvas=page.locator('.peerMark canvas');
   await canvas.click();await canvas.press('Control+z');await ready();
   assert.ok(await tool('draw-undo').isDisabled());
   await canvas.press('Control+Shift+z');await ready();
   assert.ok(await tool('draw-undo').isEnabled());
   await tool('draw-attach').click();await ready();
   assert.ok(await page.evaluate(()=>marked.jpeg.startsWith('/9j/')&&marked.viewport.join('x')==='840x520'));
   assert.deepEqual(await actions(),[]);
   await image.click({button:'right'});assert.equal(await takes(),0);
   await image.click();await ready();await fits();
   assert.equal(await takes(),1);
   assert.deepEqual(await actions(),[['click','fresh',null]]);
   assert.equal(await tool('release').count(),0)
  }
  assert.deepEqual(await page.evaluate(()=>{
   const p={control:'ok',actor:'worker',applied:true,initial:['목록'],lastInput:100};
   const test=(v,editing=false,time=8100)=>peerBrowser.canContinue(p,v,[{label:'상세'}],editing,time);
   return [test({},false,8099),test({}),test({},true),test({resumeLabel:'상세'},false,101),
    test({resumeLabel:'미완료'}),test({resumeLabel:'목록'}),test({resumeLabel:'상세'},true)]
  }),[false,true,false,true,false,false,false]);
  await open('wheel');await image.hover();await page.mouse.wheel(0,160);
  await page.waitForFunction(()=>requests.some(r=>r.input?.action==='scroll'&&r.input.delta===160));
  await image.evaluate(img=>{
   for(const deltaY of [1,2,3,8])img.dispatchEvent(new WheelEvent('wheel',{deltaY,bubbles:true,cancelable:true}));
   releaseWheel()
  });
  await page.waitForFunction(()=>requests.some(r=>r.input?.delta===14));await ready();
  assert.deepEqual(await page.evaluate(()=>requests.filter(r=>r.action==='input').map(r=>r.input.delta)),[160,14]);
  assert.equal(await page.evaluate(()=>requests.filter(r=>r.action==='input').every(r=>r.stream)),true);
  for(const mode of ['wheel-paint','wheel-edge','wheel-stale','wheel-busy']){
   await open(mode);await image.hover();await page.mouse.wheel(0,180);
   await page.waitForFunction(()=>requests.some(r=>r.action==='input'));await ready();
   const ops=await page.evaluate(()=>requests.slice(requests.findIndex(r=>r.action==='input'))
    .filter(r=>r.action!=='watch').map(r=>[r.action,r.stream,r.latest??null,r.after??null]));
   const input=['input',false,null,null],paint=['frame',true,true,0],capture=['frame',true,false,null];
   assert.deepEqual(ops,mode==='wheel-paint'?[input,paint]:mode==='wheel-busy'?[input,capture]:[input,paint,capture],mode);
   await tool('target-0').click();await ready();
   assert.deepEqual(await page.evaluate(()=>requests.filter(r=>r.action==='input').map(r=>[r.input.action,r.input.ref??null,r.stream])),
    [['scroll',null,false],['click',mode==='wheel-busy'?'ref5':'ref6',true]],mode)
  }
  await open('field',240);
  await tool('zoom').click();
  await page.locator('.peerScreen').evaluate(n=>{n.scrollLeft=(n.scrollWidth-n.clientWidth)/2});
  await image.click({position:{x:420,y:260}});await ready();
  const field=page.locator('.peerInput input');
  assert.equal(await field.evaluate(e=>e===document.activeElement),true);
  await field.fill('배송');await field.press('Enter');await ready();
  assert.deepEqual(await actions(),[['fill','fresh','배송']]);
  assert.equal(await tool('zoom').textContent(),'맞춤');
  await open('submit',240);await image.click();await ready();await fits();
  assert.deepEqual(await actions(),[]);
  await tool('submit').click();await ready();
  assert.deepEqual(await actions(),[['submit','fresh',null]]);
  await open('choice',220);await image.click();await ready();await fits();
  assert.deepEqual(await actions(),[]);
  await tool('cancel').click();assert.deepEqual(await actions(),[]);
  await open('plain',220);await image.click();await ready();
  assert.deepEqual(await actions(),[['click','fresh',null]]);
  await open('blocked');await image.click();await ready();
  assert.deepEqual(await actions(),[['click','fresh',null]]);
  await tool('submit').click();await ready();
  assert.deepEqual(await actions(),[['click','fresh',null],['submit','fresh',null]]);
  await open('finished');
  await image.evaluate(node=>{
   window.firstImage=node;window.firstSize=document.querySelector('[data-frame-size]')
  });
  await page.locator('.peerTarget').waitFor();
  assert.ok(await image.evaluate(node=>node===firstImage&&!node.hidden&&node.naturalWidth===840));
  assert.ok(await page.evaluate(()=>firstSize.isConnected&&firstSize.textContent==='840 × 520'));
  assert.equal(await takes(),1);
  assert.deepEqual(await actions(),[]);
  await open('ask');await image.click();await ready();
  assert.deepEqual(await actions(),[]);
  await tool('input').click();await ready();
  assert.deepEqual(await actions(),[['click','fresh',null]]);
  for(const mode of ['deny','changed','version','overlap','blank','offline','keyboard']){
   await open(mode);
   if(mode==='keyboard')await tool('surface').press('Enter');
   else await image.click(mode==='blank'?{position:{x:9,y:12}}:{});
   await ready();
   assert.equal(await takes(),mode==='deny'?0:1,mode);
   assert.deepEqual(await actions(),[],mode);
   if(mode==='keyboard')assert.ok(await page.locator('.peerTarget:focus').count());
   assert.equal(await tool('release').count(),0)
  }
  await open('busy');await image.click();await ready();
  assert.equal(await takes(),2);assert.deepEqual(await actions(),[['click','fresh',null]]);
  await open('poll');await page.waitForFunction(()=>!!window.unblock);
  await image.dblclick();await page.evaluate(()=>{unblock();delete window.unblock});await ready();
  assert.equal(await takes(),1);assert.deepEqual(await actions(),[['click','fresh',null]]);
  for(const mode of ['stream','stream-replaced']){
   await open(mode);
   await page.evaluate(()=>{window.startPaint=true});
   await image.click({position:{x:6,y:8}});
   await page.waitForFunction(()=>!!window.finishPaint);
   await tool('target-0').click();
   await page.evaluate(()=>{finishPaint();delete window.finishPaint});
   await ready();
   assert.deepEqual(await actions(),mode==='stream'?[['click','updated',null]]:[],mode);
   assert.equal(await page.evaluate(()=>requests.filter(r=>r.action==='watch').length),2)
  }
  await open('hold');await image.click();await page.waitForFunction(()=>!!window.unblock);
  await page.evaluate(()=>{peerBrowser.unmount();unblock()});await ready();
  assert.deepEqual(await actions(),[]);
  await page.evaluate(source=>{window.liveSource=source;testMount('local',326)},require('node:fs').readFileSync(path.resolve(__dirname,'../../prototype/browser.js'),'utf8'));
  await page.locator('[data-live-tabs] button').click();
  await image.waitFor();await image.click();await ready();
  assert.deepEqual(await actions(),[['click','fresh',null]]);
  await fits();
  await page.waitForFunction(()=>requests.some(r=>r.action==='release'),null,{timeout:13000});
  await tool('surface').waitFor();
  assert.equal(await tool('release').count(),0);
  await page.evaluate(()=>testMount('first',326));
  await page.locator('[data-go="page:open:site"]').click();
  await image.waitFor();await tool('target-0').click();await ready();
  const secure=page.locator('.peerInput input[type=password]');
  await secure.fill('fixture-only');await secure.press('Enter');await ready();
  assert.equal(await secure.count(),0);
  assert.deepEqual(await actions(),[['fill','fresh','fixture-only']]);
  assert.deepEqual(errors,[]);
  console.log('Peer browser direct input, submission, stale frames, interruptions, keyboard and panel sizes passed')
 }finally{await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
