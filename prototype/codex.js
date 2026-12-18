'use strict';
// Only explicit, new conversations use the local subscription. Never forward
// project history, attachments, or demo queue entries to a provider.
let liveRun=null;
function newCodexChat(root=null){
 if(!desktop.enabled||desktop.child)return;
 const s={...newSession('Codex · 새 대화',2,null,cur().p,0,'로컬 대화'),
  uid:crypto.randomUUID(),provider:'codex',awaitingTitle:true};
 if(root){s.localId=root.id;s.branch=root.name;s.name=root.name+' · 새 대화'}
 state.sessions.push(s);
 openSession(state.sessions.length-1);focusDraft()
}
function liveComposer(s){
 const busy=s.status==='실행 중';
 return `<div class="composer"><div class="entry compDock">
 <div class="compHead">${dot('accent')}<b>Codex · ${s.localId?esc(s.branch):'ChatGPT 구독'}</b><span class="envLabel cut">이 PC · gpt-5.6-sol${s.localId?' · 권한 '+(localRoot(s)?.level||0)+' '+levelName(localRoot(s)):''}</span>
 <span id="delivery">${busy?'응답 중':s.run?.providerSessionId?'이전 대화 이어서':'새 대화'}</span></div>
 ${s.localId?sourceBar(s):''}
 <textarea id="draft" rows="2" aria-label="Codex 메시지" placeholder="Codex에 보낼 메시지…">${esc(s.draft)}</textarea>
 <div class="row inputBar compFoot">${btn('model','Codex · 연결 정보','cPill')}<span class="grow"></span>
 ${busy?ib('stop','Square','Codex 응답 중단','sendIcon'):btn('send',ic('ArrowUp',15),'sendIcon','Codex로 보내기 · Enter')}</div></div></div>`
}
async function sendCodex(s){
 if(!desktop.enabled||desktop.child)return toast('데스크톱 메인 창에서 실행해 주세요.');
 if(liveRun)return toast('진행 중인 Codex 응답을 먼저 완료하거나 중단해 주세요.');
 if(s.refs.length)return toast('텍스트만 전송할 수 있어요. 첨부를 제거하세요.');
 const prompt=s.draft.trim();
 if(!prompt)return focusDraft();
 if(new TextEncoder().encode(prompt).length>64000)return toast('메시지는 64KB까지 보낼 수 있어요.');
 const files=pickedFiles.get(s.uid),agent=agentOn(s);
 if(s.localId&&(!localRoot(s)||(!files&&!agent)))return toast("이 요청에 포함할 파일을 선택하세요.");
 const workspace=!s.localId?null:agent?{session:s.uid,project:s.localId,agent:true,plan:planSessions.has(s.uid)}:
  {session:s.uid,project:s.localId,token:files.token,edit:files.edit&&localRoot(s).level>=1};
 const prior=s.run?.providerSessionId||null;
 const run=beginRun(s,'codex',prior,!!prior);
 liveRun=run;
 nameOnFirstSend(s,prompt,[]);
 s.messages.push({text:prompt,sources:!workspace?undefined:agent?(workspace.plan?"에이전트 · 계획 먼저":"에이전트 실행 · 명령과 변경마다 승인"):(workspace.edit?"변경 제안":"읽기 전용")+" · "+files.files.join(", "),me:true,runId:run,time:now()});
 // Keep the file selection for the next message; edits need a fresh opt-in.
 if(workspace&&!agent)pickedFiles.set(s.uid,{...files,edit:false});
 s.draft='';
 const pending={text:agent?(workspace.plan?'Codex가 계획을 세우고 있어요…':'Codex가 프로젝트 폴더에서 작업 중이에요…'):workspace?.edit?'변경 제안을 만들고 있어요…':'Codex 연결 중…',model:2,time:now(),runId:run,streaming:true};
 s.messages.push(pending);update(true);focusDraft();
 let partial='';
 try{
  const events=new window.__TAURI__.core.Channel();
  events.onmessage=e=>{
   if(liveRun!==run||s.run.id!==run)return;
   if(e.thread){s.run.providerSessionId=e.thread;save()}
   if(e.approval||e.question||e.resolved||e.command||e.fileChange||e.mcp||e.note)return agentEvent(s,pending,e);
   if(!e.delta)return;
   pending.text=partial+=e.delta;
   const line=document.querySelector('#history [data-stream]');
   if(cur()===s&&line){
    const h=$('#history'),end=h.scrollHeight-h.scrollTop-h.clientHeight<8;
    line.textContent=partial;
    if(end)h.scrollTop=h.scrollHeight
   }
  };
  const result=await window.__TAURI__.core.invoke('codex_chat',{run,prompt,prior,events,workspace});
  pending.text=result.text;pending.changes=result.changes;
  for(const c of pending.changes)reviewIds.add(c.id);
  applyRunEvent(s,{sessionId:s.uid,runId:run,seq:1,phase:'completed'})
 }catch(err){
  if(workspace&&!agent&&pickedFiles.get(s.uid)?.token===files.token)pickedFiles.set(s.uid,files);
  const stopped=String(err)==='stopped';
  pending.text=partial|| (stopped?'응답을 중단했어요.':'응답을 받지 못했어요.');
  applyRunEvent(s,{sessionId:s.uid,runId:run,seq:1,phase:stopped?'stopped':'failed',text:stopped?undefined:String(err)})
 }finally{
  delete pending.streaming;liveRun=null;endApprovals(pending);save();
  if(!ui.botPage&&cur()===s)render()
 }
}
function recoverCodex(){
 if(!desktop.enabled||desktop.child)return;
 for(const s of state.sessions){
  if(s.provider!=='codex'||s.status!=='실행 중')continue;
  const m=s.messages.at(-1);
  // Approvals left open when the app quit were never answered and nothing ran.
  if(m?.streaming){delete m.streaming;m.text='이전 연결이 종료됐어요. 메시지를 보내 대화를 이어가세요.';endApprovals(m)}
  applyRunEvent(s,{sessionId:s.uid,runId:s.run.id,seq:s.run.seq+1,phase:'stopped'})
 }
}
