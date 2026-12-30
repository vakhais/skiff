// Native paired browser smoke. Uses the real address bar, device selector
// and isolated WebView. Never logs an address, page text or login data.
(async()=>{
 const {emit}=window.__TAURI__.event;
 const note=(stage,data={})=>emit('smoke-progress',{stage,...data});
 const wait=async(fn,desc,seconds=18)=>{
  const start=Date.now();
  while(Date.now()-start<seconds*1000){
   if(await fn())return;
   await new Promise(r=>setTimeout(r,100))
  }
  const message=($('#notice')?.textContent||$('#peerBrowser [role=status]')?.textContent||'').slice(0,85);
  throw Error(desc+' '+message)
 };
 const check=(yes,desc)=>{if(!yes)throw Error(desc)};
 let last,prev='';
 const status=()=>{
  const view=$('.pageView'),rect=view?.getBoundingClientRect();
  const val={hidden:document.hidden,dialog:dialog.open?ui.modal||'unknown':false,tray:!!view?.closest('.trayClosed'),
   picker:!!$('[data-web-address]'),url:!!$('[data-page-url]'),popup:!!ui.popup,menu:!!$('.skiffMenu'),
   selected:!!liveBrowser.device(),top:Math.round(rect?.y),bottom:Math.round(rect?.bottom),height:innerHeight};
  if(prev!==JSON.stringify(val)){prev=JSON.stringify(val);note('view',val)}
 };
 const probe=async(test,desc,seconds=24)=>{
  await wait(async()=>{
   try{const p=await liveBrowser.probe('routeProbe');if(p){
    if(!last)await note('initial',p);
    last=p;return test(p)
   }}
   catch(e){
    if(!$('.pageView'))throw Error(($('#notice')?.textContent||String(e)).slice(0,100));
    if(!last){last={error:true};await note('probe-error',{issue:String(e).slice(0,60)})}
   }
  },desc,seconds);
  check(!last.ipc,'privileged API in page')
 };
 const enter=(el,url)=>{
  el.focus();el.value=url;el.dispatchEvent(new Event('input',{bubbles:true}));
  el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
 };
 async function run(url,type){
  last=null;
  await wait(()=>$('[data-web-address]'),'new tab');
  const now=performance.now();
  enter($('[data-web-address]'),url);
  await wait(()=>$('.pageView')&&!dialog.open,'native child');
  await probe(p=>p.visible&&p.width>40&&p.ready!=='loading'&&p.css>=1&&
    (type==='sample'?p.fixture:type==='public'?p.site&&p.images>3:p.link||p.login),'styled page',40);
  await note(type+'-ready',{ms:Math.round(performance.now()-now),...last});
  if(type==='public'){
   await liveBrowser.probe('routeScroll');
   await probe(p=>p.trace?.length===9,'initial scroll');
   await note('loading-scroll',{frames:last.trace});
   check(last.trace.every(([ms,delta])=>ms>=0&&Math.abs(delta)>0),'initial scroll lost');
   await probe(p=>p.ready==='complete','full load')
  }
  if(last.overflow){
   await liveBrowser.probe('routeScroll');
   await probe(p=>p.trace?.length===9,'idle scroll');
   await note(type+'-scroll',{frames:last.trace});
   check(last.trace.every(([ms,delta])=>ms>=0&&Math.abs(delta)>0),'scroll lost')
  }else check(type==='site','page not scrollable');
  await probe(p=>p.link||p.login,'login link');
  const click=performance.now();
  const clicked=!last.login;
  if(clicked)await liveBrowser.probe('routeLogin');
  await probe(p=>p.login&&p.ready!=='loading','login page',35);
  await note(type+'-login',{clicked,ms:clicked?Math.round(performance.now()-click):null,styled:last.css>0});
  const close=$('[data-go^="page:close:"]');
  check(close,'close tab');close.click();
  await wait(()=>!$('.pageView')&&$('[data-web-address]'),'closed tab')
 }
 try{
  await wait(()=>desktop.ready,'desktop');
  const [mode,port,office]=JSON.parse(await sourceApi('local_projects',{action:'restartPhase'}));
  await refreshRoots();await remoteUI.refresh();
  const peer=Object.keys(remoteUI.peers())[0];
  check(peer&&Object.keys(remoteUI.peers()).length===1,'expected a single fixture peer');
  if(mode==='default'){
   const room=()=>remoteUI.rooms().find(r=>r.peer===peer&&r.session&&r.browserAccess);
   await wait(room,'test room');
   await remoteUI.view(room());await wait(()=>$('#peerDraft')&&!remoteUI.current().offline,'room active');
   await remoteUI.action('tool:browser')
  }else{
   const root=localRoots.find(p=>p.name==='route-sample');
   check(root,'fixture project');
   await wait(()=>agentProviders.some(a=>a.id==='codex'&&a.ready),'fixture provider');
   newAgentChat('codex',root);render();
   if(port&&!office){
    tool(3,true);
    await wait(()=>$('[data-go="termLive"]'),'local shell button');
    $('[data-go="termLive"]').click();
    await wait(()=>activeLeaf(currentTab())?.live?.epoch,'one-click local shell');
    const leaf=activeLeaf(currentTab());
    check(leaf.live.id==='@terminal','temporary local terminal');
    termAction('termClose',leaf.id);
    check(!dialog.open,'unexpected local prompt');
    await note('local-shell')
   }
   tool(2,true);
   check(cur().localId===root.id,'fixture conversation');
   await wait(()=>$('[data-go="toolMore"]')||$('[data-go="webComputer:choose"]'),'picker');
   perform('webComputer:choose:browser');
   const choose=$('[data-go="webComputer:device:browser:'+peer+'"]');
   check(choose,'select remote computer');choose.click()
  }
  await wait(()=>liveBrowser.device()?.peer===peer,'network selection');
  await note('selected-'+mode);
  setInterval(status,180);
  await new Promise(r=>setTimeout(r,2300));
  check(!dialog.open,'unexpected dialog');
  if(mode==='public'||office)await run('https://www.naver.com/','public');
  if(port)await run('http://127.0.0.1:'+port+'/','sample');
  if(office)await run(office,'site');
  if(port&&!office){
   if(mode==='default')await remoteUI.action('tool:shell');
   else{
    tool(3,true);
    perform('webComputer:choose:shell');
    const choose=$('[data-go="webComputer:device:shell:'+peer+'"]');
    check(choose,'select command device');choose.click()
   }
   const pane=()=>$(mode==='default'?'#peerToolForm':'[data-computer-tool="shell"]');
   await wait(()=>pane()?.querySelector('textarea'),'default shell');
   const edit=pane().querySelector('textarea');
   edit.value='echo ROUTED_OK';edit.dispatchEvent(new Event('input',{bubbles:true}));
   pane().querySelector('.pgActions .primary').click();
   await wait(()=>pane().querySelector('.peerOutput')?.textContent.includes('ROUTED_OK'),'one-click command');
   check(!dialog.open,'unexpected prompt');
   check(!(await localHost().command('tools',{op:'catalog'})).profiles.length,'unasked registration');
   await note('paired-command')
  }
  await emit('smoke-result','passed')
 }catch(e){
  status();
  if(last)await note('last',last);
  await emit('smoke-result',String(e).slice(0,140)+' '+e.stack?.slice(0,90))
 }
})();
