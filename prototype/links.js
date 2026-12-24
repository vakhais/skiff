'use strict';

// What a message needs of another request before it runs (docs/37). The host
// decides and keeps it; here the user picks a request, never its text.
const needLinks=(()=>{
 // For the next message of a conversation, by its key.
 const chosen=new Map();
 const stages=[['','연결 안 함'],['result','완료 후 답변 참고'],['candidate','완료 후 변경 확인·검사'],['applied','반영된 뒤 작업']];
 const waits={waiting:'결과 대기 중',failed:'실패 · 다시 실행 대기',unapplied:'반영 대기 중',ready:'준비됨',held:'연결 확인 필요'};
 const states={waiting:'대기',retry:'재시도 대기',starting:'실행 중',running:'실행 중',window:'실행 중',steer:'실행 중',returned:'대기',failed:'실패',done:'완료'};
 const of=key=>chosen.get(key)||[];
 const take=key=>{const list=of(key);chosen.delete(key);return list.length?list:null};
 // Taken by a message that was not stored after all.
 const back=(key,list)=>{if(list&&!chosen.has(key))chosen.set(key,list)};
 const name=(title,need)=>title(need.session)||'앞선 작업';
 // The first link that is not met says what the message waits for.
 function line(needs,title){
  const open=needs.find(n=>n.state==='held')||needs.find(n=>n.state!=='ready')||needs[0];
  return '‘'+name(title,open)+'’ '+(waits[open.state]||waits.waiting)+(needs.length>1?' 외 '+(needs.length-1)+'건':'')
 }
 // One control per row of the queue. Only the host's own rows have one.
 function row(q,j,go,title=local){
  if(!q.host||q.sending)return '';
  return q.needs?.length?btn(go+'links:'+j,esc(line(q.needs,title)),'link small cut'+(q.needs.some(n=>n.state==='held')?' gold':''),'앞선 작업 연결 변경')
   :ib(go+'links:'+j,'Cable','앞선 작업 연결','flatIc',14)
 }
 const local=id=>{const i=state.sessions.findIndex(s=>s.uid===id);return i<0?'':sessionTitle(i)};
 // `load` asks the host what can be chosen now. `apply` is told the result and
 // answers whether it was taken.
 async function pick({load,now=[],title=local,apply}){
  let list;
  try{list=(await load()).choices||[]}catch(e){return toast(String(e))}
  const was=new Map(now.filter(n=>n.request).map(n=>[n.request,n]));
  // Too old for the list, or not to be seen any more. Saving leaves it out.
  const lost=now.filter(n=>!n.request||!list.some(c=>c.request===n.request));
  if(!list.length&&!now.length)return toast('연결할 수 있는 작업이 없어요.');
  modal('links','앞선 작업 연결','<form id="needLinks">'+each(list,(c,i)=>'<div class="row setting"><span class="grow cut">'+esc(title(c.session)||'작업')+
   '<small class="cut">'+esc([states[c.state]||c.state,c.text].filter(Boolean).join(' · '))+'</small></span><select data-need="'+i+'" aria-label="'+esc((title(c.session)||'작업')+' 연결 방식')+'">'+
   each(stages,([id,label])=>'<option value="'+id+'"'+((was.get(c.request)?.stage||'')===id?' selected':'')+'>'+label+'</option>')+'</select></div>')+
   each(lost,n=>'<div class="row setting"><span class="grow cut gold">'+esc(name(title,n))+'<small>저장하면 연결이 해제됩니다</small></span></div>')+
   '<div class="row"><button class="act primary end">저장</button></div></form>');
  const form=$('#needLinks');
  form.onsubmit=async e=>{
   e.preventDefault();e.stopPropagation();
   const needs=[...form.querySelectorAll('[data-need]')].filter(x=>x.value).map(x=>({request:list[x.dataset.need].request,stage:x.value,goal:list[x.dataset.need].goal,session:list[x.dataset.need].session}));
   if(needs.length>8)return toast('앞선 작업은 8개까지 연결할 수 있어요.');
   try{if(await apply(needs)!==false)closeModal()}catch(e){toast(String(e))}
  }
 }
 // A step that names one task and its end: "‘가입’ 작업 반영 후에 …", "@가입 완료
 // 후 …". Words of a file or a topic name nothing, and a question waits for
 // nobody.
 const STEP=/(?:^|[\n.!?,]\s*|\s(?=[@‘'"“]))(?:(@)\s*|([‘'"“]))?([^\n.!?,’'"”]{1,60}?)[’'"”]?(\s*(?:작업|대화))?(?:이|가|을|를|의)?\s*(반영|병합|완료|끝)(?:이|을)?\s*(?:된|되고|한|하고|난|나고)?\s*(?:후|뒤|다음)(?:에|부터|에만)?(?=[\s,]|$)/g;
 const reads=t=>/[?？]\s*$/.test(t)||/(설명|알려|보여|요약|조회)(?:해|\s|줘|주)/.test(t)&&!/(수정|고쳐|고치|추가|구현|만들|바꿔|바꾸|변경해|작성|삭제|제거|실행|검사|테스트|연결해|적용해)/.test(t);
 const plain=s=>String(s||'').trim().replace(/\s+/g,' ').toLowerCase();
 function steps(text){
  if(reads(String(text).trim()))return [];
  return [...String(text).matchAll(STEP)].filter(m=>m[1]||m[2]||m[4]).map(m=>({name:plain(m[3]),task:!!m[4],stage:m[5]==='반영'||m[5]==='병합'?'applied':'result'}))
 }
 // null: the text asks for nothing, or the user chose already. `needs`: every
 // step has exactly one task. `open`: the user has to say which.
 async function infer(key,text,load,title=local){
  const list=chosen.has(key)?[]:steps(text);
  if(!list.length)return null;
  // A host that cannot be asked cannot be linked to either.
  const all=(await load()).choices||[];
  if(!all.length)return null;
  const needs=[];
  for(const s of list){
   const hit=all.filter(c=>plain(title(c.session))===s.name);
   // A file, a button or other context after @ or in quotes: not a task.
   if(!hit.length&&!s.task)continue;
   if(new Set(hit.map(c=>c.session)).size!==1)return {open:true};
   // The newest request stands for its conversation.
   const {request,goal,session}=hit[0];
   if(!needs.some(n=>n.request===request&&n.stage===s.stage))needs.push({request,stage:s.stage,goal,session})
  }
  if(!needs.length)return null;
  // One request is needed in one way; applied includes that it completed.
  return {needs:needs.filter(n=>n.stage==='applied'||!needs.some(x=>x.request===n.request&&x.stage==='applied'))}
 }
 // Before a message is sent. false: it stays a draft until the user chose.
 async function settle(key,text,load,title,done){
  let found;
  try{found=await infer(key,text,load,title)}catch(e){toast(String(e));return false}
  if(found?.needs)chosen.set(key,found.needs);
  if(!found?.open)return true;
  toast('어느 작업을 기다릴지 선택하세요.');
  // Saving none is an answer as well: it is sent without a link.
  await pick({load,title,apply:list=>{chosen.set(key,list);done?.()}});
  return false
 }
 // What the host is told. The rest is only for showing it here.
 const sent=list=>list.map(({request,stage,goal})=>({request,stage,goal}));
 const choose=(key,load,title,done)=>pick({load,now:of(key),title,apply:list=>{list.length?chosen.set(key,list):chosen.delete(key);done?.()}});
 const item=(key,load,title,done)=>({icon:'Cable',label:'앞선 작업 연결',divider:true,run:()=>choose(key,load,title,done),
  description:of(key).length?of(key).map(n=>'‘'+name(title||local,n)+'’').join(', '):''});
 return {of,take,back,line,row,pick,sent,item,local,steps,infer,settle}
})();
