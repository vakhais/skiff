'use strict';
// No DOM nodes in the per-session map. For a reader in the middle of a
// conversation preserve the top row and its offset, not an absolute scrollTop.
const readingPositions=new Map();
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
function jumpControl(el,p){
 const button=el.parentElement?.querySelector('.toLatest');
 if(!button)return;
 button.hidden=p.end||!el.clientHeight;
 const label=p.unread?'새 답변 보기':'맨 아래로';
 const text=button.lastElementChild;
 if(text.textContent!==label)text.textContent=label
}
function rememberHistory(){
 const el=$('#history');
 if(!el?.clientHeight||!el.isConnected)return;
 const key=viewportKey(el),p=readingPositions.get(key)||{};
 p.top=el.scrollTop;p.end=following(el);
 if(p.end){p.unread=false;p.anchor=null}
 else p.anchor=readingAnchor(el);
 readingPositions.set(key,p);jumpControl(el,p)
}
function alignHistory(el,p){
 if(!el.clientHeight)return;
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
const followHistory=new ResizeObserver(()=>{
 const el=$('#history');
 if(!el)return;
 const p=readingPositions.get(viewportKey(el));
 if(!p||!el.clientHeight)return;
 // content-visibility measures rows as the user approaches them. A real
 // scroll may arrive in the same frame as that resize. Prefer their position.
 if(el.alignedTop!=null&&Math.abs(el.scrollTop-el.alignedTop)>1&&!following(el))rememberHistory();
 else alignHistory(el,p)
});
function restoreHistory(end=false){
 const el=$('#history'),key=viewportKey(el);
 let p=readingPositions.get(key);
 if(end||!p){p={end:true,unread:false};readingPositions.set(key,p)}
 const tail=el.firstElementChild?.tail;
 if(!p.end&&p.tail&&tail&&p.tail!==tail)p.unread=true;
 p.tail=tail;
 if(!el.parentElement.querySelector('.toLatest')){
  el.insertAdjacentHTML('afterend','<div class="jumpRail">'+btn('latest',ic('ArrowDown',13)+'<span>맨 아래로</span>','toLatest','','hidden')+'</div>')
 }
 el.style.overflowAnchor='none';
 alignHistory(el,p);
 followHistory.disconnect();followHistory.observe(el);
 if(el.firstElementChild)followHistory.observe(el.firstElementChild);
 el.onscroll=()=>{
  if(el!==$('#history')||!el.clientHeight)return;
  if(el.scrollTop===el.alignedTop)return;
  el.alignedTop=el.scrollTop;
  rememberHistory()
 }
}
// Streaming updates and remote sync do not rebuild the workspace shell.
function refreshTail(el,changed=true,editing=false){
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
 if(line.classList.contains('markdown')&&m.streamed)patchLiveContent(line,body);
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
    m.refs?.length||s.run?.interrupted&&s.run.id===m.runId)return;
 return [m,m.me,m.text,m.sources,m.time,m.model,m.startedAt,m.outcome,m.elapsedMs,m.runId,
  m.startupRetry?.waiting,m.startupRetry?.attempt,m.workspaceChanges,s.provider,agentLabel(s,m),
  state.folds['files-chat-'+m.runId]]
}
function updateHistory(s,inner){
 const rows=new Map(),old=inner.renderedRows||new Map();
 const add=(key,html)=>{
  if(!html)return;
  const row=old.get(key);
  if(row?.html===html&&row.node.parentNode===inner){rows.set(key,row);return}
  const template=document.createElement('template');
  template.innerHTML=html;
  rows.set(key,{html,node:template.content.firstElementChild})
 };
 const p=readingPositions.get(s.uid),last=s.messages.at(-1);
 inner.tail=[s.messages.length,last?.runId,last?.text?.length,last?.outcome].join('/');
 let start=Math.max(0,s.messages.length-(historyLimits.get(s.uid)||80));
 if(p&&!p.end&&p.anchor?.row!=null&&Number.isInteger(+p.anchor.row))start=Math.min(start,+p.anchor.row);
 historyStarts.set(s.uid,start);
 if(start)add('earlier',btn('earlier','이전 메시지 '+Math.min(start,80)+'개 보기','softBtn earlier'));
 if(!s.messages.length)add('empty',emptyConversation(s,projectLabel(s)));
 for(let j=start;j<s.messages.length;j++){
  const m=s.messages[j];
  if(m.testResult){
   const t=m.testResult,failed=t.code!==0||t.status!=='passed';
   add(j,group('test-'+s.uid+'-'+j,esc(m.text),()=>'<pre class="sourceDiff">'+esc([t.command,t.reason,t.stdout&&'stdout\n'+t.stdout,t.stderr&&'stderr\n'+t.stderr].filter(Boolean).join('\n'))+'</pre>',failed,failed?'failure':''));
   continue
  }
  if(m.mergeResult){add(j,'<div class="traceRow">'+esc(m.text)+'</div>');continue}
  if(!m.workerReport){
   const cached=old.get(j),stamp=replyStamp(s,m);
   if(stamp&&cached?.stamp&&stamp.every((x,k)=>x===cached.stamp[k])&&cached.node.parentNode===inner)rows.set(j,cached);
   else if(stamp&&m.me&&!m.sources&&cached?.plain&&cached.node.parentNode===inner){
    // Plain user messages have only text and a timestamp. Edits should
    // not disturb the layout of the preceding transcript or steal focus.
    const text=cached.node.querySelector('.utter'),time=cached.node.querySelector('.stamp');
    if(text.textContent!==m.text)text.textContent=m.text??'';
    if(time.textContent!==m.time)time.textContent=m.time??'';
    cached.stamp=stamp;cached.html=null;rows.set(j,cached)
   }else{
    add(j,message(m,j));
    const row=rows.get(j);row.stamp=stamp;row.plain=!!(stamp&&m.me&&!m.sources)
   }
   continue
  }
  let end=j+1;
  while(s.messages[end]?.workerReport)end++;
  add(j,workerSummary(s,j,end));j=end-1
 }
 add('workers',inlineWorkers());
 for(const [key,row] of old)if(rows.get(key)!==row)row.node.remove();
 let cursor=inner.firstElementChild;
 for(const [index,{node}] of rows){
  if(node!==cursor){
   node.dataset.row=index;inner.insertBefore(node,cursor)
  }else cursor=cursor.nextElementSibling
 }
 inner.renderedRows=rows
}
