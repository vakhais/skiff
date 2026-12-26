'use strict';
// Persist the pane layout. Command input and output live only in this window.
state.terminals??={};
const termBuffers=new Map();
function makeLeaf(server='local'){
 return {id:crypto.randomUUID(),server}
}
const leaves=node=>node.panes?node.panes.flatMap(leaves):[node];
const terminalBuffer=n=>{
 if(!termBuffers.has(n.id))termBuffers.set(n.id,{draft:'',log:[],history:[],cursor:0});
 return termBuffers.get(n.id)
};
const tabFor=server=>{
 const root=makeLeaf(server);return {root,focus:root.id}
};
// Main conversations share the tabs of their project. A shell of a worker is in
// the folder of that worker, so its tabs are its own.
const terminalKey=(s=cur())=>toolProject(s)+(s.localId&&s.parentUid?'|'+s.uid:'');
function terminalState(){
 return state.terminals[terminalKey()]??={tabs:[tabFor(resources()['서버'][0])],index:0}
}
function currentTab(){
 const t=terminalState();return t.tabs[t.index]
}
const activeLeaf=tab=>leaves(tab.root).find(n=>n.id===tab.focus)||leaves(tab.root)[0];
const termName=n=>n.live?.name??(n.server==='local'?'로컬':n.server);
function newTerminalTab(server){
 const t=terminalState();
 t.tabs.push(tabFor(server));t.index=t.tabs.length-1;
 if(server!=='local')ui.server=server
}
function pruneTerminals(p,id){
 for(const [key,t] of Object.entries(state.terminals))if(key===String(p)||key.startsWith(p+'|'))
  for(const tab of t.tabs)for(const n of leaves(tab.root))if(n.server===id){
   termBuffers.delete(n.id);n.server='local'
  }
}
function openTerminalPicker(){
 if(liveTerm.available())return liveTerm.choose();
 if(toolSurface.live())return toast('새 셸은 실행 레포가 있는 메인 창에서 열 수 있습니다.');
 modal('termPicker','새 터미널',
 menuItem('termOpen:local','SquareTerminal','로컬 터미널',toolHost()+' · 모의 셸')+
 pane('SSH 연결',each(resources()['서버'],id=>{
  const r=profileOf('서버',id);
  return menuItem('termOpen:'+id,'Server',id,r.env+' · '+connInfo(r))
 })||'<p class="small">연결된 SSH 서버가 없어요.</p>',plusLink('서버'))+
 btn('links:서버',ic('Cable')+'예시 SSH 연결 관리','softBtn wide'))
}
function termColumns(n){
 if(!n.panes)return 1;
 const [left,right]=n.panes.map(termColumns);
 return n.axis==='across'?left+right:Math.max(left,right)
}
function termNode(n,focus){
 if(n.panes)return `<div class="termSplit ${n.axis}" style="--cols:${termColumns(n)}">${each(n.panes,x=>termNode(x,focus))}</div>`;
 if(n.live)return liveTerm.html(n,focus);
 const b=terminalBuffer(n),isRemote=n.server!=='local';
 const initial=isRemote?'SSH · '+n.server+' · '+profileOf('서버',n.server).env:toolHost()+' · 로컬';
 return `<section class="termLeaf col${n.id===focus?' focused':''}" data-tid="${n.id}">
 <div class="row termTop">${dot()}<select aria-label="터미널 대상" data-terminal="${n.id}">
 ${each(['local',...resources()['서버']],id=>`<option value="${esc(id)}" ${n.server===id?'selected':''}>${id==='local'?'로컬':esc(id)}</option>`)}</select>
 ${ib('termClose:'+n.id,'X','이 패널 닫기','end',14)}</div>
 <div class="termOutput scroll">${b.clear?'':'<div class="dim">'+esc(initial)+'</div>'}
 ${each(b.log,o=>`<div><span class="accent">$</span> ${esc(o.cmd)}</div><div class="outputLine">${esc(o.result)}</div>`)}</div>
 <form class="row terminalInput" data-shell="${n.id}"><span class="good">$</span><input autocomplete="off" spellcheck="false" value="${esc(b.draft)}" aria-label="터미널 명령" placeholder="help"><button class="icon" aria-label="명령 실행">${ic('CornerDownLeft',14)}</button></form></section>`
}
function terminalActions(n){
 const id=n.server;
 if(id==='local')return `<span class="small">로컬 · ${esc(toolHost())}</span>${btn('termClip',ic('AtSign',14)+'출력 첨부','miniBtn end')}`;
 const r=profileOf('서버',id);
 return `<div class="row wrap wide">${envBadge(r)}<span class="small cut">${esc(id)}</span>${ib('perms','ShieldCheck','연결 권한 설정')}${btn('termClip',ic('AtSign',14)+'출력 첨부','miniBtn end')}</div>
 ${each(actions['서버'],(op,j)=>btn('termOp:'+j,op+' '+badge(state.perms['서버'][id][j]),'miniBtn'))}`
}
function termPanel(){
 if(toolSurface.live()&&!desktop.child&&!localRoot(cur()))return toolSurface.terminal();
 const t=terminalState(),tab=currentTab(),native=liveTerm.available(),real=activeLeaf(tab).live;
 if(toolSurface.live()&&!real&&!t.tabs.some(t=>leaves(t.root).some(n=>n.live)))return toolSurface.terminal();
 return `<div class="termPanel pad">
 ${native&&!real?hostTools.shortcut('terminal'):''}
 <div class="termStrip row">
 <div class="termTabs row">${each(t.tabs,(entry,i)=>{
  const panes=leaves(entry.root),name=termName(panes[0]),count=panes.length;
  const title=name+' · 탭 '+(i+1)+(count>1?' · '+count+'개 분할':'');
  const same=t.tabs.filter(x=>termName(leaves(x.root)[0])===name).length>1,prod=panes.some(n=>n.live?.env==='production'),stage=panes.some(n=>n.live?.env==='staging');
  const label='<span class="cut">'+esc(name)+'</span>'+(same||count>1?'<small>'+[same?i+1:'',count>1?count+'분할':''].filter(Boolean).join(' · ')+'</small>':'')+(prod?'<small class="gold">운영</small>':stage?'<small>스테이징</small>':'');
  return `<div class="row tabPair${selected(t.index===i)}">${btn('termTab:'+i,label,'',title,'aria-pressed="'+(t.index===i)+'"')}${innerButtons(3,i,name+' 탭','termDrop')}</div>`
 })}${innerReturns(3)}</div>
 <div class="row connHead">${real?'':'<h2>터미널</h2>'+badge(esc(toolHost())+' · 모의 연결')}<span class="push grow"></span>
 ${real&&!native?'<small>새 셸은 메인 창에서 열 수 있습니다.</small>':
 ib('termPlus','Plus','새 터미널','flatIc',15)+ib('termSplit:across','Columns2','좌우 분할','flatIc',14)+(real?btn('termMore',ic('Ellipsis',15),'flatIc','터미널 메뉴','aria-haspopup="menu" aria-expanded="false"'):ib('termSplit:down','Rows2','상하 분할','flatIc',14)+ib('links:서버','Settings2','SSH 연결 관리','flatIc',14))}</div>
 </div>
 <div class="termCanvas">${termNode(tab.root,tab.focus)}</div>
 ${real?'':`<div class="row wrap termOps">${terminalActions(activeLeaf(tab))}</div>`}
 ${activeLeaf(tab).live?'':`<p class="small">모의 셸 · help로 명령 확인 · ↑ ↓ 입력 기록</p>
 ${group('termTests','로컬 테스트',runLog(cur().p?['$ cargo test search','✓ project_scope','✓ session_scope']:workerLogs[2])+btn('termRef',ic('AtSign')+'테스트 로그 참조','softBtn'))}`}
 </div>`
}
function termMore(){
 const anchor=$$('[data-go="termMore"]').find(b=>b.offsetWidth),n=activeLeaf(currentTab());
 if(!anchor||!n?.live)return;
 const box=$('.termLeaf[data-tid="'+n.id+'"]'),from=key=>$('[data-go="'+key+':'+n.id+'"]',box);
 const control=from('termControl'),reopen=from('termReopen');
 skiffMenus.list(anchor,[{label:'상하 분할',icon:'Rows2',go:'termSplit:down'},
  ...(control&&!control.hidden?[{label:control.textContent,icon:'Bot',title:control.title,disabled:control.disabled,go:'termControl:'+n.id}]:[]),
  ...(reopen&&!reopen.hidden?[{label:'다시 연결',icon:'RefreshCw',disabled:reopen.disabled,go:'termReopen:'+n.id}]:[]),
  ...(desktop.enabled&&!desktop.inner?[{label:'이 탭을 새 창으로 분리',icon:'ExternalLink',go:'tear:3:'+terminalState().index}]:[]),
  {label:'터미널 연결 관리',icon:'Settings2',divider:true,go:'hostTools:list:terminal'}],{name:'터미널 메뉴',width:220,choice:true,end:true})
}
function activateTerminal(id){
 const tab=currentTab(),n=leaves(tab.root).find(x=>x.id===id);
 if(!n)return;
 tab.focus=id;
 if(n.server!=='local')ui.server=n.server;
 for(const box of $$('.termLeaf'))box.classList.toggle('focused',box.dataset.tid===id);
 const bar=$('.termOps');if(bar)bar.innerHTML=terminalActions(n);
 return n
}
function focusTerminal(){
 const box=$('.termLeaf.focused');
 if(!box)return;
 if(box.querySelector('.ptyMount'))return liveTerm.focus(box.dataset.tid);
 $('input',box)?.focus({preventScroll:true});
 box.scrollIntoView({block:'nearest',inline:'nearest'});
 $('.tabPair.selected')?.scrollIntoView({block:'nearest',inline:'nearest'})
}
function removeNode(n,id){
 if(!n.panes)return n.id===id?null:n;
 const remaining=n.panes.map(child=>removeNode(child,id)).filter(Boolean);
 return remaining.length===1?remaining[0]:{...n,panes:remaining}
}
function saveOutput(n,cmd,result){
 const b=terminalBuffer(n);
 b.log.push({cmd,result});if(b.log.length>150)b.log.shift()
}
function acceptTermResult(req,msg){
 const t=state.terminals[terminalKey(state.sessions[req.sid])];
 const n=t?.tabs.flatMap(tab=>leaves(tab.root)).find(x=>x.id===req.termId&&x.server===req.target);
 if(n)saveOutput(n,req.title,msg)
}
function runTerminal(n,cmd,op){
 const b=terminalBuffer(n),local=n.server==='local';
 if(cmd==='clear'){b.log=[];b.clear=true}
 else{
  let result;
  if(op!==undefined&&!local)result=approveOrRun('서버',n.server,op,{termId:n.id});
  else if(cmd==='help')result='hostname  pwd  whoami  ls  echo  status  logs  clear';
  else if(cmd==='hostname')result=local?toolHost():n.server;
  else if(cmd==='pwd')result=(local?'/workspace/':'/srv/')+repos[cur().p][0];
  else if(cmd==='whoami')result=local?'developer':profileOf('서버',n.server).user||'developer';
  else if(cmd==='ls')result=repos[cur().p].join('   ');
  else if(cmd.startsWith('echo '))result=cmd.slice(5);
  else if(local&&cmd==='logs')result=cur().p?'검색 인덱스 정상':logLines.join('\n');
  else if(local&&cmd==='status')result=toolHost()+' · 실행 중';
  else result='지원하지 않는 데모 명령 · help';
  saveOutput(n,cmd,result)
 }
 b.history.push(cmd);if(b.history.length>100)b.history.shift();b.cursor=b.history.length;b.draft='';
 update();focusTerminal()
}
function termAction(a,v,i){
 const t=terminalState(),tab=currentTab(),n=activeLeaf(tab);
 switch(a){
 case 'termLocal':return liveTerm.local();
 case 'termLive':return liveTerm.choose();
 case 'termQuick':return liveTerm.quick(v);
 case 'termLaunch':return liveTerm.launch(v);
 case 'termControl':return liveTerm.control(v);
 case 'termGrant':return liveTerm.control(v,true);
 case 'termReopen':return liveTerm.reopen(v);
 case 'termCopy':return liveTerm.copy(n);
 case 'termDraft':return liveTerm.draft(n);
 case 'termPlus':return openTerminalPicker();
 case 'termOpen':newTerminalTab(v);break;
 case 'termTab':t.index=i;break;
 case 'termSplit':{
  if(n.live)return liveTerm.split(n,v);
  const first={...n},second=makeLeaf(n.server);
  const replace=branch=>branch===n?{axis:v,panes:[first,second]}:branch.panes?{...branch,panes:branch.panes.map(replace)}:branch;
  tab.root=replace(tab.root);tab.focus=second.id;break
 }
 case 'termClose':{
  if(tab.root.id===v)return termAction('termDrop','',t.index);
  liveTerm.close(leaves(tab.root).find(x=>x.id===v));
  const root=removeNode(tab.root,v);termBuffers.delete(v);
  if(root){tab.root=root;tab.focus=activeLeaf(tab).id;break}
  return termAction('termDrop','',t.index)
 }
 case 'termDrop':
  leaves(t.tabs[i].root).forEach(x=>{liveTerm.close(x);termBuffers.delete(x.id)});t.tabs.splice(i,1);
  if(!t.tabs.length)t.tabs.push(tabFor('local'));
  t.index=t.index>i?t.index-1:Math.min(t.index,t.tabs.length-1);break;
 case 'termOp':return runTerminal(n,actions['서버'][i],i);
 case 'termClip':{
  const lines=terminalBuffer(n).log.slice(-10).map(x=>'$ '+x.cmd+'\n'+x.result);
  if(!lines.length)return toast('먼저 명령을 실행해 주세요.');
  return attach({icon:'Terminal',label:termName(n)+' · 출력',text:lines.join('\n')})
 }
 }
 const target=activeLeaf(currentTab()).server;
 if(target!=='local')ui.server=target;
 update();focusTerminal()
}
document.addEventListener('focusin',e=>{
 const id=e.target.closest('.termLeaf')?.dataset.tid;if(id&&id!==currentTab().focus)activateTerminal(id)
});
document.addEventListener('click',e=>{
 const box=e.target.closest('.termOutput');if(box)$('input',box.parentNode).focus()
});
document.addEventListener('change',e=>{
 const id=e.target.dataset.terminal;if(!id)return;
 const n=activateTerminal(id);n.server=e.target.value;termBuffers.delete(n.id);
 if(n.server!=='local')ui.server=n.server;
 render();focusTerminal()
});
document.addEventListener('input',e=>{
 const id=e.target.form?.dataset.shell;
 if(id)terminalBuffer(activeLeaf(currentTab())).draft=e.target.value
});
document.addEventListener('keydown',e=>{
 if(!e.target.form?.dataset.shell||!['ArrowUp','ArrowDown'].includes(e.key))return;
 const b=terminalBuffer(activeLeaf(currentTab()));e.preventDefault();
 b.cursor=clamp(b.cursor+(e.key==='ArrowUp'?-1:1),0,b.history.length);
 e.target.value=b.draft=b.history[b.cursor]||''
});
document.addEventListener('submit',e=>{
 const id=e.target.dataset.shell;if(!id)return;e.preventDefault();
 const cmd=$('input',e.target).value.trim();if(!cmd)return;
 runTerminal(activateTerminal(id),cmd,cmd==='logs'?0:cmd==='status'?1:undefined)
});
