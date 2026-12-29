'use strict';
// One transient surface per window. Keep real form controls (including their
// option values, labels and validation) as the only source of saved state.
const skiffMenus=(()=>{
 let open;
 const enabled=el=>el instanceof HTMLSelectElement&&!el.multiple&&el.size<=1&&!el.matches(':disabled')&&el.options.length;
 const keyMod=mac?'⌘':'Ctrl+';
 const shortcut=k=>keyMod+k;
 const blocked=e=>{e.preventDefault();e.stopImmediatePropagation()};
 function close(restore=false){
  if(!open)return;
  const {box,anchor,target,observer}=open;
  open=null;observer.disconnect();
  box.remove();
  if(anchor.isConnected){
   anchor.removeAttribute('data-menu-open');
   if(anchor.matches('[data-clock],[aria-haspopup="listbox"],[aria-haspopup="menu"],[aria-haspopup="dialog"]'))anchor.setAttribute('aria-expanded','false')
  }
  if(restore&&target?.isConnected)target.focus({preventScroll:true})
 }
 function surface(anchor,kind,title,point){
  close();closePop();
  const host=dialog.open?dialog:document.body;
  const box=document.createElement('div');
  box.className='skiffMenu '+kind;
  box.setAttribute('aria-label',title);
  box.tabIndex=-1;
  if(box.showPopover)box.setAttribute('popover','manual');
  host.append(box);
  if(box.showPopover)box.showPopover();
  const target=point?document.activeElement:anchor;
  const observer=new MutationObserver(()=>{
   if(!box.isConnected||!anchor.isConnected||host===dialog&&!dialog.open)close()
  });
  observer.observe(host,{childList:true,subtree:true});
  const frame=open={box,anchor,target,observer,point};
  anchor.setAttribute('data-menu-open','');
  if(!point&&anchor.matches('[aria-haspopup="listbox"],[aria-haspopup="menu"],[aria-haspopup="dialog"]'))anchor.setAttribute('aria-expanded','true');
  box.addEventListener('click',e=>e.stopPropagation());
  frame.place=()=>{
   const r=point||(kind==='clockMenu'?anchor.parentElement:anchor).getBoundingClientRect(),gap=point?0:4,pad=6;
   // Reserve the side that can fit the most rows, even inside a scrolling dialog.
   const below=innerHeight-pad-r.bottom-gap,above=r.top-gap-pad;
   const flip=box.scrollHeight+2>below&&above>below;
   box.style.maxHeight=Math.max(0,Math.min(innerHeight-2*pad,Math.max(flip?above:below,122)))+'px';
   box.style.left=clamp(frame.end?r.right-box.offsetWidth:r.left,pad,innerWidth-box.offsetWidth-pad)+'px';
   box.style.top=clamp(flip?r.top-gap-box.offsetHeight:r.bottom+gap,pad,innerHeight-box.offsetHeight-pad)+'px'
  };
  return frame
 }
 // The device picker has expandable groups and live names. Keep it anchored
 // to the active tool and let it use the same dismissal rules as other menus.
 function devicePicker(anchor,name,body){
  if(!anchor)return;
  const frame=surface(anchor,'devicePicker',name),{box}=frame;
  box.setAttribute('role','group');
  box.innerHTML=body;
  frame.end=true;
  box.addEventListener('click',e=>{
   const b=e.target.closest('[data-go]');
   if(!b||b.disabled)return;
   const go=b.dataset.go;
   close(true);perform(go)
  });
  box.addEventListener('toggle',()=>frame.place(),true);
  frame.key=e=>{
   const items=[...box.querySelectorAll('button:not(:disabled),summary')].filter(el=>el.getClientRects().length);
   const i=items.indexOf(document.activeElement),k=e.key;
   if(!items.length||!['ArrowUp','ArrowDown','Home','End','Tab'].includes(k))return;
   const next=k==='Home'?0:k==='End'?items.length-1:i+(k==='ArrowUp'||k==='Tab'&&e.shiftKey?-1:1);
   if(k==='Tab'&&!items[next])return;
   blocked(e);items[clamp(next,0,items.length-1)].focus()
  };
  frame.place();
  const current=box.querySelector('[aria-current="true"]');
  (current?.getClientRects().length?current:box.querySelector('button'))?.focus({preventScroll:true})
 }
 function list(anchor,items,options={}){
  // `choice` lists actions or one setting as a menu; an item with `on` is a switch.
  const {point,name,selected=-1,search=false,choice=false}=options,menu=point||choice;
  if(!items.length)return;
  const frame=surface(anchor,point?'contextMenu':'selectMenu',name,point),{box}=frame;
  frame.toggle=!!options.toggle;frame.end=!!options.end;
  box.setAttribute('role',search?'group':menu?'menu':'listbox');
  box.style.width=Math.min(innerWidth-12,options.width||(point?212:Math.max(184,anchor.offsetWidth)))+'px';
  const filter=search?document.createElement('input'):null;
  if(filter){
   filter.type='search';filter.className='menuSearch';filter.placeholder='목록 검색';
   filter.setAttribute('aria-label',name+' 검색');box.append(filter)
  }
  const rows=document.createElement('div');
  rows.className='menuRows';
  if(search){
   rows.id='skiffOptions';rows.setAttribute('role','listbox');rows.setAttribute('aria-label',name);
   filter.setAttribute('role','combobox');filter.setAttribute('aria-controls',rows.id);
   filter.setAttribute('aria-expanded','true');filter.setAttribute('aria-autocomplete','list')
  }
  box.append(rows);
  const buttons=items.map((item,i)=>{
   const b=document.createElement('button');b.type='button';b.tabIndex=-1;
   const kind=item.on!=null?'menuitemcheckbox':choice&&selected>=0?'menuitemradio':menu?'menuitem':'option';
   b.setAttribute('role',kind);
   if(kind==='option')b.setAttribute('aria-selected',String(selected===i));
   else if(kind!=='menuitem')b.setAttribute('aria-checked',String(item.on??selected===i));
   if(item.title)b.title=item.title;
   if(search)b.id='skiffOption'+i;
   if(item.divider)b.className='newGroup';
   b.disabled=!!item.disabled;
   if(item.go)b.dataset.go=item.go;
   b.innerHTML=(item.icon?ic(item.icon,14):'')+'<span>'+esc(item.label)+(item.description?'<small>'+esc(item.description)+'</small>':'')+'</span>'+
    (item.on!=null?'<i class="menuSwitch end"></i>':i===selected?ic('Check',14,'end'):item.note?'<small class="end cut">'+esc(item.note)+'</small>':item.hint?'<kbd>'+esc(item.hint)+'</kbd>':'');
   b.addEventListener('mousedown',e=>e.preventDefault());
   b.addEventListener('click',()=>{
    if(open!==frame||!anchor.isConnected||b.disabled)return;
    close(true);if(item.go)perform(item.go);else item.run({anchor,point})
   });
   rows.append(b);return b
  });
  const empty=document.createElement('div');empty.hidden=true;empty.className='small';empty.textContent='일치하는 항목이 없습니다.';rows.append(empty);
  const visible=()=>buttons.filter(b=>!b.disabled&&!b.hidden);
  let active;
  function mark(b,focus=true){
   active?.classList.remove('highlight');active=b;
   if(filter){
    if(b)filter.setAttribute('aria-activedescendant',b.id);
    else filter.removeAttribute('aria-activedescendant')
   }
   if(!b)return;
   b.classList.add('highlight');
   if(focus)b.focus({preventScroll:true});
   b.scrollIntoView({block:'nearest'})
  }
  rows.addEventListener('pointermove',e=>{
   const b=e.target.closest('button');
   if(b&&!b.disabled&&b!==active&&(e.movementX||e.movementY))mark(b,false)
  });
  filter?.addEventListener('input',()=>{
   const q=filter.value.trim().toLowerCase();
   buttons.forEach((b,i)=>b.hidden=!items[i].label.toLowerCase().includes(q));
   empty.hidden=buttons.some(b=>!b.hidden);mark(visible()[0],false);frame.place()
  });
  let text='',last=0;
  frame.key=e=>{
   const k=e.key,ar=visible(),from=ar.indexOf(active);
   const step={ArrowUp:-1,ArrowDown:1,PageUp:-6,PageDown:6}[k];
   if(k==='Enter'||k===' '&&e.target!==filter){
    blocked(e);if(!e.repeat)active?.click()
   }else if(step||(['Home','End'].includes(k)&&e.target!==filter)){
    blocked(e);
    const index=k==='Home'?0:k==='End'?ar.length-1:clamp(from+step,0,ar.length-1);
    mark(ar[index],!filter)
   }else if(k.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.target!==filter){
    blocked(e);
    text=(Date.now()-last<700?text:'')+k.toLowerCase();last=Date.now();
    const found=ar.find(b=>b.querySelector('span').textContent.toLowerCase().startsWith(text));
    if(found)mark(found)
   }
  };
  frame.place();
  if(filter)filter.focus({preventScroll:true});
  const initial=buttons[selected];
  mark(initial&&!initial.disabled?initial:visible()[0],!filter);
  if(!active&&!filter)box.focus({preventScroll:true})
 }
 function choose(select){
  const options=[...select.options].filter(o=>!o.hidden);
  list(select,options.map(o=>({
   label:o.label,disabled:o.matches(':disabled'),
   run(){
    if(!enabled(select)||!select.contains(o)||o.matches(':disabled')||o.selected)return;
    select.selectedIndex=o.index;
    for(const type of ['input','change'])select.dispatchEvent(new Event(type,{bubbles:true}))
   }
  })),{name:select.getAttribute('aria-label')||select.labels?.[0]?.firstChild?.textContent.trim()||'선택',selected:options.indexOf(select.selectedOptions[0]),search:options.length>=9})
 }

 const pad=n=>String(n).padStart(2,'0');
 function timeText(input){
  const match=/^(\d{1,2}):?(\d{2})$/.exec(input.trim());
  if(!match||+match[1]>23||+match[2]>59)return '';
  return pad(+match[1])+':'+match[2]
 }
 function clock(anchor){
  const input=document.getElementById('routineTime');
  if(!input)return;
  const values=(timeText(input.value)||timeText(input.defaultValue)||'09:00').split(':').map(Number);
  const frame=surface(anchor,'clockMenu','실행 시각'),{box}=frame;
  anchor.setAttribute('aria-expanded','true');
  box.setAttribute('role','group');
  box.innerHTML='<div class="clockColumns"></div><div class="clockFoot row"><output></output><button type="button" class="flatBtn end">취소</button><button type="button" class="softBtn">적용</button></div>';
  const preview=box.querySelector('output');
  function commit(){
   input.value=preview.textContent;
   input.dispatchEvent(new Event('input',{bubbles:true}));
   input.dispatchEvent(new Event('change',{bubbles:true}))
  }
  const apply=()=>{commit();close(true)};
  box.querySelector('.flatBtn').onclick=()=>close(true);
  box.querySelector('.softBtn').onclick=apply;
  const choices=[24,60].map((total,i)=>{
   const label=i?'분':'시';
   const col=document.createElement('div');col.className='clockPart';
   col.innerHTML='<span>'+label+'</span><div class="menuRows" role="listbox" aria-label="'+label+'"></div>';
   box.firstElementChild.append(col);
   const group=col.lastElementChild;
   return Array.from({length:total},(_,j)=>{
    const b=document.createElement('button');
    b.type='button';b.tabIndex=-1;b.textContent=pad(j);
    b.setAttribute('role','option');b.setAttribute('aria-label',j+label);
    group.append(b);
    b.onclick=()=>{frame.commit=commit;move(i,j)};
    return b
   })
  });
  let side=0;
  function move(i,j,focus=true){
   const old=choices[i][values[i]],next=choices[i][j];
   old.setAttribute('aria-selected','false');old.tabIndex=-1;
   values[i]=j;next.tabIndex=0;next.setAttribute('aria-selected','true');
   preview.textContent=values.map(pad).join(':');
   if(focus){side=i;next.focus({preventScroll:true})}
   const area=next.parentElement;
   const center=Math.max(0,(area.clientHeight-next.offsetHeight)/2);
   area.style.setProperty('--clock-edge',center+'px');
   area.scrollTop=next.offsetTop-center
  }
  frame.key=e=>{
   const k=e.key;
   if(k==='Tab'){
    const focusables=$$('button[tabindex="0"],.clockFoot button',box);
    const at=focusables.indexOf(document.activeElement);
    blocked(e);focusables[(at+(e.shiftKey?-1:1)+focusables.length)%focusables.length].focus();return
   }
   if(!e.target.matches('[role="option"]'))return;
   if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','PageUp','PageDown','Home','End','Enter',' '].includes(k))return;
   blocked(e);
   side=choices[0].includes(e.target)?0:1;
   if(k==='Enter'||k===' ')return side?apply():move(1,values[1]);
   if(k==='ArrowLeft'||k==='ArrowRight')return move(1-side,values[1-side]);
   const count=choices[side].length;
   const delta={ArrowDown:1,ArrowUp:-1,PageUp:-5,PageDown:5}[k];
   frame.commit=commit;
   move(side,k==='Home'?0:k==='End'?count-1:(count+values[side]+delta)%count)
  };
  frame.place();move(1,values[1],false);move(0,values[0])
 }

 async function copy(text,message='복사했어요.'){
  if(!text)return;
  try{await navigator.clipboard.writeText(text);toast(message)}
  catch{toast('복사 권한을 확인해 주세요.')}
 }
 // Restore ranges after moving focus to the menu. Never paste into a new
 // recipient or replace text that changed while clipboard access was pending.
 function editorItems(el){
  const a=el.selectionStart,b=el.selectionEnd,value=el.value;
  if(a==null)return [];
  const range=value.slice(a,b);
  const valid=()=>el.isConnected&&el.value===value&&!el.disabled;
  const focus=()=>{el.focus({preventScroll:true});el.setSelectionRange(a,b)};
  const replace=text=>{
   if(!valid()||el.readOnly)return;
   focus();
   if(document.execCommand(text?'insertText':'delete',false,text))return;
   if(el.maxLength>=0)text=text.slice(0,Math.max(0,el.maxLength-value.length+b-a));
   el.setRangeText(text,a,b,'end');el.dispatchEvent(new Event('input',{bubbles:true}))
  };
  const plain=el.type!=='password';
  const items=[];
  if(plain&&!el.readOnly)items.push({label:'잘라내기',hint:shortcut('X'),disabled:!range,run:async()=>{
   try{await navigator.clipboard.writeText(range);replace('')}catch{toast('잘라내기 권한을 확인해 주세요.')}
  }});
  if(plain)items.push({label:'복사',hint:shortcut('C'),disabled:!range,run:()=>copy(range)});
  if(!el.readOnly)items.push({label:'붙여넣기',hint:shortcut('V'),run:async()=>{
   const original=el.form;
   try{
    const text=await navigator.clipboard.readText();
    if(text&&original===el.form&&document.activeElement===el)replace(text)
   }catch{toast(shortcut('V')+'로 붙여넣을 수 있어요.')}
  }});
  items.push({label:'전체 선택',hint:shortcut('A'),disabled:!value,run:()=>{el.focus();el.select()}});
  if(el.id==='sqlText'){
   items.push({label:'SQL 전체 복사',divider:true,disabled:!value.trim(),run:()=>copy(value)});
   if(el.dataset.pg)items.push({label:'새 SQL 탭',run:()=>perform('pg:new')})
  }
  return items
 }
 function contextItems(target){
  const items=[],on=target.closest('[data-go]'),go=on?.dataset.go||'';
  const add=(label,run,extra={})=>items.push({label,run,...extra});
  const from=(button,label)=>{if(button&&!button.disabled)add(label||button.title,()=>button.isConnected&&button.click())};
  const terminal=target.closest('.liveLeaf');
  if(terminal){
   const id=terminal.dataset.tid;
   const part=liveTerm.selection(id);
   add('선택 영역 복사',()=>copy(part),{disabled:!part,hint:shortcut('C')});
   add('붙여넣기',()=>liveTerm.paste(id),{disabled:!liveTerm.canPaste(id),hint:shortcut('V')});
   add('전체 선택',()=>liveTerm.selectAll(id));
   if(part&&currentTab().focus===id)from(terminal.querySelector('[data-go="termDraft"]'),'선택한 출력을 대화에 추가');
   const control=terminal.querySelector('[data-go^="termControl:"]:not([hidden])');
   from(control,control?.textContent);
   return items
  }
  if(target.matches('textarea,input')&&!target.disabled)return editorItems(target);
  const range=window.getSelection();
  if(range&&!range.isCollapsed&&range.containsNode(target,true)){
   const selected=range.toString();
   add('선택 영역 복사',()=>copy(selected),{hint:shortcut('C')})
  }
  const code=target.closest('.mdCode'),reply=target.closest('article.reply'),mine=target.closest('.utter');
  if(code){
   from(code.querySelector('[data-go="copyCode"]'));
   from(code.querySelector('[data-go="wrapCode"]'),code.classList.contains('wrapped')?'줄바꿈 끄기':'줄바꿈 켜기')
  }
  if(reply){
   const button=reply.querySelector('[data-go^="copyMsg:"],[data-go^="peer:copyReply:"]');
   if(button)from(button);
   else add('답변 복사',()=>copy((reply.querySelector('.markdown')||reply).innerText))
  }
  if(mine)add('메시지 복사',()=>copy(mine.innerText));
  if(on?.closest('.tree')&&/^session:\d+$/.test(go)){
   const id=Number(go.slice(8)),s=state.sessions[id];
   if(!s)return items;
   if(id===state.current&&!projectHome()&&!remoteUI.current()){
    add('제목 수정',()=>renameDialog(),{hint:'F2'});
    if(canCloseSession())add('대화 닫기',()=>{if(cur()===s)closeSession()})
   }else from(on,'대화 열기');
   archiveMenu(add,s);
   add('대화 제목 복사',()=>copy(s.name));
   items.push(...editors.conversation(s));
   if(nativeProjects()&&s.provider&&localRoot(s))add(remoteUI.isPrivate(s)?'프로젝트 공유 설정 적용':'비공개로 전환',()=>remoteUI.action('privacy:'+(s.parentUid||s.uid)))
  }else if(on?.closest('.tree')&&go.startsWith('peer:room:')){
   if(on.getAttribute('aria-current')==='true')from(document.querySelector('.appbar [data-go="peer:back"]'),'대화 닫기');
   else from(on,'대화 열기');
   const room=remoteUI.rooms().find(r=>r.peer&&'peer:room:'+remoteUI.keyOf(r)===go);
   archiveMenu(add,room);
   if(room?.bot)items.push(...botPins.choice(room))
  }else if(on?.closest('.tree')&&/^bot:\d+$/.test(go)){
   from(on,'봇 열기');
   items.push(...botPins.choice(Number(go.slice(4))))
  }else if(target.closest('.projectRow')){
   const row=target.closest('.projectRow');
   from(row.querySelector('[data-go^="explorer:start:"],[data-go^="newProjectSession:"]'),'새 대화');
   from(row.querySelector('[data-go^="localEdit:"]'));
   from(row.querySelector('[data-go^="explorer:links:"]'),'그룹화 설정')
  }else if(target.closest('.fileNode[data-path]')||on?.classList.contains('fileNode')&&/^(local|peer:file)(Dir|File|Mention|Preview):/.test(go)){
   const row=target.closest('.fileNode[data-path]'),path=row?row.dataset.path:decodeURIComponent(go.slice(go.lastIndexOf(':')+1)),does=row?'':/(Dir|File|Mention|Preview):/.exec(go)[1];
   if(does==='Preview'){
    from(on,'열기');
    add('메시지에 경로 추가',()=>on.isConnected&&perform(go.replace('Preview:', 'Mention:')))
   }else if(does)from(on,does==='Dir'?(on.ariaExpanded==='true'?'폴더 접기':'폴더 열기'):does==='Mention'?'메시지에 경로 추가':on.getAttribute('aria-pressed')==='true'?'선택 해제':'이번 요청에 포함');
   items.push(...editors.items(editors.panel(path)));
   add('상대 경로 복사',()=>copy(path));
   add('이름 복사',()=>copy(path.split(/[\\/]/).pop()))
  }else if(on?.hasAttribute('data-tab')){
   const panel=on.closest('.work')||$('.withShelf>.work'),movable=desktop.enabled&&!desktop.child;
   if(!on.classList.contains('selected'))from(on,on.title+' 열기');
   else{
    from(panel.querySelector('.expandTool'));
    if(movable&&!toolSurface.mainOnly(+panel.dataset.active))add('새 창으로 분리',()=>perform('detach'),{hint:displayKey('Ctrl+Shift+D')})
   }
   if(movable)add('탭 배치…',()=>perform('dockMenu'))
  }else if(target.closest('.resultGrid td')){
   const cell=target.closest('td');
   if(!cell.querySelector('button')){
    add('셀 복사',()=>copy(cell.innerText));
    const row=cell.parentElement,copyRow=row.querySelector('[data-go^="pg:copy:"]');
    if(copyRow)from(copyRow,'행 복사');
    else add('행 복사',()=>copy([...row.cells].filter(c=>!c.querySelector('button')).map(c=>c.innerText).join('\t')));
    from(row.querySelector('[data-go^="pg:draft:"]'),'행을 대화에 추가')
   }
  }else if(on?.closest('.pgTab')){
   const tab=on.closest('.pgTab'),index=$$('.pgTab').indexOf(tab);
   if(!tab.classList.contains('selected'))from(tab.querySelector('[data-go^="pg:tab:"]'),'열기');
   if(!desktop.child)add('새 창으로 분리',()=>perform('tear:4:'+index));
   if(!desktop.inner)add('새 SQL',()=>perform('pg:new'));
   from(tab.querySelector('[data-go^="pg:close:"]'),'닫기')
  }else if(on?.closest('.readTab')){
   from(on.closest('.readTab').querySelector('[data-go="centre:close"]'),'닫기')
  }else if(on?.closest('.tabPair')){
   const pair=on.closest('.tabPair');
   from(pair.querySelector('[data-go^="termTab:"],[data-go^="dbTab:"]'),'탭 열기');
   const term=pair.querySelector('[data-go^="termTab:"]')?.dataset.go.slice(8);
   if(term!=null&&desktop.enabled&&!desktop.inner)add('새 창으로 분리',()=>perform('tear:3:'+term));
   else from(pair.querySelector('[data-go^="tear:"]'),'새 창으로 분리')
  }else if(target.closest('.gitLine,.rvLine,.rvName')){
   const line=target.closest('.gitLine,.rvLine'),file=editors.change(target);
   if(line)add('코드 줄 복사',()=>copy(line.lastElementChild?.textContent||line.innerText));
   if(file){
    items.push(...editors.items(file.target,file.seen,file));
    add('상대 경로 복사',()=>copy(file.path))
   }
  }else if(target.closest('.fileDelta')){
   const {path,run}=target.closest('.fileDelta').dataset;
   items.push(...editors.items(editors.answer(run,path),{run}));
   add('상대 경로 복사',()=>copy(path))
  }else if(target.closest('.filePreview')){
   const file=editors.shown(target);
   if(file)items.push(...editors.items(file.target,file.seen,file))
  }else if(target.closest('.sourcePath,.logs')){
   const block=target.closest('.sourcePath,.logs');add('텍스트 복사',()=>copy(block.innerText))
  }
  return items
 }
 function context(target,point){
  if(!(target instanceof Element)||target.closest('.skiffMenu'))return;
  close();
  const items=contextItems(target);
  list(target,items,{point,name:'빠른 작업'})
 }
 document.addEventListener('contextmenu',e=>{
  if(!desktop.enabled&&e.shiftKey)return;
  e.preventDefault();
  const r=e.target.getBoundingClientRect();
  const pointer=e.clientX!==0||e.clientY!==0;
  const x=pointer?e.clientX:r.left,y=pointer?e.clientY:r.bottom;
  context(e.target,{left:x,top:y,bottom:y})
 },true);
 let touch=false;
 document.addEventListener('pointerdown',e=>{
  touch=e.pointerType==='touch';
  suppress=null;
  if(open&&!open.box.contains(e.target)){
   const anchor=open.anchor,toggling=(!open.point||open.toggle)&&anchor.contains(e.target);
   // Going straight to Save or to the next form field accepts a picked
   // time. Escape/Cancel still discard the preview, including on invalid input.
   if(e.button===0&&anchor.form?.contains(e.target))open.commit?.();
   close();
   if(toggling&&e.button===0){blocked(e);suppress=anchor;anchor.focus({preventScroll:true})}
  }
 },true);
 let suppress;
 document.addEventListener('mousedown',e=>{
  if(e.button||!enabled(e.target)||touch)return;
  blocked(e);e.target.focus({preventScroll:true});choose(e.target)
 },true);
 document.addEventListener('click',e=>{
  const clockButton=e.target.closest('[data-clock]');
  if(suppress?.contains(e.target)){suppress=null;blocked(e);return}
  if(clockButton){blocked(e);clock(clockButton)}
  else if(enabled(e.target)&&e.detail===0&&!touch&&!open){blocked(e);e.target.focus({preventScroll:true});choose(e.target)}
 },true);
 window.addEventListener('keydown',e=>{
  if(e.defaultPrevented||e.isComposing||e.keyCode===229||ui.record)return;
  const k=e.key;
  if(open){
   if(k==='Escape'){blocked(e);if(!open.cancel?.())close(true);return}
   open.key(e);
   if(e.defaultPrevented)return;
   if(k==='Tab'){close(true);return}
   e.stopPropagation();return
  }
  if(k==='ContextMenu'||k==='F10'&&e.shiftKey){
   blocked(e);
   const r=e.target.getBoundingClientRect();
   context(e.target,{left:r.left,top:r.bottom,bottom:r.bottom});return
  }
  if(e.ctrlKey||e.metaKey||e.shiftKey||e.repeat)return;
  if(enabled(e.target)&&[' ','Enter','F4','ArrowUp','ArrowDown'].includes(k)){
   blocked(e);choose(e.target)
  }else if(e.target.id==='routineTime'&&(k==='F4'||k==='ArrowDown'&&e.altKey)){
   blocked(e);clock(document.querySelector('[data-clock]'))
  }
 },true);
 document.addEventListener('scroll',e=>{if(open&&!open.box.contains(e.target))close()},true);
 document.addEventListener('close',e=>{if(e.target===dialog&&!dialog.open)close()},true);
 window.addEventListener('resize',()=>close());
 window.addEventListener('blur',()=>close());
 return {close,copy,timeText,list,devicePicker,surface,isOpen:anchor=>!!open&&open.anchor===anchor}
})();
