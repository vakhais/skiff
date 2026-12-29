'use strict';
// The UI stores a preference per model, not a level index. In particular the
// CLI default (null) is distinct from explicitly selecting its current value.
const effortNames=Object.freeze({none:'없음',minimal:'최소',low:'낮음',medium:'중간',high:'높음',xhigh:'매우 높음',max:'최대'});
const modelProviderLabels={claude:'Claude',codex:'Codex',antigravity:'AGY'};
function agyVariant(id){
 const match=/^(gemini-4-neon|gemini-4-carbon|gemini-helium|gemini-4-hydrogen|claude-opus-5-5|claude-sonnet-5-5)-(low|medium|high|xhigh)$/.exec(id);
 if(match?.[2]==='xhigh'&&!['gemini-4-neon','gemini-helium','gemini-4-hydrogen'].includes(match[1]))return null;
 return match
}
function rememberLevel(map,provider,model,level){
 const variant=provider==='antigravity'&&agyVariant(model);
 if(variant)map[variant[1]]=variant[2];
 else if(Object.hasOwn(effortNames,level))map[model]=level;
 else delete map[model]
}
function selectModel(s,model,level){
 s.agentModel=model;delete s.codexModel;
 if(level&&Object.hasOwn(effortNames,level))s.effort=level;else delete s.effort;
 const prefs={...s.efforts};
 rememberLevel(prefs,s.provider,model,s.effort);
 if(Object.keys(prefs).length)s.efforts=prefs;else delete s.efforts
}
function shortModel(id,provider){
 if(!id||id==='default')return modelProviderLabels[provider]||'기본 모델';
 const agy=agyVariant(id);
 if(agy&&provider==='antigravity')return agy[1].replace(/^gemini-(4-)?/,'').replace(/^claude-(.*)-5-5$/,'$1 5.5').replace(/^./,c=>c.toUpperCase())+' · '+effortNames[agy[2]];
 if(provider==='codex')return id.replace(/^gpt-/,'GPT-');
 return dockModelLabel(id)
}
const pickedModel=(provider,id,level)=>shortModel(id,provider)+(level?' · '+(effortNames[level]||level):'');
// ACP reports distinct IDs. Only the host adapter may declare a verified
// family, and each stop still selects the concrete ID the host advertised.
function modelOptions(list,provider,now,prefs={},level=null,enabled=true){
 const rows=[],groups=new Map();
 for(const m of list){
  if(typeof m.id!=='string')continue;
  const v=enabled&&provider==='antigravity'&&m.variant;
  if(v&&Object.hasOwn(effortNames,v.level)){
   let row=groups.get(v.family);
   if(!row){
    row={name:(m.name||m.id).replace(/\s*\((?:low|medium|high|xhigh|extra high)\)$/i,''),variants:new Map(),id:m.id,levels:[]};
    groups.set(v.family,row);rows.push(row)
   }
   row.variants.set(v.level,m.id);
   if(m.id===now||m.default&&row.id!==now)row.id=m.id;
   continue
  }
  const levels=enabled&&Array.isArray(m.efforts)?m.efforts.filter(e=>Object.hasOwn(effortNames,e)):[];
  const value=m.id===now?level:Object.hasOwn(prefs,m.id)?prefs[m.id]:null;
  rows.push({id:m.id,name:m.name||shortModel(m.id,provider),default:m.default,defaultEffort:m.defaultEffort,
   levels:levels.length?[null,...new Set(levels)]:[],level:levels.includes(value)?value:null,missing:!!value&&!levels.includes(value)})
 }
 for(const [family,row] of groups){
  if(row.id!==now&&row.variants.has(prefs[family]))row.id=row.variants.get(prefs[family]);
  row.levels=Object.keys(effortNames).filter(x=>row.variants.has(x));
  row.level=row.levels.find(x=>row.variants.get(x)===row.id)
 }
 return rows
}

// The range is native for keyboard and assistive technology. The painted
// handle follows the pointer continuously but only commits a discrete value.
function strengthControl(frame,row,apply){
 const {box}=frame,foot=box.querySelector('.strength');
 frame.cancel=null;
 foot.hidden=row.levels.length<2;
 if(foot.hidden)return;
 const input=foot.querySelector('input'),reading=foot.querySelector('output');
 const max=row.levels.length-1;
 input.max=max;
 input.setAttribute('aria-label',row.name+' 추론 강도');
 const marks=foot.querySelector('.strengthMarks');
 marks.innerHTML=row.levels.map(()=>'<i></i>').join('');
 input.title=row.defaultEffort?'기본 · '+effortNames[row.defaultEffort]:'추론 강도';
 let index=Math.max(0,row.levels.indexOf(row.level)),held=null;
 function paint(fraction){
  const n=Math.round(fraction*max),label=effortNames[row.levels[n]]||'기본';
  input.value=n;input.setAttribute('aria-valuetext',label);reading.textContent=label;
  foot.style.setProperty('--at',fraction);
  [...marks.children].forEach((m,i)=>m.classList.toggle('past',i<=fraction*max+.0001))
 }
 const position=x=>{
  const r=input.getBoundingClientRect(),knob=foot.querySelector('.strengthKnob').offsetWidth;
  paint(clamp((x-r.left-knob/2)/Math.max(1,r.width-knob),0,1))
 };
 function commit(){
  const next=input.valueAsNumber;paint(next/max);
  if(index===next&&!row.missing)return;
  index=next;
  const value=row.levels[next];
  apply(row.variants?.get(value)??row.id,row.variants?null:value)
 }
 frame.cancel=()=>{
  if(held===null)return false;
  const id=held;held=null;
  if(input.hasPointerCapture(id))input.releasePointerCapture(id);
  paint(index/max);return true
 };
 input.onpointerdown=e=>{
  if(e.button||!e.isPrimary||held!==null)return;
  e.preventDefault();held=e.pointerId;input.focus({preventScroll:true});input.setPointerCapture(held);position(e.clientX)
 };
 input.onpointermove=e=>{if(e.pointerId===held)position(e.clientX)};
 input.onpointerup=e=>{
  if(e.pointerId!==held)return;
  held=null;input.releasePointerCapture(e.pointerId);
  position(e.clientX);commit()
 };
 input.onpointercancel=input.onlostpointercapture=frame.cancel;
 input.oninput=()=>{if(held===null)commit()};
 paint(index/max)
}

function openModels(anchor,options){
 const {provider,model,load=workerModels,providers=[provider],select,valid=()=>true}=options;
 if(!anchor?.isConnected)return;
 const frame=skiffMenus.surface(anchor,'modelMenu','모델과 추론 강도'),{box}=frame;
 box.setAttribute('role','group');
 box.innerHTML='<div class="modelFamilies" role="group" aria-label="에이전트"></div><div class="modelRows" role="group" aria-label="모델"></div>'+
  '<div class="strength" hidden><span>추론 강도</span><output aria-hidden="true"></output>'+
  '<div class="strengthControl"><div class="strengthTrack"><i></i><span class="strengthMarks"></span><i class="strengthKnob"></i></div><input type="range" min="0" step="1"></div></div>';
 const tabs=box.firstElementChild,rows=box.querySelector('.modelRows'),foot=box.lastElementChild;
 const choices=Object.keys(modelProviderLabels).filter(id=>id===provider||providers.includes(id));
 let current=model,level=options.effort??null,ticket=0,busy=false,pending=null;
 const prefs={...options.efforts};
 const held=()=>box.isConnected&&anchor.isConnected&&skiffMenus.isOpen(anchor)&&valid();
 function place(){
  const dock=anchor.closest('.compDock')||anchor;
  const center=anchor.closest('main,.conversation,.chatArea,.stage')?.getBoundingClientRect();
  const r=dock.getBoundingClientRect(),target=anchor.getBoundingClientRect();
  const left=Math.max(6,center?.left||0,r.left-6),right=Math.min(innerWidth-6,center?.right||innerWidth,r.right+6);
  const free=Math.max(0,right-left);
  box.style.width=Math.min(288,dock!==anchor&&free>=180?free:innerWidth-12)+'px';
  if(!anchor.closest('.compDock')){frame.end=true;frame.place();return}
  const above=r.top-6,below=innerHeight-r.bottom-6,useTop=above>=Math.min(180,box.scrollHeight+2)||above>=below;
  box.style.maxHeight=Math.max(0,(useTop?above:below)-6)+'px';
  box.style.left=clamp(target.right-box.offsetWidth,left,Math.max(left,right-box.offsetWidth))+'px';
  box.style.top=(useTop?r.top-6-box.offsetHeight:r.bottom+6)+'px'
 }
 function note(message){
  rows.replaceChildren();const el=document.createElement('small');el.setAttribute('role','status');el.textContent=message;rows.append(el);
  foot.hidden=true;place()
 }
 for(const id of choices){
  const b=document.createElement('button');b.type='button';b.dataset.family=id;
  b.innerHTML=providerMark(id)+modelProviderLabels[id];
  b.onclick=()=>browse(id);tabs.append(b)
 }
 async function browse(id){
  if(busy||!held())return;
  const request=++ticket;
  for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.family===id));
  frame.cancel=null;
  const setup=options.setup?.(id);
  if(setup){
   const b=document.createElement('button');
   b.type='button';b.dataset.setup=id;b.textContent=setup.label;
   b.onclick=()=>{if(held()){skiffMenus.close();setup.open()}};
   rows.replaceChildren(b);foot.hidden=true;place();return
  }
  note('모델을 불러오는 중…');
  let list;
  try{list=await load(id)}catch(e){if(request!==ticket||!held())return;if(!options.reset)return note(String(e.message||e));list=[]}
  if(!held()||request!==ticket)return;
  const other=provider!==id,split=other&&options.separate;
  let now=other?null:current;
  if(other&&!split)now=options.last?.(id)||list.find(m=>m.default)?.id||list[0]?.id;
  const entries=modelOptions(list,id,now,other?{}:prefs,other?null:level,options.supported!==false);
  if(options.reset)entries.unshift({name:options.reset,id:'',level:null,levels:[]});
  if(!entries.length)return note('사용할 수 있는 모델이 없어요.');
  const chosen=entries.find(e=>e.id===now);
  rows.replaceChildren();
  // Never emit previews as settings. After a committed change to a paired
  // model, serialize revisions and coalesce rapid key presses to the last
  // stop. A click on Send can dismiss the menu before the host has replied.
  function apply(model,effort){
   if(!held())return;
   pending={model,effort};
   if(busy)return;
   const saving=saveSelection();
   if(!other)options.saving?.(saving)
  }
  async function saveSelection(){
   busy=true;
   try{
    while(pending&&valid()){
     const {model,effort}=pending;pending=null;
     const result=await select(model,effort,id);
     if(result===false||other||!valid()){
      if(box.isConnected)skiffMenus.close(true);return false
     }
     current=model;level=effort;rememberLevel(prefs,id,model,effort);
     if(pending)continue;
     if(held()){
      const wasSlider=document.activeElement?.type==='range',scroll=rows.scrollTop;
      drawSelection(model,effort,true);
      if(wasSlider&&!foot.hidden)foot.querySelector('input').focus({preventScroll:true});
      rows.scrollTop=scroll
     }
     return true
    }
    return false
   }catch(e){
    if(held())note(String(e.message||e));
    return false
   }finally{busy=false;pending=null}
  }
  function drawSelection(model,effort,confirmed=false){
   const entry=entries.find(r=>r.id===model||r.variants&&[...r.variants.values()].includes(model));
   for(const [i,b] of [...rows.children].entries())b.setAttribute('aria-pressed',String(entry===entries[i]));
   if(!entry){foot.hidden=true;place();return}
   const selected=rows.querySelector('[aria-pressed="true"]');
   entry.id=selected.dataset.model=model;
   entry.level=entry.variants?entry.levels.find(l=>entry.variants.get(l)===model):effort;
   if(confirmed&&entry.missing){
    delete entry.missing;
    selected.querySelector('small')?.remove()
   }
   selected.title=title(entry);
   strengthControl(frame,entry,apply);place()
  }
  function title(m){
   return [m.name,m.id!==m.name&&m.id,m.missing&&'저장된 강도 사용 불가',split&&'다른 에이전트는 새 대화에서 시작합니다'].filter(Boolean).join(' · ')
  }
  for(const m of entries){
   const b=document.createElement('button');b.type='button';b.dataset.model=m.id;
   b.title=title(m);
   b.innerHTML='<span class="cut">'+esc(m.name)+'</span>'+(split?'<small>새 대화</small>':m.missing?'<small>강도 재선택</small>':'');
   b.onclick=()=>apply(m.id,m.variants?null:m.level);rows.append(b)
  }
  drawSelection(now,chosen?.level);
  const chosenButton=rows.querySelector('[aria-pressed="true"]')||rows.firstElementChild;
  if(chosenButton)rows.scrollTop=chosenButton.offsetTop-rows.offsetTop;
  if(request===1)chosenButton?.focus({preventScroll:true})
 }
 frame.key=e=>{
  const el=document.activeElement;
  if(el?.type==='range'&&e.key!=='Tab')return;
  const buttons=[...box.querySelectorAll('button,input')].filter(b=>b.getClientRects().length);
  let i=buttons.indexOf(el);
  if(e.key==='Tab')i+=e.shiftKey?-1:1;
  else if(['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Home','End'].includes(e.key)){
   if(el?.dataset.family&&['ArrowRight','ArrowLeft'].includes(e.key)){
    const next=tabs.children[(i+(e.key==='ArrowRight'?1:-1)+choices.length)%choices.length];
    next.focus();next.click();e.preventDefault();e.stopImmediatePropagation();return
   }
   i=e.key==='Home'?choices.length:e.key==='End'?choices.length+rows.querySelectorAll('button').length-1:i+(['ArrowUp','ArrowLeft'].includes(e.key)?-1:1)
  }else return;
  if(buttons.length){e.preventDefault();e.stopImmediatePropagation();buttons[(i+buttons.length)%buttons.length].focus()}
 };
 browse(provider);tabs.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true})
}
