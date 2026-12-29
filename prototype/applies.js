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
 // A team that this window finishes by itself is asked by the row of one of its
 // batches, and its next attempt starts here. Once the user stopped it, only
 // the user resumes it.
 const goOn=(s,id)=>{
  const t=s.team;
  if(!t?.batches?.some(b=>b.id===id&&!b.finale)||t.cancelled||!canResumeTeam(s))return;
  return resumeTeam(s).catch(e=>toast(String(e)))
 };
 const local=s=>({title:s.name,project:s.localId,name:needLinks.local,choices:()=>hostQueue.choices(s),goOn:id=>goOn(s,id),call:a=>localHost().command('apply',{session:s.uid,project:s.localId,...a})});
 // Only another answer, or the end of a turn, moves these.
 const waits=['altered','approval','goal','hold','hooks','instructions','joint','manual','running','script'];
 // What an answer here lets go on, and how that is called.
 const answers={script:'바뀐 검사 실행 허용',hooks:'바뀐 훅 실행 허용',altered:'이대로 진행'};
 // What they are about, as two states of the repository. Only here.
 const compares=t=>[t.status==='hooks'&&t.to&&['변경 보기',t.from,t.to,'바뀐 훅'],
  t.status==='altered'&&t.from&&['변경 보기',t.from,t.commit,'훅이 바꾼 내용'],
  t.status==='altered'&&t.rest&&[t.from?'남은 변경 보기':'변경 보기',t.commit,t.rest,'커밋에 없는 변경']].filter(Boolean);
 const act=(name,label,extra='',cls='softBtn')=>'<button type="button" class="'+cls+'" data-apply="'+name+'" '+extra+'>'+label+'</button>';

 function target(t){
  // A team of the window runs it with its next attempt.
  const check=t.status==='script'?t.granted?'검사 실행 허용됨':'검사 실행 전':t.status==='hooks'?t.granted?'훅 실행 허용됨':'훅 실행 전':t.status==='altered'?t.granted?'진행 승인됨':'훅 실행 후':t.status==='reviewed'?'메인 검증 통과':t.status==='reviewing'?'메인 검증 중':t.status==='passed'?'검사 통과':t.code!=null?'검사 실패 · 종료 코드 '+t.code:t.status?'검사 미통과':'검사 없음';
  return '<div class="row setting"><span class="grow cut">'+esc([t.label,t.name,t.target].filter(Boolean).join(' · '))+
   '<small class="cut">'+esc([t.files&&'파일 '+t.files+'개',check,t.commit&&t.commit.slice(0,8)].filter(Boolean).join(' · '))+'</small>'+
   (t.status==='script'&&t.command?'<small>'+esc(t.command)+'</small>':'')+
   (t.edited?.length?'<small>'+esc('바뀐 검사 파일 · '+t.edited.join(', '))+'</small>':'')+
   // A paired computer hears only how many.
   (Array.isArray(t.hooks)?'<small>'+esc('바뀐 훅 파일 · '+t.hooks.join(', '))+'</small>':t.hooks?'<small>바뀐 훅 파일 '+Number(t.hooks)+'개</small>':'')+
   (t.from&&t.rest?'<small>커밋에 없는 변경이 작업 폴더에 남아 있습니다.</small>':'')+'</span></div>'
 }
 // Called the next task, but what it changed is in this result already.
 const mixed=i=>!i.hidden&&i.included&&i.class==='next';
 function inside(a,i){
  const id='data-id="'+esc(a.id)+'"',why=a.held?'반영 보류 중입니다.':(i.ask??a.policy==='auto')?'그래서 반영을 보류했습니다.':'반영하면 함께 적용됩니다.';
  // The files are known only where the work is.
  return '<small class="gold">다음 작업으로 지정했지만 변경이 이미 이번 결과에 포함돼 있습니다. '+why+'</small><div class="row wrap">'+
   each(a.targets,(t,n)=>t.project&&t.base&&t.commit&&t.base!==t.commit?act('inside','변경 보기',id+' data-request="'+esc(i.id)+'" data-at="'+n+'"'+(a.targets.length>1?' aria-label="'+esc((t.name||t.target)+' · 변경 보기')+'"':'')):'')+
   act('classify','이번에 포함',id+' data-request="'+esc(i.id)+'" data-goal="'+Number(i.goal)+'" data-as="goal"')+
   (a.held?'':act('hold','반영 보류',id))+'</div>'
 }
 function instruction(a,i){
  const text=i.hidden?'실행 컴퓨터에서 확인할 지시':i.text||'대화에서 확인할 지시';
  if(i.queued&&!i.hidden){
   const actions=[['next','현재 작업 먼저 반영'],['hold','반영 보류']];
   const attrs='data-id="'+esc(a.id)+'" data-request="'+esc(i.id)+'" data-goal="'+Number(i.goal)+'" data-previous="'+esc(i.class||'')+'"';
   return '<div class="setting"><div>'+esc(text)+'</div>'+(open?.view?.canDecide===false?'<small>실행 컴퓨터에서 선택할 수 있어요.</small>':
    '<div class="row wrap">'+each(actions,([id,name])=>act('classify',name,attrs+' data-as="'+id+'" aria-pressed="'+(i.class===id)+'"','flatBtn'))+'</div>')+'</div>'
  }
  return '<div class="setting"><div>'+esc(text)+'</div>'+(i.hidden?'':mixed(i)?inside(a,i):'<div class="row wrap">'+each(classes,([id,name])=>
   act('classify',name,'data-id="'+esc(a.id)+'" data-request="'+esc(i.id)+'" data-goal="'+Number(i.goal)+'" data-as="'+id+'" aria-pressed="'+(i.class===id)+'"','flatBtn'))+'</div>')+'</div>'
 }
 const setup=()=>open?.rules?act('setup','검사 명령 설정'):'';
 function item(a){
  const id='data-id="'+esc(a.id)+'"',over=a.state==='applied'||a.state==='applying'&&!a.reason,busy=a.state==='checking';
  // The host says which ones need an answer; an earlier version did not. An
  // answer stays on screen, so that it can be changed.
  const ask=a.instructions.filter(i=>!i.automatic&&(i.class||(i.ask??(!i.included||a.policy==='auto'))));
  if(open?.order&&a.kind==='team'&&ask.length&&ask.every(i=>i.queued)){
   return '<p class="small fg3">현재 작업을 먼저 반영하면 이어서 수정 요청을 처리해요.</p>'+each(ask,i=>instruction(a,i))
  }
  const state=a.approved?'승인됨':states[a.state]||a.state;
  return '<section class="repoEntry" aria-label="반영 '+esc(state)+'"><div class="row"><b>'+esc(state)+'</b><small class="fg3 end">'+esc(policies[a.policy]||'')+'</small></div>'+
   (a.reason&&!(a.block==='instructions'&&ask.some(mixed))?'<p class="small gold" role="status">'+esc(a.reason)+'</p>':'')+
   (a.left?'<p class="small">작업 폴더에 반영하지 않은 변경이 남아 있습니다.</p>':'')+
   each(a.targets,target)+(ask.length?'<div role="group" aria-label="지시 확인">'+each(ask,i=>instruction(a,i))+'</div>':'')+
   (over?'':'<div class="row wrap">'+
    (a.held?act('release','보류 해제',id):ask.some(mixed)?'':act('hold','반영 보류',id))+
    (busy||a.held||a.block==='stopped'?'':act('resume','다시 확인',id)+(a.setup?setup():a.block==='check'?act('recheck','다시 검사',id):''))+
    each(a.targets,(t,i)=>each(compares(t),(c,n)=>act('compare',c[0],id+' data-at="'+i+'" data-nth="'+n+'"')))+
    // Runs the changed check once. Applying its result is asked separately.
    (answers[a.block]&&!busy&&!a.held?each(a.targets.filter(t=>t.status===a.block&&t.scope&&!t.granted),t=>act('accept',answers[a.block],id+' data-scope="'+esc(t.scope)+'"'+(a.targets.length>1?' aria-label="'+esc((t.name||t.target)+' · '+answers[a.block])+'"':''),'softBtn end')):'')+
    (a.block==='approval'?act('approve','승인하고 반영',id+' data-key="'+esc(a.key)+'"','primary act end'):'')+'</div>')+'</section>'
 }
 // Changes that have to pass one check together. Both sides see the same, and
 // either of them can take it back. A pick (`op`) is not one of them.
 function together(o){
  if(o.order)return '';
  const j=o.view.joint,name=id=>id&&o.name?.(id)||'다른 작업';
  if(j)return '<section class="repoEntry" aria-label="함께 검사 후 반영"><div class="row"><b>함께 검사 후 반영</b></div>'+
   each(j.members,m=>'<div class="row setting"><span class="grow cut">'+esc(m.own?o.title:name(m.session))+'</span><small class="'+(['failed','cancelled','gone'].includes(m.state)?'gold':'fg3')+'">'+esc(joined[m.state]||m.state)+'</small></div>')+
   (j.state==='applying'?'':'<div class="row">'+act('leave','조건 해제','data-id="'+esc(j.id)+'"')+'</div>')+'</section>';
  if(!o.choices||!o.view.work&&!o.view.applies.some(a=>!a.op&&!['applying','applied'].includes(a.state)))return '';
  if(!o.pick)return '<div class="row">'+act('pick','다른 작업과 함께 검사')+'</div>';
  return '<section class="repoEntry" role="group" aria-label="함께 검사할 작업">'+each(o.pick,(c,i)=>'<label class="row setting"><input type="checkbox" data-with="'+i+'"><span class="grow cut">'+esc(name(c.session))+
   (c.text?'<small class="cut">'+esc(c.text)+'</small>':'')+'</span></label>')+'<div class="row">'+act('join','모두 통과해야 반영','','primary act end')+'</div></section>'
 }
 // What was entered for this branch and is not saved yet, or what is stored.
 const filled=o=>o.typed.get(o.branch)||o.rules.find(r=>r.branch===o.branch)||{};
 function settings(o){
  if(!o.rules)return '';
  const now=filled(o),branches=[...new Set(['',...o.branches,...o.rules.map(r=>r.branch),...o.typed.keys(),o.branch])];
  // A save names the version its fields came from, whatever was read since.
  o.version=now.version||0;
  return '<details class="group"'+(o.edit?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+'반영 방식</summary><div class="repoFields">'+
   '<label>대상<select id="applyBranch">'+each(branches,b=>'<option value="'+esc(b)+'"'+(b===o.branch?' selected':'')+'>'+esc(b||'프로젝트 기본')+'</option>')+'</select></label>'+
   '<label>방식<select id="applyPolicy"><option value="">'+(o.branch?'프로젝트 기본값':'설정 안 함')+'</option>'+each(Object.entries(policies),([id,name])=>'<option value="'+id+'"'+(now.policy===id?' selected':'')+'>'+name+'</option>')+'</select></label></div>'+
   '<label>필수 검사 명령<input id="applyCommand" maxlength="1000" placeholder="npm test" value="'+esc(now.command||'')+'"></label>'+
   '<div class="row">'+act('policy','저장·검사 실행 허용','','softBtn end')+'</div></details>'
 }
 function draw(){
  const o=open,v=o.view;
  const held=dialog.contains(document.activeElement)?document.activeElement.dataset:null,mark=held?.apply&&[held.apply,held.id,held.request,held.as].join();
  if(o.order&&!v.applies.length){
   if(ui.modal==='applies')closeModal();
   return
  }
  modal('applies',o.order?'수정 요청 반영 순서':'반영 · '+esc(o.title),(v.work?'<div class="row setting"><span class="grow cut">'+esc(v.work.target||(v.work.ready?'독립 작업':'대상 브랜치 없음'))+'<small>'+esc([v.work.unset&&'설정 안 함',policies[v.work.policy],v.work.setup&&'검사 명령 필요'].filter(Boolean).join(' · '))+'</small></span>'+
   (v.work.setup?setup():'')+(v.work.ready?act('prepare','검증하고 반영 준비'):'')+'</div>':'')+
   each(v.applies,item)+(!v.work&&!v.applies.length?'<p class="fg3">반영할 작업이 없습니다.</p>':'')+together(o)+settings(o));
  for(const el of dialog.querySelectorAll('[data-apply]')){
   el.onclick=()=>decide(el);
   if(mark&&[el.dataset.apply,el.dataset.id,el.dataset.request,el.dataset.as].join()===mark)el.focus()
  }
  const branch=$('#applyBranch');
  if(branch)branch.onchange=()=>{o.branch=branch.value;o.edit=true;draw()};
  const group=dialog.querySelector('details.group');
  group?.addEventListener('toggle',()=>{
   o.edit=group.open;
   if(o.edit||!o.typed.size)return;
   o.typed.clear();
   const now=filled(o);
   $('#applyPolicy').value=now.policy||'';$('#applyCommand').value=now.command||'';o.version=now.version||0
  });
  // Another branch is no entry: its own fields come with it.
  group?.addEventListener('input',e=>{if(e.target!==branch)o.typed.set(o.branch,{policy:$('#applyPolicy').value,command:$('#applyCommand').value,version:o.version})})
 }
 // An entry survives a redraw, the caret does not.
 const typing=()=>!!document.activeElement?.closest?.('#applyBranch,#applyPolicy,#applyCommand');
 async function look(o){
  const view=await o.call({action:'status'}),rules=o.project&&!o.order?(await o.call({action:'policy'})).rules:undefined;
  if(o.order){
   view.applies=view.applies.filter(a=>a.kind==='team'&&['held','ready'].includes(a.state)&&a.instructions.some(i=>i.ask||i.class==='hold'));
   view.work=null;view.joint=null
  }
  return {view,rules,branches:[view.work?.target,...view.applies.flatMap(a=>a.targets.map(t=>t.target))].filter(Boolean)}
 }
 const load=async o=>Object.assign(o,await look(o));
 // Only while the dialog is up and nobody is in a field, picks or saves.
 function follow(o,n){
  const gone=()=>open!==o||turn!==n||ui.modal!=='applies',taken=()=>typing()||o.pick||o.saving;
  setTimeout(async()=>{
   if(gone())return;
   // What an answer started here is followed to its end, and once after it.
   const due=o.going,old=o.view;
   if((o.order||due||old.joint||old.applies.some(a=>['checking','applying','open'].includes(a.state)||a.block==='instructions'))&&!taken()){
    const now=await look(o).catch(()=>null);
    if(gone())return;
    // An answer given meanwhile has read a newer one.
    if(now&&!taken()&&o.view===old){
     if(due==='over')o.going=null;
     const was=JSON.stringify([old,o.rules]);
     Object.assign(o,now);
     if(JSON.stringify([o.view,o.rules])!==was)draw()
    }
   }
   follow(o,n)
  },1500)
 }
 async function decide(el){
  const o=open,{apply:action,id,request,goal,as,key,scope}=el.dataset;
  // Only shows where it is set. Nothing is saved or run by it.
  if(action==='setup'){o.edit=true;draw();$('#applyCommand')?.focus();return}
  if(action==='compare'){
   const t=o.view.applies.find(a=>a.id===id)?.targets[el.dataset.at],[,from,to,title]=t&&compares(t)[el.dataset.nth]||[];
   if(!to)return;
   closeModal();return gitView.between(t.project,{from,to},title)
  }
  if(action==='inside'){
   const t=o.view.applies.find(a=>a.id===id)?.targets[el.dataset.at];
   if(!t)return;
   closeModal();return gitView.between(t.project,{from:t.base,to:t.commit},'이번 결과의 변경')
  }
  el.disabled=true;
  let sent=false;
  if(action==='pick'){
   // The newest request stands for its conversation. One that works in the
   // folder of another is applied with that one.
   try{const seen=new Set();o.pick=((await o.choices()).choices||[]).filter(c=>c.state!=='failed'&&!c.guest&&!seen.has(c.session)&&seen.add(c.session))}catch(e){toast(String(e))}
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
    const branch=o.branch,given=o.typed.get(branch);
    o.saving=true;
    const {rules}=await o.call({action:'setPolicy',branch,policy:$('#applyPolicy').value||null,command:$('#applyCommand').value.trim()||null,version:o.version});
    // What was typed meanwhile goes on from what is stored now.
    const later=o.typed.get(branch);
    if(later&&later!==given)later.version=rules.find(r=>r.branch===branch).version;else o.typed.delete(branch);
    toast('반영 방식을 저장했습니다.')
   }else await o.call({action,...(id&&{id}),...(request&&{request,goal:Number(goal),as}),
    ...(el.dataset.previous!==undefined&&{previous:el.dataset.previous||null}),...(key&&{key}),...(scope&&{scope})});
   sent=true
  }catch(e){toast(String(e))}
  try{await load(o)}catch(e){return toast(String(e))}finally{if(action==='policy')o.saving=false}
  const a=sent&&id&&o.view.applies.find(a=>a.id===id);
  if(a&&['held','ready','applying'].includes(a.state)&&(a.go&&['accept','approve','classify','resume','recheck'].includes(action)||
    ['resume','recheck'].includes(action)&&!a.held&&!waits.includes(a.block))){
   const going=o.goOn?.(id);
   if(going){o.going=going;going.then(()=>{if(o.going===going)o.going='over'})}
  }
  if(open===o&&ui.modal==='applies')draw()
 }
 async function show(o){
  o.branch='';o.pick=null;o.typed=new Map();o.saving=false;
  try{await load(o)}catch(e){return toast(String(e))}
  // An older project has no choice yet: it is offered with the first result.
  o.edit=!!(o.rules&&o.view.work?.unset);
  open=o;draw();follow(o,++turn)
 }
 const entry=o=>({icon:'Check',label:'반영',divider:true,run:()=>show(o)});
 return {show,entry,local,item,review:o=>show({...o,order:true})}
})();
