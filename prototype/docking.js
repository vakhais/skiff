'use strict';
const sides=['left','right','top','bottom'];
const sideNames={left:'왼쪽',right:'오른쪽',top:'위쪽',bottom:'아래쪽'};
function baseSide(l=lay()){return l.vertical?(l.reverse?'top':'bottom'):(l.reverse?'left':'right')}
function sideOf(i){return lay().docks?.[i]||baseSide()}
function placeTab(i,side,before){
 const l=lay();
 l.selectedTabs??={};
 l.selectedTabs[sideOf(l.tool)]=l.tool;
 if(sides.includes(side)){
  l.docks??={};
  if(side===baseSide())delete l.docks[i];else l.docks[i]=side
 }
 if(before!=null&&before!==i){
  l.order=l.order.filter(n=>n!==i);
  const index=l.order.indexOf(before);
  l.order.splice(index<0?l.order.length:index,0,i)
 }
 l.tool=i;l.closed=false;ui.detail=null;ui.expanded=false
}
function dockPanel(){
 const l=lay(),tabs=desktop.tabs();
 return toolsPanel(tabs,l.tool,sideOf(l.tool))
}
function dockLayout(frame){
 const l=lay(),tabs=desktop.tabs();
 if(!tabs.includes(l.tool)&&tabs.length)l.tool=tabs[0];
 if(!tabs.length){
  // Detached tabs still belong to their windows. Leave a task summary, not a second tool owner.
  const summary=cur().provider?projectInspector():summaryPanel();
  return '<div class="pair">'+chatPanel()+'<div class="split" data-split="tools"></div>'+
   '<aside class="work col" data-active="0" data-side="right"><div class="toolHead row"><b>작업</b><span class="end"></span>'+desktop.recall()+btn('expandTool','','expandTool flatIc','작업 전체 화면')+'</div>'+
   '<div class="scroll workBody">'+summary+'</div></aside></div>'
 }
 const regions=desktop.child?[baseSide()]:[...new Set([l.tool,...tabs].map(sideOf))];
 const side=regions[0];
 if(regions.length===1){
  const chat=chatPanel(),tools=dockPanel();
  if(frame&&l.tool===0)Object.assign(frame,{side,chat,tools});
  return '<div class="pair '+(['top','bottom'].includes(side)?'vertical ':'')+(['left','top'].includes(side)?'reverse ':'')+'">'+chat+'<div class="split" data-split="tools"></div>'+tools+'</div>'
 }
 l.selectedTabs??={};l.selectedTabs[side]=l.tool;
 const content=regions.map(s=>{
  const group=tabs.filter(n=>sideOf(n)===s),active=group.includes(l.selectedTabs[s])?l.selectedTabs[s]:group[0];
  return toolsPanel(group,active,s)+'<div class="dockSizer" data-resize="'+s+'"></div>'
 }).join('');
 return '<div class="pair multiDock">'+chatPanel()+content+'</div>'
}
function dockSizes(){
 const pair=$('.multiDock');if(!pair)return;
 for(const side of sides){
  const vertical=['top','bottom'].includes(side),other={top:'bottom',bottom:'top',left:'right',right:'left'}[side];
  const has=s=>!!$('[data-side="'+s+'"]',pair);
  pair.style.setProperty('--'+side,has(side)?clamp(lay().sizes?.[side]??(has(other)?29:38),18,has(other)?33:62)+'%':'0px')
 }
}
function dropTarget(x,y,remote=false,source=null){
 const pair=$('.pair');if(!pair)return null;
 const hit=document.elementFromPoint(x,y);
 const shelf=hit?.closest('.toolShelf [data-tab]');
 if(shelf){
  const i=Number(shelf.dataset.tab),after=x>shelf.getBoundingClientRect().left+shelf.offsetWidth/2;
  return {side:sideOf(i),before:after?Number(shelf.nextElementSibling?.dataset.tab??-1):i,el:shelf,after}
 }
 const r=pair.getBoundingClientRect();
 if(x<r.left||x>=r.right||y<r.top||y>=r.bottom)return remote?null:{side:'float'};
 const panel=hit?.closest('.work');
 if(panel){
  const tab=hit.closest('[data-tab]');
  if(!remote&&sideOf(source)===panel.dataset.side&&!hit.closest('.toolHead'))return {side:'float'};
  const after=tab&&x>tab.getBoundingClientRect().left+tab.offsetWidth/2;
  const before=tab?(after?Number(tab.nextElementSibling?.dataset.tab??-1):+tab.dataset.tab):null;
  return {side:panel.dataset.side,before,el:tab||panel,after}
 }
 const area=$('.chat').getBoundingClientRect();
 const dx=(x-area.left)/area.width,dy=(y-area.top)/area.height;
 const side=Math.abs(dx-.5)>Math.abs(dy-.5)?(dx<.5?'left':'right'):(dy<.5?'top':'bottom');
 if(!remote&&dx>.31&&dx<.69&&dy>.3&&dy<.7)return {side:'float'};
 return {side}
}
function showDrop(target,id){
 clearDockPreview();
 if(!target)return;
 const {el,side}=target;
 if(el)el.dataset.drop=target.before==null?'inside':target.after?'after':'tab';
 else if(side!=='float')$('.chat').dataset.drop=side;
 const label=side==='float'?(toolSurface.mainOnly(id)?'메인 창 안에서 도킹 가능':'새 창으로 분리'):sideNames[side]+(el?' 탭에 합치기':' 도킹');
 const hint=document.createElement('div');hint.id='dockHint';
 hint.textContent=(toolNames[id]||'도구')+'  ·  '+label;document.body.append(hint)
}
function clearDockPreview(){
 document.getElementById('dockHint')?.remove();cleanDrag()
}
// Capture keeps the drag alive outside WebView2. Child windows ask the host
// for main-client coordinates rather than mixing CSS pixels across displays.
function setupDockDrag({child,preview,drop,detach}){
 let move=null,ignore=false;
 const inside=e=>e.clientX>=0&&e.clientY>=0&&e.clientX<innerWidth&&e.clientY<innerHeight;
 function reset(){
  if(move?.active&&child)preview(null);
  move=null;clearDockPreview();document.body.classList.remove('dragTab')
 }
 document.addEventListener('pointerdown',e=>{
  if(e.button!==0||!e.isPrimary)return;
  const tab=e.target.closest('[data-tab]'),resize=e.target.dataset.resize;
  if(!tab&&!resize)return;
  const el=tab||e.target;
  move={id:tab?+tab.dataset.tab:null,x:e.clientX,y:e.clientY,resize,pointer:e.pointerId};
  el.setPointerCapture(e.pointerId)
 });
 document.addEventListener('pointermove',e=>{
  const m=move;if(!m||e.pointerId!==m.pointer)return;
  if(!m.active&&Math.hypot(e.clientX-m.x,e.clientY-m.y)<6)return;
  m.active=true;
  if(m.resize){
   const r=$('.pair').getBoundingClientRect(),s=m.resize;
   const ratio={left:(e.clientX-r.left)/r.width,right:(r.right-e.clientX)/r.width,top:(e.clientY-r.top)/r.height,bottom:(r.bottom-e.clientY)/r.height}[s];
   (lay().sizes??={})[s]=clamp(ratio*100,18,62);dockSizes();return
  }
  document.body.classList.add('dragTab');
  if(!child){showDrop(dropTarget(e.clientX,e.clientY,false,m.id),m.id);return}
  if(inside(e)){preview(null);return}
  if(m.pending)return;
  m.pending=true;
  window.__TAURI__.core.invoke('dock_point').then(p=>{if(move===m)preview(p)}).finally(()=>m.pending=false)
 });
 document.addEventListener('click',e=>{if(ignore){e.preventDefault();e.stopImmediatePropagation();ignore=false}},true);
 document.addEventListener('pointerup',async e=>{
  const m=move;if(!m||e.pointerId!==m.pointer)return;
  reset();if(!m.active)return;
  ignore=true;setTimeout(()=>ignore=false,0);
  if(m.resize){save();return}
  if(child){
   if(!inside(e))drop(await window.__TAURI__.core.invoke('dock_point'));
   return
  }
  const target=dropTarget(e.clientX,e.clientY,false,m.id);
  if(!target)return;
  if(target.side==='float')return detach(m.id,true);
  placeTab(m.id,target.side,target.before);render()
 });
 document.addEventListener('pointercancel',reset);
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&move){e.stopImmediatePropagation();reset()}
 },true)
}
