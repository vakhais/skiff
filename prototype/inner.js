'use strict';
const innerPorts=new Map();
let innerSend;
// Whose tabs these are.
const innerScope=kind=>kind===3?terminalKey():toolProject();
function innerReturns(kind){
 return [...innerPorts.values()].filter(r=>r.kind===kind&&r.moved&&r.p===innerScope(kind)).map(r=>{
  const title=kind===4?r.item.target+' · SQL '+r.item.number:termName(activeLeaf(r.item));
  return btn('rejoin:'+r.id,ic('PanelRight',13)+esc(title)+' 복귀','miniBtn',title+' 다시 도킹')
 }).join('')
}
function innerSQL(sql){innerSend('sql',{sql})}
function publishQuery(view){
 if(view.away)innerPorts.get(view.away)?.send('result',{result:view.result,history:view.history})
}
function innerButtons(kind,i,title,remove){
 if(desktop.inner)return ib('dock','PanelRight','원래 탭으로 복귀');
 return (desktop.enabled&&kind!==3?ib('tear:'+kind+':'+i,'ExternalLink',title+' 새 창으로 분리','',13):'')+
 ib(remove+':'+i,'X',title+' 닫기','',13)
}
function queryBar(view){
 return '<div class="termTabs row queryTabs">'+each(queryTabs(),(v,i)=>{
  const title='SQL '+v.number;
  return '<div class="row tabPair'+selected(v===view)+'">'+btn('dbTab:'+i,title,'',title)+innerButtons(4,i,title,'dbClose')+'</div>'
 })+(desktop.inner?'':ib('dbNew','Plus','새 쿼리 탭'))+innerReturns(4)+'</div>'
}
const innerBusy=kind=>[...innerPorts.values()].some(r=>r.kind===kind||kind===6);
function setupInner({slot,post,raise,win,ready,fail}){
 const inner=slot>=100000,parent=Math.floor(slot/100000)-2;
 let local,closing=false,sql=false;
 innerSend=(type,data)=>post(parent,'inner',{op:type,...data});
 function tear(kind,index,atCursor=false){
  if(inner)return;
  const p=innerScope(kind),t=kind===3?terminalState():null;
  const real=kind===4&&toolSurface.live();
  const native=real?pgPanel.prepare(index):null;
  if(real&&!native)return toast(desktop.child?'먼저 DB 창을 도킹하세요.':'조회가 끝나면 탭을 분리할 수 있어요.');
  if(native&&[...innerPorts.values()].some(r=>r.native?.tab===native.tab))return;
  const item=t?t.tabs[index]:native?{target:native.p.name,number:native.tab.n}:queryTabs()[index];
  if(!item||[...innerPorts.values()].some(r=>r.item===item))return;
  if(kind===4&&databases.get(ui.db)?.worker)return toast('실행 후 분리하세요.');
  let id;
  do{id=(slot+2)*100000+Math.floor(Math.random()*10000)*10+kind}while(innerPorts.has(id));
  const send=(op,data)=>post(id,'inner',{op,...data});
  innerPorts.set(id,{id,kind,item,t,index,p,sid:state.current,send,native});
  raise(id,atCursor).catch(err=>{innerPorts.delete(id);fail(err)})
 }
 function restore(id){
  const r=innerPorts.get(id);if(!r)return;
  innerPorts.delete(id);
  if(!r.moved)return;
  const {t,item,index,p,kind,packet}=r;
  if(t){
   const tab=packet?.tab||item;
   const empty=r.placeholder;
   if(empty&&t.tabs.includes(empty)&&empty.root.server==='local'&&!innerPorts.size){
    const b=terminalBuffer(empty.root);
    if(!b.draft&&!b.history.length&&!b.log.length)t.tabs.splice(t.tabs.indexOf(empty),1)
   }
   if(packet)for(const [key,value] of packet.buffers)termBuffers.set(key,value);
   t.index=Math.min(index,t.tabs.length);t.tabs.splice(t.index,0,tab)
  }else if(r.native){
   pgPanel.rejoin(r.native,packet?.sqlFrame,index)
  }else{
   delete item.away;
   const empty=r.placeholder;
   if(empty&&!empty.away&&!empty.result&&!empty.history.length&&empty.text===tableSQL(empty.name))dbViews.delete(empty.uid);
   if(packet)Object.assign(item,{text:packet.text,name:packet.name});
   chooseQuery(item);if(toolProject()===p)ui.db=item.target
  }
  if(innerScope(kind)===p&&!ui.botPage){
   if(packet&&sides.includes(packet.side)&&slot===-1)placeTab(kind,packet.side);
   tool(kind);
   if(r.native&&!centre.wide())centre.sql()
  }else{save();toast('원래 프로젝트에 탭을 복원했어요.')}
 }
 function dock(side){
  if(closing)return;
  if(!local)return disposeToolWindow(win);
  if(sql&&pgPanel.busy())return toast('조회가 끝나면 다시 도킹할 수 있어요.');
  closing=true;
  if(sql)return innerSend('return',{sqlFrame:pgPanel.frame(),side});
  innerSend('return',local===3?{tab:currentTab(),buffers:termBuffers,side}:{text:dbView().text,name:dbView().name,side})
 }
 function receive(m){
  if(inner){
   if(m.from!==parent)return;
   if(m.op==='init'){
    Object.assign(state,identify(m.context));local=m.kind;lay().tool=local;
    if(local===3){
     state.terminals[terminalKey()]={tabs:[m.item],index:0};
     for(const [k,v] of m.buffers)termBuffers.set(k,v)
    }else if(m.sqlFrame){
     sql=true;pgPanel.receive(m.sqlFrame)
    }else{
     ui.db=m.item.target;dbViews.set(m.item.uid,m.item)
    }
    ready();previous=JSON.stringify(state);render();innerSend('ready')
   }else if(m.op==='ack')disposeToolWindow(win).catch(fail);
   else if(m.op==='result'){Object.assign(dbView(),{result:m.result,history:m.history});displayDatabase()}
   else if(m.op==='notice')toast(m.text);
   else if(m.op==='dock')dock(m.side);
   return
  }
  const r=innerPorts.get(m.from);if(!r)return;
  const {item,t,kind,send}=r;
  if(m.op==='hello'){
   const buffers=t?leaves(item.root).map(n=>[n.id,terminalBuffer(n)]):[];
   if(r.native&&(cur().uid!==r.native.uid||pgPanel.busy()||!r.native.p.tabs.includes(r.native.tab)))return send('dock');
   send('init',{context:chatMemory.context(r.sid),kind,item,buffers,sqlFrame:r.native?pgPanel.frame({single:r.native}):null})
  }else if(m.op==='ready'){
   r.moved=true;
   if(t){
    const i=t.tabs.indexOf(item);
    if(i>=0)t.tabs.splice(i,1);
    if(!t.tabs.length){r.placeholder=tabFor('local');t.tabs.push(r.placeholder)}
    t.index=Math.max(0,Math.min(t.index-Number(i<t.index),t.tabs.length-1))
   }else if(r.native){pgPanel.move(r.native)}
   else{item.away=m.from;if(!queryTabs(item.target,item.p).length)r.placeholder=newQuery(item.target,item.p)}
   render()
  }else if(m.op==='return'){
   r.packet=m;send('ack')
  }else if(m.op==='sql'&&kind===4&&!r.native){
   if(!m.sql?.trim()||!isLinked('DB',item.target,r.p))return send('notice',{text:'SQL과 연결을 확인하세요.'});
   if(databases.get(item.target)?.worker)return send('notice',{text:'같은 DB에서 실행 중인 쿼리가 있어요.'});
   requestSQL(item,m.sql,r.sid);publishQuery(item)
  }else if(m.op==='drop'&&m.point){
   const target=dropTarget(...m.point,true);
   if(target)send('dock',{side:target.side})
  }
 }
 let drag,ignore=false;
 document.addEventListener('pointerdown',e=>{
  const tab=e.target.closest('[data-go^="termTab:"],[data-go^="dbTab:"],[data-go^="pg:tab:"]');
  if(!tab||e.button!==0)return;
  const [a,i]=tab.dataset.go.split(':');
  const index=a==='pg'?[...document.querySelectorAll('.pgTab')].indexOf(tab.closest('.pgTab')):+i;
  drag={kind:a==='termTab'?3:4,index,x:e.clientX,y:e.clientY,id:e.pointerId};
  tab.setPointerCapture(e.pointerId)
 });
 function reset(){drag=null;document.getElementById('innerHint')?.remove()}
 document.addEventListener('pointermove',e=>{
  if(!drag||drag.id!==e.pointerId)return;
  if(!drag.active&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>12){
   drag.active=true;const hint=document.createElement('div');hint.id='innerHint';
   hint.textContent=inner?'원래 창에 놓아 도킹':'새 창으로 분리';document.body.append(hint)
  }
 });
 document.addEventListener('pointerup',async e=>{
  const d=drag;reset();if(!d?.active)return;
  ignore=true;setTimeout(()=>ignore=false,0);
  if(!inner)tear(d.kind,d.index,true);
  else if(e.clientX<0||e.clientY<0||e.clientX>=innerWidth||e.clientY>=innerHeight)
   innerSend('drop',{point:await window.__TAURI__.core.invoke('dock_point')})
  else dock()
 });
 document.addEventListener('pointercancel',reset);
 document.addEventListener('keydown',e=>{if(drag&&e.key==='Escape'){e.stopImmediatePropagation();reset()}},true);
 document.addEventListener('click',e=>{if(ignore){ignore=false;e.stopImmediatePropagation()}},true);
 return {tear,dock,receive,restore,start(){document.body.classList.add('innerWindow');innerSend('hello')}}
}
