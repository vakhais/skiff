'use strict';
// No DOM nodes in the per-session map. For a reader in the middle of a
// conversation preserve the top row and its offset, not an absolute scrollTop.
const readingPositions=new Map();
// Rapidly resizing scroll layers retains graphics buffers, especially on
// Retina displays. Render each page in place, including its scroll offset,
// and let the last page resume native scrolling as soon as input arrives.
let lastSwitch=-Infinity,switchPair,switchTimer;
function finishSwitch(){
 if(!switchPair)return;
 clearTimeout(switchTimer);switchPair.classList.remove('switchingSessions');switchPair=null
}
function switchingHistory(inner){
 if(!desktop.enabled||desktop.child)return;
 const pair=inner.closest('.pair'),now=performance.now(),gap=now-lastSwitch;
 lastSwitch=now;
 if(switchPair!==pair)finishSwitch();
 if(!pair||gap>160)return;
 switchPair=pair;
 pair.classList.add('switchingSessions');
 clearTimeout(switchTimer);switchTimer=setTimeout(finishSwitch,120)
}
if(window.__TAURI__){
 // Wheel and keyboard input must work on the very first event, including
 // when the pointer has not moved since the conversation was selected.
 addEventListener('wheel',finishSwitch,{passive:true,capture:true});
 addEventListener('keydown',e=>{
  if(switchPair&&['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key))finishSwitch()
 },true)
}
const viewportKey=el=>el.firstElementChild?.dataset.session||'view:'+el.dataset.sid;
const following=el=>el.scrollHeight-el.clientHeight-el.scrollTop<12;
function readingAnchor(el){
 const children=el.firstElementChild?.children;
 if(!children?.length)return null;
 const y=el.getBoundingClientRect().top;
 let lo=0,hi=children.length;
 while(lo<hi){
  const mid=(lo+hi)>>1;
  if(children[mid].getBoundingClientRect().bottom<=y)lo=mid+1;else hi=mid
 }
 if(children[lo]?.dataset.row==='earlier'&&children[lo+1])lo++;
 const node=children[lo];
 if(!node)return null;
 return {row:node.dataset.row,key:node.dataset.key,index:lo,dy:node.getBoundingClientRect().top-y}
}
// Find the user's instructions in the current history page. Keep the scroll
// handler cheap, even for very long conversations. Only measure rows on click.
async function jumpQuestion(direction){
 const key=viewportKey($('#history'));
 let el=$('#history');
 function target(){
  const rows=el.getElementsByClassName('mine'),top=el.getBoundingClientRect().top+20;
  let a=0,b=rows.length;
  while(a<b){
   const mid=(a+b)>>1;
   if(rows[mid].getBoundingClientRect().top<top+direction*3)a=mid+1;else b=mid
  }
  return rows[a+(direction<0?-1:0)]
 }
 let row=target();
 if(!row&&direction<0){
  const room=remoteUI.current();
  if(room?.historyBefore)await remoteUI.earlier();
  else if(!room&&!ui.botPage&&cur().provider&&el.querySelector('[data-go="earlier"]'))await chatMemory.older(cur());
  el=$('#history');
  if(!el||viewportKey(el)!==key)return;
  row=target()
 }
 if(!row){if(direction>0)return restoreHistory(true);el.scrollTop=0}
 else el.scrollTop+=row.getBoundingClientRect().top-el.getBoundingClientRect().top-20;
 rememberHistory()
}
function jumpControl(el,p){
 const button=el.parentElement?.querySelector('.toLatest');
 if(!button)return;
 button.hidden=p.end||!el.clientHeight;
 const nav=button.nextElementSibling;
 if(nav){
  nav.hidden=!(el.clientHeight&&el.scrollHeight>=el.clientHeight*1.6&&
    (el.getElementsByClassName('mine').length>1||el.querySelector('[data-go="earlier"]')||remoteUI.current()?.historyBefore));
  nav.firstElementChild.disabled=el.scrollTop<2&&!el.querySelector('[data-go="earlier"]')&&!remoteUI.current()?.historyBefore;
  nav.lastElementChild.disabled=p.end
 }
 const label=p.unread?'새 답변 보기':'맨 아래로';
 const text=button.lastElementChild;
 if(text.textContent!==label)text.textContent=label
}
function rememberHistory(){
 const el=$('#history');
 if(chatFind.reading(el)||el?.firstElementChild?.renderedRows?.has('loading')||!el?.clientHeight||!el.isConnected)return;
 const key=viewportKey(el),p=readingPositions.get(key)||{};
 p.top=el.scrollTop;p.end=following(el)&&!chatFind.holds();
 if(p.end){p.unread=false;p.anchor=null}
 else p.anchor=readingAnchor(el);
 readingPositions.set(key,p);jumpControl(el,p)
}
function alignHistory(el,p){
 if(!el.clientHeight||chatFind.reading(el))return;
 if(p.end)el.scrollTop=el.scrollHeight;
 else{
  const a=p.anchor,inner=el.firstElementChild;
  let row;
  if(a&&inner){
   if(a.row!=null)row=inner.querySelector('[data-row="'+CSS.escape(a.row)+'"]');
   else if(a.key!=null)row=inner.querySelector('[data-key="'+CSS.escape(a.key)+'"]');
   else row=inner.children[a.index]
  }
  if(row)el.scrollTop+=row.getBoundingClientRect().top-el.getBoundingClientRect().top-a.dy;
  else if(p.top!=null)el.scrollTop=p.top
 }
 el.alignedTop=el.scrollTop;
 jumpControl(el,p)
}
// Revealing a cold row can change its intrinsic size. Scroll only after
// ResizeObserver has finished collecting changes, especially on WebKit.
let followFrame;
const followHistory=new ResizeObserver(()=>{
 followFrame??=requestAnimationFrame(followResize)
});
function followResize(){
 followFrame=null;
 const el=$('#history');
 if(!el||el.firstElementChild?.renderedRows?.has('loading'))return;
 const p=readingPositions.get(viewportKey(el));
 if(!p||!el.clientHeight)return;
 // content-visibility measures rows as the user approaches them. A real
 // scroll may arrive in the same frame as that resize. Prefer their position.
 if(el.alignedTop!=null&&Math.abs(el.scrollTop-el.alignedTop)>1&&!following(el))rememberHistory();
 else alignHistory(el,p)
}
function restoreHistory(end=false){
 if(end)chatFind.leavePage();
 const el=$('#history'),key=viewportKey(el);
 let p=readingPositions.get(key);
 if(end||!p){p={end:true,unread:false};readingPositions.set(key,p)}
 // A placeholder has no useful geometry. Applying a saved anchor here
 // would lose it before the SQLite page is ready.
 if(el.firstElementChild?.renderedRows?.has('loading')){
  followHistory.disconnect();el.onscroll=null;
  const jump=el.parentElement.querySelector('.toLatest');
  if(jump){jump.hidden=true;if(jump.nextElementSibling)jump.nextElementSibling.hidden=true}
  return
 }
 const tail=el.firstElementChild?.tail;
 if(!p.end&&p.tail&&tail&&p.tail!==tail)p.unread=true;
 p.tail=tail;
 if(!el.parentElement.querySelector('.toLatest')){
  el.insertAdjacentHTML('afterend','<div class="jumpRail">'+btn('latest',ic('ArrowDown',13)+'<span>맨 아래로</span>','toLatest','','hidden')+
   '<div class="questionJumps row" hidden>'+ib('jumpQuestion:-1','ChevronUp','이전 질문','flatIc',14)+
   ib('jumpQuestion:1','ChevronDown','다음 질문','flatIc',14)+'</div></div>')
 }
 el.style.overflowAnchor='none';
 alignHistory(el,p);
 if(end){
  // A jump brings skipped content-visibility rows into layout. Correct
  // their estimates on the next frame, without overriding a user scroll.
  const top=el.scrollTop;
  requestAnimationFrame(()=>{
   if(el===$('#history')&&readingPositions.get(viewportKey(el))===p&&p.end&&el.scrollTop>=top-1)alignHistory(el,p)
  })
 }
 chatFind.mount();
 followHistory.disconnect();followHistory.observe(el);
 if(el.firstElementChild)followHistory.observe(el.firstElementChild);
 el.onscroll=()=>{
  if(el!==$('#history')||!el.clientHeight||chatFind.reading(el))return;
  if(el.scrollTop===el.alignedTop)return;
  const up=el.scrollTop<(el.alignedTop??0);
  el.alignedTop=el.scrollTop;
  rememberHistory();
  if(up&&el.scrollTop<42&&!ui.botPage&&!chatFind.holds()){
   if(remoteUI.current()?.historyBefore)remoteUI.earlier();
   else if(cur().provider&&el.querySelector('[data-go="earlier"]'))chatMemory.older(cur())
  }
 }
}
// Streaming updates and remote sync do not rebuild the workspace shell.
function refreshTail(el,changed=true,editing=false){
 if(changed)chatFind.refresh();
 if(!el.clientHeight)return;
 const p=readingPositions.get(viewportKey(el));
 if(!p)return;
 if(changed&&!p.end)p.unread=true;
 if(!editing)alignHistory(el,p);
 else jumpControl(el,p)
}
function updateStream(s,m,progress){
 const el=$('#history'),inner=el?.firstElementChild;
 if(!inner||inner.dataset.session!==s.uid||!el.clientHeight)return;
 const row=inner.renderedRows?.get(s.messages.lastIndexOf(m))?.node;
 const line=row?.querySelector('[data-stream]');
 if(!line)return;
 rememberHistory();
 const body=renderReply(m,progress);
 if(line.classList.contains('markdown')&&m.streamed&&!progress)patchLiveContent(line,body);
 else line.outerHTML=body;
 refreshTail(el,!!m.streamed)
}

const historyStarts=new Map();
const historyLimits=new Map();
// Completed messages receive a new snapshot when data changes. Compare
// render inputs directly instead of serializing entire file-change payloads
// for every previous row on each keystroke. Live controls stay uncached.
function replyStamp(s,m){
 if(!s.provider||s.parent!==null||m.streaming||m.error||m.link!=null||m.group||
    m.patch!=null||m.log||m.limit||m.changes?.length||m.activity?.length||
    m.found||m.refs?.length||m.steers?.length||s.run?.interrupted&&s.run.id===m.runId)return;
 return [m,m.me,m.text,m.sources,m.time,m.model,m.startedAt,m.outcome,m.elapsedMs,m.runId,
  m.startupRetry?.waiting,m.startupRetry?.attempt,m.workspaceChanges,s.provider,agentLabel(s,m),
  state.folds['files-chat-'+m.runId]]
}
function updateHistory(s,inner){
 const offset=chatMemory.offset(s),size=s.provider&&nativeProjects()?chatMemory.PAGE:80;
 if(inner.offsetBase!==offset){inner.renderedRows=null;inner.replaceChildren();inner.offsetBase=offset}
 const rows=new Map(),old=inner.renderedRows||new Map(),fresh=[];
 const add=(key,html)=>{
  if(!html)return;
  const row=old.get(key);
  if(row?.html===html&&row.node.parentNode===inner){rows.set(key,row);return}
  if(typeof key==='string'&&key.startsWith('crew-')&&row?.node.parentNode===inner){
   patchLiveContent(row.node,html);row.node.dataset.row=key;row.html=html;rows.set(key,row);return
  }
  const entry={html,node:null};
  rows.set(key,entry);fresh.push(entry)
 };
 const p=readingPositions.get(s.uid),last=s.messages.at(-1);
 inner.tail=[chatMemory.count(s),last?.runId,last?.text?.length,last?.outcome].join('/');
 let start=Math.max(0,s.messages.length-(historyLimits.get(s.uid)||size));
 if(p&&!p.end&&p.anchor?.row!=null&&Number.isInteger(+p.anchor.row))start=Math.max(0,Math.min(start,+p.anchor.row-offset));
 historyStarts.set(s.uid,start);
 if(chatMemory.failed(s))add('retry',btn('retryHistory','대화 기록 다시 불러오기','softBtn earlier'));
 else if(offset&&!s.messages.length)add('loading','<p class="small" role="status">대화 불러오는 중…</p>');
 else if(start+offset)add('earlier',btn('earlier','이전 메시지 '+Math.min(start+offset,size)+'개 보기','softBtn earlier'));
 const claimed=s.team?.requestId&&hostQueue.claimed(s);
 if(!chatMemory.count(s)&&!claimed)add('empty',emptyConversation(s,projectLabel(s)));
 recovery.look(s);
 // What was restored stands below the answer it came after.
 const after=[...restores.rows(s,s.messages.map(m=>m.runId),s.messages.map(m=>m.startedAt??m.at),!!offset)].filter(([i])=>i>=start).sort(([a],[b])=>a-b);
 const below=to=>{while(after[0]?.[0]<to)for(const [key,html] of after.shift()[1])add(key,html)};
 // Keep the plan in the conversation. Only its progress line changes,
 // including after a retry or when older messages enter the visible page.
 const crews=new Map();
 for(let j=start;j<s.messages.length;j++){
  const m=s.messages[j];
  if(!m.crewId)continue;
  if(!crews.has(m.crewId))crews.set(m.crewId,{at:j,items:[]});
  crews.get(m.crewId).items.push(m)
 }
 for(let j=start;j<s.messages.length;j++){
  below(j);
  const m=s.messages[j];
  if(m.crewId){
   const crew=crews.get(m.crewId);
   if(m.teamPlan&&m.text)add(j,message(m,j));
   if(crew.at===j)add('crew-'+m.crewId,crewHistory(s,m.crewId,crew.items));
   if(m.teamPlan||m.workerReport||m.testResult||m.mergeResult)continue
  }
  if(m.testResult){
   const t=m.testResult,failed=t.code!==0||t.status!=='passed';
   add(j,group('test-'+s.uid+'-'+j,esc(m.text),()=>'<pre class="sourceDiff">'+esc([t.command,t.reason,t.stdout&&'stdout\n'+t.stdout,t.stderr&&'stderr\n'+t.stderr].filter(Boolean).join('\n'))+'</pre>',failed,failed?'failure':''));
   continue
  }
  if(m.mergeResult){add(j,'<div class="traceRow">'+esc(m.text)+'</div>');continue}
  if(!m.workerReport){
   if(recovery.hidden(m))continue;
   const cached=old.get(j),stamp=replyStamp(s,m),extra=m.me?recovery.stamp(s,m):recovery.count(m)+recovery.row(s,m,j)+(changeTotal(m)?restores.head(s,m.runId,m.workspaceChanges?.record):'');
   stamp?.push(extra);
   if(stamp&&cached?.stamp&&stamp.every((x,k)=>x===cached.stamp[k])&&cached.node.parentNode===inner)rows.set(j,cached);
   else if(stamp&&m.me&&!m.sources&&cached?.plain&&cached.stamp?.at(-1)===extra&&cached.node.parentNode===inner){
    // Plain user messages have only text and a timestamp. Edits should
    // not disturb the layout of the preceding transcript or steal focus.
    const text=cached.node.querySelector('.utter'),time=cached.node.querySelector('.stamp time');
    if(text.textContent!==m.text)text.textContent=m.text??'';
    if(time.textContent!==m.time)time.textContent=m.time??'';
    cached.stamp=stamp;cached.html=null;rows.set(j,cached)
   }else{
    // Instructions added mid-run read as sent before the finished answer,
    // but stay in view below the work while it is still going on.
    const added=m.steers?.length?steerRows(m,offset+j):[],place=()=>{for(const [id,html] of added)add(j+'/'+id,html)};
    if(!m.streaming)place();
    add(j,message(m,j));
    const row=rows.get(j);row.stamp=stamp;row.plain=!!(stamp&&m.me&&!m.sources);
    if(m.streaming)place()
   }
   continue
  }
  let end=j+1;
  while(s.messages[end]?.workerReport&&!s.messages[end].crewId)end++;
  add(j,workerSummary(s,j,end));j=end-1
 }
 below(Infinity);
 if(claimed)add('claimed-'+claimed.id,claimedBubble(claimed));
 const summary=s.team&&liveSummaries.get(s.team);
 if(summary)add('summary-'+s.team.crewId,'<article class="reply live"><i class="turnNode"></i><div class="col">'+replySender(agentMark(s),esc(agentLabel(s)),'','','')+renderReply({streaming:true,streamed:true,text:summary})+'</div></article>');
 if(s.team?.crewId&&!crews.has(s.team.crewId)&&!testDecisions.has(s.team))add('crew-'+s.team.crewId,teamBar(s));
 add('workers',inlineWorkers());
 // Row renderers emit one root element each. Parse a whole new page once,
 // but keep the keyed nodes of unchanged rows during live updates.
 if(fresh.length){
  const template=document.createElement('template');
  template.innerHTML=fresh.map(row=>row.html).join('');
  let node=template.content.firstElementChild;
  for(const row of fresh){row.node=node;node=node.nextElementSibling}
  if(!old.size){
   for(const [index,row] of rows)row.node.dataset.row=typeof index==='number'?offset+index:index;
   inner.replaceChildren(template.content);
   inner.renderedRows=rows;return
  }
 }
 for(const [key,row] of old)if(rows.get(key)!==row)row.node.remove();
 let cursor=inner.firstElementChild;
 for(const [index,{node}] of rows){
  if(node!==cursor){
   node.dataset.row=typeof index==='number'?offset+index:index;inner.insertBefore(node,cursor)
  }else cursor=cursor.nextElementSibling
 }
 inner.renderedRows=rows
}
