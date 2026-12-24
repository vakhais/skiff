'use strict';

// What a conversation has to apply to the user's branch, why it waits, and the
// decisions about it. The host judges all of it; an answer names the exact
// result that was on screen, so a changed one is asked for again. The same for
// this computer and a paired one: only `call` differs.
const applyDialog=(()=>{
 const states={open:'진행 중',checking:'검사 중',ready:'확인 필요',held:'보류',applying:'반영 중',applied:'반영됨'};
 const policies={auto:'검증 후 자동',approval:'승인 후 반영',manual:'직접 반영'};
 const classes=[['goal','이 작업'],['next','다음 작업'],['hold','반영 금지']];
 let open=null,turn=0;
 const joined={waiting:'결과 대기 중',failed:'실패 · 다시 실행 대기',cancelled:'취소됨',gone:'삭제된 대화',ready:'준비됨',applying:'이미 반영 중',applied:'반영됨',hidden:'실행 컴퓨터에서 확인'};
 const local=s=>({title:s.name,project:s.localId,name:needLinks.local,choices:()=>hostQueue.choices(s),call:a=>localHost().command('apply',{session:s.uid,project:s.localId,...a})});
 const act=(name,label,extra='',cls='softBtn')=>'<button type="button" class="'+cls+'" data-apply="'+name+'" '+extra+'>'+label+'</button>';

 function target(t){
  const check=t.status==='script'?'검사 실행 전':t.status==='passed'?'검사 통과':t.code!=null?'검사 실패 · 종료 코드 '+t.code:t.status?'검사 미통과':'검사 없음';
  return '<div class="row setting"><span class="grow cut">'+esc([t.name,t.target].filter(Boolean).join(' · '))+
   '<small class="cut">'+esc([t.files&&'파일 '+t.files+'개',check,t.commit&&t.commit.slice(0,8)].filter(Boolean).join(' · '))+'</small>'+
   (t.status==='script'&&t.command?'<small>'+esc(t.command)+'</small>':'')+
   (t.edited?.length?'<small>'+esc('바뀐 검사 파일 · '+t.edited.join(', '))+'</small>':'')+'</span></div>'
 }
 function instruction(a,i){
  const text=i.hidden?'실행 컴퓨터에서 확인할 지시':i.text||'대화에서 확인할 지시';
  return '<div class="setting"><div>'+esc(text)+'</div>'+(i.hidden?'':'<div class="row wrap">'+each(classes,([id,name])=>
   act('classify',name,'data-id="'+esc(a.id)+'" data-request="'+esc(i.id)+'" data-goal="'+Number(i.goal)+'" data-as="'+id+'" aria-pressed="'+(i.class===id)+'"','flatBtn'))+'</div>')+'</div>'
 }
 const setup=()=>open?.rules?act('setup','검사 명령 설정'):'';
 function item(a){
  const id='data-id="'+esc(a.id)+'"',over=a.state==='applied'||a.state==='applying'&&!a.reason,busy=a.state==='checking';
  // The host says which ones need an answer; an earlier version did not. An
  // answer stays on screen, so that it can be changed.
  const ask=a.instructions.filter(i=>i.class||(i.ask??(!i.included||a.policy==='auto')));
  return '<section class="repoEntry" aria-label="반영 '+esc(states[a.state]||a.state)+'"><div class="row"><b>'+esc(states[a.state]||a.state)+'</b><small class="fg3 end">'+esc(policies[a.policy]||'')+'</small></div>'+
   (a.reason?'<p class="small gold" role="status">'+esc(a.reason)+'</p>':'')+
   (a.left?'<p class="small">작업 폴더에 반영하지 않은 변경이 남아 있습니다.</p>':'')+
   each(a.targets,target)+(ask.length?'<div role="group" aria-label="지시 확인">'+each(ask,i=>instruction(a,i))+'</div>':'')+
   (over?'':'<div class="row wrap">'+
    (a.held?act('release','보류 해제',id):act('hold','반영 보류',id))+
    (busy||a.held?'':act('resume','다시 확인',id)+(a.setup?setup():a.block==='check'?act('recheck','다시 검사',id):''))+
    // Runs the changed check once. Applying its result is asked separately.
    (a.block==='script'&&!busy&&!a.held?each(a.targets.filter(t=>t.status==='script'&&t.scope),t=>act('accept','바뀐 검사 실행 허용',id+' data-scope="'+esc(t.scope)+'"'+(a.targets.length>1?' aria-label="'+esc((t.name||t.target)+' · 바뀐 검사 실행 허용')+'"':''),'softBtn end')):'')+
    (a.block==='approval'?act('approve','승인하고 반영',id+' data-key="'+esc(a.key)+'"','primary act end'):'')+'</div>')+'</section>'
 }
 // Changes that have to pass one check together. Both sides see the same, and
 // either of them can take it back.
 function together(o){
  const j=o.view.joint,name=id=>id&&o.name?.(id)||'다른 작업';
  if(j)return '<section class="repoEntry" aria-label="함께 검사 후 반영"><div class="row"><b>함께 검사 후 반영</b></div>'+
   each(j.members,m=>'<div class="row setting"><span class="grow cut">'+esc(m.own?o.title:name(m.session))+'</span><small class="'+(['failed','cancelled','gone'].includes(m.state)?'gold':'fg3')+'">'+esc(joined[m.state]||m.state)+'</small></div>')+
   (j.state==='applying'?'':'<div class="row">'+act('leave','조건 해제','data-id="'+esc(j.id)+'"')+'</div>')+'</section>';
  if(!o.choices||!o.view.work&&!o.view.applies.some(a=>!['applying','applied'].includes(a.state)))return '';
  if(!o.pick)return '<div class="row">'+act('pick','다른 작업과 함께 검사')+'</div>';
  return '<section class="repoEntry" role="group" aria-label="함께 검사할 작업">'+each(o.pick,(c,i)=>'<label class="row setting"><input type="checkbox" data-with="'+i+'"><span class="grow cut">'+esc(name(c.session))+
   (c.text?'<small class="cut">'+esc(c.text)+'</small>':'')+'</span></label>')+'<div class="row">'+act('join','모두 통과해야 반영','','primary act end')+'</div></section>'
 }
 function settings(o){
  if(!o.rules)return '';
  const now=o.rules.find(r=>r.branch===o.branch)||{},branches=[...new Set(['',...o.branches,...o.rules.map(r=>r.branch)])];
  return '<details class="group"'+(o.edit?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+'반영 방식</summary><div class="repoFields">'+
   '<label>대상<select id="applyBranch">'+each(branches,b=>'<option value="'+esc(b)+'"'+(b===o.branch?' selected':'')+'>'+esc(b||'프로젝트 기본')+'</option>')+'</select></label>'+
   '<label>방식<select id="applyPolicy"><option value="">'+(o.branch?'프로젝트 기본값':'설정 안 함')+'</option>'+each(Object.entries(policies),([id,name])=>'<option value="'+id+'"'+(now.policy===id?' selected':'')+'>'+name+'</option>')+'</select></label></div>'+
   '<label>필수 검사 명령<input id="applyCommand" maxlength="1000" placeholder="npm test" value="'+esc(now.command||'')+'"></label>'+
   '<div class="row">'+act('policy','저장·검사 실행 허용','','softBtn end')+'</div></details>'
 }
 function draw(){
  const o=open,v=o.view;
  const held=dialog.contains(document.activeElement)?document.activeElement.dataset:null,mark=held?.apply&&[held.apply,held.id,held.request,held.as].join();
  modal('applies','반영 · '+esc(o.title),(v.work?'<div class="row setting"><span class="grow cut">'+esc(v.work.target||(v.work.ready?'독립 작업':'대상 브랜치 없음'))+'<small>'+esc([v.work.unset&&'설정 안 함',policies[v.work.policy],v.work.setup&&'검사 명령 필요'].filter(Boolean).join(' · '))+'</small></span>'+
   (v.work.setup?setup():'')+(v.work.ready?act('prepare','검증하고 반영 준비'):'')+'</div>':'')+
   each(v.applies,item)+(!v.work&&!v.applies.length?'<p class="fg3">반영할 작업이 없습니다.</p>':'')+together(o)+settings(o));
  for(const el of dialog.querySelectorAll('[data-apply]')){
   el.onclick=()=>decide(el);
   if(mark&&[el.dataset.apply,el.dataset.id,el.dataset.request,el.dataset.as].join()===mark)el.focus()
  }
  const branch=$('#applyBranch');
  if(branch)branch.onchange=()=>{o.branch=branch.value;o.edit=true;draw()};
  dialog.querySelector('details.group')?.addEventListener('toggle',e=>{o.edit=e.target.open})
 }
 async function load(o){
  o.view=await o.call({action:'status'});
  if(o.project)o.rules=(await o.call({action:'policy'})).rules;
  o.branches=[o.view.work?.target,...o.view.applies.flatMap(a=>a.targets.map(t=>t.target))].filter(Boolean)
 }
 // Only while the dialog is up and nothing is being typed in it.
 function follow(o,n){
  setTimeout(async()=>{
   if(open!==o||turn!==n||ui.modal!=='applies')return;
   if((o.view.joint||o.view.applies.some(a=>['checking','applying','open'].includes(a.state)))&&!o.edit&&!o.pick){
    const old=JSON.stringify(o.view);
    try{await load(o)}catch{}
    if(open!==o||turn!==n||ui.modal!=='applies')return;
    if(JSON.stringify(o.view)!==old)draw()
   }
   follow(o,n)
  },1500)
 }
 async function decide(el){
  const o=open,{apply:action,id,request,goal,as,key,scope}=el.dataset;
  // Only shows where it is set. Nothing is saved or run by it.
  if(action==='setup'){o.edit=true;draw();$('#applyCommand')?.focus();return}
  el.disabled=true;
  if(action==='pick'){
   // The newest request stands for its conversation.
   try{const seen=new Set();o.pick=((await o.choices()).choices||[]).filter(c=>c.state!=='failed'&&!seen.has(c.session)&&seen.add(c.session))}catch(e){toast(String(e))}
   if(o.pick&&!o.pick.length){o.pick=null;toast('함께 검사할 작업이 없습니다.')}
   if(open===o&&ui.modal==='applies')draw();
   return
  }
  try{
   if(action==='join'){
    const list=[...dialog.querySelectorAll('[data-with]')].filter(x=>x.checked).map(x=>o.pick[x.dataset.with]).map(({request,goal})=>({request,goal}));
    if(!list.length){el.disabled=false;return toast('함께 검사할 작업을 선택하세요.')}
    const now=await o.call({action:'join',with:list});
    o.pick=null;
    if(now.joint?.members.some(m=>['applying','applied'].includes(m.state)))toast('이미 반영을 시작한 작업은 그대로 진행하고, 나머지만 보류했습니다.')
   }else if(action==='leave')await o.call({action:'leave',joint:id});
   else if(action==='policy'){
    const now=o.rules.find(r=>r.branch===o.branch);
    await o.call({action:'setPolicy',branch:o.branch,policy:$('#applyPolicy').value||null,command:$('#applyCommand').value.trim()||null,version:now?.version||0});
    toast('반영 방식을 저장했습니다.')
   }else await o.call({action,...(id&&{id}),...(request&&{request,goal:Number(goal),as}),...(key&&{key}),...(scope&&{scope})})
  }catch(e){toast(String(e))}
  try{await load(o)}catch(e){return toast(String(e))}
  if(open===o&&ui.modal==='applies')draw()
 }
 async function show(o){
  o.branch='';o.pick=null;
  try{await load(o)}catch(e){return toast(String(e))}
  // An older project has no choice yet: it is offered with the first result.
  o.edit=!!(o.rules&&o.view.work?.unset);
  open=o;draw();follow(o,++turn)
 }
 const entry=o=>({icon:'Check',label:'반영',divider:true,run:()=>show(o)});
 return {show,entry,local,item}
})();
