'use strict';

// Both local and paired conversations render this dock. Only the handlers,
// attachment source and authoritative session data differ.
function liveDock({id,target,placeholder,draft='',before='',attachments='',bar,ways='',context}){
 return '<div class="composer liveComposer">'+before+'<div class="entry compDock'+(context.worker?' workerMode':'')+'">'+attachments+
  '<textarea id="'+id+'" rows="2" aria-describedby="delivery" aria-label="'+esc(target)+' 메시지" placeholder="'+esc(placeholder)+'에게 메시지 입력…">'+esc(draft)+'</textarea>'+
  '<div class="row inputBar compFoot">'+bar+'</div>'+ways+'</div>'+composerContext({...context,workerTitle:target})+'</div>'
}
function liveDockBar({tools,parent,usage,provider,model,modelGo,actions}){
 return (tools||'')+'<span class="grow"></span>'+
  (parent?ib(parent,'CornerUpLeft','메인 대화로 돌아가기','cIc',14):'')+
  (usage?contextGauge(usage,null,'컨텍스트 사용량 미확인 · 첫 응답 뒤 표시됩니다'):'')+
  (modelGo?btn(modelGo,providerMark(provider)+'<span class="cut">'+esc(model)+'</span>'+ic('ChevronDown',12),'cPill dockModel','모델 · '+model,'aria-haspopup="listbox" aria-expanded="false"'):'')+actions
}
function liveSend(go,target,worker,waiting=false,label=''){
 return btn(go,ic(waiting?'ListPlus':'ArrowUp',15),'sendIcon'+(worker?' workerSend':''),(label||target+(waiting?' 대기열에 추가':'에게 보내기'))+' · Enter')
}

function liveModeTools(n,plan,cap,modes,planGo){
 const name=permissionLevels[n].name;
 return btn(modes,ic(modeIcons[n],12)+'<span>'+esc(name)+'</span>'+ic('ChevronDown',12),'cPill'+(n===5?' gold':''),'이 대화의 실행 모드 · '+name+' · 폴더 상한 '+cap,'aria-haspopup="listbox" aria-expanded="false"')+
  (planGo?btn(planGo,ic('ListChecks',12)+'<span>계획 먼저</span>','cPill'+(plan?' gold':''),'계획 먼저 · 에이전트가 질문하고 계획만 세웁니다. 파일을 바꾸지 않습니다.','aria-pressed="'+plan+'"'):'')
}
function liveFileTools(pick,files,mark){
 return (pick?ib(pick,'Paperclip','파일 선택 · 메시지에 경로 참조','cIc',15):'')+
  (files?ib(files,'AtSign','파일 탭에서 메시지에 경로 참조','cIc',15):'')+
  (mark?ib(mark,'PenLine','브라우저 화면 마킹 · 이 대화에 첨부','cIc',15):'')
}

function liveModeMenu(anchor,n,cap,select,host=remoteUI.machine()){
 skiffMenus.list(anchor,executionModes.map(m=>({
  ...(select?{run:()=>select(m),disabled:m>cap}:{go:'localModeSet:'+m}),icon:modeIcons[m],label:permissionLevels[m].name,
  description:(m>cap?(select?'프로젝트에서 제한 · ':'권한 변경 필요 · '):'')+(m===5?fullAccessNote(host):permissionLevels[m].note)
 })),{name:'이 대화의 실행 모드',width:330,selected:executionModes.indexOf(n)})
}

// The host resolves the displayed revision. A paired viewer never sends
// its own model, project path, permission tier or provider session token.
function pairedTurnPayload(room,draft,entry,prior){
 if(room.loadingImages)throw Error('첨부를 불러오고 있어요.');
 if(room.worktree||room.limited||room.blocked)throw Error('이 작업은 실행 컴퓨터에서 확인해 주세요.');
 if(room.offline||room.run||room.setting||!room.rows)return;
 const items=entry?.items,prompt=draft.trim()||(items?.length?imageOnlyPrompt:'');
 if(!prompt)return;
 if(new TextEncoder().encode(prompt).length>64000)throw Error('메시지는 64KB까지 보낼 수 있어요.');
 const request={op:'turn',prompt};
 if(room.composer?.rev)request.composerRevision=room.composer.rev;
 if(prior?.prompt===prompt)request.id=prior.id;
 if(items?.length){
  if(!room.browserAccess||!room.imageScope||entry.scope!==room.imageScope||entry.start!==room.start)
   throw Error('첨부할 대화의 브라우저 권한을 확인하세요.');
  request.browserGeneration=room.browserGeneration;
  request.screens=items.map(({connection,revision,jpeg,confirmed})=>({connection,revision,jpeg,confirmed}))
 }
 return request
}

function showModelList(anchor,models,now,provider,select){
 const available=!now||models.some(m=>m.id===now)?models:[{id:now,name:now,description:'현재 대화의 모델'},...models];
 if(!available.length)return skiffMenus.list(anchor,[{label:'사용할 수 있는 모델이 없어요.',disabled:true}],{name:'모델',width:300});
 return skiffMenus.list(anchor,available.map(m=>({
  ...(select?{run:()=>select(m.id)}:{go:'codexModelSet:'+m.id}),icon:'Bot',label:m.name||m.id,
  description:[m.description,m.default?provider+' 기본':''].filter(Boolean).join(' · ')
 })),{name:'모델',width:340,search:available.length>9,selected:available.findIndex(m=>m.id===now)})
}
