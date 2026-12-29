'use strict';
// References of real conversations. The host that runs the conversation makes
// each pointer and checks it again before it is used. Here is only its ID and
// what the chip shows, never the text it stands for.
const citeKinds={message:['메시지','MessageSquare'],session:['세션','MessageSquare'],worker:['워커','Bot'],file:['파일','FileCode2'],folder:['폴더','Folder'],
 commit:['커밋','GitCommitHorizontal'],terminal:['터미널','Terminal'],db:['DB','Database'],server:['서버','Server'],memory:['메모리','BookOpen'],
 change:['변경','FileDiff'],rows:['결과','Table2'],output:['출력','SquareTerminal'],page:['브라우저','Globe']};
const citeMost=12;
// Only reorder candidates returned by the active host. Hints are never
// material for a mention on their own, including after a revocation.
function rankCites(items,recent,query){
 const text=query.toLowerCase();
 const rank=x=>{
  if(x.kind==='file'){
   const i=recent.indexOf(x.source.path);
   if(i>=0)return i;
   if(x.source.path.toLowerCase().split('/').at(-1)===text)return 6;
   return 9
  }
  if(text&&x.label.toLowerCase()===text)return 7;
  return x.kind==='folder'?10:x.kind==='worker'?14:x.kind==='session'?13:12
 };
 return items.sort((a,b)=>rank(a)-rank(b))
}
// "src/a.rs#10-20" names lines of a file. Without them it is the file itself.
function citeQuery(query){
 const m=/^(.+)#L?(\d{1,7})(?:-L?(\d{1,7}))?$/.exec(query);
 return m&&+m[2]>0&&+(m[3]||m[2])>=+m[2]?{text:m[1],lines:{from:+m[2],to:+(m[3]||m[2])}}:{text:query.replace(/#[L\d-]*$/,'')||query,lines:null}
}
const isCite=ref=>typeof ref?.cite==='string';
function citeRef(made,session){
 const [name,icon]=citeKinds[made.type]||['자료','FileText'];
 return {cite:made.cite,type:made.type,session,icon,label:'@'+name+' · '+made.label+(made.detail?' · '+made.detail:'')}
}
// Labels of messages once began with their text. That may not be read any more,
// so it is not shown. What was sent keeps its form (host-queue.js compares it).
function cleanCite(ref){
 if(!isCite(ref)||ref.type!=='message'&&!/^@메시지 · /.test(ref.label)||/^@메시지( · (답변|보낸 메시지))?$/.test(ref.label))return ref;
 return {...ref,label:'@메시지'}
}
// Drafts for conversations of another computer, by recipient. Survives a
// restart and an offline host, and is dropped with its conversation.
function createCiteDrafts(store,key='skiff-cites-v1'){
 let all;
 const load=()=>{
  if(all)return all;
  try{all=JSON.parse(store.getItem(key))}catch{}
  all=all&&typeof all==='object'&&!Array.isArray(all)?all:{};
  const before=JSON.stringify(all),clean=list=>Array.isArray(list)?list.map(cleanCite):[];
  if(all.known)all.known=clean(all.known);
  for(const id of Object.keys(all.drafts||{}))all.drafts[id]=clean(all.drafts[id]);
  if(JSON.stringify(all)!==before)save();
  return all
 };
 const save=()=>{try{store.setItem(key,JSON.stringify(all))}catch{}};
 const get=id=>Array.isArray(load().drafts?.[id])?all.drafts[id].filter(isCite):[];
 function set(id,list){
  load();all.drafts??={};
  if(list.length)all.drafts[id]=list;else delete all.drafts[id];
  // Labels outlive the draft: the host's queue returns IDs only.
  all.known=[...list,...(all.known||[]).filter(x=>!list.some(y=>y.cite===x.cite))].slice(0,200);
  save()
 }
 const named=(ids,session)=>(ids||[]).map(cite=>(load().known||[]).find(x=>x.cite===cite)||{cite,type:'',session,icon:'FileText',label:'참조 자료'});
 // The draft goes on in the conversation that was made for it.
 function move(from,to){
  if(from===to)return;
  const moved=get(from).map(x=>({...x,session:to}));
  if(moved.length)set(to,[...get(to),...moved.filter(x=>!get(to).some(y=>y.cite===x.cite))]);
  if(load().drafts?.[from])set(from,[])
 }
 return {get,set,named,move}
}
// A first request has no conversation yet. Each place it can start at keeps
// one id until that conversation is made, so going back finds its references.
function createStartIds(store,key,fresh){
 let all;
 const load=()=>{
  if(all)return all;
  try{all=JSON.parse(store.getItem(key))}catch{}
  return all=Array.isArray(all)?all.filter(x=>typeof x?.at==='string'&&typeof x.id==='string'):[]
 };
 const save=()=>{try{store.setItem(key,JSON.stringify(all=all.slice(0,20)))}catch{}};
 // One agent may have made a conversation under the id already. Another agent
 // cannot take it over.
 function of(at,agent='',used=()=>false){
  let x=load().find(x=>x.at===at);
  if(x&&!(x.agent&&agent&&x.agent!==agent)&&!used(x.id))return x.id;
  x={at,id:fresh()};all=[x,...all.filter(y=>y.at!==at)];save();
  return x.id
 }
 function tried(at,agent){const x=load().find(x=>x.at===at);if(x&&x.agent!==agent){x.agent=agent;save()}}
 function drop(at){load();all=all.filter(x=>x.at!==at);save()}
 // It is on the disk, not only in this window.
 function saved(at,id){
  try{return JSON.parse(store.getItem(key)).some(x=>x?.at===at&&x.id===id)}catch{return false}
 }
 return {of,tried,drop,saved,list:()=>load().map(x=>({...x}))}
}
// A first request is told apart by the draft it comes from (its start id) and
// by what it says. Sent again after a crash, with the draft still there, it is
// the same request for the queue and the host. The next draft has another id,
// so the same words on purpose are not.
async function firstRequestId(start,content){
 const all=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([start,content])))),b=all.slice(0,16);
 b[6]=b[6]&15|128;b[8]=b[8]&63|128;
 return [...b].map((x,i)=>([4,6,8,10].includes(i)?'-':'')+x.toString(16).padStart(2,'0')).join('')
}
// The lines a selection in a file touches. `before` is the text in front of it.
function citeLines(before,selected){
 if(!selected.trim())return null;
 const lead=/^\n*/.exec(selected)[0].length,body=selected.slice(lead).replace(/\n+$/,'');
 const from=before.split('\n').length+lead;
 return {from,to:from+body.split('\n').length-1}
}
// Does a selection hold something of a cell? One that only ends where the cell
// begins does not. An empty cell has to be passed over.
function cellIn(range,cell){
 if(!range.intersectsNode(cell))return false;
 const whole=cell.ownerDocument.createRange();whole.selectNodeContents(cell);
 const start=range.compareBoundaryPoints(0,whole),end=range.compareBoundaryPoints(2,whole);
 if(!whole.toString())return start<0&&end>0;
 const part=range.cloneRange();
 if(start<0)part.setStart(whole.startContainer,whole.startOffset);
 if(end>0)part.setEnd(whole.endContainer,whole.endOffset);
 return part.toString()!==''
}
// Exactly the cells of a result that a selection holds: rows and columns, or
// each row with its own columns when they form no rectangle. `null` means that
// nothing is selected there, `bad` that no cell of the result is in it, which
// is never the whole result. A row that is sorted or filtered names its place
// in the result (data-row). Cells with buttons belong to the panel.
function citedCells(table,sel=globalThis.getSelection?.()){
 if(!table||!sel?.rangeCount||sel.isCollapsed)return null;
 const ranges=Array.from({length:sel.rangeCount},(_,i)=>sel.getRangeAt(i)),cells=[];
 [...table.tBodies[0].rows].forEach((row,i)=>{
  const hit=[...row.cells].map((cell,j)=>!cell.querySelector('button')&&ranges.some(r=>cellIn(r,cell))?j:-1).filter(j=>j>=0);
  if(hit.length)cells.push([+(row.dataset?.row??i),hit])
 });
 if(!cells.length)return ranges.some(r=>r.intersectsNode(table.closest?.('.pgResult')||table))?{bad:true}:null;
 const columns=cells[0][1];
 return cells.every(([,own])=>own.join()===columns.join())?{rows:cells.map(([row])=>row),columns}:{cells}
}
const noCells='선택한 범위에 결과 칸이 없어요. 칸을 다시 선택하세요.';
// Tabs of the window, for the conversation they are open for, each at the
// document it shows now.
const citedTabs=(tabs,q)=>tabs.filter(t=>t.name.toLowerCase().includes(q)&&t.source?.id&&Number.isInteger(t.source.revision)&&Number.isInteger(t.document))
 .slice(0,20).map(t=>({kind:'page',label:t.name,detail:t.env||'',source:{project:t.source.repo,id:t.source.id,revision:t.source.revision,tab:t.id,document:t.document}}));
if(typeof module!=='undefined'&&module.exports)module.exports={citedCells,citedTabs,cleanCite,citeKinds,citeQuery,isCite,citeRef,createCiteDrafts,createStartIds,firstRequestId,citeLines};
else globalThis.pickedRefs=(()=>{
 const drafts=createCiteDrafts(localStorage);
 for(const s of state.sessions)if(s.refs?.some(r=>cleanCite(r)!==r))s.refs=s.refs.map(cleanCite);
 let open=null,timer;
 const old='실행 컴퓨터의 Skiff를 업데이트하면 참조할 수 있어요.';
 // One that is not made yet is named by what its first request will make.
 const roomTo=r=>({key:remoteUI.keyOf(r),room:r,start:r.start,
  ...(r.unmade?{create:{id:r.id,target:r.target,provider:r.provider,composer:true}}:{})});
 const localTo=s=>s?.provider&&!s.deleted&&hostQueue.on()?{key:s.uid,s}:null;
 function startTo(){
  const to=desktop.enabled&&!desktop.child&&projectHome()?newChat.place():null;
  return to&&(to.peer?!remoteUI.offline(to.peer):hostQueue.on())?to:null
 }
 // Who gets it: the conversation this very field writes to.
 function ownerOf(field){
  if(!desktop.enabled||desktop.child||!field)return null;
  if(field.id==='newChatText')return startTo();
  if(field.id==='peerDraft'){
   const r=remoteUI.current();
   return r?.hosted&&!r.offline?roomTo(r):null
  }
  const pane=field.closest('.peerPane');
  return localTo(field.id==='draft'?cur():pane?state.sessions[+pane.dataset.worker]:null)
 }
 // The conversation on the screen, for what is added from a tool beside it.
 function here(){
  if(!desktop.enabled||desktop.child||ui.botPage)return null;
  if(remoteUI.current())return ownerOf($('#peerDraft'));
  return projectHome()?startTo():localTo(cur())
 }
 const same=(a,b)=>!!a&&!!b&&a.key===b.key&&a.start===b.start;
 async function call(to,args){
  const peer=to.room?.peer||to.peer;
  if(peer&&!remoteUI.cites(peer))throw Object.assign(Error(old),{told:true});
  if(to.create)return remoteUI.cite(peer,{...args,create:to.create});
  if(to.room)return remoteUI.read(to.room,{op:'cite',...args});
  const {token,...workspace}=turnWorkspace(to.s)||{};
  const out=await localHost().command('cite',{...args,session:to.s.uid,workspace:to.s.localId?workspace:null});
  if(out?.error)throw Error(out.error);
  return out
 }
 // What a first request refers to, until its conversation is there.
 const first='@new';
 const list=to=>to.fresh?drafts.get(first):to.room?drafts.get(to.key):to.s.refs;
 function put(to,refs){
  const old=list(to),more=refs.filter(r=>!old.some(x=>x.cite===r.cite));
  if(old.filter(isCite).length+more.length>citeMost)throw Error('참조는 '+citeMost+'개까지 추가할 수 있어요.');
  if(to.fresh){drafts.set(first,[...old,...more.map(r=>({...r,at:to.at}))]);newChat.refresh()}
  else if(to.room){drafts.set(to.key,[...old,...more]);remoteUI.repaint()}
  else{to.s.refs.push(...more);save();update()}
 }
 // All or none, and only into the draft that was chosen for it.
 async function make(to,items){
  const made=[];
  for(const x of items)made.push(citeRef(await call(to,{action:'pick',...x}),to.key));
  return made
 }
 async function attach(to,items,still=()=>true){
  // A tab may have moved on since it was listed. The host compares.
  if(items.some(x=>x.source?.tab))await liveBrowser.settle();
  const made=await make(to,items);
  if(!still()||to.fresh&&!alive(to))throw Error('대화가 바뀌어 첨부하지 않았어요.');
  put(to,made)
 }
 const alive=to=>same(startTo(),to);
 // From a tool: what is shown there, for the conversation beside it.
 const adding=new Set();
 async function add(item){
  const to=here(),key=JSON.stringify(item);
  if(!to)return toast(remoteUI.current()?.offline?'연결되면 추가할 수 있어요.':'지금은 이 대화에 추가할 수 없어요.');
  if(adding.has(key))return;
  adding.add(key);
  try{
   await attach(to,[item],()=>same(here(),to));
   if(!$('.refList'))toast('대화에 추가했어요.')
  }catch(e){toast(String(e?.message||e))}
  finally{adding.delete(key)}
 }
 const digest=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(b=>b.toString(16).padStart(2,'0')).join('');
 // A selection that leaves the text, or holds only blanks, is `bad`: it is not
 // the same as none, which stands for everything.
 function linesIn(pre){
  const sel=getSelection();
  if(!pre||!sel?.rangeCount||sel.isCollapsed)return null;
  const range=sel.getRangeAt(0),before=document.createRange();
  if(!range.intersectsNode(pre))return null;
  if(!pre.contains(range.startContainer)||!pre.contains(range.endContainer))return {bad:true};
  before.selectNodeContents(pre);before.setEnd(range.startContainer,range.startOffset);
  return citeLines(before.toString(),range.toString())||{bad:true}
 }
 const noLines='선택한 범위를 확인할 수 없어요. 내용 안에서 다시 선택하세요.';
 // Pressing the button may drop the selection it is about.
 let aimed=null;
 const shownText=go=>go.closest('.fileRead,[data-read]')?.querySelector('.filePreview');
 document.addEventListener('pointerdown',e=>{
  const go=e.target.closest?.('[data-go^="cite:shown:"]'),pre=go&&shownText(go);
  aimed=pre?{pre,lines:linesIn(pre)}:null
 },true);
 // cite:file and cite:folder name a row of the tree, cite:shown the open file
 // with the selected lines, in the version that is on the screen.
 async function act(go){
  const button=$$('[data-go^="cite:shown:"]').find(x=>x.dataset.go===go),[,kind,key]=go.split(':'),path=decodeURIComponent(key),room=remoteUI.current();
  if(kind!=='shown')return add({kind,source:{path,...(room?{}:{project:localRoot(cur())?.id})}});
  const read=centre.read(),pre=button&&shownText(button);
  if(!pre||typeof pre.source!=='string')return toast('파일을 연 뒤 추가하세요.');
  if(room&&!(read?.peer&&read.path===path))return toast('파일을 연 뒤 추가하세요.');
  const lines=aimed?.pre===pre?aimed.lines:linesIn(pre),text=pre.source.replace(/\r\n/g,'\n');
  aimed=null;
  if(lines?.bad)return toast(noLines);
  const seen=await digest(lines?text.split('\n').slice(lines.from-1,lines.to).join('\n'):text);
  return add({kind:'file',seen,source:{path,...(room?{}:{project:read?.kind==='file'&&read.path===path?read.repo:localRoot(cur())?.id}),...lines}})
 }
 function ownSessions(to,q){
  if(!to.s)return [];
  return state.sessions.map((s,i)=>({s,i})).filter(({s,i})=>s.provider&&!s.deleted&&s!==to.s&&(s.messages.length||s.sent)&&sessionTitle(i).toLowerCase().includes(q))
   .slice(0,40).map(({s,i})=>({kind:s.parentUid?'worker':'session',label:sessionTitle(i),detail:localRoot(s)?.name||'',source:{session:s.uid}}))
 }
 function close(){
  clearTimeout(timer);
  open=null;
  // Names in a list that is gone must not stay in the page.
  const pop=$('#pop'),mine=ui.popup==='cites';
  if(mine)ui.popup='';
  if(mine||pop?.querySelector('[data-cite]')){pop.style.display='none';pop.replaceChildren()}
 }
 // Something of that computer changed, maybe what may be read: ask again.
 function changed(peer){
  const p=open;
  if(!p||p.busy||(p.to.room?.peer||p.to.peer)!==peer)return;
  if(live(p))typed(p.field);else close()
 }
 function paint(){
  const {field,items,at,state:now}=open,pop=$('#pop');
  ui.popup='cites';
  pop.innerHTML='<div class="scroll choices" role="listbox" aria-label="참조할 자료">'+(items.map((x,i)=>{
   const [name,icon]=citeKinds[x.kind];
   return '<button type="button" role="option" aria-selected="'+(i===at)+'" class="menuItem'+(i===at?' on':'')+'" data-cite="'+i+'">'+ic(icon,18,'accent')+
    '<div class="grow">'+esc(x.label)+'<small>'+esc([name,x.detail,x.locked?'내용은 Git 조회 권한 필요':''].filter(Boolean).join(' · '))+'</small></div>'+
    (inside(x)?'<span class="flatIc" data-cite-into="'+i+'" title="폴더 열기 · →">'+ic('ChevronRight',14)+'</span>':'')+'</button>'
  }).join('')||'<p>'+(now==='wait'?'찾는 중…':now==='lost'?esc(open.note||'목록을 불러오지 못했어요.'):'일치하는 대상이 없습니다.')+'</p>')+
   (!open.lines&&items.some(x=>x.kind==='file')?'<p>파일 이름 뒤에 #10-20을 붙이면 그 줄만 참조합니다.</p>':'')+'</div>';
  const rect=(field.closest('.entry')||field).getBoundingClientRect();
  pop.style.cssText='display:block;left:'+rect.x+'px;bottom:'+(innerHeight-rect.top+5)+'px;width:'+Math.min(Math.max(rect.width,400),innerWidth-rect.x-8)+'px;max-height:'+(rect.top-14)+'px';
  pop.querySelector('[aria-selected=true]')?.scrollIntoView({block:'nearest'})
 }
 const live=p=>open===p&&same(ownerOf(p.field),p.to)&&mentionCurrent(p.anchor,p.field,p.to.key);
 // A folder can be opened by typing on, unless its name would end the query.
 const inside=x=>x.kind==='folder'&&!/[\s@,;:!?()[\]{}<>\\`"'，。！？、]/u.test(x.source.path);
 function into(i){
  const p=open,x=p?.items[i];
  if(!x||p.busy||!inside(x)||!live(p))return;
  const {from,to}=p.anchor,path='@'+x.source.path+'/';
  p.field.value=p.field.value.slice(0,from)+path+p.field.value.slice(to);
  p.field.setSelectionRange(from+path.length,from+path.length);
  p.field.dispatchEvent(new Event('input',{bubbles:true}));
  typed(p.field)
 }
 function recentPaths(to){
  if(to.fresh||!to.s&&!to.room)return [];
  const paths=new Set(),file=centre.read();
  if(file?.kind==='file'&&(to.room?file.room===to.key:!file.peer&&to.s===cur()&&file.repo===to.s.localId))paths.add(file.path);
  const rows=to.s?.messages||to.room?.rows||[];
  for(let i=rows.length-1;i>=Math.max(0,rows.length-48)&&paths.size<6;i--){
   for(const f of rows[i].workspaceChanges?.rows||[]){
    if(f.path&&f.kind!=='deleted'&&f.kind!=='removed')paths.add(f.path);
    if(paths.size>=6)break
   }
  }
  return [...paths]
 }
 function typed(field){
  const to=ownerOf(field),anchor=to&&mentionAnchor(field,to.key);
  if(!anchor)return close();
  clearTimeout(timer);
  const {text,lines}=citeQuery(anchor.query),mine=open={field,to,anchor,lines,at:0,state:'wait',items:lines?[]:[...ownSessions(to,text.toLowerCase()),...(to.s&&to.s===cur()?citedTabs(liveBrowser.openTabs(),text.toLowerCase()):[])]};
  paint();
  timer=setTimeout(async()=>{
   try{
    const recent=recentPaths(to);
    const got=await call(to,{action:'find',query:text,...(recent.length?{recent}:{}),...(lines?{kind:'file'}:{})});
    if(!live(mine))return open===mine?close():undefined;
    const selected=mine.at>0?mine.items[mine.at]:null;
    mine.items=[...mine.items,...got.items.filter(x=>Object.hasOwn(citeKinds,x.kind)).map(x=>lines&&x.kind==='file'?{...x,detail:lines.from+'–'+lines.to+'줄',source:{...x.source,...lines}}:x)];
    rankCites(mine.items,recent,text);
    if(selected)mine.at=mine.items.indexOf(selected);
    mine.state='done'
   }catch(e){if(open!==mine)return;mine.state='lost';if(e?.told)mine.note=e.message}
   paint()
  },160)
 }
 async function choose(i){
  const p=open,x=p?.items[i];
  if(!x||!live(p)||p.busy)return x&&!p.busy?close():undefined;
  // "a.rs#9-2" asks for lines. The whole file is something else.
  if(x.kind==='file'&&!p.lines&&/#[L\d-]*$/.test(p.anchor.query)&&!x.source.path.includes('#'))return toast('줄 범위를 확인하세요. 예: #10-20');
  p.busy=true;
  try{
   // The text stays until the reference is there. Typing meanwhile wins.
   await attach(p.to,[x],()=>{
    const text=live(p)?mentionDraft(p.anchor,p.field,p.to.key):null;
    if(text==null)return false;
    p.field.value=text;p.field.dispatchEvent(new Event('input',{bubbles:true}));
    return true
   });
   const {room,s,fresh}=p.to,field=fresh?$('#newChatText'):room?$('#peerDraft'):p.field.isConnected?p.field:s===cur()?$('#draft'):null;
   field?.focus({preventScroll:true});field?.setSelectionRange(p.anchor.from,p.anchor.from)
  }catch(e){toast(String(e?.message||e))}
  finally{if(open===p)close()}
 }
 // Opens what the request would bring, from the host and in that version. It
 // is only on the screen, and goes when it may not be read any more.
 async function check(to,ref){
  try{
   const got=await call(to,{action:'open',cites:[ref.cite]});
   if(!list(to).some(x=>x.cite===ref.cite)||!same(to.fresh?startTo():to.room?here():localTo(to.s),to))return;
   if(typeof got.text!=='string')return toast(got.title||ref.label);
   const file=to.s?editors.cited(to.s,got):null,open=file&&editors.button(to.s,file.target.project);
   modal('cite',esc(ref.label),(open?'<div class="row"><small class="cut grow">'+esc(file.path)+'</small>'+open+'</div>':'')+'<pre class="filePreview scroll" tabindex="0" aria-label="참조한 내용"></pre>');
   const pre=$('.filePreview',dialog);
   pre.textContent=got.text;pre.cited=file;
   const watch=()=>setTimeout(async()=>{
    if(!pre.isConnected||!dialog.open)return;
    const {lost}=await call(to,{action:'check',cites:[ref.cite]}).catch(()=>({lost:[ref.cite]}));
    if(!pre.isConnected)return;
    if(!lost.length)return watch();
    closeModal();toast('원본이나 권한이 바뀌었어요. 지우고 다시 선택하세요.')
   },3000);
   watch()
  }catch(e){toast(String(e?.message||e))}
 }
 document.addEventListener('input',e=>{
  const field=e.target;
  if(!field.matches?.('textarea'))return;
  if(e.isComposing||composingFields.has(field)||/^insertFrom(?:Paste|Drop)/.test(e.inputType||''))return close();
  // Text that was put there by the app is not typing.
  if(e.isTrusted)typed(field)
 });
 document.addEventListener('compositionend',e=>{if(e.target.matches?.('textarea'))setTimeout(()=>e.target.isConnected&&typed(e.target))});
 document.addEventListener('selectionchange',()=>{if(open&&!open.busy&&!live(open))close()});
 document.addEventListener('keydown',e=>{
  if(!open||e.target!==open.field||e.isComposing||e.keyCode===229||composingFields.has(e.target))return;
  const n=open.items.length;
  if(e.key==='Escape')close();
  else if(!n)return;
  else if(e.key==='ArrowDown'||e.key==='ArrowUp'){open.at=(open.at+(e.key==='ArrowDown'?1:n-1))%n;paint()}
  else if(e.key==='ArrowRight'&&inside(open.items[open.at]))into(open.at);
  else if(e.key==='Enter'&&!e.shiftKey||e.key==='Tab')choose(open.at);
  else return;
  e.preventDefault();e.stopImmediatePropagation()
 },true);
 document.addEventListener('pointerdown',e=>{
  const row=e.target.closest?.('#pop [data-cite]');
  const deeper=e.target.closest?.('#pop [data-cite-into]');
  if(deeper){e.preventDefault();into(+deeper.dataset.citeInto)}
  else if(row){e.preventDefault();choose(+row.dataset.cite)}
  else if(open&&!e.target.closest?.('#pop')&&e.target!==open.field)close()
 },true);
 document.addEventListener('click',e=>{
  const b=e.target.closest?.('[data-cite-chip]');
  if(!b)return;
  const r=remoteUI.current(),fresh=!!b.closest('#newChatRefs'),key=fresh?first:r&&remoteUI.keyOf(r);
  const [op,id]=b.dataset.citeChip.split(':'),ref=key&&drafts.get(key).find(x=>x.cite===id);
  if(!ref)return;
  if(op==='open'){
   if(fresh&&strayed(ref))return toast(astray(ref));
   const to=fresh?startTo():roomTo(r);
   return to?void check(to,ref):toast('연결되면 확인할 수 있어요.')
  }
  drafts.set(key,drafts.get(key).filter(x=>x!==ref));
  if(fresh)newChat.refresh();else remoteUI.repaint();
  $(fresh?'#newChatText':'#peerDraft')?.focus()
 });
 // Picked for another place to start at. It stays until the user decides.
 const strayed=ref=>newChat.place()?.key!==ref.session;
 const astray=ref=>(ref.at?'‘'+ref.at+'’에서 ':'다른 위치에서 ')+'고른 참조예요. 시작 위치를 되돌리거나 참조를 지우세요.';
 // Sending waits for that, so nothing is left out unnoticed.
 function starting(){
  const refs=drafts.get(first),bad=refs.find(strayed);
  if(bad)throw Error(astray(bad));
  const to=newChat.place();
  if(refs.length&&to?.peer&&!remoteUI.cites(to.peer))throw Error(old);
  return refs
 }
 const chips=(key,off=()=>'')=>{
  const refs=drafts.get(key);
  return refs.length?'<div class="refList">'+refs.map(r=>'<span class="ref'+(off(r)?' gold':'')+'"><button type="button" data-cite-chip="open:'+esc(r.cite)+'" title="'+esc(off(r)||r.label)+'">'+ic(off(r)?'TriangleAlert':r.icon,12)+
   '<span class="cut">'+esc(r.label)+'</span></button><button type="button" class="ic" data-cite-chip="drop:'+esc(r.cite)+'" title="첨부 제거" aria-label="첨부 제거">'+ic('X',11)+'</button></span>').join('')+'</div>':''
 };
 return {attach,make,set:drafts.set,close,changed,chips,add,act,here,digest,linesIn,noLines,starting,start:startTo,alive,to:roomTo,move:(from,to)=>drafts.move(from,to),clear:key=>drafts.set(key,[]),
  // The app ended right after they went into their conversation.
  settle:taken=>{const now=drafts.get(first),left=now.filter(r=>!taken(r.session));if(left.length<now.length)drafts.set(first,left)},
  startChips:()=>chips(first,r=>strayed(r)?astray(r):''),ids:key=>drafts.get(key).map(r=>r.cite),drop:(key,ids)=>drafts.set(key,drafts.get(key).filter(r=>!ids.includes(r.cite))),
  restore:(key,ids)=>drafts.set(key,[...drafts.get(key),...drafts.named(ids,key)].filter((r,i,a)=>a.findIndex(x=>x.cite===r.cite)===i)),
  view:(s,ref)=>check({key:s.uid,s},ref)}
})();
