// Only included by the native smoke build. Uses its own storage key.
(async()=>{
 window.addEventListener('unhandledrejection',e=>result('promise '+e.reason));
 const result=msg=>window.__TAURI__.event.emit('smoke-result',msg);
 window.addEventListener('error',e=>result(e.message+' '+e.lineno));
 const pause=ms=>new Promise(done=>setTimeout(done,ms));
 async function until(label,f){
  for(let i=0;i<(desktop.child?75:200);i++){if(f())return;await pause(75)}
  throw Error(label+' '+$('#notice').textContent+' '+$('#sqlText')?.value+' '+$('.dbQuery')?.innerText?.slice(-160))
 }
 const click=id=>document.querySelector('[data-go="'+id+'"]').click();
 const fill=(el,value)=>{el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}))};
 try{
  await until('title',()=>$('.winButtons'));
  const lifecycle=new BroadcastChannel('skiff-native-test');
  const arrived=new Set(),actions=[];
  lifecycle.onmessage=e=>{arrived.add(e.data);actions.push(e.data)};
  if(desktop.child){
   await until('init',()=>desktop.ready);
   const n=lay().tool;
   if(desktop.inner){
    if(n===4){
     if($('#sqlText').value!=='SELECT 812;')throw Error('inner sql missing');
     fill($('#sqlText'),'SELECT 913;');click('dbRun');
     await until('inner query result',()=>$('.resultGrid')?.textContent.includes('913'))
    }else{
     if($('.terminalInput input').value!=='echo inner')throw Error('inner terminal missing');
     fill($('.terminalInput input'),'echo back')
    }
    lifecycle.postMessage('inner'+n);
    await until('return inner',()=>arrived.has('back'+n));
    click('winClose');return
   }
   if(document.querySelectorAll('[data-tab]').length!==1)throw Error('not isolated');
   if(n===4){
    await until('SQL transfer',()=>$('#sqlText')?.value==='SELECT 731 AS n;');
    click('dbRun');await until('sqlite result',()=>$('.resultGrid')?.textContent.includes('731'));
   }else if(n===3){
    await until('terminal transfer',()=>$('.terminalInput input')?.value==='echo main');
    fill($('.terminalInput input'),'echo child')
   }else if(n===1)click('commit:1');
   lifecycle.postMessage('ready'+n);
   await until('return '+n,()=>arrived.has('return'+n));
   if(n===1)click('winClose');
   else{click('dockMenu');click(n===4?'dock:left':'dock:bottom')}
  }else{
   click('winMax');await until('maximize',()=>document.querySelector('[data-go=winMax]').title==='이전 크기로');
   click('winMax');await until('restore',()=>document.querySelector('[data-go=winMax]').title==='최대화');
   click('mode:4');
   if(document.querySelectorAll('.peerPane').length!==1||!$('#draft'))throw Error('default worker conversation');
   click('peerCount');
   if(document.querySelectorAll('.peerPane').length!==2)throw Error('compare workers');
   const views=[...document.querySelectorAll('.peerPane')].map(el=>el.getBoundingClientRect());
   const wide=$('.comparing').clientWidth>=720;
   if(wide!==(views[1].left>views[0].left))throw Error('adaptive comparison');
   if(!wide){
    $('.peerPane:not(.writing) .foldedPeer').click();
    if(!document.activeElement.matches('[data-peer]'))throw Error('worker composer focus')
   }
   click('peerCount');
   if(document.querySelectorAll('.peerPane').length!==1)throw Error('single worker');
   click('mode:5');
   if($('.work')||!$('#draft'))throw Error('focus layout');
   click('mode:3');
   if(!$('.gitPanel')||!$('.reviewCenter'))throw Error('review layout');
   click('layouts');dialog.querySelector('[data-go="mode:0"]').click();ui.repo=0;ui.commit=0;ui.db='harbor-dev';click('tool:4');
   fill($('#sqlText'),'SELECT 731 AS n;');
   fill($('#draft'),'native draft');
   $('#draft').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));
   if(cur().draft!=='native draft')throw Error('IME composition sent a draft');
   click('layouts');
   for(const space of [1,2,0]){
    click('space:'+space);
    if(document.body.dataset.space!==String(space))throw Error('conversation layout');
   }
   closeModal();
   click('theme');click('appearance:1');click('appearance:0');
   closeModal();
   if($('#draft').value!=='native draft'||$('#sqlText').value!=='SELECT 731 AS n;')throw Error('appearance changed editor input');
   click('detach');click('detach');
   await until('DB window',()=>arrived.has('ready4'));
   click('tool:3');fill($('.terminalInput input'),'echo main');click('detach');
   await until('terminal window',()=>arrived.has('ready3'));
   click('tool:1');
   // Synthetic events don't own OS pointer capture. Exercise the same
   // threshold, hit testing and native tear-off request at the panel body.
   const tab=$('[data-tab="1"]'),body=$('.workBody').getBoundingClientRect();
   tab.setPointerCapture=()=>{};
   for(const type of ['pointerdown','pointermove','pointerup']){
    tab.dispatchEvent(new PointerEvent(type,{bubbles:true,isPrimary:true,pointerId:12,
     clientX:body.x+50,clientY:type==='pointerdown'?body.y-12:body.y+80}))
   }
   await until('git window',()=>arrived.has('ready1'));
   if(document.querySelectorAll('[data-tab]').length!==3)throw Error('tab count');
   lifecycle.postMessage('return3');
   await until('bottom',()=>$('.work[data-side="bottom"] .terminalInput input')?.value==='echo child');
   lifecycle.postMessage('return4');
   await until('left',()=>$('.work[data-side="left"] .resultGrid')?.textContent.includes('731'));
   lifecycle.postMessage('return1');
   await until('close docking',()=>!desktop.out&&$('.work[data-side="right"] .gitPanel')&&ui.commit===1);
   if($('#draft').value!=='native draft'||$('.terminalInput input').value!=='echo child'||!$('.resultGrid').textContent.includes('731'))throw Error('handoff');
   if(document.querySelectorAll('[data-tab]').length!==6)throw Error('missing tabs');
   click('dockMenu');click('combine');
   if(document.querySelectorAll('.work').length!==1)throw Error('combine failed');
   click('tool:4');click('dbNew');fill($('#sqlText'),'SELECT 812;');click('tear:4:1');
   await until('query child',()=>arrived.has('inner4'));
   click('tool:3');click('termPlus');click('termOpen:local');
   fill($('.terminalInput input'),'echo inner');click('tear:3:'+terminalState().index);
   await until('shell child',()=>arrived.has('inner3'));
   lifecycle.postMessage('back3');
   await until('term return',()=>$('.terminalInput input')?.value==='echo back');
   lifecycle.postMessage('back4');
   await until('SQL return',()=>$('#sqlText')?.value==='SELECT 913;'&&$('.resultGrid')?.textContent.includes('913'));
   click('dbTab:0');if(!$('.resultGrid')?.textContent.includes('731'))throw Error('sibling result lost');
   const liveTest=false;
   if(liveTest){
    click('model');click('agentNew:codex');
    if(cur().provider!=='codex'||cur().messages.length)throw Error('live session isolation');
    for(const text of ['Reply only SKIFF_OK','Repeat your last answer exactly.']){
     fill($('#draft'),text);click('send');
     for(let n=0;liveRun&&n<300;n++)await pause(75);
     if(cur().status!=='완료'||!cur().run.providerSessionId||!cur().messages.at(-1).text.includes('SKIFF_OK')||!$('#history').textContent.includes('SKIFF_OK'))throw Error('live Codex response '+cur().status)
    }
    fill($('#draft'),'Reply only OK');click('send');click('stop');
    await until('cancel',()=>cur().status==='중단')
   }
   await result('passed')
  }
 }catch(e){await result(String(e)+' '+e.stack)}
})();
