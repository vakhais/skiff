'use strict';
// Peer conversations never replace the local project registry, drafts or tools.
const remoteUI=(()=>{
 const api=(op,args={})=>localHost().command('remote',{op,...args});
 const rpc=(id,request)=>api(id?'rpc':'here',{id,request});
 const rpcId=()=>crypto.randomUUID();
 const button=(action,title,cls='softBtn')=>btn('peer:'+action,title,cls);
 const drafts=new Map(),imports=new Map(),unsent=new Map();
 let status,active,timer,busy=false,rooms=[];
 const input=(id,title,type='text')=>'<label class="setting row">'+title+'<input class="end" type="'+type+'" id="'+id+'" autocomplete="off"></label>';
 const share=s=>api('share',{session:s.uid,name:s.name,provider:s.provider,project:s.localId,model:modelOf(s),prior:s.run?.providerSessionId||null});
 let catalogKey='',refreshing=false;
 function catalog(){
  const items=[];
  const ids=JSON.parse(localStorage.getItem('skiff.shared.ids')||'{}');
  for(const g of projectCatalog())for(const root of g.roots){
   if(root.level<2)continue;
   const s=state.sessions.find(s=>s.localId===root.id&&s.parent===null&&s.provider&&!s.worktree);
   const provider=s?.provider||agentProviders.find(p=>p.ready)?.id||'codex';
   const key=[g.id,root.id,provider].join('/');
   items.push({id:ids[key]??=rpcId(),scope:'p:'+g.id,group:g.name,name:root.name,root:root.id,provider,model:modelOf(s||{provider})||null})
  }
  let changed=false;
  for(const p of profiles){
   if(!p.shareId){p.shareId=rpcId();changed=true}
   const provider=providerOrder[p.model]||'codex';
   items.push({id:ids['bot/'+p.shareId+'/'+provider]??=rpcId(),scope:'b:'+p.shareId,name:p.name,provider,model:modelOf({provider})||null,instruction:p.prompt})
  }
  if(changed)save();
  localStorage.setItem('skiff.shared.ids',JSON.stringify(ids));
  return items
 }
 async function publish(enable=false){
  const items=catalog(),key=JSON.stringify(items);
  if(enable||key!==catalogKey){await api('catalog',{items,enable});catalogKey=key}
 }
 async function refresh(){
  const st=await api('status');
  if(st.computer)await publish();
  const data=await Promise.all([['',{name:'이 컴퓨터'}],...Object.entries(st.peers)].map(async([peer,p])=>{
   try{return (await rpc(peer,{op:'list'})).rooms.map(r=>({...r,peer,host:p.name}))}
   catch{return []}
  }));
  status=st;rooms=data.flat();
  for(const el of $$('[data-computers]'))el.innerHTML=tree(el.dataset.computers==='bots');
  return st
 }
 async function tick(){
  if(refreshing)return;
  refreshing=true;
  try{await refresh()}catch(e){console.warn('computer refresh',String(e))}
  finally{refreshing=false;setTimeout(tick,15000)}
 }
 const keyOf=r=>r.peer+'/'+r.id+'/'+r.start;
 function tree(bot){
  const groups=new Map();
  for(const r of rooms){
   if(!!r.scope?.startsWith('b:')!==bot||(!r.peer&&!r.scope))continue;
   const name=r.peer?r.host:'이 컴퓨터 · 공유';
   const key=r.peer+'/'+(r.group?r.scope:'');
   if(!groups.has(key))groups.set(key,{name:r.group?r.group+' · '+name:name,rows:[]});
   groups.get(key).rows.push(btn('peer:room:'+keyOf(r),ic(bot?'Bot':'MessageSquare',13)+'<span class="cut">'+esc(r.name)+'</span><small class="end">'+esc(r.provider)+'</small>','treeItem'+selected(active?.key===keyOf(r)),r.host+' · '+r.name))
  }
  return [...groups.values()].map(g=>pane(esc(g.name),g.rows.join(''))).join('')
 }
 function scope(device){
  const excluded=device?status.devices[device].excluded||[]:status.excluded;
  const choices=new Map(catalog().map(r=>[r.scope,(r.group?'프로젝트 · '+r.group:'봇 · '+r.name)]));
  modal('peerScope',device?esc(status.devices[device].name)+'에 공유':'컴퓨터 공유 범위',
   '<p>새 항목도 자동으로 포함됩니다. 컴퓨터에서 제외한 항목은 모든 기기에 적용됩니다.</p>'+
   [...choices].map(([id,name])=>{const blocked=device&&status.excluded.includes(id);
   return field(esc(name),'<input type="checkbox" data-scope="'+esc(id)+'" '+(blocked?'disabled':excluded.includes(id)?'':'checked')+'>')}).join('')+
   button('apply:'+(device||''),'저장','primary act')+button('home','취소'))
 }
 async function open(){
  try{
   const st=await refresh();
   const devices=Object.entries(st.devices).map(([id,d])=>field(esc(d.name)+' · '+esc(d.ip),button('scope:'+id,d.computer?'범위 설정':'컴퓨터 공유 허용')+button('revoke:'+id,'연결 해제'))).join('');
   const local=pane('이 컴퓨터',field(esc(st.machine)+'<small>'+(st.ip?esc(st.ip):'공유 안 함')+'</small>',
    (st.computer?button('scope','공유 범위'):'')+(st.ip?button('disable','공유 중지'):'')+button(st.computer&&st.ip?'invite':'enable',st.computer&&st.ip?'기기 추가':'공유','primary act'))+
    '<p class="small">Tailscale · 연결한 기기가 모든 프로젝트(승인 요청 이상)와 봇의 공유 대화에서 실행하고 승인할 수 있어요. 개인 대화는 분리됩니다.</p>'+devices+
    st.rooms.filter(r=>!r.scope).map(r=>field(esc(r.name),button('unshare:'+r.id,'개별 공유 해제'))).join(''));
   modal('peers','컴퓨터',local+pane('연결한 컴퓨터','<div id="peerRooms">'+Object.entries(st.peers).map(([id,p])=>{
    const list=rooms.filter(r=>r.peer===id);
    return field(esc(p.name)+' · '+esc(p.ip)+'<small>'+esc(list.map(r=>r.name).join(', ')||'공유 항목 없음 또는 연결 끊김')+'</small>',button('forget:'+id,'삭제'))
   }).join('')+'</div>',button('home','새로고침')+button('add','컴퓨터 추가','primary act'))+btn('hostSamples','기존 호스트별 세션','softBtn'))
  }catch(e){toast(String(e))}
 }
 function leave(){
  clearTimeout(timer);active=null
 }
 function inline(){
  const r=active;if(!r)return '';
  return '<div class="desk '+(ui.botPage?'botDesk':lay().hidden?'noTree':'')+'">'+rail()+(ui.botPage?botSide():sideTree()+'<div class="split treeSplit" data-split="tree"></div>')+
   '<div class="stage col"><header class="appbar row" data-tauri-drag-region>'+ib(ui.botPage?'botList':'tree','PanelLeft','목록','flatIc',15)+'<span class="cut">'+esc(r.group||r.host)+' / '+esc(r.name)+'</span><span class="dragSpacer grow" data-tauri-drag-region></span><small id="peerNetwork">연결 중</small>'+button('back','닫기')+desktop.controls()+'</header>'+
   '<div class="pair alone"><main class="chat col"><div class="scroll dialogue" id="history"><div class="historyInner" id="peerLog"></div></div>'+
   '<div class="composer"><div class="entry compDock"><div class="compHead">'+ic('Monitor',13)+esc(r.host)+' · '+esc(r.provider)+' · '+(r.scope?.startsWith('b:')?'대화 전용':'승인 요청')+'</div><textarea id="peerDraft" aria-label="공유 대화" placeholder="메시지 입력" rows="3" style="width:100%"></textarea><div class="row inputBar compFoot"><small>Ctrl / ⌘ + Enter</small><span class="end" id="peerControl"></span></div></div></div></main></div></div></div>'
 }
 function project(events){
  const list=[],turns=new Map();
  for(const {body:b,run} of events){
   if(b.prompt&&!turns.has(run)){
    const row={run,prompt:b.prompt,text:'',open:new Map(),streaming:true};
    turns.set(run,row);list.push(row)
   }
   const t=turns.get(run);if(!t)continue;
   if(b.delta){t.text+=b.delta;t.streamed=true}
   const q=b.approval||b.question;
   if(q&&!q.status)t.open.set(q.id,q);
   if(b.resolved)t.open.delete(b.resolved.id);
   if(b.done){
    t.streaming=false;t.open.clear();
    t.text=b.done.result?.text||t.text;
    t.error=b.done.error==='host_interrupted'?'데몬 종료로 중단':b.done.error
   }
  }
  return list
 }
 async function sync(room){
  const data=await rpc(room.peer,{op:'sync',session:room.id,from:room.seq||0});
  if(data.start!==room.start)throw Error('공유 범위가 바뀌었어요. 다시 열어 주세요.');
  room.events??=[];
  for(const e of data.events)if(e.seq>(room.seq||0)){room.events.push(e);room.seq=e.seq}
  return project(room.events)
 }
 function paint(room,rows){
  const target=$('#peerLog');if(!target)return;
  const scroll=$("#history"),bottom=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<35;
  room.pending=[];
  target.innerHTML=rows.map(t=>'<article class="mine row"><div class="userBlock"><div class="utter">'+esc(t.prompt)+'</div></div></article>'+
   '<article class="reply"><i class="turnNode"></i><div class="col"><small>'+esc(room.provider)+' · '+(t.streaming?t.open.size?'승인 대기':'작업 중':t.error?'중단':'완료')+'</small>'+
   renderReply(t)+(t.error?'<p class="gold">'+esc(t.error)+'</p>':'')+[...t.open.values()].map(a=>{
    const i=room.pending.push({a,run:t.run})-1;
    if(!a.questions)return approvalCard(a,'peer:answer:'+i);
    return a.questions.map((q,j)=>input('peerQ'+i+'-'+j,esc(q.question||q.header),q.isSecret?'password':'text')).join('')+button('answer:'+i+':reply','답하기')+button('answer:'+i+':decline','건너뛰기')
   }).join('')+'</div></article>').join('')||'<p class="small">공유를 시작한 이후의 대화가 표시됩니다.</p>';
  const live=rows.at(-1)?.streaming;room.run=live?rows.at(-1).run:null;
  $('#peerControl').innerHTML=live?button('cancel','작업 중단'):button('send','전송','primary act');
  if(bottom||room.pending.length)scroll.scrollTop=scroll.scrollHeight
 }
 async function poll(room){
  if(room!==active||!$('#peerLog'))return;
  const prev=room.seq;
  try{
   const rows=await sync(room);
   if(room!==active||!$('#peerLog'))return;
   $('#peerNetwork').textContent='연결됨';
   if(prev!==room.seq||!room.pending||!$('#peerLog').childElementCount)paint(room,rows)
  }catch(e){
   if(room!==active||!$('#peerNetwork'))return;
   $('#peerNetwork').textContent='연결 중단 · '+String(e);
   $('#peerControl').innerHTML='';$('#peerLog').innerHTML='';room.pending=null
  }
  clearTimeout(timer);if(active!==room||!$('#peerLog'))return;
  timer=setTimeout(()=>poll(room),room.run?650:1800)
 }
 function view(item){
  if(!item)return;
  if(dialog.open)closeModal();
  leave();active={...item,key:keyOf(item)};
  ui.botPage=!!item.scope?.startsWith('b:');ui.drawer=ui.botDrawer=false;
  render();return active.ready
 }
 function mount(){
  if(!active||!$('#peerDraft'))return;
  const r=active;
  $('#history').dataset.sid=r.key;
  clearTimeout(timer);
  if(r.pending&&r.events)paint(r,project(r.events));
  const box=$('#peerDraft');box.value=drafts.get(r.key)||'';
  box.oninput=()=>drafts.set(r.key,box.value);
  box.onkeydown=e=>{
   if(!e.repeat&&!e.isComposing&&e.keyCode!==229&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){
    e.preventDefault();if($('#peerControl [data-go="peer:send"]'))action('send')
   }
  };
  return r.ready=poll(r)
 }
 async function action(go){
  if(busy)return;
  const [op,id,choice]=go.split(':');
  busy=true;
  try{
   if(op==='home')return await open();
   if(op==='back'){leave();return render()}
   if(op==='scope')return scope(id);
   if(op==='apply'){await api('scope',{device:id||null,excluded:$$('[data-scope]:not(:checked)').map(el=>el.dataset.scope)});return await open()}
   if(op==='room')return await view(rooms.find(r=>keyOf(r)===id));
   if(op==='add')return modal('peerAdd','컴퓨터 추가','<p>다른 컴퓨터의 Skiff에서 공유를 누르고 코드를 붙여 넣으세요.</p>'+input('peerCode','연결 코드','password')+button('join','연결','primary act'));
   if(op==='enable')await publish(true);
   if(op==='invite'||op==='enable'){
    await refresh();const {token,qr}=await api('invite');
    modal('peerInvite','기기 페어링','<p>다른 Skiff에서 컴퓨터 추가를 선택하세요. 코드는 10분간 한 번만 사용할 수 있어요.</p><svg width="230" height="230" viewBox="0 0 '+qr.size+' '+qr.size+'" style="background:white"><path fill="black" d="'+qr.path+'"/></svg><textarea readonly id="inviteCode" aria-label="일회용 코드" style="width:100%"></textarea>'+button('copy','코드 복사')+button('home','돌아가기'));
    $('#inviteCode').value=token;return
   }
   if(op==='copy'){const node=$('#inviteCode');node.select();await navigator.clipboard.writeText(node.value);return toast('복사했어요.')}
   if(['send','answer','cancel'].includes(op)){
    const r=active,box=$('#peerDraft');
    if(!r||!box)return;
    const request={session:r.id,start:r.start,id:rpcId(),op};
    if(op==='send'){
     if(r.run||!box.value.trim())return;
     request.op='turn';request.prompt=box.value;
     const prior=unsent.get(r.key);
     if(prior?.prompt===box.value)request.id=prior.id;
     unsent.set(r.key,request)
    }else if(op==='cancel'){request.run=r.run}
    else{
     const {a,run}=r.pending[+id];
     request.run=run;request.approval=a.id;request.decision=choice;
     if(choice==='reply')request.decision={answers:Object.fromEntries(a.questions.map((q,j)=>[q.id,[$('#peerQ'+id+'-'+j).value]]))}
    }
    const result=await rpc(r.peer,request);
    if(op==='send'&&active===r&&result.run){r.run=result.run;$('#peerControl').innerHTML=button('cancel','작업 중단')}
    if(op==='send'&&box.value===request.prompt&&(!drafts.has(r.key)||drafts.get(r.key)===request.prompt)){box.value='';if(active===r&&$("#peerDraft"))$("#peerDraft").value="";drafts.delete(r.key);unsent.delete(r.key)}
    return
   }
   if(op==='join')await api('join',{token:$('#peerCode').value.trim()});
   else if(op==='unshare')await api(op,{session:id});
   else await api(op,{id});
   await open()
  }catch(e){toast(String(e))}finally{busy=false}
 }
 function incoming(e){
  const s=state.sessions.find(t=>t.uid===e.session);
  if(!s||!s.provider||s.messages.some(m=>m.runId===e.run))return;
  const chain=(imports.get(s.uid)||Promise.resolve()).then(async()=>{
   if(s.messages.some(m=>m.runId===e.run))return;
   if(running(s)){
    setTimeout(()=>incoming(e),500);return
   }
   const prior=s.run?.providerSessionId;
   beginRun(s,s.provider,prior,!!prior);s.run.id=e.run;s.run.hostTurn=true;
   const pending={text:'',startedAt:Date.now(),time:now(),runId:e.run,model:providerIndex(s.provider),streaming:true};
   s.messages.push({me:true,runId:e.run,time:now(),text:e.body.prompt,sources:'원격 지시'},pending);
   liveRuns.set(s.uid,{id:e.run,root:s.localId});save();
   if(cur()===s&&!dialog.open)render();
   await trackHostTurn(s,pending,null,e.body.prompt,null,true)
  });
  imports.set(s.uid,chain);return chain
 }
 async function restore(){
  tick();const st=await api('status');
  for(const room of st.rooms){
   const session=state.sessions.find(s=>s.uid===room.id);if(!session)continue;
   let from=room.start;
   for(;;){
    const {events}=await rpc('',{op:'sync',session:room.id,from});
    for(const e of events)if(e.body.remote&&e.body.prompt)incoming({...e,session:room.id});
    if(!events.length)break;
    from=events.at(-1).seq
   }
  }
 }
 return {inline,tree,leave,mount,publish,refresh,open,action,api,rpc,sync,view,share,incoming,restore}
})();
