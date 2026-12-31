'use strict';
// Opt-in. In two disposable Windows/macOS checkouts, build.cjs REMOTE,
// supply playwright-core and CHROME_PATH, then run both halves with the same
// private exchange and test port. Use --panel for a real two-way browser
// check with staged room hints. Add SKIFF_BROWSER_LIVE=1 and --live only
// for real provider turns. No real project, browser profile or existing room.
// SKIFF_BROWSER_THREE=1 adds a second identity on Windows. Only the execution
// host has a project. The viewer and the Mac have empty project registries.
// With THREE and --live or with --panel, SKIFF_BROWSER_BOT=1 replaces the
// project with a projectless bot. No host has a registered site or project.
// SKIFF_BROWSER_BOT_WORKER=1 also sends a follow-up for one worker, which
// must fetch its own second marker and never switch the viewer's browser.
// SKIFF_BROWSER_UPGRADE=1 runs one extra turn on each host with a previous
// REMOTE test build named previous-skiffd[.exe] in each disposable checkout.
// SKIFF_BROWSER_IDLE=1 with --panel checks active and ignored tabs after 60s.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),http=require('node:http');
const {randomUUID:uid,randomBytes}=require('node:crypto'),{once}=require('node:events');
const {pathToFileURL}=require('node:url'),assert=require('node:assert/strict');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const win=process.platform==='win32';
const [exchange,port,flag,which]=process.argv.slice(2),live=flag==='--live';
const panel=flag==='--panel';
// SKIFF_BROWSER_REOPEN=1 checks a short hide and an expired tab on both hosts.
// SKIFF_BROWSER_TIMING=1 times navigation, login, input and a delayed repaint.
const timing=process.env.SKIFF_BROWSER_TIMING==='1';
const reopen=process.env.SKIFF_BROWSER_REOPEN==='1';
const idle=process.env.SKIFF_BROWSER_IDLE==='1';
const three=process.env.SKIFF_BROWSER_THREE==='1';
const bot=process.env.SKIFF_BROWSER_BOT==='1';
const worker=process.env.SKIFF_BROWSER_BOT_WORKER==='1';
assert.ok(!worker||bot&&live);
assert.ok(!bot||three&&live||panel&&!timing&&!idle&&!reopen);
const upgrade=process.env.SKIFF_BROWSER_UPGRADE==='1';
assert.ok(!three||!panel);
assert.ok(!(idle||reopen||timing)||panel);
assert.ok(!upgrade||!panel&&!three);
const {here,other,barrier,publish}=require('./peer-exchange.cjs').exchangeAt(exchange);
assert.ok(/^45\d{3}$/.test(port)&&(!flag||panel||live&&process.env.SKIFF_BROWSER_LIVE==='1'));
const models={antigravity:'gemini-4-neon-high',codex:'gpt-6.2-sol',claude:'haiku'};
const provider=which||(win?'antigravity':'claude'),model=models[provider];
assert.ok(Object.hasOwn(models,provider));
let stage='start';
const alias=win?'Desk':'Notebook',peerAlias=win?'Notebook':'Desk';
function sampleBot(id){
 const vm=require('node:vm'),ctx=vm.createContext({});
 vm.runInContext(fs.readFileSync(path.resolve(__dirname,'../../prototype/bot-data.js'),'utf8'),ctx);
 const data={botProfiles:[{model:0,name:'Sample',agentModel:model,workerLimit:worker?1:0}]};
 ctx.botIdentities(data,uid);
 data.botThreads[0].roomId=id;
 return ctx.botCatalog(data,[provider],()=>null)
}

async function main(){
 const build=path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug');
 const x=fixture({daemonOnlyFrom:build});
 const at=(...paths)=>path.join(x.base,...paths),registry=at('registry.json'),repo=at('fixture');
 const env={...process.env,SKIFF_DAEMON_TEST:'1',SKIFF_TEST_PEER_PORT:port,SKIFF_RESTART_TEST:x.id,SKIFF_REAL_PROVIDERS:live?'1':'0'};
 let server,host,browser,page,viewer,client,clicked=0,loads=0;
 const sample=timing?require('./browser-timing.cjs').timingSite():null;
 const code={one:randomBytes(8).toString('hex'),two:randomBytes(8).toString('hex')};
 try{
  stage='fixture';
  const toolOnly=three&&!win;
  if(toolOnly||bot)x.register([]);
  else{
   fs.mkdirSync(repo);
   const git=(...args)=>cp.execFileSync('git',['-c','core.hooksPath='+at('no-hooks'),'-c','commit.gpgsign=false',
    '-c','user.name=Fixture','-c','user.email=dev@example.invalid',...args],{cwd:repo,windowsHide:true,stdio:'ignore'});
   git('init','-b','main');git('commit','--allow-empty','-m','test');
   x.register([repo],5)
  }
  const [root]=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects);
  assert.equal(!!root,!toolOnly&&!bot);
  const exe=win?'skiffd.exe':'skiffd';
  async function replaceDaemon(src){
   // Replace the directory entry like an updater. In-place writes to the
   // previous executable can be blocked on Windows or invalidate its code
   // signature on macOS. Both versions are smoke builds in this fixture.
   const prepared=at('bin',uid());
   fs.copyFileSync(src,prepared,fs.constants.COPYFILE_EXCL);
   for(let n=0;;n++){
    try{fs.renameSync(prepared,at('bin',exe));return}
    catch(e){
     if(!win||!['EBUSY','EPERM','EACCES'].includes(e.code)||n>=80)throw e;
     await sleep(200)
    }
   }
  }
  const boot=async()=>{
   const daemon=cp.spawn(at('bin',exe),[registry],{cwd:x.base,env,windowsHide:true,stdio:'ignore'});
   await once(daemon,'spawn');host=await connect(x.base,daemon.pid,{daemon,reasons:true});
   return daemon.pid
  };
  if(upgrade)await replaceDaemon('previous-'+exe);
  let pid=await boot();
  // Only the selected computer can serve these random pages. Do not pass the
  // marker, the origin of the other sample, or a browser handle in a prompt.
  if(!win||panel){
   server=http.createServer((req,res)=>{
    if(sample?.handle(req,res))return;
    if(req.url==='/clicked'){clicked++;return res.writeHead(204).end()}
    if(!/^\/(one|two)(-manual)?$/.test(req.url))return res.writeHead(404).end();
    loads++;
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    res.end('<title>Sample</title><main>Check code '+code[req.url.slice(1).split('-')[0]]+'</main>'+
     '<button type="button" onclick="this.textContent=&quot;Confirmed&quot;;fetch(&quot;/clicked&quot;)">Confirm</button>'+
     (reopen&&req.url.endsWith('-manual')?
      '<div style="height:1800px"></div><button style="position:fixed;top:0;right:0" id="pos">Y0</button>'+
      '<script>addEventListener("scroll",()=>document.querySelector("#pos").textContent="Y"+Math.round(scrollY))</script>':''))
   });
   server.listen(0,'127.0.0.1');await once(server,'listening')
  }
  const remote=a=>host.cmd('remote',a),sid=uid(),scope='p:'+uid(),target=uid();
  await remote({op:'alias',name:alias});
  await remote({op:'catalog',version:2,enable:true,history:[],...(bot?{botSync:1}:{}),
   targets:toolOnly||bot?[]:[{id:target,scope,root,name:'sample',group:'Demo',repoOrder:0,repoKey:'git/sample',repoCount:1,choices:[{provider,model}]}],
   items:toolOnly?[]:bot?sampleBot(sid):[{id:sid,scope,target,name:'Example',mode:5,provider,model,parent:null,prior:null}]});
  stage='pair';
  const {token}=await remote({op:'invite'});
  const peer=await barrier('invite',{token,live,panel,three,bot,worker,upgrade,idle,reopen,timing,session:sid,port:server?.address().port});
  assert.equal(peer.bot,bot);assert.equal(peer.worker,worker);
  assert.equal(peer.idle,idle);
  assert.equal(peer.reopen,reopen);
  assert.equal(peer.timing,timing);
  assert.equal(peer.upgrade,upgrade);
  assert.equal(peer.three,three);
  assert.equal(peer.live,live);
  assert.equal(peer.panel,panel);
  let {id}=await remote({op:'join',token:peer.token,name:peerAlias,device:alias});
  let send=remote,display=x.base,destination;
  await barrier('joined',true);
  if(!win)for(const who of [here,other])fs.unlinkSync(exchange+'/'+who+'-invite');
  if(three){
   stage='third';
   const own=await remote({op:'invite'});
   const ticket=await barrier('target',win?true:{token:own.token});
   if(!win){
    await barrier('ready',true);
    for(const who of [here,other])fs.unlinkSync(exchange+'/'+who+'-target');
    if(live){
     await barrier('proof',{code},undefined,290);
     assert.equal(loads,worker?2:1);assert.equal(clicked,1);
     console.log('Mac PASS received',loads,'browser navigation(s) and one user click')
    }
    await barrier('finished',true);return
   }
   viewer=fixture({daemonOnlyFrom:path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug')});
   viewer.register([]);
   display=viewer.base;
   const proc=cp.spawn(path.join(display,'bin','skiffd.exe'),[path.join(display,'registry.json')],
    {cwd:display,env:{...env,SKIFF_RESTART_TEST:viewer.id,SKIFF_REAL_PROVIDERS:'0'},windowsHide:true,stdio:'ignore'});
   await once(proc,'spawn');pid=proc.pid;
   client=await connect(display,pid,{daemon:proc,reasons:true});
   send=a=>client.cmd('remote',a);
   await send({op:'alias',name:'Viewer'});
   id=(await send({op:'join',token:own.token,name:'Desk',device:'Viewer'})).id;
   destination=(await send({op:'join',token:ticket.token,name:'Notebook',device:'Viewer'})).id;
   assert.ok(id&&destination&&id!==destination);
   peer.session=sid;
   await barrier('ready',true)
  }
  const rpc=async request=>{
   const r=await send({op:'rpc',id,request});
   if(r.error)throw Error(r.error);
   return r
  };
  const currentRoom=async()=>(await rpc({op:'list'})).rooms.find(r=>r.id===peer.session);
  let room=await currentRoom(),from=0;
  if(bot)assert.ok(room?.bot&&room.home&&!room.browserAccess&&!room.session);
  else assert.ok(room&&room.session&&room.browserAccess&&room.composer?.rev&&room.composer.mode===5);
  console.log(here,'paired, remote room ready',room.provider);
  const turn=async prompt=>{
   const started=performance.now();
   const command=bot?{op:'turn',start:room.start,session:room.id,id:uid(),prompt}:
    {op:'queue',action:'submit',start:room.start,session:room.id,id:uid(),prompt,
    composerRevision:room.composer.rev,chat:room.chatRevision,age:0};
   const sent=await rpc(command);
   assert.ok(bot?sent.run:sent.id===command.id&&sent.state!=='unknown');
   let hint,result,replies=0;
   for(let i=0;i<300&&!result;i++){
    const sync=await rpc({op:'sync',session:room.id,start:room.start,from});
    from=sync.next??from;
    if(sync.browserPanel)hint=sync.browserPanel;
    for(const e of sync.events){
     if(e.body?.toolLookup)console.log(here,'tool',e.body.toolLookup.name,Math.round(performance.now()-started),'ms');
     if(e.body?.approval&&!e.body.approval.status)throw Error('unexpected approval');
     if(e.body?.done){
      replies++;result=e.body.done;
      console.log(here,'completed',room.provider,Math.round(performance.now()-started),'ms','hint',!!hint,'answer',!!result.result?.text,'error',!!result.error);
      if(result.error)console.error(here,'failure category',
       /auth|login|로그인/i.test(result.error)?'sign-in':/limit|quota|한도/i.test(result.error)?'quota':'other')
     }
    }
    if(!result)await sleep(480)
   }
   assert.ok(result&&!result.error&&replies===1);
   return {hint,result,run:sent.run}
  };
  const word=randomBytes(6).toString('hex');
  if(upgrade){
   stage='previous';
   if(live){
    const first=await turn('확인 단어 '+word+' 를 이 대화에서 기억해 줘. 도구 사용과 파일 저장 없이 지금은 준비됐다고만 답해 줘.');
    assert.ok(from>0);
    assert.ok(!first.hint&&first.result.result?.text);
    // Some CLIs echo the token even when asked for a short acknowledgement.
    // The proof is recalling it in another turn after replacement. The second
    // request contains neither the word nor a browser handle.
    console.log(here,'prior turn saved, token echoed',first.result.result.text.includes(word));
   }
   await barrier('prior',true);
   stage='upgrade';
   const oldRevision=room.composer.rev;
   host.socket.close();
   await x.stopDaemon();
   await replaceDaemon(path.join(build,exe));
   pid=await boot();
   await barrier('restarted',true);
   room=await currentRoom();
   assert.ok(room?.browserAccess&&room.id===peer.session&&room.composer.mode===5&&room.composer.rev!==oldRevision);
   console.log(here,'same paired room after daemon replacement')
  }
  stage='renderer';
  browser=await require('playwright-core').chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
  page=await browser.newPage({viewport:{width:1390,height:800}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.name));
  let staged,paints=0,streamed=0,still=0,captures=0,syncs=0;
  page.setDefaultTimeout(13000);
  await page.route(/^https?:/,route=>route.abort());
  await page.goto(pathToFileURL(path.resolve(__dirname,'../../prototype/index.html')).href);
  // Use the shipping room, sync, tray, browser and input code with this test
  // daemon as the transport. Do not publish the web demo's own sample rooms.
  await page.exposeFunction('qaHost',async (kind,args)=>{
   if(kind!=='remote')throw Error('unexpected host command');
   if(args.op==='status'){
    const st=await send(args);
    return {...st,computer:false,rooms:[],sessionSync:0,botSync:0}
   }
   if(!['rpc','localTool'].includes(args.op)||args.op==='rpc'&&args.id!==id&&args.id!==destination)throw Error('unexpected RPC');
   const req=args.request||args.args;
   if(three&&req.op==='browser')assert.equal(args.id,destination);
   // Native daemon::send opens a separate local connection for each request.
   // Do not serialize browser frames behind the catalog and chat long polls.
   const channel=await connect(display,pid,{reasons:true});
   let v;
   try{v=await channel.cmd('remote',args)}
   finally{channel.socket.close()}
   if(req.action==='watch'&&v.changed)paints++;
   if(req.action==='watch'&&!v.changed&&Number.isSafeInteger(v.watchedVersion))still++;
   if(req.action==='frame'&&!req.latest)captures++;
   if(req.action==='frame'&&v.fromCast)streamed++;
   if(req.op==='sync'){
    if(staged)v.browserPanel=staged;
    syncs++
   }
   return v
  });
  await page.evaluate(async sid=>{
   localHostConnection={command:qaHost};
   await remoteUI.refresh();
   const r=remoteUI.rooms().find(r=>r.id===sid);
   if(!r)throw Error('missing test room');
   await remoteUI.view(r)
  },peer.session);
  await page.locator('#peerLog').waitFor({state:'attached'});
  assert.equal(await page.locator('[data-linked-web]').count(),0);
  console.log(here,'room open, no pinned browser');
  if(!three)await barrier('opened',true);
  if(!live&&!panel){await barrier('finished',true);return}
  stage='send';
  const url='http://127.0.0.1:'+(panel||win?peer.port:server.address().port)+(win?'/one':'/two');
  async function openSample(){
   const visit={op:'agentTool',session:'@computer:'+uid(),visit:uid(),start:0,projectMode:5};
   const tool=(await rpc({...visit,method:'list'})).items.find(i=>i.id==='@browser');
   const opened=await rpc({...visit,id:tool.id,revision:tool.revision,generation:tool.generation,
    call:uid(),method:'browser_action',arguments:{action:'open',url}});
   assert.ok(opened.tab);
   await rpc({...visit,method:'finish'});
   return opened
  }
  let result,hint;
  if(panel){
   // Fast panel regression with a real, disposable browser and the agent
   // protocol, no provider turn. Only the room's display hint is staged.
   const opened=await openSample();
   hint=staged={target:'project',tab:opened.tab};
   result={result:{text:opened.data.text}}
  }else{
   const prompt='Notebook 브라우저로 '+url+' 열어서 Check code 값 확인해 줘.'+(upgrade?' 화면에서 읽은 Check code와 지난 대화에서 기억한 확인 단어를 각각 알려줘.':'');
   ({result,hint}=await turn(prompt));
   if(upgrade)assert.ok(result.result.text.includes(word),'missing previous context');
   if(!hint)console.log(here,'missing hint, mentioned',
    ['list_connections','browser_action','MCP','브라우저','연결','권한','오류','실패'].filter(v=>result.result.text.includes(v)));
   assert.ok(hint?.tab&&hint.target===(three?destination:win?'project':'viewer'));
  }
  stage='preview';
  // A visible layout box is created before the very first frame is decoded.
  const surface=bot?'.botPreview':'[data-linked-web]';
  await page.waitForFunction(sel=>document.querySelector(sel+' .peerImage img')?.naturalWidth>0,surface);
  const actual=await page.evaluate(bot=>{
   const pin=bot?remoteUI.current()?.botPage:browserComputer.selected();
   return {page:pin?.tab,host:pin?.host,tool:bot?pin?.tool:remoteUI.current()?.tool}
  },bot);
  assert.ok(actual.page===hint.tab&&actual.host===(panel?peerAlias:'Notebook')&&actual.tool==='browser');
  const field=page.locator(surface+' [data-web-address]');
  const choice=page.locator('.peerTarget[aria-label="Confirm"]');
  await choice.waitFor();
  assert.equal(await field.inputValue(),url);
  if(bot&&panel){
   stage='bot-layout';
   for(const width of [1024,760,390,1390]){
    await page.setViewportSize({width,height:800});
    await page.waitForFunction(tab=>{
     const panel=document.querySelector('.botPreview'),log=document.getElementById('peerLog');
     if(!panel||!log||remoteUI.current()?.botPage?.tab!==tab)return false;
     const rect=panel.getBoundingClientRect(),chat=log.getBoundingClientRect();
     return panel.querySelector('img')?.naturalWidth>0&&rect.width>200&&rect.height>200&&
      rect.left>=0&&rect.right<=innerWidth+1&&rect.bottom<=innerHeight+1&&
      chat.height>50&&chat.width>180&&(rect.left>=chat.right-1||rect.bottom<=chat.top+1)
    },hint.tab);
    assert.equal(await page.locator('.botPreview [data-browser-host]').textContent(),peerAlias)
   }
  }
  if(idle){
   stage='idle';
   const ignored=await openSample();
   const present=async tab=>(await rpc({op:'browser',action:'list',session:'@computer:'+tab,start:0}))
    .pages.some(p=>p.page===tab);
   assert.notEqual(ignored.tab,hint.tab);
   assert.ok(await present(ignored.tab)&&await present(hint.tab));
   await sleep(64000);
   assert.equal(await present(ignored.tab),false);
   assert.equal(await present(hint.tab),true);
   console.log(here,'ignored tab expired, visible tab alive')
  }
  stage='click';
  await choice.click();
  // Ordinary buttons must work without selecting a second action.
  assert.equal(await page.locator('.peerInput [data-web=input]').isVisible(),false);
  await page.locator('.peerTarget[aria-label="Confirmed"]').waitFor();
  if(bot&&panel){
   stage='bot-reconnect';
   // Interrupt only the owner's next chat sync. Never replay a click, lose
   // the already claimed control receipt, or load the URL a second time.
   await page.evaluate(()=>{
    const host=localHostConnection,send=host.command;
    host.command=async(kind,args)=>{
     if(kind==='remote'&&args.request?.op==='sync'){
      host.command=send;
      throw Error('remote_offline:interrupted sample')
     }
     return send(kind,args)
    }
   });
   await page.locator('.botPreview').waitFor({state:'detached'});
   await page.locator('.botPreview .peerTarget[aria-label="Confirmed"]').waitFor();
   assert.equal(await page.evaluate(()=>remoteUI.current()?.botPage?.tab),hint.tab)
  }
  await page.locator(surface+' [data-web=close]').click();
  await page.locator('.peerImage').waitFor({state:'detached'});
  if(bot){
   await page.waitForFunction(()=>!document.querySelector('.botPreview'));
   const afterClose=syncs;
   for(let i=0;i<60&&syncs===afterClose;i++)await sleep(100);
   assert.ok(syncs>afterClose,'missing sync after closing the bot browser');
   assert.equal(await page.locator('.botPreview').count(),0)
  }
  if(panel&&!bot){
   stage='address';
   await field.fill(url+'-manual');
   await field.press('Enter');
   await choice.waitFor();
   assert.equal(await field.inputValue(),url+'-manual');
   if(reopen){
    stage='reopen';
    const wheel=async(sign)=>{
     await page.locator('[data-linked-web] .peerImage img').evaluate((img,sign)=>{
      for(const step of [12,18,24,30])img.dispatchEvent(new WheelEvent('wheel',{deltaY:sign*step,bubbles:true,cancelable:true}))
     },sign);
     await page.locator('.peerTarget[aria-label="'+(sign===1?'Y84':'Y0')+'"]').waitFor()
    };
    const streaming=process.env.SKIFF_BROWSER_STREAM==='1';
    if(streaming){
     // Wait longer than the idle-cast timeout. An observed, still tab
     // should neither stop streaming nor request periodic full captures.
     await sleep(900);
     const seen=still,before=captures;
     await sleep(6100);
     assert.ok(still-seen>=2,'missing static watch acknowledgements');
     assert.equal(captures,before,'unexpected static screenshot')
    }
    const start=streamed;
    await wheel(1);await wheel(-1);
    if(streaming)assert.ok(streamed>start,'wheel did not consume a paint');
    const tray=hidden=>page.locator('[data-linked-web]').evaluate((box,hidden)=>box.closest('.pair').classList.toggle('trayClosed',hidden),hidden);
    await tray(true);
    await sleep(1000);
    await tray(false);
    await sleep(2100);
    await choice.waitFor();
    assert.equal(await field.inputValue(),url+'-manual');
    await tray(true);
    await sleep(33500);
    await tray(false);
    await page.locator('[data-linked-web] .peerPages').waitFor();
    const message=await page.locator('[data-linked-web] .peerWebNote').textContent();
    assert.doesNotMatch(message,/open|브라우저 작업이 끝났/);
    await field.fill(url+'-manual');
    await field.press('Enter');
    await choice.waitFor();
    console.log(here,'trackpad distance, short hide, expired tab and fresh navigation passed')
   }
   if(timing){
    stage='timing';await require('./browser-timing.cjs').measure(page,field,here);
    if(process.env.SKIFF_BROWSER_STREAM==='1'){
     stage='animation';await require('./browser-timing.cjs').animation(page,field,here)
    }
   }
   await page.locator('[data-linked-web] [data-web=close]').click();
   await page.locator('.peerImage').waitFor({state:'detached'})
  }
  let delegated;
  if(worker){
   stage='bot-worker';
   const task=await turn('이번에는 워커 한 명에게 Notebook 브라우저로 '+url.replace(/\/one$/,'/two')+
    ' 열어서 Check code를 읽도록 맡겨 줘. 메인이 대신 열지 말고 워커가 읽은 값만 알려 줘.');
   const events=host.events.filter(e=>e.run===task.run&&e.session===sid).map(e=>e.body);
   assert.deepEqual(events.flatMap(e=>e.botWorker?[e.botWorker.phase]:[]),['running','done']);
   assert.ok(events.some(({toolLookup:t})=>t?.actor==='worker'&&t.name==='browser_action'&&t.computer==='Notebook'));
   assert.ok(!events.some(e=>e.browserPanel));
   assert.equal(await page.locator('.botPreview').count(),0);
   delegated=task.result.result.text
  }
  const proof=await barrier('proof',win&&!panel?{}:{code},undefined,290);
  if(worker)assert.ok(delegated.includes(proof.code.two),'worker did not return the second marker');
  stage='proof';
  const expectedCode=(panel||win?proof.code:code)[win?'one':'two'];
  const answer=result.result.text;
  if(!answer.includes(expectedCode))console.error(here,'sample mismatch, observed hex groups',
   [...answer.matchAll(/[0-9a-f]{10,}/ig)].map(m=>m[0].length));
  assert.ok(answer.includes(expectedCode));
  if(!win||panel){
   const expected=panel?1:2;
   for(let n=0;n<20&&clicked<expected;n++)await sleep(100);
   sample?.check();
   assert.equal(clicked,expected);assert.equal(loads,expected+Number(panel&&!bot)+Number(idle)+Number(reopen))
  }
  if(timing){
   console.log(here,{paints,streamed});
   if(process.env.SKIFF_BROWSER_STREAM==='1')assert.ok(paints>0&&streamed>0)
  }
  assert.deepEqual(errors,[]);
  await barrier('finished',true);
  console.log(here,'PASS',panel?'staged hint':room.provider,'correct page, automatic panel, same tab after reply, real click and close')
 }catch(e){
  if(page)try{
   const debug=await page.evaluate(()=>({visible:!!document.querySelector('#peerLog'),selected:remoteUI.current()?.tool,
    tab:!!browserComputer.selected(),image:!!document.querySelector('.peerImage img')?.naturalWidth,controls:document.querySelectorAll('.peerTarget').length,
    note:document.querySelector('.peerWebNote')?.textContent?.slice(0,70)}));
   console.error(here,JSON.stringify(debug))
  }catch{}
  publish('error',true);throw e
 }finally{
  await browser?.close();client?.socket.close();host?.socket.close();
  if(server){server.close();server.closeAllConnections()}
  await viewer?.cleanup();
  await x.cleanup()
 }
}
main().catch(e=>{
 const line=e.stack?.split('\n').find(s=>s.includes('paired-browser.cjs'))?.match(/\.cjs:(\d+)/)?.[1];
 console.error('Failed',stage,e.code||e.name,'line',line);
 if(panel||!live||/^Test daemon |^Fixture daemon |^local daemon /.test(e.message))console.error(String(e.message).slice(0,150));
 process.exitCode=1
});
