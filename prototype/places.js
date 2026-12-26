'use strict';

// Where a conversation works. The host decides and keeps it; this only shows
// its answer and passes on the user's choice.
const places=(()=>{
 const known=new Map(),asking=new Map(),stale=new Set();
 const choices=[['auto','자동'],['current','현재 폴더'],['separate','독립 작업']];
 // A worker without a worktree of its own works in the folder of its main, or in
 // another repository in that of the first worker it goes on from.
 const main=s=>{
  const p=s.parent===null||s.parent===undefined||s.worktree?null:state.sessions[s.parent];
  if(!p||p.localId===s.localId)return p||null;
  const lead=s.lead&&s.lead!==s.uid?state.sessions.find(t=>t.uid===s.lead):null;
  return lead&&!lead.worktree&&lead.localId===s.localId?lead:null
 };
 const owner=s=>main(s)||s;
 const applies=s=>!!s?.provider&&!!s.localId&&!s.worktree&&agentOn(s);
 const of=s=>applies(s)?known.get(owner(s).uid)||null:null;
 // The conversation whose worktree Git views read, '' for the folder itself.
 const tree=s=>s.worktree?s.uid:of(s)?.kind==='own'?owner(s).uid:'';
 async function load(s){
  if(!desktop.enabled||desktop.child||!applies(s))return;
  const uid=owner(s).uid;
  if(asking.has(uid))return asking.get(uid);
  if(known.has(uid)&&!stale.has(uid))return;
  stale.delete(uid);
  const ask=async()=>{
   try{
    const next=await localHost().command('workspace',{session:uid,project:s.localId});
    const changed=JSON.stringify(known.get(uid))!==JSON.stringify(next);
    known.set(uid,next);
    if(changed)paint(s)
   }catch{known.set(uid,null)}
  };
  const now=ask().finally(()=>asking.delete(uid));
  asking.set(uid,now);
  return now
 }
 // What the host says from now on, not what it said a moment ago.
 async function fresh(s){
  const uid=owner(s).uid;
  await asking.get(uid);
  stale.add(uid);await load(s)
 }
 // Asked again whenever the host says a conversation moved or its turn ended.
 function refresh(){
  for(const uid of known.keys())stale.add(uid);
  const s=cur();if(s)load(s)
 }
 async function choose(s,location){
  if(running(s))return toast('응답이 끝난 뒤 작업 위치를 바꾸세요.');
  try{
   known.set(owner(s).uid,await localHost().command('workspace',{action:'set',location,session:owner(s).uid,project:s.localId}));
   paint(s)
  }catch(e){toast(String(e))}
 }
 // Only the button, so a draft or an open menu is not touched.
 function paint(s){
  const old=cur()===s&&!remoteUI.current()&&document.querySelector('[data-go="place"]');
  if(!old)return;
  const held=old===document.activeElement;
  old.outerHTML=button('place',of(s),localRoot(s)?.branch,needLinks.of(s.uid).length);
  if(held)document.querySelector('[data-go="place"]')?.focus({preventScroll:true})
 }
 // Turns in different folders do not wait for each other in this window. The
 // host has the last word on both.
 function folder(s){
  if(s.worktree)return s.branch||s.uid;
  const p=of(s);
  return p&&(p.kind==='own'||p.location==='separate'||p.location==='auto'&&p.git&&!p.kept&&!planSessions.has(s.uid))?'own:'+owner(s).uid:s.localId
 }
 const label=(p,branch)=>p?.problem?'작업 위치 확인 필요':p?.kind==='own'?'독립 작업'+(p.target?' · '+p.target:''):branch;
 const title=(p,branch)=>p?.problem||[p?.kind==='own'?p.branch:branch,p?.path,p?.excluded&&'시작할 때 원본의 미커밋 변경은 제외됨'].filter(Boolean).join('\n');
 // A folder without Git, or with a branch this device may not see, has a place too.
 function button(go,p,branch,links=0){
  const name=branch||'현재 폴더';
  return btn(go,ic('GitBranch',13)+'<span class="cut'+(p?.problem?' gold':'')+'">'+esc(label(p,name)+(links?' · 연결 '+links:''))+'</span>','cut','작업 위치 · '+title(p,name),'aria-haspopup="menu" aria-expanded="false"')
 }
 // Where the next change goes, before any was made.
 const intro=(p,plan)=>p?.kind==='own'?'독립 작업 폴더에서 작업합니다.':plan?'프로젝트 폴더를 읽고 계획합니다.':
  p?.location==='separate'||p?.location!=='current'&&p?.git&&!p.kept?'변경은 독립 작업 폴더에서 진행합니다.':'프로젝트 폴더에서 작업합니다.';
 function menu(anchor,p,{select,history,locked,links,pin,apply,release}){
  const now=Math.max(0,choices.findIndex(c=>c[0]===p?.location));
  skiffMenus.list(anchor,[...choices.map(([id,name])=>({
   icon:{auto:'GitBranch',current:'Folder',separate:'Columns2'}[id],label:name,disabled:!!locked,run:()=>select(id),
   description:id==='current'?'변경이 이 폴더에 바로 적용됨':id==='auto'&&p?.kind==='own'?p.branch||'독립 작업':''
  })),
  ...(p?.problem&&!locked?[{icon:'Plus',label:'새 독립 작업 시작',title:'이전 폴더와 브랜치는 그대로 둡니다.',divider:true,run:()=>select('renew')}]:[]),
  ...(pin&&p?.kind==='own'?[{icon:'Folder',label:p.pinned?'현재 작업 폴더 유지 해제':'현재 작업 폴더 유지',divider:true,run:()=>pin(!p.pinned)}]:[]),
  ...(release&&p?.editor?[{icon:'Folder',label:'편집기 사용 해제',divider:!pin,run:release}]:[]),
  ...(links?[links]:[]),...(apply?[apply]:[]),
  ...(history?[{icon:'GitBranch',label:'Git 내역',divider:true,run:history}]:[])],
  {name:'작업 위치',width:260,selected:now,choice:true})
 }
 function open(s,anchor){
  menu(anchor,of(s),{select:to=>choose(s,to),history:()=>perform('tool:1'),locked:running(s),
   links:hostQueue.on()?needLinks.item(s.uid,()=>hostQueue.choices(s),needLinks.local,()=>paint(s)):null,
   apply:hostQueue.on()&&s===owner(s)?applyDialog.entry(applyDialog.local(s)):null,
   release:()=>editors.release(s.localId,of(s)?.folder),
   pin:async on=>{try{await projectEnvironments.pin(s.localId,owner(s).uid,on);stale.add(owner(s).uid);load(s)}catch(e){toast(String(e))}}})
 }
 return {of,tree,load,fresh,refresh,choose,folder,main,owner,button,menu,open,label,intro}
})();
