'use strict';
// One timeline, one execution host. Local legacy records stay on their
// original computer; only turns accepted by skiffd enter the live log.
const liveBots=(()=>{
 const idOf=t=>t.roomId||t.uid;
 const matches=(t,r)=>!!t&&!!r&&!r.peer&&r.id===idOf(t)&&r.scope==='b:'+t.botId;
 const owns=t=>!!t&&nativeProjects()&&ui.botPage&&ui.botView==='chat'&&!remoteUI.current()&&currentThread()===t;
 const forThread=(t,r)=>!t||matches(t,r)?r:null;
 const label=(t,r)=>t?botName(t.bot):r.botName||r.name;
 const nameOf=r=>providerNames[r.provider]||r.provider;
 const icon=(r,size)=>pixelBots.has(r.icon)||lineIcons.some(([key])=>key===r.icon)?botArt(r.icon,size,!!r.run):botArt('Bot',size,false);
 function location(t,r){
  const p=t&&profiles[t.bot],host=t?remoteUI.machine():r.host;
  const machine=ic('Monitor',13)+'<span class="cut"'+(t?'':' id="peerHost"')+'>'+esc(host)+'</span>';
  const target=t?t.projectLink?.name:r.repo;
  const choose=p&&(p.projectLinks?.length||t.projectLink);
  const detail=ic(target?'Folder':'Bot',13)+'<span class="cut">'+esc(target||label(t,r))+'</span>';
  return '<div class="row dockLocation" role="group" aria-label="실행 위치">'+
   (p?btn('botEdit',machine,'cut','실행 컴퓨터 · '+host+' · 봇 설정'):'<span class="cut row">'+machine+'</span>')+
   (choose?btn('botTarget',detail+ic('ChevronDown',12),'cut',(target||'기본 대화')+' · 프로젝트별 대화 선택'):'<span class="cut row">'+detail+'</span>')+
   (target?'<span class="cut row">'+ic('Shield',13)+'승인 요청</span>':'')+'</div>'
 }
 function actions(t,r){
  const p=t&&profiles[t.bot],provider=t?.legacyProvider||(p?providerOrder[p.model]:r.provider);
  const choice=p?botSettingsFor(t,p,provider,modelOf({provider})):r;
  const who=label(t,r),model=choice.model,caption=model?pickedModel(provider,model,choice.effort):nameOf({provider});
  const mark=providerMark(provider)+'<span class="cut">'+esc(caption)+'</span>';
  const title=[nameOf({provider}),caption].filter(Boolean).join(' · ');
  const agent=p&&!t.legacyProvider?btn('botThreadModel',mark+ic('ChevronDown',12),'cPill',title+' · 이 대화의 모델과 추론 강도'):
   '<span class="row cPill" title="'+esc(title)+'">'+mark+'</span>';
  const stop=r?.run&& !r.offline;
  const send=!r?.blocked&&!r?.offline&&(!!r?.rows||t&&!t.home&&!t.live&&!t.roomId)&&!r?.run;
  return location(t,r)+'<span class="grow"></span>'+agent+'<span class="row" id="peerControl">'+(stop?
   ib('peer:cancel','Square','응답 중단','cIc',15):
   btn(t?'botSend':'peer:send',ic('ArrowUp',16),'sendIcon',who+'에게 보내기',send?'':'disabled'))+'</span>'
 }
 function chat(t,room){
  const r=forThread(t,room),name=label(t,r);
  const legacy=t?.messages.length?'<details class="botPrior"'+(t.latest?'':' open')+'><summary>이전 기록 · '+t.messages.length+'개</summary>'+botMessages(t)+'</details>':'';
  const history='<div id="history" class="scroll dialogue"><div class="historyInner">'+legacy+'<div id="peerLog"></div></div></div>';
  if(t&&!profiles[t.bot])return '<main class="chat col">'+history+'<div class="small pad">연결된 봇이 없는 이전 기록</div></main>';
  return '<main class="chat col">'+history+
   '<div class="composer liveComposer botComposer"><div id="botProblem" class="small gold" role="status"></div><div class="entry compDock">'+
   '<textarea id="'+(t?'botDraft':'peerDraft')+'" rows="2" aria-label="'+esc(name)+'에게 메시지 입력" placeholder="'+esc(name)+'에게 메시지 입력…">'+esc(t?.draft||'')+'</textarea>'+
   '<div class="row inputBar compFoot">'+actions(t,r)+'</div></div></div></main>'
 }
 function paint(r){
  const t=r.botThread,bar=$('.botComposer .compFoot');
  if(!bar)return;
  const html=actions(t,r);
  if(bar.shown!==html){patchLiveContent(bar,html,true);bar.shown=html}
  const issue=$('#botProblem');
  if(issue&&!r.offline)issue.textContent=r.blocked?(t&&profiles[t.bot]?.host?'봇 설정에서 실행 컴퓨터를 선택하세요.':'프로젝트 연결과 실행 권한을 확인하세요.'):'';
  const box=$('#peerDraft');
  if(box)box.readOnly=!!r.offline||!r.rows||!!r.blocked;
 }
 function welcome(r){
  return r.botThread?.messages.length?'':'<div class="welcome botWelcome">'+icon(r,28)+'<h2>'+esc(r.botName||r.name)+'</h2></div>'
 }
 function remember(t,latest,prompt){
  if(t.latest?.seq>latest.seq||JSON.stringify(latest)===JSON.stringify(t.latest))return;
  t.latest=latest;
  if(prompt)nameOnFirstSend(t,prompt);
  if($('#botList'))patchLiveContent($('#botList'),botList(),true);
  if(t.routine!=null&&ui.botRoutine==null&&ui.botPanel===1&&$('.botInfo'))patchLiveContent($('.botInfo'),botInspector());
  save()
 }
 // A reply, question or stop can arrive after the user switched to a
 // different conversation. Keep only the sidebar preview in UI state.
 function background(e){
  const t=threads.find(t=>idOf(t)===e.session);
  if(!t||owns(t)||e.body.worker||t.latest?.seq>=e.seq)return;
  const {prompt,done,approval}=e.body;
  if(!prompt&&t.latest?.run!==e.run)return;
  const status=approval?'확인 필요':!done?'작업 중':done.error?'중단':'완료';
  const time=e.at?new Date(e.at*1000).toTimeString().slice(0,5):now();
  remember(t,{run:e.run,time,status,seq:e.seq,text:(done?.result?.text||status).slice(0,120)},prompt)
 }
 function refresh(t,rows,seq){
  const last=rows.at(-1);
  if(!last||!t||!owns(t))return;
  const status=last.open.size?'확인 필요':last.streaming?'작업 중':last.error?'중단':'완료';
  const latest={run:last.run,time:last.replyTime||last.time||'',status,seq,
   text:last.streaming||last.error?status:(last.text||last.prompt||'').slice(0,120)};
  if(last.streaming&&t.latest?.run===last.run&&t.latest.status===status)return;
  remember(t,latest,rows[0].prompt)
 }
 function peerInfo(r,topics,keyOf){
  const rows=topics.filter(v=>v.bot&&v.peer===r.peer&&v.scope===r.scope);
  const row=v=>{
   const run=v.runAt&&new Date(v.runAt);
   const title=v.home?'기본 대화':v.name,when=run?nearDay(dayStamp(run))+' '+run.toTimeString().slice(0,5):'';
   return btn('peer:room:'+keyOf(v),'<span class="cut grow">'+esc(title)+'</span><small>'+esc(v.status||when||v.repo||'')+'</small>',
    'toolRow'+selected(v.id===r.id),title+(when?' · '+when:''))
  };
  const runs=rows.filter(v=>v.runAt).sort((a,b)=>b.runAt-a.runAt);
  const needs=each([...(r.pending||[])],([i,{a}])=>taskRequest('peer:locate:'+i,a.questions?'답변 대기':'승인 대기',r.host,r.repo||r.name));
  return '<div class="botId row">'+icon(r,28)+'<span class="grow"><b class="cut">'+esc(r.botName||r.name)+'</b><small class="cut">'+esc(r.host)+'</small></span></div>'+
   (needs?'<h3>확인 필요</h3>'+needs:'')+'<h3>대화</h3>'+each(rows.filter(v=>!v.runAt).sort((a,b)=>Number(b.home)-Number(a.home)),row)+
   (runs.length?'<h3>실행 기록</h3>'+each(runs,row):'')
 }
 function peerWorkspace(r,topics,keyOf){
  const title=r.home?r.name:r.botName+' · '+r.name;
  const tab=viewTab('showChat','<span id="peerBotTitle" class="cut">'+esc(title)+'</span>',true,title,
   {cls:'chatTab',close:ib('peer:back','X','대화 닫기','flatIc',13)});
  return '<div class="desk botDesk'+(ui.botFold?' noTree':'')+'">'+botSide()+
   '<div class="stage col"><header class="appbar row" data-tauri-drag-region>'+ib('botList','PanelLeft','봇 목록','flatIc treeOpen',15)+
   viewTabs(tab)+'<span class="dragSpacer grow" data-tauri-drag-region></span><small id="peerNetwork" role="status" class="connecting">연결 중</small>'+
   '<div class="row headerActions">'+botPanelToggle()+'</div>'+desktop.controls()+'</header>'+
   '<div class="pair botPair'+(ui.botHide?' noInfo':'')+'">'+chat(null,r)+
   '<aside class="botInfo col '+(ui.botDetails?'shown':'')+'" aria-label="봇 정보"><div class="toolHead row"><b>봇</b><span class="grow"></span>'+
   ib('botDetails','X','봇 패널 닫기','flatIc botClose',14)+'</div><div id="peerTasks" class="scroll toolRows">'+
   peerInfo(r,topics,keyOf)+'</div></aside></div></div></div>'
 }
 function threadModel(anchor){
  const t=currentThread(),p=t&&profiles[t.bot];
  if(!p||!owns(t)||t.legacyProvider)return;
  const provider=providerOrder[p.model],choice=botSettingsFor(t,p,provider,modelOf({provider}));
  const valid=()=>owns(t)&&p===profiles[t.bot]&&provider===providerOrder[p.model];
  return openModels(anchor,{
   provider,...choice,efforts:t.picks?.[provider]?.efforts,
   reset:t.picks?.[provider]?'봇 기본값으로 복원':'',
   valid,select:(model,effort)=>{
    if(!valid())return false;
    if(t.outgoing||remoteUI.botRoom()?.run){
     toast('응답이 끝나면 이 대화의 모델을 바꿀 수 있어요.');return false
    }
    if(model){
     t.picks??={};
     const pick=t.picks[provider]??={provider};
     selectModel(pick,model,effort)
    }else if(t.picks)delete t.picks[provider];
    save();changed(t);
    return !!model
   }
  })
 }
 function chooseLink(link){
  const bot=ui.bot;
  if(!link)return openThread(homeId(bot));
  const t=threads.findIndex(t=>t.bot===bot&&t.projectHome&&sameBotLink(t.projectLink,link));
  openThread(t<0?threads.push(makeThread(bot,link.name,{projectHome:true,projectLink:{...link},live:true}))-1:t);
  $('#botDraft')?.focus()
 }
 function pickTarget(anchor){
  const list=profiles[ui.bot].projectLinks;
  const actions=[{label:'기본 대화',run:()=>chooseLink()},...list.map(l=>({label:l.name,run:()=>chooseLink(l)}))];
  skiffMenus.list(anchor,actions,{name:'프로젝트별 대화',width:240,choice:true,selected:1+list.findIndex(l=>l.root===currentThread().projectLink?.root)})
 }
 function projects(p){
  const choices=projectCatalog().map(g=>{
   const saved=p.projectLinks?.find(l=>l.id===g.id&&g.roots.some(r=>r.id===l.root));
   const root=g.roots.find(r=>r.id===saved?.root)||g.roots[0];
   const name=g.ids.length>1?g.name+' · '+root.name:g.name;
   return {id:g.id,name,root:root.id,allowed:root.level>=2,checked:!!saved}
  });
  // Do not silently rebind to a checkout with the same name after a removal.
  for(const l of p.projectLinks||[])if(!choices.some(v=>v.id===l.id&&v.root===l.root))choices.push({...l,allowed:false,checked:true});
  if(!choices.length)return '';
  return '<fieldset><legend>프로젝트</legend><div class="botLinks">'+each(choices,l=>
   '<label class="row"><input type="checkbox" name="botLink" value="'+esc(l.root)+'" data-group="'+esc(l.id)+'" data-name="'+esc(l.name)+'"'+(l.checked?' checked':'')+(!l.allowed&&!l.checked?' disabled':'')+'><span class="cut">'+esc(l.name)+'</span>'+(!l.allowed?'<small>연결 확인 필요</small>':'')+'</label>')+
   '</div><small>프로젝트마다 별도 대화에서 메인용 MCP와 스킬을 사용합니다.</small></fieldset>'
 }
 const links=form=>Array.from(form.querySelectorAll('input[name="botLink"]:checked'),el=>({root:el.value,id:el.dataset.group,name:el.dataset.name}));
 function modelButton(p){
  const name=p.agentModel?pickedModel(providerOrder[p.model],p.agentModel,p.effort):'기본 모델';
  return btn('botPickModel','<span class="cut">'+esc(name)+'</span>'+ic('ChevronDown',12),'setPick',name+' · 모델 선택')
 }
 function fields(p){
  const here=esc(remoteUI.machine());
  return (p.host?setChoice('실행 컴퓨터','botHost',[remoteUI.machine(),'이전 예시 · '+(hosts[p.host]||'미지정')],1):setLine('실행 컴퓨터','<span class="cut">'+here+'</span>'))+
   setChoice('에이전트','botModel',providerOrder.map(id=>providerNames[id]),p.model)+
   setLine('모델','<input name="effort" type="hidden" value="'+esc(p.effort||'')+'"><input name="agentModel" type="hidden" value="'+esc(p.agentModel||'')+'">'+modelButton(p))+
   setChoice('기기 도구','botDeviceTools',['사용 안 함','연결된 기기 자동 사용'],botDeviceAccess(p)?1:0)+
   setChoice('워커','botWorkers',['사용 안 함',...Array.from({length:5},(_,i)=>'동시 '+(i+1)+'명')],botWorkerLimit(p))+
   projects(p)+
   '<div data-role-picker'+(p.projectLinks?.length?'':' hidden')+'>'+setLine('역할 프로필',btn('botRole','지침·모델 불러오기','setPick','프로젝트 역할의 지침 추가와 모델 적용'))+'</div>'+
   botField('기본 지침','<textarea id="bot_prompt" name="prompt" rows="3" placeholder="맡길 일과 지켜야 할 점">'+esc(p.prompt||'')+'</textarea>')+
   '<details class="botMemory"><summary>봇 전용 메모</summary>'+
   '<label class="row"><input name="useMemory" type="checkbox"'+(p.useMemory?' checked':'')+'>이 봇의 대화에 메모 사용</label>'+
   '<textarea id="bot_memory" name="memory" aria-label="봇 전용 메모" rows="3" placeholder="봇이 기억할 내용">'+esc(p.memory||'')+'</textarea>'+
   '<small>공유 대화에도 적용됩니다. 비밀번호나 키를 입력하지 마세요.</small></details>'+
   ([p.mcp,p.skills].some(Boolean)?'<details class="botMemory"><summary>이전 설정 기록</summary><p class="small">MCP · '+esc(p.mcp||'없음')+'<br>스킬 · '+esc(p.skills||'없음')+'</p></details>':'')
 }
 function read(form,old){
  return {host:form.querySelector('[data-select="botHost"]')&&pickedIndex(form,'botHost')?old?.host:0,
   deviceTools:pickedIndex(form,'botDeviceTools')===1,workerLimit:pickedIndex(form,'botWorkers'),
   projectLinks:links(form),agentModel:form.elements.agentModel.value,effort:form.elements.effort.value||null,useMemory:form.elements.useMemory.checked}
 }
 function setModel(form,value,level=null){
  form.elements.effort.value=level||'';
  const el=form.elements.agentModel;el.value=value;
  const button=form.querySelector('[data-go="botPickModel"]');
  button.querySelector('.cut').textContent=value?pickedModel(providerOrder[pickedIndex(form,'botModel')],value,level):'기본 모델';
  button.title=(value||'기본 모델')+' · 모델 선택'
 }
 function model(anchor){
  const form=anchor.form,provider=providerOrder[pickedIndex(form,'botModel')];
  return openModels(anchor,{
   provider,model:form.elements.agentModel.value,effort:form.elements.effort.value||null,
   valid:()=>form.isConnected&&providerOrder[pickedIndex(form,'botModel')]===provider,
   load:async id=>[{id:'',name:'기본 모델'},...await workerModels(id)],
   select:(value,level)=>{setModel(form,value,level);commit(form)}
  })
 }
 function commit(form){if('live' in form.dataset)leftField(form);else keepNew(form)}
 async function role(anchor){
  const form=anchor.form,list=links(form);
  if(!list.length)return toast('연결한 프로젝트를 선택하세요.');
  try{
   const result=await localHost().command('projectRoles',{op:'list',projects:list.map(l=>l.root)});
   if(!form.isConnected)return;
   const choices=result.projects.flatMap(g=>g.profiles.map(p=>({label:p.name,description:list.find(l=>l.root===g.project)?.name,
    run:()=>{
     if(p.provider&&providerOrder.includes(p.provider))form.querySelector('[data-select="botModel"]').selectedIndex=providerOrder.indexOf(p.provider);
     setModel(form,p.model||'');
     const guidance=p.instruction?.trim(),prior=form.elements.prompt.value.trim();
     if(guidance&&!prior.includes(guidance))form.elements.prompt.value=[prior,guidance].filter(Boolean).join('\n\n');
     commit(form)
    }})));
   if(!choices.length)return toast('연결한 프로젝트에 저장된 역할이 없어요.');
   skiffMenus.list(anchor,choices,{name:'지침 추가와 모델 적용',width:265})
  }catch(e){toast(String(e))}
 }
 function changed(t){
  if(!owns(t))return;
  const r=remoteUI.botRoom();
  if(r)paint(r);
  const log=$('#peerLog');
  if(log&&!log.rendered)log.replaceChildren();
  remoteUI.loadBot(t,true).catch(e=>problem(t,e))
 }
 function problem(t,error){
  if(!owns(t))return;
  const el=$('#botProblem');
  if(el)el.textContent=String(error?.message??error)
 }
 function routineTarget(bot,kept){
  const list=[...(profiles[bot]?.projectLinks||[])];
  if(kept&&!list.some(l=>sameBotLink(l,kept)))list.push({...kept,lost:true});
  const choices=each(list,l=>'<option data-group="'+esc(l.id)+'" data-name="'+esc(l.name)+'" value="'+esc(l.root)+'"'+
   (sameBotLink(l,kept)?' selected':'')+'>'+esc(l.name)+(l.lost?' · 연결 확인 필요':'')+'</option>');
  return '<div class="routineTarget"'+(!list.length?' hidden':'')+'>'+
   botField('프로젝트','<select data-select="routineProject" aria-label="실행할 프로젝트"><option value="">프로젝트 없음</option>'+choices+'</select>')+'</div>'
 }
 function routineLink(form){
  const selected=form.querySelector('[data-select="routineProject"]')?.selectedOptions[0];
  return selected?.value?{id:selected.dataset.group,root:selected.value,name:selected.dataset.name}:null
 }
 async function manual(index){
  const r=state.routines[index],p=profiles[r?.bot];
  if(!p||p.shareId!==r.botId||!r.instruction?.trim())return toast('실행할 봇과 지시문을 먼저 저장하세요.');
  if(p.host)return toast('봇 설정에서 실행 컴퓨터를 선택하세요.');
  if(r.projectLink&&!p.projectLinks.some(l=>sameBotLink(l,r.projectLink)))return toast('연결할 프로젝트를 확인하세요.');
  const t=makeThread(r.bot,r.name,{live:true,routine:index,routineId:r.uid,runId:crypto.randomUUID(),
   runAt:Date.now(),projectLink:r.projectLink&&{...r.projectLink},date:dayStamp(),time:now(),draft:r.instruction.trim()});
  openThread(threads.push(t)-1);
  await remoteUI.sendBot(t)
 }
 return {idOf,matches,owns,chat,paint,welcome,refresh,background,peerInfo,peerWorkspace,threadModel,fields,read,changed,model,role,setModel,icon,problem,pickTarget,chooseLink,routineTarget,routineLink,manual}
})();
