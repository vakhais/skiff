'use strict';

// Both local and paired conversations render this dock. Only the handlers,
// attachment source and authoritative session data differ.
function liveDock({id,target,placeholder,draft='',before='',queue='',attachments='',bar,context}){
 return '<div class="composer liveComposer">'+before+'<div class="entry compDock'+(context.worker?' workerMode':'')+'">'+
  composerContext(context)+queue+attachments+
  '<textarea id="'+id+'" rows="2" aria-describedby="delivery" aria-label="'+esc(target)+' 메시지" placeholder="'+(context.worker?esc(placeholder)+'에게 메시지 입력':'메시지 입력')+'">'+esc(draft)+'</textarea>'+
  '<div class="row inputBar compFoot">'+bar+'</div></div></div>'
}
// Location is the conversation's execution target, independent of the selected tool.
const plainDelivery=/^(|새 대화|이전 대화 이어서|바로 실행|대기열에 추가|대기열 \d+번째로 추가|현재 작업(에 반영| 중단 후 실행| 종료 후 실행))$/;
const workerTo=s=>({mark:agentMark(s),tag:tag(state.sessions.indexOf(s)),name:s.name,place:workerPlace(s)});
function composerContext({delivery,worker,parent,location}){
 const plain=plainDelivery.test(delivery);
 return '<div class="dockContext'+(worker?' workerHead':plain&&!location?' srOnly':'')+'">'+
  (location||'')+(worker?'<div class="row recipient">'+worker.mark+'<b class="recvLabel">'+esc(worker.tag)+'</b><span class="cut">'+esc(worker.name)+'</span>'+
   (worker.place?'<small class="cut end">'+esc(worker.place)+'</small>':'')+
   (parent?ib(parent,'CornerUpLeft','메인 대화로 돌아가기','flatIc end',14):'')+'</div>':'')+
  '<span id="delivery"'+(plain?' class="srOnly"':'')+'>'+esc(delivery)+'</span></div>'
}
// A menu can discover other model names, but opening it on one device must
// never rename the current model. Keep provider IDs for unknown versions.
function dockModelLabel(id){
 if(!id||id==='default')return '기본 모델';
 if(['haiku','sonnet','opus'].includes(id))return id[0].toUpperCase()+id.slice(1);
 return id.replace(/^gemini-4-neon-(low|medium|high|xhigh)$/i,(_,effort)=>
  'Gemini Neon ('+({low:'Low',medium:'Medium',high:'High',xhigh:'Extra High'})[effort.toLowerCase()]+')')
}
function liveDockBar({tools,model,modelGo,actions,agent='',provider}){
 return (tools||'')+'<span class="grow"></span>'+agent+
  (modelGo?btn(modelGo,(provider?providerMark(provider):'')+'<span class="cut">'+esc(model)+'</span>'+ic('ChevronDown',12),'cPill dockModel','모델 · '+(providerNames[provider]?providerNames[provider]+' · ':'')+model,'aria-haspopup="dialog" aria-expanded="false"'):'')+actions
}
// `way` is set while a turn runs: the button says what it does, `ways` opens the choice.
// `label` replaces the arrow when the message carries more than its text.
function liveSend(go,target,worker,waiting=false,way='',ways='',label=''){
 const cls=worker?' workerSend':'';
 const title=(way&&way!=='Queue'?deliveryLabel(way):target+(waiting?' 대기열에 추가':'에게 보내기'))+' · Enter';
 if(!way)return btn(go,label||ic(waiting?'ListPlus':'ArrowUp',16),'sendIcon'+(label?' sendLabel':'')+cls,title);
 return '<span class="row sendSplit">'+btn(go,ic(wayIcons[way],16)+'<span>'+(way==='Queue'?'대기열에 추가':deliveryLabel(way))+'</span>','sendIcon wide'+cls,title)+
  btn(ways,ic('ChevronDown',13),'sendIcon more'+cls,'실행 중 전송 방식 · '+deliveryLabel(way),'aria-haspopup="menu" aria-expanded="false"')+'</span>'
}

function liveModeTools(n,plan,cap,modes,plans){
 const name=permissionLevels[n].name,on=plans&&plan;
 return btn(modes,ic('ShieldCheck',14)+'<span>'+esc(name)+'</span>'+(on?'<span class="gold">계획 먼저</span>':''),'cPill dockMode'+(n===5?' gold':''),
  '이 대화의 실행 모드 · '+name+(on?' · 계획 먼저':'')+' · 폴더 상한 '+cap,'aria-haspopup="menu" aria-expanded="false"')
}
const addButton=go=>btn(go,ic('Plus',16),'cIc','파일과 화면 추가','aria-haspopup="menu" aria-expanded="false"');
function addMenu(anchor,{pick,files,mark}){
 skiffMenus.list(anchor,[pick&&{go:pick,icon:'Paperclip',label:'파일 선택'},files&&{go:files,icon:'AtSign',label:'파일 탭에서 참조'},
  mark&&{go:mark,icon:'PenLine',label:'브라우저 화면에 표시해서 첨부'},
  pick==='localPick'&&{label:'선택 파일만 사용',icon:'Files',divider:true,note:'›',run:()=>fileModeMenu(anchor)}].filter(Boolean),{name:'추가',width:236,choice:true})
}

function fileModeMenu(anchor){
 skiffMenus.list(anchor,[0,1].map(n=>({go:'localModeSet:'+n,label:permissionLevels[n].name,icon:modeIcons[n],
  description:permissionLevels[n].note})),{name:'선택 파일만 사용',choice:true,width:252})
}
// `togglePlan` adds the plan-first switch below the modes.
function liveModeMenu(anchor,n,cap,{select,fileModes=false,plan,togglePlan,host=remoteUI.machine(),name='이 대화의 실행 모드'}){
 const choices=fileModes?[...executionModes,0,1]:executionModes;
 skiffMenus.list(anchor,[...choices.map(m=>({
  divider:m===0,
  ...(select?{run:()=>select(m),disabled:m>cap}:{go:'localModeSet:'+m}),icon:modeIcons[m],label:(m<2?'선택 파일만 · ':'')+permissionLevels[m].name,title:permissionLevels[m].note,
  description:[m>cap&&(select?'프로젝트에서 제한':'권한 변경 필요'),m===5&&fullAccessNote(host)].filter(Boolean).join(' · ')
 })),...(togglePlan?[{icon:'ListChecks',label:'계획 먼저',title:'에이전트가 질문하고 계획만 세웁니다. 파일을 바꾸지 않습니다.',on:!!plan,divider:true,run:togglePlan}]:[])],
 {name,width:260,selected:choices.indexOf(n),choice:true})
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
  ...(select?{run:()=>select(m.id)}:{go:'codexModelSet:'+m.id}),label:m.name||m.id,
  description:[m.description,m.default?provider+' 기본':''].filter(Boolean).join(' · ')
 })),{name:'모델',width:340,search:available.length>9,selected:available.findIndex(m=>m.id===now)})
}
