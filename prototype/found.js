// What the agent looked up by itself for one answer (F4). The answer only says
// that there is something. The excerpts come from the host each time the group
// is opened. They are kept while that group is on the screen and open, and the
// place they are from is valid. Nothing else is kept: a group is named by
// [peer, session, start, run], text that leads to no session, room or element.
// `start` is the access a paired conversation was opened with, null for one of
// this computer. Shared anew it is another group.
const foundKinds={'user message':'보낸 메시지','user instruction':'추가 지시',answer:'답변',error:'오류','project note':'프로젝트 메모리'};
function foundHtml(got,esc){
 if(!got)return '<p class="small" role="status">불러오는 중</p>';
 if(got.failed)return '<p class="small" role="status">자료를 열 수 없어요. 접었다가 다시 펼쳐 주세요.</p>';
 const items=got.items.map(v=>'<div class="foundItem"><p class="small">'+
  esc([v.title==='this conversation'?'이 대화':v.title,foundKinds[v.kind]||'',v.date].filter(Boolean).join(' · '))+'</p>'+
  (v.parts||[]).map(p=>'<blockquote>'+esc(p.text)+'</blockquote>').join('')+'</div>').join('');
 return items+(got.closed||!items?'<p class="small">'+(items?'일부 자료는 ':'')+'원본이나 권한이 바뀌어 볼 수 없어요.</p>':'')
}
// `body` finds the element of a group that is on the screen, `valid` tells
// whether its conversation is still the one it was made for.
function createFound({esc,icon,ask,valid,body,every=5000,wait=(f,ms)=>setTimeout(f,ms)}){
 const open=new Map();
 const drop=key=>{const now=open.get(key);if(now)now.got=null;open.delete(key)};
 const live=key=>!!body(key)&&valid(JSON.parse(key));
 // The user went elsewhere, or the conversation is not the same any more.
 const sweep=()=>{for(const key of [...open.keys()])if(!live(key))drop(key)};
 const paint=(key,got)=>{const el=body(key);if(el)el.innerHTML=foundHtml(got,esc)};
 async function load(key,mine){
  let got;
  try{got=live(key)?await ask(JSON.parse(key)):null}catch{got=null}
  // Closed or opened again meanwhile: a late answer shows nothing.
  if(open.get(key)!==mine)return;
  if(!Array.isArray(got?.items)||!live(key)){
   drop(key);return paint(key,{failed:true})
  }
  if(JSON.stringify(got)!==JSON.stringify(mine.got)){mine.got=got;paint(key,got)}
  wait(()=>{if(open.get(key)===mine)return load(key,mine)},every)
 }
 return {
  html(...place){
   const key=JSON.stringify(place);
   sweep();
   const now=open.get(key);
   return '<details class="group" data-found="'+esc(key)+'"'+(now?' open':'')+'><summary>'+icon('ChevronRight',13,'caret')+
    '<span class="traceVerb">참고 자료</span></summary><div class="extra foundBody">'+(now?foundHtml(now.got,esc):'')+'</div></details>'
  },
  toggle(key,on){
   sweep();
   if(!on){drop(key);const el=body(key);if(el)el.innerHTML='';return}
   if(open.has(key))return;
   const mine={got:null};
   open.set(key,mine);paint(key,null);
   return load(key,mine)
  },
  size:()=>open.size
 }
}
if(typeof module!=='undefined')module.exports={foundHtml,createFound};
