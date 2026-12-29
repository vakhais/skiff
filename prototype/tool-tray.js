'use strict';
// Tool choice is a preference of the viewing window. Never send it along
// with a shared session, a project layout, or detached-window messages.
function toolPreference(storage,key,count){
 let pref;
 try{
  const p=JSON.parse(storage.getItem(key));
  if(typeof p?.open==='boolean'&&Number.isInteger(p.tool)&&p.tool>=0&&p.tool<count)pref=p
 }catch{}
 return {
  get current(){return pref},
  set(open,tool){
   if(typeof open!=='boolean'||!Number.isInteger(tool)||tool<0||tool>=count||pref?.open===open&&pref.tool===tool)return;
   pref={open,tool};
   try{storage.setItem(key,JSON.stringify(pref))}catch{}
  }
 }
}
if(typeof module==='object'&&module.exports)module.exports=toolPreference;
const toolTray=typeof document==='undefined'?null:(()=>{
 let store;
 try{store=localStorage}catch{}
 const choice=toolPreference(store,'skiff.view.tool.'+storageKey,toolNames.length);
 let previous,temporary;
 function enter(id){
  if(previous===id)return false;
  previous=id;temporary=undefined;
  return true
 }
 function local(l){
  if(desktop.child)return;
  const tabs=desktop.enabled?desktop.tabs():l.order;
  if(enter('local/'+cur().uid)&&l.mode===0&&tabs.includes(choice.current?.tool))l.tool=choice.current.tool
 }
 function peer(key){
  enter('peer/'+key);
  return choice.current?.tool
 }
 function visible(){
  if(desktop.child||ui.expanded)return true;
  if(temporary!==undefined)return temporary;
  const l=lay();
  if(l.mode===5)return false;
  // Honour older explicitly sized/docked layouts until the user chooses.
  return choice.current?.open??(l.mode!==0||!!l.tool||l.ratio!=null||!!Object.keys(l.docks||{}).length)
 }
 function select(i){
  if(desktop.child)return;
  temporary=undefined;
  choice.set(true,i);
  if(lay().mode===5)temporary=true
 }
 function mode(i){temporary=i===0?undefined:i!==5}
 function restore(l){if(choice.current)l.tool=choice.current.tool}
 const header=()=>'<div class="toolShelf row" data-zone="tools" role="group" aria-label="도구"></div>';
 const close=()=>desktop.child?'':ib('hideTools','X','도구 패널 닫기','flatIc trayClose',14);
 // Move the actual tabs, never clone them. The strip owns the current set
 // and grants, so replacing a panel also discards stale controls.
 function sync(){
  const shelf=$('.appbar .toolShelf'),pair=$('.pair');
  if(!shelf||!pair)return;
  const panel=$('.work',pair);
  const strip=panel&&$('.toolHead .tools',panel);
  if(!strip||desktop.child||pair.classList.contains('multiDock')){
   pair.classList.remove('withShelf','trayClosed');shelf.replaceChildren();return
  }
  const open=visible();
  pair.classList.add('withShelf');pair.classList.toggle('trayClosed',!open);
  if(!strip.tabs){
   strip.tabs=[...strip.children];
   strip.active=strip.tabs.find(b=>b.classList.contains('selected'))
  }
  const target=ui.expanded?strip:shelf;
  if(ui.expanded&&shelf.children.length)shelf.replaceChildren();
  if(strip.tabs[0]?.parentElement!==target){
   const from=shelf.contains(document.activeElement)&&document.activeElement.dataset.go;
   target.replaceChildren(...strip.tabs);
   if(from)strip.tabs.find(b=>b.dataset.go===from)?.focus({preventScroll:true})
  }
  for(const b of strip.tabs){
   const on=open&&b===strip.active;
   b.classList.toggle('selected',on);b.setAttribute('aria-pressed',String(on))
  }
 }
 function hide(){
  const pair=$('.pair.withShelf');
  if(!pair||desktop.child)return;
  const b=$('.toolShelf .selected');
  const active=b?Number(b.dataset.toolIndex):lay().tool;
  choice.set(false,active);temporary=false;ui.mobileTool=false;ui.expanded=false;
  if(pair.classList.contains('peerWide')){
   const wide=$('[data-go="peer:wide"]',pair);
   if(wide)wide.innerHTML=ic('Maximize2',13)
  }
  pair.classList.remove('peerWide','showTools');
  rememberHistory();syncExpansion();centre.resized();restoreHistory();
  b?.focus({preventScroll:true})
 }
 return {local,peer,select,reveal(){temporary=true},mode,restore,visible,header,close,sync,hide}
})();
