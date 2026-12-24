'use strict';
// Keep a search window separate from the contiguous, serializable transcript.
// It is read-only. In particular, none of its controls can act on a live row
// at the same relative index (retry, edit, approvals or queue operations).
async function readFindPage(t,place,page,dir,local,remote){
 if(t.room){
  const r=t.room;
  if(r.offline)throw Error('offline');
  const cursor=dir<0?page.first:dir>0?page.last:place.rev+1;
  if(!Number.isSafeInteger(cursor)||cursor<1)throw Error('position');
  const got=await remote(r,{op:'earlier',...(dir>0?{after:cursor}:{before:cursor})});
  if(r.offline||got.start!==r.start||!Array.isArray(got.history)||got.history.length>50)throw Error('changed');
  const items=got.history.map(x=>[x.run,x]);
  if(!dir&&!items.some(([id])=>id===place.row))throw Error('gone');
  return {items:new Map(items),first:got.historyBefore,last:got.historyAfter,
   newer:!!got.historyAfter&&got.historyAfter<r.historyBefore&&(dir<=0||!!got.newer)}
 }
 const s=t.s,edge=local.offset(s);
 const pos=dir<0?page.first-1:dir>0?page.last+1:place.row;
 if(!Number.isSafeInteger(pos)||pos<0||pos>=edge)throw Error('position');
 // A page may have been cut at a large image. Shrink towards the hit,
 // never loading the intervening rows between it and the live tail.
 const from=dir>0?pos:Math.max(0,pos-(dir<0?23:11));
 let end=Math.min(edge,dir<0?pos+1:from+24);
 for(;;){
  const {start,messages}=await local.window(s,end,end-from);
  if(s.deleted||!messages?.length||start+messages.length!==end||start<from)throw Error('gone');
  if(start<=pos)return {items:new Map(messages.map((m,i)=>[start+i,m])),first:start,last:end-1,newer:end<edge};
  if(end===pos+1)throw Error('gap');
  end=pos+1+Math.floor((end-pos-1)/2)
 }
}

function drawFindPage(t,page,move){
 const el=document.createElement('div');
 el.className=(t.pane==null?'historyInner ':'')+'findSlice';
 const nav=(dir,label)=>'<button class="flatBtn earlier" type="button" data-browse="'+dir+'">'+label+'</button>';
 const trail=requestTrail([...page.items.values()]);
 const rows=[];
 if(page.first)rows.push(nav(-1,'이전 메시지 보기'));
 for(const [id,m] of page.items){
  const peer=!!t.room,row=' data-row="'+esc(id)+'"';
  const key=k=>peer?' data-key="'+k+'-'+esc(id)+'"':row;
  const prompt=peer?m.prompt:m.me?m.text:null;
  if(prompt!=null&&!trail.repeats(m))rows.push('<article'+key('user')+' class="mine row"><div class="userBlock"><div class="utter">'+esc(prompt)+'</div><div class="stamp row">'+esc(m.time)+'</div></div></article>');
  if(m.me||trail.folded.has(m.run||m.runId))continue;
  for(const [,html] of steerRows(m,id))rows.push(html);
  if(!m.text&&!m.error)continue;
  const provider=m.provider||t.room?.provider||t.s?.provider;
  const label=providerNames[provider]||provider||'에이전트';
  rows.push('<article'+key('reply')+' class="reply"><i class="turnNode"></i><div class="col">'+
   replySender(providerMark(provider),'<b>'+esc(label)+'</b>','',m.replyTime||m.time)+renderReply(m)+
   (peer&&m.error&&m.error!==m.text?'<p class="gold">'+esc(m.error)+'</p>':'')+'</div></article>')
 }
 if(page.newer)rows.push(nav(1,'다음 메시지 보기'));
 rows.push(nav(0,'최근 대화로 돌아가기'));
 el.innerHTML=rows.join('');
 el.addEventListener('click',e=>{
  const b=e.target.closest('[data-browse]');
  if(b){e.stopPropagation();move(+b.dataset.browse)}
 });
 return el
}
if(typeof module!=='undefined'&&module.exports)module.exports={readFindPage};
