'use strict';
// Search by the user. It reads, marks and quotes into a draft. It never starts
// a model, and what it finds is no material of a request until it is quoted.
//
// A place is {row, part, at}: the stored position of a local message or the run
// of a shared turn, the part of it, and the offset in UTF-16 units of its text.
// src-tauri/src/host/search.rs folds case and names the parts in the same way.
const foldText=text=>{
 let out='';
 for(const c of String(text??'')){const l=c.toLowerCase();out+=l.length===c.length?l:c}
 return out
};
function textPlaces(text,query){
 const q=foldText(query),out=[];
 const all=/^[\u1100-\u11ff\u3130-\u318f가-힣\x00-@\x5b-\x60\x7b-\x7f]*$/u.test(q)?String(text??''):foldText(text);
 if(q.trim())for(let i=all.indexOf(q);i>=0;i=all.indexOf(q,i+q.length))out.push(i);
 return out
}
const steerParts=list=>(list||[]).filter(x=>x.text&&x.status!=='returned').map(x=>['steer:'+x.id,x.text]);
const messageParts=m=>[...(m.text?[['text',m.text]]:[]),...steerParts(m.steers)];
const turnParts=t=>[...(t.prompt?[['prompt',t.prompt]]:[]),...(t.text?[['text',t.text]]:[]),
 ...(t.error&&t.error!==t.text?[['error',t.error]]:[]),...steerParts(t.steers)];
// An attempt can repeat a question on another page. Until the reader asks
// for the original, keep the first visible copy in the loaded section.
const findFirstIds=rows=>[...new Set(rows.filter(m=>m.me||m.prompt!=null).map(m=>m.attempt?.first)
 .filter(id=>typeof id==='string'&&id))].slice(0,256);
function findTurnParts(turn,trail,repeats){
 return turnParts(turn).filter(([part])=>part==='prompt'?
  !trail.repeats(turn)&&!repeats?.has(turn.attempt?.first):!trail.folded.has(turn.run))
}
const quoteBlock=(text,source)=>[...String(text).trim().split('\n'),...(source?['— '+source]:[])].map(l=>('> '+l).trimEnd()).join('\n');

// `hot(bound, repeats)` are the rows in memory from `bound` on, `cold` reads what is
// before it. Only one page of those is kept, with the count of all.
function createFind({hot,cold,changed=()=>{},limit=200}){
 let text='',ticket=0,page=null,bound=null,now=null,busy=false,failed=false,cache;
 const same=(a,b)=>a.row===b.row&&a.part===b.part&&a.at===b.at;
 // The count, navigation and highlights of one paint share a single scan.
 const loaded=()=>{
  if(cache)return cache;
  const out=[];
  if(text)for(const {row,parts} of hot(bound,page?.repeats))for(const [part,body] of parts)for(const at of textPlaces(body,text))out.push({row,part,at});
  cache=out;return out
 };
 const before=()=>page?.total||0;
 const pending=()=>!!text&&!page&&cold.more();
 const kept=n=>page&&n>=page.first?page.matches[n-page.first]:undefined;
 const where=list=>{
  if(!now)return -1;
  if(now.cold)return now.n;
  const i=list.findIndex(p=>same(p,now));
  return i<0?-1:before()+i
 };
 function drop(){ticket++;cache=page=bound=null;busy=false;if(now?.cold)now=null}
 async function read(skip,seek){
  const mine=++ticket,at=page?bound:cold.bound();
  busy=true;failed=false;changed();
  try{
   const got=await cold.read({text,skip,limit,bound:at,seek});
   if(mine!==ticket)return false;
   if(!Number.isSafeInteger(got?.total)||!Array.isArray(got.matches)||got.matches.length>limit)throw Error('검색 결과를 확인할 수 없어요.');
   page={...got,repeats:new Set(got.repeats)};bound=at;cache=null;busy=false;
   if(now&&!now.cold&&where(loaded())<0)now=null;
   changed();
   return true
  }catch{
   if(mine===ticket){drop();failed=true;changed()}
   return false
  }
 }
 function pick(){
  if(now)return;
  const list=loaded(),order=new Map(hot(bound,page?.repeats).map((r,i)=>[r.row,i])),top=order.get(cold.near?.())??0;
  now=list.find(p=>order.get(p.row)>=top)||list.at(-1)||(page?.matches.length?{...page.matches.at(-1),cold:true,n:page.first+page.matches.length-1}:null)
 }
 async function set(value,place){
  drop();text=value;now=null;failed=false;
  const mine=ticket;
  const match=p=>p.row===place.row&&(place.part==null||place.part===p.part)&&(place.at==null||place.at===p.at);
  // A confirmed global hit may be in the stored prefix of a paired room.
  // Typing alone never requests a remote page.
  const seek=place&&!loaded().some(match)?{row:place.row,part:place.part,at:place.at}:undefined;
  if(text&&(cold.auto||seek)&&cold.more()){if(!await read(undefined,seek)&&!failed)return null}
  else if(mine!==ticket)return null;
  if(text!==value)return null;
  if(place){
   const i=page?.matches.findIndex(match)??-1;
   now=i>=0?{...page.matches[i],cold:true,n:page.first+i}:loaded().find(match)||null
  }else pick();
  changed();
  return now
 }
 async function step(delta){
  if(!text||busy)return null;
  cache=null;
  if(pending()){
   const asked=text;
   await read();
   if(text!==asked)return null;
   pick();changed();return now
  }
  const list=loaded(),total=before()+list.length;
  if(!total){now=null;changed();return null}
  const i=where(list),n=i<0?(delta>0?0:total-1):(i+delta+total)%total;
  if(n<before()){
   if(!kept(n)&&!await read(Math.floor(n/limit)*limit))return null;
   const m=kept(n);
   if(!m)return null;
   now={...m,cold:true,n}
  }else now=list[n-before()];
  changed();return now
 }
 // New messages arrive behind the current place. Rows that left the memory or
 // the connection take their count with them.
 function refresh(){
  const first=!now&&cache?.length===0;
  cache=null;
  if(page&&cold.lost?.(bound)){drop();if(cold.auto&&cold.more())read()}
  if(now&&!now.cold&&where(loaded())<0)now=null;
  else if(first&&text&&!busy&&loaded().length)pick();
  changed()
 }
 function status(){
  const list=loaded();
  return {total:before()+list.length,index:where(list),pending:pending(),busy,failed}
 }
 return {set,step,refresh,status,places:loaded,drop,now:()=>now,text:()=>text}
}
if(typeof module!=='undefined'&&module.exports)module.exports={findFirstIds,findTurnParts,foldText,textPlaces,messageParts,turnParts,quoteBlock,createFind};

const chatFind=typeof document==='undefined'?null:(()=>{
 let on=null,bar,input,frame,typing,slice=null;
 const reading=el=>!!slice&&!!el&&slice.node.parentNode===el;
 function leavePage(){
  if(!slice)return;
  const el=slice.node.parentNode,top=slice.origin;
  slice.node.remove();slice=null;
  if(el){
   el.scrollTop=top;
   el.alignedTop=el.scrollTop
  }
 }
 function reattach(){
  if(!slice)return;
  const {t,node,top}=slice;
  if(!alive(t)||t.room&&t.room.start!==slice.start)return leavePage();
  const el=boxOf(t);
  if(el&&node.parentNode!==el){el.append(node);el.scrollTop=top}
 }
 function showPage(t,data,dir=1){
  const el=boxOf(t);
  if(!el)return;
  const next={t,start:t.room?.start,data,top:0,origin:slice?.origin??el.scrollTop};
  next.node=drawFindPage(t,data,async way=>{
   if(slice!==next||!alive(t)||next.loading)return;
   if(!way){
    leavePage();
    if(on)on.moved=true;
    if(t.pane!=null)el.scrollTop=el.scrollHeight;
    else restoreHistory(true);
    paint();return
   }
   next.loading=true;
   try{
    const p=await readFindPage(t,null,data,way,chatMemory,remoteUI.read);
    if(slice!==next||!alive(t))return;
    if(on)on.moved=true;
    if(!p.items.size)return toast('더 불러올 메시지가 없어요.');
    showPage(t,p,way);paint()
   }catch{if(slice===next)toast('대화가 바뀌었거나 이전 메시지를 불러올 수 없어요.')}
   finally{next.loading=false}
  });
  leavePage();slice=next;el.append(next.node);
  el.scrollTop=dir<0?el.scrollHeight:0;
  next.top=el.scrollTop;
  el.addEventListener('scroll',trackPage,{passive:true})
 }
 function trackPage(e){
  if(reading(e.currentTarget))slice.top=e.currentTarget.scrollTop;
  else e.currentTarget.removeEventListener('scroll',trackPage)
 }
 const button=(name,icon,title)=>'<button type="button" class="flatIc" data-find="'+name+'" title="'+title+'" aria-label="'+title+'">'+ic(icon,14)+'</button>';
 function build(){
  if(bar)return;
  bar=document.createElement('div');
  bar.id='findBar';bar.className='toolSearch findBar row';bar.setAttribute('role','search');
  bar.innerHTML=ic('Search',13)+'<input id="findText" type="text" aria-label="대화에서 찾기" placeholder="대화에서 찾기" autocomplete="off" spellcheck="false"><small role="status"></small>'+
   button('prev','ChevronUp','이전 일치')+button('next','ChevronDown','다음 일치')+
   '<button type="button" class="flatBtn" data-find="quote">인용</button><button type="button" class="flatBtn" data-find="all">전체 검색</button>'+button('close','X','찾기 닫기');
  input=$('input',bar);
  // Keep the text that is selected in the conversation.
  bar.addEventListener('pointerdown',e=>{if(e.target.closest('button'))e.preventDefault()});
  bar.addEventListener('click',e=>{const b=e.target.closest('[data-find]');if(b){e.stopPropagation();action(b.dataset.find)}});
  input.addEventListener('input',e=>{
   clearTimeout(typing);
   // A syllable is searched as it is written. Only its keys are left alone.
   typing=setTimeout(()=>query(input.value),120)
  });
  bar.addEventListener('keydown',e=>{
   if(e.isComposing||e.keyCode===229||composingFields.has(e.target))return;
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true)}
   else if(e.key==='Enter'&&e.target===input){
    e.preventDefault();e.stopPropagation();
    if(e.repeat&&on?.model.status().pending)return;
    clearTimeout(typing);
    if(on&&on.model.text()!==input.value)query(input.value,true);
    else step(e.shiftKey?-1:1)
   }
  })
 }
 function targetNow(){
  const room=remoteUI.current();
  if(room)return room.rows?{key:remoteUI.keyOf(room),room}:null;
  if(projectHome()||ui.botPage)return null;
  if(lay().mode===4){
   const pane=document.activeElement?.closest?.('.peerPane')||$('.peerPane'),i=+(pane?.dataset.worker??-1),s=state.sessions[i];
   return s?{key:s.uid,s,pane:i}:null
  }
  return $('#history')?.clientHeight?{key:cur().uid,s:cur()}:null
 }
 const boxOf=t=>t.pane!=null?$('.peerHistory[data-history="'+t.pane+'"]'):$('#history');
 function alive(t){
  if(t.room)return remoteUI.current()===t.room&&remoteUI.keyOf(t.room)===t.key&&!!t.room.rows;
  if(remoteUI.current()||projectHome()||ui.botPage||t.s.deleted||!state.sessions.includes(t.s))return false;
  return t.pane!=null?lay().mode===4&&state.sessions[t.pane]===t.s&&peerIds().includes(t.pane):cur()===t.s
 }
 function topRow(t){
  const el=boxOf(t);
  if(!el)return;
  const inner=reading(el)?slice.node:el;
  const y=el.getBoundingClientRect().top,node=[...inner.querySelectorAll('[data-row],article[data-key],[data-steer]')].find(n=>n.getBoundingClientRect().bottom>y);
  if(node?.dataset.steerRow!=null)return t.room?node.dataset.steerRow:+node.dataset.steerRow;
  return t.room?node?.dataset.key?.replace(/^(user|reply)-/,''):node&&+node.dataset.row
 }
 function modelOf_(t){
  const near=()=>topRow(t);
  if(t.room){
   const r=t.room;
   return createFind({changed:paint,
    hot:(bound,repeats)=>{
     const rows=(r.rows||[]).filter(x=>!x.worker),from=bound?rows.findIndex(x=>x.run===bound.run):0;
     const trail=requestTrail(rows);
     return rows.slice(Math.max(0,from)).map(x=>({row:x.run,parts:findTurnParts(x,trail,repeats)}))
    },
    // Another computer is asked when the user confirms, never while typing.
    cold:{near,auto:false,more:()=>!!r.historyBefore,lost:()=>!!r.offline,
     bound:()=>({before:r.historyBefore,run:r.rows.find(x=>!x.worker)?.run}),
     read:async({text,skip,limit,bound,seek})=>{
      if(r.offline||!remoteUI.searches(r.peer))throw Error('unavailable');
      const got=await remoteUI.read(r,{op:'find',text,skip,limit,seek,before:bound.before,first:findFirstIds(r.rows.filter(x=>!x.worker))});
      if(!alive(t)||r.offline||got.start!==r.start)throw Error('changed');
      return {total:got.total,first:got.first,repeats:got.repeats,matches:got.matches.map(m=>({row:m.run,part:m.part,at:m.at,version:m.version,rev:m.rev}))}
     }}})
  }
  const s=t.s;
  return createFind({changed:paint,
   hot:(bound,repeats)=>{
    const offset=chatMemory.offset(s);
    recovery.look(s);
    return s.messages.map((m,j)=>({m,row:offset+j})).filter(x=>x.row>=(bound??0)&&!recovery.hidden(x.m)&&!(x.m.me&&repeats?.has(x.m.attempt?.first))).map(({m,row})=>({row,parts:messageParts(m)}))
   },
   cold:{near,auto:true,more:()=>chatMemory.offset(s)>0,bound:()=>chatMemory.offset(s),lost:bound=>chatMemory.offset(s)>bound,
    read:async({text,skip,limit,bound,seek})=>{
     const got=await chatMemory.find(s,{text,skip,limit,seek,before:bound,first:findFirstIds(s.messages)});
     if(!alive(t))throw Error('changed');
     return {total:got.total,first:got.first,repeats:got.repeats,matches:got.matches.map(m=>({row:m.pos,part:m.part,at:m.at,version:m.version}))}
    }}})
 }
 function start(t){
  build();
  if(t.pane==null)rememberHistory();
  const p=readingPositions.get(t.key),limits=t.pane!=null?ui.historyLimit?.[t.key]:historyLimits.get(t.key);
  on={t,model:modelOf_(t),opened:[],moved:false,back:document.activeElement,position:p&&{...p},limits,top:boxOf(t)?.scrollTop};
  input.value='';mount()
 }
 function open(){
  const t=targetNow();
  if(!t)return false;
  if(on?.t.key!==t.key||!alive(on.t)){close(false);start(t)}
  mount();input.focus({preventScroll:true});input.select();
  return true
 }
 // The bar is one element. A rebuilt workspace gets it back with its caret.
 function mount(){
  reattach();
  if(!on)return;
  if(!alive(on.t))return close(false);
  const el=boxOf(on.t);
  if(!el)return;
  const caret=on.focused&&[input.selectionStart,input.selectionEnd];
  if(bar.nextElementSibling!==el||!bar.isConnected)el.before(bar);
  if(caret&&document.activeElement===document.body&&!dialog.open){
   input.focus({preventScroll:true});input.setSelectionRange(...caret)
  }
  refresh()
 }
 // WebKit may suspend animation frames on an obscured window. Coalesce actual
 // edits only, with no polling, and invalidate an old room's scheduled paint.
 function refresh(){
  if(!on||frame!=null)return;
  frame=setTimeout(()=>{
   frame=null;
   if(!on)return;
   if(alive(on.t))on.model.refresh();else close(false)
  },document.hidden?250:90)
 }
 async function query(text,jump=true){
  if(!on)return;
  const mine=on;
  const found=await mine.model.set(text);
  if(on===mine&&found&&jump)await go(found)
 }
 async function step(delta){
  if(!on)return;
  const mine=on,found=await mine.model.step(delta);
  if(on===mine&&found)await go(found)
 }
 // Read a bounded window around a stored result without hydrating the tail.
 async function go(current,place=current){
  const mine=on,{t,model}=mine;
  const still=()=>on===mine&&alive(t)&&model.now()===current;
  try{
   const cold=t.room?!t.room.turns?.has(place.row):place.row<chatMemory.offset(t.s);
   if(cold){
    if(slice?.t!==t||!slice.data.items.has(place.row)){
     const page=await readFindPage(t,place,null,0,chatMemory,remoteUI.read);
     if(!still())return;
     showPage(t,page)
    }
   }else leavePage()
  }catch{if(still())toast('이전 메시지를 불러오지 못했어요. 다시 시도해 주세요.');return}
  if(!still())return;
  mine.moved=false;
  const el=boxOf(t);
  if(!el)return;
  if(t.s&&!reading(el)){
   const index=place.row-chatMemory.offset(t.s),need=t.s.messages.length-Math.max(0,index-10);
   if(t.pane!=null){
    if(!el.querySelector('[data-row="'+place.row+'"]')){(ui.historyLimit??={})[t.key]=need;el.innerHTML=peerHistory(t.pane)}
   }else if(index<(historyStarts.get(t.key)??0)||!el.querySelector('[data-row="'+place.row+'"]')){
    historyLimits.set(t.key,need);updateHistory(t.s,el.firstElementChild)
   }
  }
  const node=nodeOf(t,place),range=current&&node&&currentRange(t,model,place,node);
  if(!node)return paint();
  for(let d=(range?.startContainer.parentElement||node).closest('details:not([open])');d&&node.contains(d);d=d.parentElement.closest('details:not([open])')){
   d.open=true;mine.opened.push(d)
  }
  const box=el.getBoundingClientRect(),at=(range||node).getBoundingClientRect();
  if(at.top<box.top+24||at.bottom>box.bottom-24)el.scrollTop+=at.top-box.top-Math.min(el.clientHeight/3,180);
  if(reading(el))slice.top=el.scrollTop;
  else if(t.pane==null){el.alignedTop=el.scrollTop;rememberHistory()}
  if(!range){node.classList.remove('flash');void node.offsetWidth;node.classList.add('flash')}
  paint()
 }
 function nodeOf(t,place){
  const el=slice?.t===t?slice.node:boxOf(t);
  if(place.part?.startsWith('steer:'))return el?.querySelector('[data-steer-row="'+CSS.escape(String(place.row))+'"][data-steer="'+CSS.escape(place.part.slice(6))+'"]');
  if(!t.room)return el?.querySelector('[data-row="'+place.row+'"]');
  return el?.querySelector('[data-key="'+CSS.escape((place.part==='prompt'?'user-':'reply-')+place.row)+'"]')
 }
 // What is on screen is the rendered text. Marks across bold text and code
 // cover several nodes. Text that is only in the source has no mark.
 function rangesIn(node,text){
  const nodes=[],walk=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);
  let all='';
  for(let n=walk.nextNode();n;n=walk.nextNode()){
   if(n.parentElement.closest('.stamp,.sender,.peerRequest,button,time,summary,textarea'))continue;
   nodes.push([all.length,n]);all+=n.data
  }
  let k=0;
  const point=at=>{while(k+1<nodes.length&&nodes[k+1][0]<=at)k++;return [nodes[k][1],at-nodes[k][0]]};
  return textPlaces(all,text).map(at=>{
   const r=document.createRange();
   r.setStart(...point(at));
   const [n,o]=point(at+text.length-1);r.setEnd(n,o+1);
   return r
  })
 }
 function partsAt(t,row){
  if(slice?.t===t&&slice.data.items.has(row))return (t.room?turnParts:messageParts)(slice.data.items.get(row));
  if(t.room){const x=t.room.turns?.get(row);return x?turnParts(x):[]}
  const m=t.s.messages[row-chatMemory.offset(t.s)];
  return m?messageParts(m):[]
 }
 function currentRange(t,model,place,node){
  const text=model.text(),list=rangesIn(node,text);
  let k=0;
  for(const [part,body] of partsAt(t,place.row)){
   if(part===place.part){k+=Math.max(0,textPlaces(body,text).indexOf(place.at));break}
   if(nodeOf(t,{row:place.row,part})===node)k+=textPlaces(body,text).length
  }
  return list[Math.min(k,list.length-1)]
 }
 const marks=globalThis.CSS?.highlights&&globalThis.Highlight?CSS.highlights:null;
 function paint(){
  if(!on)return;
  const {t,model}=on,s=model.status(),text=model.text();
  const count=s.total?(s.index+1)+'/'+s.total:'';
  $('small',bar).textContent=!text?'':s.busy?'찾는 중':s.failed?[count,'원본 검색 안 됨'].filter(Boolean).join(' · '):
   s.pending&&t.room?[t.room.offline?'연결 끊김':'불러온 범위',count,!t.room.offline&&remoteUI.searches(t.room.peer)&&'Enter로 원본 검색'].filter(Boolean).join(' · '):count||'일치 없음';
  for(const b of $$('[data-find=prev],[data-find=next],[data-find=quote]',bar))b.disabled=!s.total;
  if(!marks)return;
  marks.delete('find');marks.delete('find-now');
  if(!text||!boxOf(t))return;
  const ranges=[],seen=new Set(),now=model.now();
  const visible=slice?.t===t?[...slice.data.items.keys()].flatMap(row=>partsAt(t,row).filter(([,b])=>textPlaces(b,text).length).map(([part])=>({row,part}))):model.places();
  for(const p of visible){
   const node=nodeOf(t,p);
   if(!node||seen.has(node))continue;
   seen.add(node);ranges.push(...rangesIn(node,text));
   if(ranges.length>1000)break
  }
  if(ranges.length)marks.set('find',new Highlight(...ranges));
  const node=now&&nodeOf(t,now),range=node&&currentRange(t,model,now,node);
  if(range){const h=new Highlight(range);h.priority=1;marks.set('find-now',h)}
 }
 function close(restore){
  if(!restore||!on?.moved)leavePage();
  if(!on)return;
  const {t,model,opened,moved,back,position,limits,top}=on,ok=restore&&alive(t);
  clearTimeout(typing);clearTimeout(frame);frame=null;
  on=null;model.set('');
  marks?.delete('find');marks?.delete('find-now');
  bar.remove();input.value='';$('small',bar).textContent='';
  if(!ok)return;
  if(!moved){
   for(const d of opened)d.open=false;
   const el=boxOf(t);
   if(t.pane!=null){
    if(ui.historyLimit?.[t.key]!==limits){ui.historyLimit[t.key]=limits;el.innerHTML=peerHistory(t.pane)}
    el.scrollTop=top
   }else{
    if(position)readingPositions.set(t.key,position);
    if(t.s){
     if(limits==null)historyLimits.delete(t.key);else historyLimits.set(t.key,limits);
     updateHistory(t.s,el.firstElementChild)
    }
    restoreHistory()
   }
  }
  if(back?.isConnected&&back!==document.body)back.focus({preventScroll:true});
  else(t.pane!=null?$('[data-peer="'+t.pane+'"]'):$(t.room?'#peerDraft':'#draft'))?.focus({preventScroll:true})
 }
 const fieldOf=t=>t.pane!=null?$('[data-peer="'+t.pane+'"]'):$(t.room?'#peerDraft':'#draft');
 function insert(t,text){
  const el=alive(t)&&fieldOf(t);
  if(!el||el.readOnly||el.disabled)return false;
  el.value=[el.value.trimEnd(),text].filter(Boolean).join('\n\n')+'\n\n';
  el.dispatchEvent(new Event('input',{bubbles:true}));
  el.focus({preventScroll:true});el.setSelectionRange(el.value.length,el.value.length);el.scrollTop=el.scrollHeight;
  return true
 }
 // The words that are selected, or the line of the current place. The owner of
 // the text confirms that it still is there and may be read.
 async function quote(){
  if(!on)return;
  const mine=on,{t,model}=mine,el=boxOf(t),sel=getSelection(),chosen=sel.toString().trim();
  let place=model.now(),text='';
  if(chosen&&el?.contains(sel.anchorNode)&&el.contains(sel.focusNode)){
   const row=n=>(n.nodeType===1?n:n.parentElement).closest('[data-row],article[data-key],[data-steer]');
   const node=row(sel.anchorNode);
   if(!node||row(sel.focusNode)!==node)return toast('한 메시지 안에서 선택해 주세요.');
   text=chosen;
   place=node.dataset.steerRow!=null?{row:t.room?node.dataset.steerRow:+node.dataset.steerRow,part:'steer:'+node.dataset.steer}:
    t.room?{row:node.dataset.key.replace(/^(user|reply)-/,''),part:node.dataset.key.startsWith('user-')?'prompt':'text'}:{row:+node.dataset.row,part:'text'}
  }
  if(!place)return;
  const loaded=partsAt(t,place.row).find(([part])=>part===place.part)?.[1];
  const selected=text?loaded?.indexOf(text):-1;
  if(text&&!(selected>=0))return toast('원문과 일치하는 문장을 한 메시지 안에서 선택해 주세요.');
  const [from,to]=selected>=0?[selected,selected+text.length]:loaded==null?[Math.max(0,place.at-400),place.at+model.text().length+400]:lineAt(loaded,place.at??0);
  try{
   const got=await passage(t,{...place,from,to},loaded);
   if(selected>=0&&text!==got.text||loaded!=null&&!partsAt(t,place.row).some(([p,b])=>p===place.part&&b===loaded))throw Error('changed');
   if(!text)text=loaded==null?got.text.slice(...lineAt(got.text,place.at-got.from)):got.text;
   if(on!==mine||!insert(t,quoteBlock(text)))throw Error('changed')
  }catch{toast('대화나 공유 범위가 바뀌어 인용하지 않았어요.')}
 }
 function lineAt(text,at){
  const from=text.lastIndexOf('\n',at-1)+1,to=text.indexOf('\n',at);
  return [from,to<0?text.length:to]
 }
 async function passage(t,p,loaded){
  if(!t.room&&loaded!=null&&slice?.t!==t)return {text:loaded.slice(p.from,p.to),from:p.from};
  const got=t.room?await remoteUI.read(t.room,{op:'passage',run:p.row,part:p.part,version:p.version,from:p.from,to:p.to}):
   await chatMemory.passage(t.s,{pos:p.row,part:p.part,version:p.version,from:p.from,to:p.to});
  if(t.room&&got.start!==t.room.start||loaded!=null&&!loaded.startsWith(got.text,got.from))throw Error('changed');
  return got
 }
 function action(name){
  if(name==='prev')return step(-1);
  if(name==='next')return step(1);
  if(name==='quote')return quote();
  if(name==='close')return close(true);
  if(name==='all'){
   const text=on?.model.text()||'';
   search();ui.filter=$('#query').value=text;
   return updateHits()
  }
 }
 // Opens the bar at a result of the search over conversations.
 async function reveal(text,place,key){
  await remoteUI.current()?.ready;
  const t=targetNow();
  if(!t||t.key!==key)return;
  close(false);start(t);input.value=text;
  if(!text)return go(null,place);
  const mine=on;
  const found=await mine.model.set(text,place);
  if(on!==mine)return;
  if(found&&(!found.version||!place.version||found.version===place.version))await go(found);
  else toast('찾은 위치가 바뀌었어요. 다시 검색해 주세요.')
 }
 document.addEventListener('focusin',e=>{if(on)on.focused=e.target===input});
 for(const type of ['wheel','pointerdown','touchmove'])document.addEventListener(type,e=>{
  if(on&&boxOf(on.t)?.contains(e.target))on.moved=true
 },{capture:true,passive:true});
 return {open,close,mount,reading,leavePage,refresh,reveal,insert,target:targetNow,alive,holds:()=>!!on&&!on.moved}
})();

// Original search on other computers, from the panel for all conversations. A
// computer gets the words when its own row is chosen, and only then.
const peerSearch=typeof document==='undefined'?null:(()=>{
 const asked=new Map();
 // A result keeps its id and its source for as long as it may be used. Rows
 // come and go around it, and an id is never given to another message.
 const found=new Map(),visibleHits=new Map();
 let serial=0,epoch=0,last='',gen=0;
 const uncheck=gone=>{ui.checked=ui.checked.filter(id=>!gone(id))};
 function empty(x){
  const ids=new Set(x.hits.map(h=>h.id));
  for(const id of ids)found.delete(id);
  uncheck(id=>ids.has(id));
  x.hits=[];x.next=null;x.ticket=null
 }
 function drop(peer){const x=asked.get(peer);if(x){empty(x);asked.delete(peer)}}
 const keyOf=h=>JSON.stringify([h.session,h.start,h.run,h.part]);
 function forgetVisible(key){
  const item=visibleHits.get(key);if(!item)return;
  const id=item.hit.id;
  visibleHits.delete(key);found.delete(id);uncheck(x=>x===id)
 }
 // Called for every change of the words, before anything is awaited.
 function typed(q){
  if(q===last)return;
  last=q;epoch++;
  for(const key of visibleHits.keys())forgetVisible(key);
  for(const [peer,x] of [...asked])if(x.text!==q)drop(peer)
 }
 // `version` comes with an excerpt of a stored message. Otherwise it is all of it.
 function local(id,s,pos,text,part='text',version=null){
  const old=found.get(id),held=ui.checked.includes(id);
  if(held&&old?.uid===s.uid&&old.part===part){old.gen=gen;return}
  if(held&&old)uncheck(x=>x===id);
  found.set(id,{uid:s.uid,s,pos,text:String(text??''),part,version,gen})
 }
 function clear(){asked.clear();found.clear();visibleHits.clear();epoch++;last=''}
 const text=()=>ui.filter.trim();
 const activeScope=()=>ui.searchIndex?.groups[ui.project];
 const inside=(r,scope)=>r.peer&&r.session&&isArchived(r)===!!scope?.archive&&
  (!scope||scope.rooms.some(x=>x.peer===r.peer&&x.id===r.id&&x.start===r.start));
 const roomFor=(peer,hit,scope=activeScope())=>remoteUI.rooms().find(r=>r.peer===peer&&r.id===hit.session&&r.start===hit.start&&inside(r,scope));
 function peers(scope){
  const out=new Map();
  for(const r of remoteUI.rooms())if(inside(r,scope))out.set(r.peer,r.host);
  return [...out].filter(([peer])=>remoteUI.searches(peer))
 }
 // Only the currently open room keeps a live transcript here. Looking through
 // those turns is local. The computer itself is queried on confirmation only.
 function visible(scope,peer,q,original){
  const r=remoteUI.current?.();
  if(r?.peer!==peer||!r.rows||!inside(r,scope)||!roomFor(peer,{session:r.id,start:r.start},scope))return [];
  const list=[],trail=requestTrail(r.rows);
  for(const turn of r.rows){
   if(turn.worker)continue;
   for(const [part,body] of findTurnParts(turn,trail)){
    const matches=textPlaces(body,q);
    if(!matches.length)continue;
    const at=matches[0],hit={session:r.id,start:r.start,run:turn.run,part,at,count:matches.length,time:turn.time,
     text:body.slice(Math.max(0,at-45),at+Math.max(160,q.length))};
    const key=keyOf(hit);
    if(original.has(key))continue;
    let row=visibleHits.get(key);
    if(row?.body!==body||row.hit.at!==at||row.peer!==peer){
     forgetVisible(key);
     hit.id='@'+serial++;
     row={peer,hit,body,room:r};
     visibleHits.set(key,row);found.set(hit.id,row)
    }
    list.push(row.hit);
    if(list.length>(ui.hitLimit||80))return list
   }
  }
  return list
 }
 // Results of rooms that are gone, and of computers that are, go with them.
 function prune(){
  for(const [key,{peer,room,hit,body}] of visibleHits){
   const turn=room.turns?.get(hit.run);
   if(remoteUI.current?.()!==room||!roomFor(peer,hit)||!remoteUI.searches(peer)||
      !turn||!turnParts(turn).some(([k,v])=>k===hit.part&&v===body))forgetVisible(key)
  }
  for(const [peer,x] of [...asked]){
   if(!remoteUI.searches(peer)||ui.modal!=='search'||x.scope!==activeScope()||ui.session>=0){drop(peer);continue}
   if(remoteUI.offline(peer)){empty(x);x.state='lost';continue}
   const gone=new Set(x.hits.filter(h=>!roomFor(peer,h)).map(h=>h.id));
   if(!gone.size)continue;
   for(const id of gone)found.delete(id);
   uncheck(id=>gone.has(id));
   x.hits=x.hits.filter(h=>!gone.has(h.id))
  }
  uncheck(id=>{const x=found.get(id);return !!x?.uid&&!sessionOf(x)})
 }
 const sessionOf=x=>state.sessions.find(s=>s.uid===x.uid&&!s.deleted);
 const stamp=()=>JSON.stringify([[...asked].map(([p,x])=>[p,x.state,x.hits.length]),visibleHits.size,ui.checked]);
 function check(){
  // The recipient can go away while the list stays the same.
  if(ui.modal==='search'&&ui.checked.length)searchActions();
  if(!asked.size&&!visibleHits.size&&!ui.checked.length)return;
  const old=stamp();
  prune();
  if(old!==stamp()&&ui.modal==='search')updateHits()
 }
 function rows(scope,q){
  prune();
  for(const [id,x] of found)if(x.uid&&x.gen!==gen&&!ui.checked.includes(id))found.delete(id);
  gen++;
  const list=[],sources=[];
  if(!q)return {found:list,sources};
  for(const [peer,host] of peers(scope)){
   const x=asked.get(peer),mine=x?.text===q?x:null,off=remoteUI.offline(peer);
   const own=(mine?.hits||[]).filter(h=>roomFor(peer,h,scope));
   const shown=visible(scope,peer,q,new Set(own.map(keyOf)));
   for(const h of [...own,...shown]){
    const r=roomFor(peer,h),id=h.id;
    const part=h.part==='prompt'||h.part.startsWith('steer:')?'내 메시지':'';
    list.push('<div class="palMsg row"><label><input type="checkbox" data-hit="'+id+'" aria-label="메시지 선택" '+(ui.checked.includes(id)?'checked':'')+'></label>'+
     btn('peerHit:'+id.slice(1),'<span class="cut">'+marked(h.text.replace(/\s+/g,' '),q)+'</span><small class="cut">'+esc([part,remoteUI.title(r),host,h.time,h.count>1&&h.count+'곳'].filter(Boolean).join(' · '))+'</small>')+'</div>')
   }
   const tail=off?'연결 끊김':!mine?shown.length?'불러온 범위':'':mine.state==='busy'?'찾는 중':mine.state==='lost'?'완료하지 못함':mine.next?own.length+'건 · 더 찾기':own.length+'건';
   sources.push(palItem('searchPeer:'+peer,ic('Server',14),host,'',{sub:'원본에서 검색',tail}))
  }
  return {found:list,sources}
 }
 async function run(peer){
  const q=text(),scope=activeScope();
  if(!q||ui.session>=0||remoteUI.offline(peer)||!peers(scope).some(([p])=>p===peer))return;
  let x=asked.get(peer);
  if(x?.text===q&&x.scope===scope&&(x.state==='busy'||x.state==='done'&&!x.next))return;
  if(x?.text!==q||x.scope!==scope||x.state==='lost'){drop(peer);x={text:q,scope,hits:[],next:null};asked.set(peer,x)}
  const ticket=x.ticket={},mine=()=>asked.get(peer)===x&&x.ticket===ticket;
  x.state='busy';updateHits();
  try{
   for(let more=true;more;){
    const count=x.hits.length;
    const got=await remoteUI.search(peer,{text:q,limit:80,next:x.next,...(scope?.archive?{archived:true,archiveOnly:true}:{})});
    if(!mine())return;
    if(ui.modal!=='search'||text()!==q||ui.session>=0||scope!==activeScope()||remoteUI.offline(peer)||!remoteUI.searches(peer))return drop(peer);
    for(const h of got.hits)if(roomFor(peer,h)){
     const key=keyOf(h),loaded=visibleHits.get(key);
     const same=loaded?.peer===peer;
     if(same)visibleHits.delete(key);
     const id=same?loaded.hit.id:'@'+serial++;
     const hit={...h,id};
     x.hits.push(hit);found.set(id,{peer,hit,...(same?{body:loaded.body}:{})})
    }
    // Older peers may include active rooms when asked for the archive.
    if(got.next&&x.next?.session===got.next.session&&x.next?.skip===got.next.skip)throw Error('cursor');
    x.next=got.next;
    more=count===x.hits.length&&!!got.next
   }
   x.state='done'
  }catch{
   if(!mine())return;
   if(ui.modal!=='search'||text()!==q)return drop(peer);
   empty(x);x.state='lost'
  }
  if(ui.modal==='search')updateHits()
 }
 async function openHit(n){
  const {peer,hit}=found.get('@'+n)||{},r=hit&&roomFor(peer,hit),q=text();
  if(!r)return toast('대화나 공유 범위가 바뀌었어요.');
  const key=remoteUI.keyOf(r);
  await perform('peer:room:'+key);
  return chatFind.reveal(q,{row:hit.run,part:hit.part,at:hit.at,version:hit.version},key)
 }
 // Private text does not go into a conversation that others can open, and text
 // of another computer not into one that is shared beyond its own project.
 function mayQuote(from,to){
  if(from.s&&from.s===to.s)return true;
  if(from.s)return !remoteUI.isPrivate(from.s)||!!to.s&&remoteUI.isPrivate(to.s);
  if(to.room)return to.room.peer===from.room.peer&&(to.room.id===from.room.id||to.room.scope===from.room.scope);
  if(to.peer)return to.peer===from.room.peer&&to.scope===from.room.scope;
  const root=localRoot(to.s);
  return remoteUI.isPrivate(to.s)||!root||!remoteUI.sharesLocal(root)
 }
 const partOf=(m,part)=>messageParts(m).find(([name])=>name===part)?.[1];
 async function readOne(x){
  if(x.uid){
   const s=sessionOf(x),m=await chatMemory.at(s,x.pos),text=partOf(m,x.part);
   if(text==null||!x.version&&text!==x.text)throw Error(MOVED);
   // Refused when the stored text is no longer the one that was found.
   if(x.version)await chatMemory.passage(s,{pos:x.pos,part:x.part,version:x.version,from:0,to:0});
   return {text,source:[s.name,remoteUI.machine(),m.time]}
  }
  const room=roomFor(x.peer,x.hit);
  const got=await remoteUI.read(room,{op:'passage',run:x.hit.run,part:x.hit.part,version:x.hit.version});
  if(got.more)throw Error('메시지가 길어요. 원문을 열어 필요한 부분을 인용해 주세요.');
  if(got.start!==x.hit.start||x.body!=null&&got.text!==x.body)throw Error(MOVED);
  return {text:got.text,source:[remoteUI.title(room),room.host,x.hit.time]}
 }
 const MOVED='대화나 공유 범위가 바뀌었어요.';
 // All of the selection or nothing. It is checked as a whole again after the
 // last read, and `use` runs in the same step.
 async function take(to,use){
  const ids=[...ui.checked],list=ids.map(id=>found.get(id)),mine=epoch;
  const check=()=>{
   if(mine!==epoch||ui.modal!=='search'||ids.length!==ui.checked.length)throw Error(MOVED);
   list.forEach((x,i)=>{
    if(!x||ui.checked[i]!==ids[i]||found.get(ids[i])!==x)throw Error(MOVED);
    const from=x.uid?{s:sessionOf(x)}:{room:!remoteUI.offline(x.peer)&&remoteUI.searches(x.peer)&&roomFor(x.peer,x.hit)};
    if(!from.s&&!from.room)throw Error(MOVED);
    if(to&&!mayQuote(from,to))throw Error('이 대화에는 인용할 수 없는 메시지가 있어요.')
   })
  };
  try{
   check();
   const out=await Promise.all(list.map(readOne));
   check();
   list.forEach((x,i)=>{
    const s=x.uid&&sessionOf(x),at=s&&x.pos-chatMemory.offset(s);
    if(s&&at>=0&&(!s.messages[at]||partOf(s.messages[at],x.part)!==out[i].text))throw Error(MOVED)
   });
   use(out.filter(x=>x.text))
  }catch(e){toast(String(e?.message||e))}
 }
 // Only the draft that was open when the search began, or none.
 // A new conversation (refs.js) has a draft but no history to find in.
 const waits=to=>!to?false:to.fresh?newChat.place()?.key===to.key:
  to.demo?cur()===to.s&&!remoteUI.current()&&!projectHome():chatFind.alive(to);
 // Who gets what is picked: the conversation on the screen when the search is
 // opened. One that only lies behind it (a sample, or the last local one) is
 // never taken instead.
 function recipient(){
  if(desktop.child)return null;
  if(newChat.active()&&projectHome())return newChat.place();
  const to=chatFind.target();
  if(to?.room||to?.s.provider)return to;
  const s=cur();
  if(s.provider||remoteUI.current()||projectHome()||!to&&nativeProjects())return null;
  return {key:s.uid,s,demo:true}
 }
 async function quote(){
  const to=ui.quoteTo;
  if(!to||to.demo)return;
  return take(to,list=>{
   if(ui.quoteTo!==to||!waits(to))throw Error('대화가 바뀌어 인용하지 않았어요.');
   closeModal();
   if(!(to.fresh?newChat:chatFind).insert(to,list.map(x=>quoteBlock(x.text,x.source.filter(Boolean).join(' · '))).join('\n\n')))toast('지금은 이 대화의 초안에 넣을 수 없어요.')
  })
 }
 // The host gets the places, not the text, and checks them for this recipient.
 // It can only read what it has itself, so another computer's is refused.
 async function attach(){
  const to=ui.quoteTo,mine=epoch,ids=[...ui.checked],list=ids.map(id=>found.get(id));
  if(!to||to.demo||!list.length)return;
  if(list.some(x=>!x))return toast(MOVED);
  if(to.fresh&&waits(to)&&!pickedRefs.alive(to))return toast('연결되면 첨부할 수 있어요.');
  if(list.some(x=>x.uid?!to.s:(to.room?.peer||to.peer)!==x.peer))return toast('같은 컴퓨터의 대화에만 첨부할 수 있어요. 다른 컴퓨터의 메시지는 인용해 주세요.');
  const still=()=>mine===epoch&&ui.modal==='search'&&ui.quoteTo===to&&waits(to)&&ids.length===ui.checked.length&&ids.every((id,i)=>ui.checked[i]===id);
  try{
   const items=await Promise.all(list.map(async x=>{
    if(!x.uid)return {kind:'message',source:{session:x.hit.session,run:x.hit.run,part:x.hit.part,version:x.hit.version}};
    const s=sessionOf(x),m=await chatMemory.at(s,x.pos);
    if(!x.version&&partOf(m,x.part)!==x.text)throw Error(MOVED);
    return {kind:'message',source:{session:s.uid,pos:x.pos,part:x.part,me:!!m.me,...(m.runId?{run:m.runId}:{}),...(x.version?{version:x.version}:{})}}
   }));
   await pickedRefs.attach(to.fresh?to:to.room?pickedRefs.to(to.room):{key:to.key,s:to.s},items,still);
   closeModal()
  }catch(e){toast(String(e?.message||e))}
 }
 function place(id,s){
  const x=found.get(id);
  if(x?.uid!==s.uid||sessionOf(x)!==s||isArchived(s)&&!activeScope()?.archive)return;
  return {row:x.pos,part:x.part,version:x.version}
 }
 return {rows,run,open:openHit,recipient,waits,quote,attach,check,typed,local,place,clear,copy:()=>take(null,list=>skiffMenus.copy(list.map(x=>x.text).join('\n\n')))}
})();
