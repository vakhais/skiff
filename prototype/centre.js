'use strict';
// The centre shows the conversation, its review, one thing being read and the
// open SQL tabs. The choice belongs to this window: no path, commit or file
// content reaches the workspace.
const centre=(()=>{
 const places=new Map();
 // The file whose folder changed while text was selected.
 let due=null;
 const uid=()=>remoteUI.current()?.key||cur()?.uid;
 const free=()=>!desktop.child&&!ui.botPage&&!!uid()&&(!!remoteUI.current()||!projectHome()&&!!cur().provider);
 // A detached window and the full view show a list and its detail side by side.
 const wide=()=>desktop.child||!!ui.expanded;
 function read(){
  const r=free()&&places.get(uid())?.read;
  if(!r)return null;
  // Permission or folder changed: what was read under the old one goes away.
  if(r.kind!=='file'?gitView.canRead(r):r.peer?remoteUI.texts(remoteUI.current())&&remoteUI.current().start===r.start:
   !remoteUI.current()&&agentOn(cur())&&localRoot(cur())?.id===r.repo)return r;
  places.get(uid()).read=null;return null
 }
 function active(){
  const on=free()&&places.get(uid())?.on;
  if(!on||[3,4].includes(lay().mode))return '';
  return on==='read'?read()?'read':'':pgPanel.opened()?'sql':''
 }
 function tabs(){
  if(!free())return '';
  const r=read(),on=active();
  return (r?viewTab('centre:read',ic(r.icon,14)+'<span class="cut">'+esc(r.title)+'</span>',on==='read',r.hint||r.title,{cls:'readTab',close:ib('centre:close','X',r.title+' 닫기','flatIc',13)}):'')+
   pgPanel.centreTabs(on==='sql')
 }
 function view(){
  const on=active();
  if(on==='read'){
   const {kind}=read();
   return '<section class="readView col" data-read="'+kind+'" data-keep="'+esc('read:'+uid()+':'+kind)+'" aria-label="'+(kind==='file'?'파일 내용':'변경 내용')+'"></section>'
  }
  return on==='sql'&&!ui.expanded?'<section class="readView sqlView col" data-pg-view data-service="database" aria-label="SQL">'+pgPanel.view()+'</section>':''
 }
 function mount(){
  for(const box of $$('.localFiles'))markPreview(box);
  const r=read(),box=r&&$('[data-read]');
  if(!box)return;
  if(r.kind==='file')showFile(box,r);else gitView.showRead(box,r)
 }
 // Bring a reading or SQL tab in front of the conversation.
 function open(item){
  const id=uid(),l=lay();
  if(!free())return;
  const p=places.get(id)||{read:null};
  places.set(id,p);
  // The same local file again is the one that is there, with its text.
  if(item)p.read=item.kind==='file'&&!item.peer&&p.read?.key===item.key?p.read:item;
  p.on=item?'read':'sql';
  if([3,4].includes(l.mode)){
   (l.widths??={})[l.mode]=l.ratio;
   Object.assign(l,{mode:0,ratio:l.widths[0]??null,hidden:!!l.treeHidden})
  }
  finishMark();ui.mobileTool=false;ui.drawer=false;
  closeProjectPage(false);closeSettings();closePop();render()
 }
 function off(){
  const was=active(),p=places.get(uid());
  if(p)p.on='';
  return was
 }
 function close(){
  const p=places.get(uid());if(!p)return;
  const was=active()==='read';
  p.read=null;if(p.on==='read')p.on='';
  closeSettings();render();
  if(was)$('.chatTab .tabName')?.focus({preventScroll:true})
 }
 function action(op){
  if(op==='read'){const r=read();return r&&open(r)}
  if(op==='close')return close();
  if(op==='changes'){const r=read(),worker=r?.kind==='file'?reviewOf(r):null;return worker!=null&&reviewView.openFile({id:r.repo,worker,path:r.path})}
  if(op==='copyPath'){const r=read();return r?.kind==='file'&&skiffMenus.copy(r.path,'경로를 복사했어요.')}
 }
 function showFile(box,r){
  // Nothing tells when a file of another computer changes: opened again, it is read again.
  if(box.key===r.key&&(!r.peer||box.item===r)){fileBar(box,r);return}
  box.key=r.key;box.item=r;
  box.innerHTML='<div class="rvBar row readBar"></div>';
  fileBar(box,r);
  const code=document.createElement('pre');
  code.className='filePreview scroll';code.tabIndex=0;code.setAttribute('aria-label','파일 내용');
  box.append(code);
  fillPreview(code,r,()=>box.isConnected&&read()===r,false,r.peer?remoteUI.text:undefined).then(lines=>{
   if(lines!=null&&box.key===r.key){r.lines=lines;fileBar(box,r)}
  })
 }
 function fileBar(box,r){
  const worker=reviewOf(r),html='<span class="cut" title="'+esc(r.path)+'">'+esc(r.path)+'</span>'+(r.lines==null?'':'<small>'+r.lines+'줄</small>')+(noFolder(r.place)?placeLabel(r.place):'')+'<span class="grow"></span>'+
   (worker!=null&&reviewView.counts(worker||r.repo)?.has(r.path)?btn('centre:changes','변경 보기','flatBtn'):'')+(r.peer?'':editors.button(cur(),r.repo,r.place))+
   ib('centre:copyPath','Copy','경로 복사','flatIc',14)+ib((r.peer?'peer:fileMention:':'localMention:')+encodeURIComponent(r.path),'AtSign','대화에 경로 추가','flatIc',14)+
   ib('cite:shown:'+encodeURIComponent(r.path),'Plus','대화에 추가','flatIc',14);
  const bar=box.firstChild;
  if(bar.shown!==html)bar.innerHTML=bar.shown=html
 }
 // The working folder changed while a file from it is on screen. `repo` is the
 // conversation for one of another computer.
 function refresh(repo){
  const r=read(),box=r?.kind==='file'&&r.repo===repo&&$('[data-read="file"]');
  if(!box)return;
  due=document.getSelection()?.toString()?r:null;
  if(due)return;
  const valid=()=>box.isConnected&&read()===r;
  fillPreview($('.filePreview',box),r,valid,true,r.peer?remoteUI.text:undefined).then(lines=>{
   if(lines!=null)r.lines=lines;
   if(valid())fileBar(box,r)
  })
 }
 // The tool took the whole window, or gave it back: its detail moves along.
 function resized(){
  if(desktop.child)return;
  if(pgPanel.opened())return render();
  const box=$('.localFiles[data-owner]'),r=read();
  if(lay().tool!==5||!box||remoteUI.current())return;
  if(wide())return r?.kind==='file'&&openFilePreview(cur(),encodeURIComponent(r.path));
  const key=$('.fileRead',box)?.dataset.key;
  $('.fileRead',box)?.remove();
  if(key)openFilePreview(cur(),key)
 }
 document.addEventListener('selectionchange',()=>{if(due&&due===read())refresh(due.repo)});
 return {wide,resized,read,active,tabs,view,mount,open,off,action,refresh,sql:()=>open(null)}
})();
