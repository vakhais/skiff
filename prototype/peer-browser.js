'use strict';
// Frames and control receipts live only in this window. The viewer does not
// load a host address. Only the daemon holding the selected page can act.
function webEntry(name,meta,page=false,attention=false){
 return ic(page?'Monitor':'Globe',15,attention?'gold':'dim')+
  '<span class="cut grow">'+esc(name)+'</span>'+(meta?'<small class="cut'+(attention?' gold':'')+'">'+esc(meta)+'</small>':'')
}
const peerBrowser=(()=>{
 const sessions=new Map();
 const offline=e=>String(e?.message??e).startsWith('remote_offline:');
 let mounted=null;
 const env={development:'개발',staging:'스테이징',production:'운영'};
 const who={user:'',main:'메인',worker:'워커'};
 function canContinue(p,v,controls,editing,now=Date.now()){
  if(editing||v.protectedInput||!p.control||p.actor==='user'||p.blocked)return false;
  if(v.resumeLabel)return p.applied&&!p.initial?.includes(v.resumeLabel)&&controls.some(c=>c.label===v.resumeLabel);
  return now-p.lastInput>=8000
 }
 const button=(key,label,cls='softBtn',extra='')=>'<button type="button" data-web="'+key+'" class="'+cls+'" '+extra+'>'+label+'</button>';
 const icon=(key,name,label)=>button(key,ic(name,14),'flatIc','aria-label="'+label+'" title="'+label+'"');
 function opened(k,tab){
  const key=JSON.stringify([k,0,tab.page,null]);
  const s={key,room:k,start:0,page:{...tab,actor:'user'}};
  sessions.set(key,s);s.expiry=setTimeout(()=>forget(s),30000)
 }
 function unmount(){
  mounted?.stop();mounted=null
 }
 function renamed(peer,name){
  if(mounted?.room.peer===peer)mounted.setLabel(name)
 }
 function forget(s){
  clearTimeout(s.expiry);if(sessions.get(s.key)===s)sessions.delete(s.key)
 }
 function leave(room){
  if(!room)return;
  if(mounted?.room===room)unmount();
  for(const s of sessions.values())if(s.room===room.key&&(!room.browserAccess||s.start!==room.start))forget(s)
 }
 function mount(box,r,rpc){
  unmount();
  const start=r.start,key=JSON.stringify([r.key,start,r.tab,r.browserGeneration]);
  const scope=r.local?'local/'+r.key:browserDrafts.remote(r);
  const draftId=r.local?'live-'+r.tab:'mark';
  if(r.offline){box.innerHTML='<p role="status" class="pad gold">연결 중단 · 실행 컴퓨터에 다시 연결 중입니다.</p>';return}
  const s=sessions.get(key)||{key,room:r.key,start};
  sessions.set(key,s);clearTimeout(s.expiry);
  let stopped=false,timer=0,loading=null,pending=null,selected=null,content='',controls=[],listData=[],zoom=false,mark=null;
  let scrolling=null,travel=0,quick=0;
  const valid=()=>!stopped&&box.isConnected&&r.start===start&&r.browserAccess&&!r.offline&&(r.local||scope===browserDrafts.remote(r));
  const panel=box.closest('.sharedPair')||box.parentElement;
  const tray=box.closest('.pair');
  const hidden=()=>document.hidden||tray?.classList.contains('trayClosed');
  const el=sel=>box.querySelector(sel);
  const message=(text,error=false)=>{
   const m=el('[role=status]');if(m){if(m.textContent!==text)m.textContent=text;m.classList.toggle('gold',error)}
  };
  const big=on=>{
   panel.classList.toggle('peerWide',on);
   const b=el('[data-web=wide]');
   if(b){b.title=b.ariaLabel=on?'대화와 나란히 보기':'패널 확대';b.innerHTML=ic(on?'Minimize2':'Maximize2',14)}
  };
  const pageTitle=(host,p)=>[host,r.repo||r.name,p?.name].filter(Boolean).join(' / ');
  const screenTitle=(host,p)=>host+' · '+p.name;
  const controlHint=' 화면 직접 조작. 에이전트의 입력이 멈춥니다.';
  function setLabel(name){
   const title=el('.peerPageHead .cut'),image=el('.peerImage img'),surface=el('.peerSurface');
   if(title)title.title=pageTitle(name,s.page);
   const host=r.tabOnly&&title?.querySelector('[data-browser-host]');
   if(host)host.textContent=name;
   if(image&&s.page)image.alt=screenTitle(name,s.page);
   if(surface&&s.page)surface.setAttribute('aria-label',screenTitle(name,s.page)+controlHint)
  }
  // A URL entered on demand has no saved environment. Do not label an
  // arbitrary site as the user's development environment.
  const siteEnv=p=>p.connection==='@browser'?'':env[p.environment];
  const bar=p=>'<div class="pageBar row peerPageHead"><span class="grow cut" title="'+esc(pageTitle(r.host,p))+'">'+
   ic('Globe',13)+' '+(r.tabOnly?'<span data-browser-host>'+esc(r.host)+'</span> · ':'')+esc(p?[p.name,siteEnv(p)].filter(Boolean).join(' · '):'새 탭')+'</span>'+
   (p&&p.actor!=='user'?'<small data-page-actor>'+esc(who[p.actor])+'</small>':'')+
   (p?'':icon('reload','RefreshCw','다시 확인'))+(r.local||r.borrowed?'':icon('wide',panel.classList.contains('peerWide')?'Minimize2':'Maximize2',panel.classList.contains('peerWide')?'대화와 나란히 보기':'패널 확대'))+'</div>';
  const address=p=>'<div class="row pageBar webAddressBar">'+(p?icon('back','ArrowLeft','뒤로')+icon('forward','ArrowRight','앞으로')+icon('refreshPage','RefreshCw','새로고침'):'')+
   '<input class="grow" data-web-address aria-label="웹 연결 주소" autocomplete="off" spellcheck="false" placeholder="'+(p?'경로 입력':'URL 또는 연결 이름')+'">'+
   (p&&r.attach&&p.connection!=='@browser'&&p.capture!=='deny'?icon('mark','SquareMousePointer','화면 선택 및 마킹'):'')+'</div>';
  function resetMotion(){
   scrolling=null;travel=0;quick=0
  }
  function picker(note=''){
   resetMotion();
   s.page=null;controls=[];selected=null;content='';listData=[];
   if(r.tabOnly){
    box.innerHTML='<div class="small peerWebNote" role="status">화면 확인 중…</div>';
    return
   }
   box.innerHTML=bar()+address(null)+'<div class="scroll peerPages pad"></div><div class="small peerWebNote" role="status"></div>';
   message(note,!!note)
  }
  function schedule(delay){
   clearTimeout(timer);
   if(valid()&&!hidden())timer=setTimeout(()=>run('poll'),delay)
  }
  function pause(){
   resetMotion();clearTimeout(timer);
   if(s.page?.control)s.page.lastInput=Date.now();
   controls=[];content='';selected=null;pending=null;
   mark=null;box.replaceChildren()
  }
  // Observe only ancestors being replaced, not every streaming text edit.
  let closed=!!tray?.classList.contains('trayClosed');
  const observer=new MutationObserver(()=>{
   if(!box.isConnected){if(mounted?.room===r)unmount();return}
   if(!tray||closed===tray.classList.contains('trayClosed'))return;
   closed=!closed;
   if(closed){clearTimeout(timer);pending=null;resetMotion()}
   else if(!hidden()&&valid()&&!loading){
    // Retain the address draft or drawing, but never replay a click after reopening.
    if(!el(mark?'.peerMark':s.page?'.peerScreen':'.peerPages'))resume();
    else run('poll')
   }
  });
  for(let node=box.parentElement;node;node=node.parentElement)
   observer.observe(node,node===tray?{childList:true,attributeFilter:['class']}:{childList:true});
  mounted={room:r,setLabel,stop(){
   observer.disconnect();
   stopped=true;pause();big(false);
   if(s.page?.control||s.page?.receipt)s.expiry=setTimeout(()=>forget(s),30000);
   else forget(s);
   document.removeEventListener('visibilitychange',visibility)
  }};
  function visibility(){
   if(hidden())pause();
   else if(!loading&&valid())resume()
  }
  document.addEventListener('visibilitychange',visibility);
  function resume(){
   if(s.page?.control)s.page.lastInput=Date.now();
   box.innerHTML='<div class="small peerWebNote" role="status">화면 확인 중…</div>';
   run('resume')
  }
  const call=(action,fields={})=>{
   const p=s.page;
   return rpc({action,...(p?{page:p.page,connection:p.connection,revision:p.revision,
    ...(p.control?{control:p.control}:{}),...(p.receipt?{receipt:p.receipt}:{})}:{}),...fields})
  };
  async function list(catalog){
   const data=catalog??await call('list');
   if(!valid()||hidden()||s.page)return;
   if(r.tabOnly){
    const page=data.pages.find(p=>p.page===r.tab);
    if(!page||page.held)return r.closed();
    s.page={...page};show();return frame()
   }
   const entries=[...data.pages,...data.connections];
   const section=(title,items,offset)=>{
    const links=items.map((p,i)=>{
     if(!p.page&&data.pages.some(row=>row.actor==='user'&&row.connection===p.connection))return '';
     const denied=!p.page&&p.navigate==='deny';
     const status=denied?'열기 제한':p.held?(p.actor==='user'?'연결 종료 대기':'다른 기기에서 입력 중'):p.offered?'입력 대기':p.page?'실행 중':'';
     const label=p.page?'보기':'새로 열기';
     const meta=[siteEnv(p),who[p.actor],status].filter(Boolean).join(' · ');
     return button('show-'+(offset+i),webEntry(p.name,meta,p.page,p.offered),'webEntry toolRow start',
      'title="'+esc(p.name+' · '+(denied||p.held?status:label))+'" aria-label="'+esc([p.name,label,meta].join(' · '))+'" data-open="'+(p.page?'view':'new')+'" '+(denied||p.held?'disabled':''))
    }).join('');
    return links?'<h3 class="toolHeading row">'+title+'</h3><div class="webShortcuts">'+links+'</div>':''
   };
   const rows=el('.peerPages');
   if(!rows)return;
   const html=section('열린 탭',data.pages,0)+section('웹 연결',data.connections,data.pages.length)||
    (data.acceptsUrl||r.nativeUrl?'':'<p class="small">'+computerLabel(r.peer,r.host)+'에서 사용할 수 있는 브라우저가 없습니다.</p>');
   if(rows.rendered!==html){
    const focus=rows.contains(document.activeElement)?document.activeElement.getAttribute('aria-label'):null;
    rows.innerHTML=html;rows.rendered=html;
    if(focus)Array.from(rows.querySelectorAll('button')).find(b=>b.getAttribute('aria-label')===focus)?.focus({preventScroll:true})
   }
   listData=entries;
   const filter=el('[data-web-address]');if(filter?.value)filter.dispatchEvent(new Event('input',{bubbles:true}));
   if(r.local||r.follow&&!s.followed){
    const i=data.pages.findIndex(p=>p.page===r.tab);
    if(i>=0&&!data.pages[i].held){s.followed=true;s.page={...data.pages[i]};show();await frame()}
    else if(r.local)r.closed()
   }
  }
  function pageChrome(){
   const p=s.page,own=!!p.control,agent=p.actor!=='user',allowed=p.interact!=='deny';
   // Keep the image, zoom, scroll position and keyboard focus across a handoff.
   const head=el('.peerPageHead'),foot=el('.peerPageStatus');
   const action=own?(agent?'discard':'close'):'list';
   if(head.dataset.action!==action){
    head.dataset.action=action;
    head.querySelector('[data-page-close]')?.remove();
    head.insertAdjacentHTML('beforeend',icon(action,'X',!own?'화면 닫기':'페이지 닫기'));
    head.lastElementChild.dataset.pageClose='';
    if(!foot.querySelector('[data-page-mode]')){
     foot.innerHTML='<small data-page-mode aria-live="polite"></small>'+
      '<small class="grow" data-frame-size></small>'+button('zoom',zoom?'맞춤':'100%','flatBtn')
    }
    const arrows=foot.querySelectorAll('[data-web=up],[data-web=down]');
    if(!own||!allowed)arrows.forEach(b=>b.remove());
    else if(!arrows.length)foot.querySelector('[data-web=zoom]').insertAdjacentHTML('beforebegin',
     icon('up','ArrowUp','페이지 위로')+icon('down','ArrowDown','페이지 아래로'))
   }
   const mode=el('[data-page-mode]');
   const text=!allowed?'보기 전용':own?(agent?'입력 중':'탭 열림'):p.offered?'입력 대기':'에이전트 작업 중';
   if(mode.textContent!==text)mode.textContent=text;
   mode.classList.toggle('gold',own&&agent);
   mode.title=own?'화면을 떠나거나 연결이 끊긴 채 30초가 지나면 페이지가 닫힙니다.':
    !allowed?'이 연결은 보기만 허용합니다.':p.offered?'화면에서 원하는 항목을 클릭하세요.':'화면을 클릭하면 에이전트 입력이 멈춥니다.'
  }
  function show(){
   const p=s.page,interactive=!p.control&&p.interact!=='deny';
   selected=null;zoom=false;controls=[];content='';
   const image='<img alt="'+esc(screenTitle(r.host,p))+'" draggable="false" hidden>';
   box.innerHTML=bar(p)+address(p)+
    '<div class="scroll peerScreen"><div class="peerImage">'+
    (interactive?button('surface',image,'peerSurface','aria-label="'+esc(screenTitle(r.host,p)+controlHint)+'" disabled'):image)+
    '<div class="peerTargets"></div></div></div>'+
    '<div class="peerInput" hidden></div><div class="pageBar row peerPageStatus"></div>'+
    '<div class="peerWebNote small" role="status"></div>';
   pageChrome();
   message('화면을 확인하는 중…')
  }
  // Same document, new controller. Retain the decoded pixels and viewport,
  // but no input, hit targets or navigation from the previous controller.
  function handoff(){
   const p=s.page,img=el('.peerImage img'),surface=el('.peerSurface');
   pending=null;
   if(!content||!img)return show();
   controls=[];dismiss();
   const targets=el('.peerTargets');
   targets.replaceChildren();targets.rendered='';
   if(surface)surface.replaceWith(img);
   if(!p.control&&p.interact!=='deny'){
    img.insertAdjacentHTML('beforebegin',button('surface','','peerSurface','aria-label="'+esc(screenTitle(r.host,p)+controlHint)+'" disabled'));
    el('.peerSurface').append(img)
   }
   el('[data-web-address]').readOnly=true;
   for(const op of ['back','forward','refreshPage','mark']){
    const key=el('[data-web='+op+']');if(key)key.disabled=true
   }
   const actor=el('[data-page-actor]');
   if(p.actor==='user')actor?.remove();
   else if(actor)actor.textContent=who[p.actor];
   else el('.peerPageHead .grow').insertAdjacentHTML('afterend','<small data-page-actor>'+esc(who[p.actor])+'</small>');
   pageChrome()
  }
  // Wait outside the input lane. Each visible page has at most one
  // pending notification and one frame decoding, even for video.
  let watching=false;
  function arm(){
   if(!valid()||hidden()||loading)return;
   const p=s.page,after=p?.stream;
   if(mark||selected||!content||!Number.isSafeInteger(after)){
    schedule(mark?5000:selected?4000:p&&content?(quick?[700,410,160][--quick]:1800):1400);return
   }
   if(watching)return;
   if(p.burst){
    p.burst=false;
    // Yield to a pending input before asking for another moving frame.
    clearTimeout(timer);timer=setTimeout(()=>run('poll','burst'),0);return
   }
   watching=true;
   call('watch',{confirmed:true,after}).then(v=>{
    watching=false;
    if(!valid()||hidden()||loading)return;
    if(mark||selected||s.page!==p||after!==p.stream)return arm();
    // A heartbeat still refreshes the seat, handoff and controls on
    // a static page. Only a paint can consume a screencast image.
    if(v.busy)return schedule(160);
    if(v.changed===false&&p.actor==='user'&&
      ((p.control&&v.watchedVersion===p.version)||Date.now()-p.frameAt<2700))return arm();
    run('poll',v.changed===true)
   }).catch(()=>{
    watching=false;
    if(valid()&&!hidden()&&!loading)schedule(350)
   })
  }
  async function frame(prefetched,latest=false){
   const p=s.page;
   const scroll=latest==='scroll';
   let v;
   try{
    v=prefetched??await call('frame',{previous:content,confirmed:true,stream:true,latest:!!latest,
     ...(scroll||latest==='burst'?{after:p.stream}:{})});
    p.retryFrame=false
   }
   catch(e){
    // The same page can be re-keyed while the final frame is in flight.
    // Retry only a read, never carry an input across the turn boundary.
    if(!offline(e)&&(p.receipt||p.actor==='user')&&!p.retryFrame&&valid()){
     p.retryFrame=true;pending=null;controls=[];selected=null;show();return
    }
    throw e
   }
   if(!valid()||hidden()||p!==s.page)return;
   if(v.following||v.returned){
    if(v.following){p.receipt=p.control;delete p.control;p.actor=v.actor}
    else {p.control=p.receipt;delete p.receipt;p.actor='user'}
    handoff();return frame()
   }
   // A timed-out paint (including a wheel at the page edge) still needs
   // current control refs and a version. Retry only the read, never the wheel.
   if(scroll&&!v.finished&&!v.busy&&(v.changed===false||!Number.isSafeInteger(v.stream)||
      v.stream<=p.stream||v.version!==p.version+1))return frame();
   if(v.changed===false)return;
   if(v.busy){delete p.stream;message('작업 중 · 다음 화면을 기다리고 있어요.');return}
   if(v.finished&&p.interact!=='deny'&&!p.control){
    // The main turn ended. Keep its exact document and start the normal
    // user-tab heartbeat instead of navigating a second time.
    const seat=await call('take',{confirmed:true});
    if(seat.busy||!seat.control||s.page!==p)return;
    Object.assign(p,seat,{actor:'user',lastInput:Date.now()});
    if(!valid()||hidden())return;
    handoff();return frame()
   }
   if(v.finished&&p.actor!=='user'){
    p.actor='user';el('[data-page-actor]')?.remove();pageChrome()
   }
   if(!v.width||!v.height||(!content&&!v.jpeg))throw Error('실행 컴퓨터에서 화면을 받지 못했어요.');
   const img=el('.peerImage img');
   const previousVersion=p.version;
   if(v.jpeg){
    img.src='data:image/jpeg;base64,'+v.jpeg;
    img.hidden=false;
    await img.decode();
    if(!valid()||hidden()||p!==s.page)return;
    if(img.naturalWidth!==v.width||img.naturalHeight!==v.height)throw Error('화면 크기가 바뀌었습니다. 다시 확인하세요.')
   }
   const field=el('[data-web-address]');
   const writable=p.control&&p.interact!=='deny'&&p.navigate!=='deny'&&typeof v.path==='string';
   field.readOnly=!writable;
   field.dataset.current=(p.base||p.name)+(v.path||'');
   if(document.activeElement!==field)field.value=field.dataset.current;
   for(const op of ['back','forward','refreshPage'])el('[data-web='+op+']').disabled=!writable||(op!=='refreshPage'&&!v[op]);
   const pen=el('[data-web=mark]');
   if(pen)pen.disabled=!!v.protectedInput;
   if(pending?.button.classList.contains('peerTarget')){
    const i=+pending.button.dataset.web.slice(7);
    const previous=controls[i],next=v.controls?.[i];
    if(previousVersion!==v.version||!next||
      (previous?.continuity?previous.continuity!==next.continuity:!!v.jpeg))pending=null
   }
   p.stream=v.stream;p.frameAt=Date.now();
   content=v.content;p.version=v.version;p.offered=v.offered;
   const surface=el('.peerSurface');
   if(surface)surface.disabled=false;
   pageChrome();
   el('[data-frame-size]').textContent=v.width+' × '+v.height;
   el('.peerImage').style.setProperty('--image-width',v.width+'px');
   controls=p.control&&p.interact!=='deny'?v.controls||[]:[];
   if(p.control&&!p.initial)p.initial=controls.map(c=>c.label);
   if(canContinue(p,v,controls,!!selected||document.activeElement===field)){
    await perform('release');return false
   }
   const targets=el('.peerTargets');
   const markup=controls.map((c,i)=>{
    if(!c.box)return '';
    const [x,y,right,bottom]=c.box;
    const label=esc(c.label||c.role);
    const pos='left:'+100*x/v.width+'%;top:'+100*y/v.height+'%;width:'+100*(right-x)/v.width+'%;height:'+100*(bottom-y)/v.height+'%';
    return button('target-'+i,'','peerTarget','style="'+pos+'" aria-label="'+label+'" title="'+label+'"')
   }).join('');
   // Follow continuous paint, but yield to the user when new controls
   // appear (a login form, a changed button) or an input just finished.
   p.burst=!!(v.fromCast&&v.jpeg&&targets.rendered===markup&&Date.now()-(p.lastInput||0)>300);
   // Keep keyboard focus and pointer hits when only the host's refs changed.
   if(targets.rendered!==markup){targets.innerHTML=markup;targets.rendered=markup}
   message('');
   return true
  }
  function dismiss(){
   selected=null;
   if(s.page)s.page.lastInput=Date.now();
   const editor=el('.peerInput');
   editor.classList.remove('inlineField');editor.removeAttribute('style');
   el('.peerPageStatus').before(editor);
   el('.peerInput').hidden=true;el('.peerInput').replaceChildren()
  }
  function edit(index,delta,choose=false){
   const c=controls[index],p=s.page;
   if(!p.control||(!c&&!delta)||p.interact==='deny')return;
   if(c?.submit&&p.submit==='deny')return message('이 연결은 제출을 허용하지 않아요.',true);
   const label=delta?(delta>0?'아래로 스크롤':'위로 스크롤'):c.label||c.role;
   const action=delta?'scroll':c.editable?'fill':c.options?'select':c.submit?'submit':'click';
   if((action==='click'||action==='submit')&&p.navigate==='deny')return message('이 연결은 페이지 이동을 허용하지 않아요.',true);
   const ask=p.interact!=='auto'||action==='click'&&p.navigate!=='auto';
   const submit=c?.canSubmit&&p.submit!=='deny';
   p.lastInput=Date.now();selected={action,ref:c?.ref,delta};
   // canSubmit also covers ordinary JS buttons. A click never grants a
   // network submission. Native submit controls always require a choice.
   if(!ask&&!choose&&['scroll','click'].includes(action))return true;
   const input=el('.peerInput');
   if(input.classList.contains('inlineField')){
    input.classList.remove('inlineField');input.removeAttribute('style');
    el('.peerPageStatus').before(input)
   }
   input.hidden=false;
   const field=action==='fill'?'<input type="'+(c.private?'password':'text')+'" aria-label="'+esc(label)+'" maxlength="512" autocomplete="off" spellcheck="false">':
    action==='select'?'<select aria-label="'+esc(label)+'">'+c.options.map(o=>'<option>'+esc(o)+'</option>').join('')+'</select>':'';
   const choice=submit&&action==='click';
   message('');
   const verb=field?'입력':delta?'스크롤':choice?'일반 클릭':'클릭';
   const hint=choice?'<small>제출하면 사이트에 입력값을 보냅니다.</small>':'';
   const apply=action!=='submit'?button('input',(ask&&!choice?'이번만 ':'')+verb,choice?'softBtn':'primary act'):'';
   const send=submit?button('submit','한 번 제출',choice?'softBtn':'primary act','title="서버에 변경 요청을 한 번만 보냅니다."'):'';
   input.innerHTML='<div class="grow"><b class="cut">'+esc(label)+'</b>'+hint+'</div>'+field+
    '<div class="row wrap">'+button('cancel','취소','flatBtn')+apply+send+'</div>';
   if(field&&!ask&&c.box&&!c.private){
    const target=el('[data-web=target-'+index+']');
    const img=el('.peerImage');
    if(target&&target.offsetWidth>=105){
     input.classList.add('inlineField');
     input.style.cssText=target.style.cssText;
     img.append(input)
    }
   }
   input.querySelector('input, select, [data-web=input], [data-web=submit]')?.focus()
  }
  // A viewer only knows the displayed pixels. Use the first click against
  // fresh, authorized targets after taking control, never as raw remote input.
  function point(e){
   const img=el('.peerImage img'),r=img.getBoundingClientRect();
   const x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
   if(x>=0&&x<1&&y>=0&&y<1)return {x:x*img.naturalWidth,y:y*img.naturalHeight,content,version:s.page.version}
  }
  async function interact(intent){
   const p=s.page,surface=el('.peerSurface');
   if(!intent||!surface||p.control||p.interact==='deny'||!content)return;
   const current=()=>valid()&&!hidden()&&p===s.page&&surface.isConnected;
   // Only an explicit busy reply may retry the claim. Never retry input.
   const end=performance.now()+1800;
   let v;
   do{
    v=await call('take',{confirmed:true});
    if(!v.busy)break;
    if(!current())return;
    if(performance.now()>=end)return message('작업이 끝나면 화면을 다시 클릭하세요.');
    await new Promise(resolve=>setTimeout(resolve,160))
   }while(current());
   if(!v.control){
    if(!current())return;
    throw Error('화면을 조작할 수 없습니다. 다시 확인해 주세요.')
   }
   if(!valid()||s.page!==p)return;
   Object.assign(p,v,{lastInput:Date.now()});
   if(!current())return;
   surface.replaceWith(surface.querySelector('img'));
   pageChrome();
   if(!(await frame()))return;
   if(intent.scroll){if(edit(-1,intent.scroll))await perform('input');return}
   if(intent.keyboard){
    (el('.peerTarget')||el('[data-web=zoom]'))?.focus();
    return
   }
   if(intent.content!==content||intent.version+1!==p.version){
    return message('화면이 바뀌어 클릭을 보내지 않았습니다. 다시 선택하세요.',true)
   }
   const hits=controls.filter(({box:b})=>b&&intent.x>=b[0]&&intent.y>=b[1]&&intent.x<b[2]&&intent.y<b[3]);
   if(hits.length>1)return message('여러 항목이 겹쳐 있어요. 원하는 항목을 다시 선택하세요.');
   if(hits.length===1&&edit(controls.indexOf(hits[0])))await perform('input')
  }
  async function annotate(){
   const p=s.page,img=el('.peerImage img');
   if(!content||!img?.naturalWidth||mark||!r.attach||p.capture==='deny')return;
   if(selected)return message('입력을 마친 뒤 화면을 표시하세요.');
   const size=[img.naturalWidth,img.naturalHeight];
   const boxes=controls.filter(c=>c.box).map(c=>[...c.box,0]);
   const m=await browserCanvas.frame(img.src.split(',')[1],[...size,boxes],size,'image/jpeg');
   if(!valid()||hidden()||p!==s.page)return;
   browserDrafts.track(scope,draftId,m,{connection:p.connection,revision:p.revision,page:p.page});
   editor(m,p)
  }
  async function recover(){
   const row=r.borrowed?null:await browserDrafts.get(scope,draftId);
   if(!valid()||hidden())return;
   if(row){
    const {connections,pages}=await rpc({action:'list'});
    if(!valid()||hidden())return;
    if(browserDrafts.allows(connections,row)){
     const m=await browserDrafts.decode(scope,draftId,row);
     if(!valid()||hidden())return;
     const conn=connections.find(c=>c.connection===row.connection);
     // Never restore a control token. The original tab may already have
     // expired. Its still remains editable independently of navigation.
     const live=pages.find(p=>p.page===row.page&&p.connection===row.connection);
     if(!live||s.page?.page!==live.page)s.page=live&&!live.held?live:{...conn,still:true};
     editor(m,s.page);return
    }
    browserDrafts.remove(scope,draftId)
   }
   if(s.page&&!s.page.still){show();return frame()}
   picker();return list()
  }
  function editor(m,p){
   mark=m;
   box.innerHTML='<div class="pagePanel col peerMark"><div class="markFrame"><canvas tabindex="0" aria-label="마킹할 화면"></canvas></div>'+
     '<div class="row pageBar">'+button('scale','100%','flatBtn')+'<small class="grow cut">'+esc(p.name)+'</small></div>'+
     '<div role="status" class="small peerWebNote"></div></div>';
   const shell=el('.peerMark'),canvas=el('canvas');
   const render=()=>{
    shell.querySelector('.pageDraw')?.remove();
    shell.insertAdjacentHTML('afterbegin',liveBrowser.drawing(m,r.recipient||r.name));
    for(const b of shell.querySelectorAll('[data-go]')){
     b.dataset.web='draw-'+b.dataset.go.slice(5);b.removeAttribute('data-go')
    }
    const ink=shell.querySelector('[data-page-ink]');
    ink.oninput=()=>{m.ink=ui.ink=ink.value;m.changed()};
    browserCanvas.paint(canvas,m)
   };
   m.refresh=render;render();browserCanvas.mount(canvas,m,render);
   if(m.zoom)scale(true);
   canvas.focus({preventScroll:true})
  }
  function scale(full){
   el('.markFrame').classList.toggle('zoomed',full);
   el('canvas').style.width=full?mark.viewport[0]+'px':'';
   el('[data-web=scale]').textContent=full?'맞춤':'100%'
  }
  async function draw(key){
   const m=mark,p=s.page;
   if(!m||m.saving)return;
   if(key==='poll'){
    if(p.control)try{await call('keep')}catch(e){
     if(offline(e))throw e;
     delete p.control;p.still=true
    }
    if(!p.control){
     const data=await rpc({action:'list'});
     if(!browserDrafts.allows(data.connections,p)){
      browserDrafts.remove(scope,draftId);throw Error('웹 연결 권한이 변경됐어요.')
     }
    }
    return
   }
   if(key==='scale'){
    m.zoom=!m.zoom;scale(m.zoom);m.changed();return
   }
   if(!key.startsWith('draw-'))return;
   const [op,arg]=key.slice(5).split(':');
   if(op==='attach'){
    m.saving=true;m.refresh();
    try{
     await r.attach({connection:p.connection,revision:p.revision,confirmed:true,
      label:p.name+' · '+(m.strokes.length?'마킹 '+m.strokes.length+'개':'화면 캡처'),viewport:m.viewport,
      jpeg:browserCanvas.jpeg(m,r.local?1398100:950000)})
    }catch(e){if(mark===m){m.saving=false;m.refresh();message(String(e),true)}return}
   }else if(op!=='cancel'){
    browserCanvas.change(m,op,arg);m.refresh();return
   }
   if(op==='cancel'||r.local)browserDrafts.remove(scope,draftId);
   if(valid()&&m===mark){
    mark=null;
    if(p.still){
     if(r.local)return r.closed();
     picker();return list()
    }
    p.lastInput=Date.now();show();await frame()
   }
  }
  async function perform(key,intent){
   if(key==='resume')return recover();
   if(mark)return draw(key);
   if(key==='mark')return annotate();
   const p=s.page;
   if(!p){
    if(key==='openAddress'){
     const {browser,...v}=await call('open',{connection:'@browser',revision:0,url:intent,confirmed:true});
     if(!valid())return;
     s.page={...browser,...v,actor:'user'};
     if(!hidden()){show();await frame()}
     return
    }
    if(!key.startsWith('show-'))return list();
    const next=listData[+key.slice(5)];
    if(!next||next.held)return;
    if(next.page&&intent&&intent!=='/')return message('이미 열린 탭에서 경로를 입력하세요.',true);
    if(next.page)s.page={...next};
    else{
     const v=await call('open',{connection:next.connection,revision:next.revision,path:intent||'/',confirmed:true});
     if(!valid())return;
     s.page={...next,...v,actor:'user'}
    }
    if(!hidden()){show();await frame()}
    return
   }
   if(key==='list'&&!p.control){
    if(r.local||r.tabOnly)return r.closed();picker();return list()
   }
   if(['back','forward','refreshPage','navigate'].includes(key)){
    if(!p.control||p.version==null)return;
    dismiss();p.lastInput=Date.now();
    const input=key==='navigate'?{action:key,path:intent}:{action:key==='refreshPage'?'reload':key};
    let issue,reply;
    try{
     const result=await call('input',{input,version:p.version,confirmed:true,stream:true,previous:content});
     reply=result.frame;
     if(!result.applied)issue='화면이 바뀌었습니다. 다시 시도하세요.';
    }catch(err){if(offline(err))throw err;issue=String(err)}
    if(!valid()||hidden()||s.page!==p)return;
    await frame(reply);if(issue)message(issue,true);return
   }
   if(key==='surface')return interact(intent);
   if((key==='release'||key==='close')&&p.control){
    const v=await call(key,{confirmed:true});
    if(!valid()||hidden())return;
    if(v.busy){message('진행 중인 동작을 기다려 주세요.');return}
    if(v.released){
     delete p.control;delete p.initial;delete p.applied;delete p.blocked;
     p.offered=false;handoff();await frame();return
    }
    if(r.local||r.tabOnly){r.closed();return}
    big(false);picker();
    message('페이지를 닫았어요.');
    return list()
   }
   if(key==='poll'&&p.control&&content&&selected){
    const v=await call('keep');
    if(valid()&&!hidden()&&v.version!==p.version){dismiss();return frame()}
    return
   }
   if(key==='input'||key==='submit'){
    if(!selected||!p.control||selected.action==='discard')return;
    const input={...selected};
    p.lastInput=Date.now();
    if(key==='submit')input.action='submit';
    p.blocked=true;
    const field=el('.peerInput input, .peerInput select');
    if(field)input.value=field.value;
    dismiss();
    const clicked=controls.find(c=>c.ref===input.ref),before=content;
    // A streamed wheel can use the next paint. The combined input reply
    // forces a fresh full screenshot, even with a screencast running.
    const streamWheel=input.action==='scroll'&&Number.isSafeInteger(p.stream);
    let warning,reply,readPaint=false;
    try{
     const v=await call('input',{input,version:p.version,confirmed:true,stream:!streamWheel,previous:content});
     reply=v.frame;
     if(!v.busy&&v.applied){
      p.applied=true;p.blocked=false;p.lastInput=Date.now();
      readPaint=streamWheel&&!reply&&!v.following&&!v.returned
     }
     if(v.following||v.returned)warning='탭 상태가 바뀌어 입력을 보내지 않았습니다.';
     if(v.busy)warning='화면이 바뀌고 있어요. 다시 확인해 주세요.'
    }catch(e){
     if(offline(e))throw e;
     warning=String(e)
    }
    if(!valid()||hidden()||s.page!==p)return;
    const fresh=await frame(reply,readPaint?'scroll':false);
    if(!valid()||hidden()||s.page!==p)return;
    if(!fresh||warning||!p.control)travel=0;
    // A script tried to submit. Offer a separate explicit action only
    // on the same, freshly verified target. Never replay a failed click.
    if(warning?.includes('제출이 차단')&&input.action==='click'&&before===content&&clicked?.canSubmit&&p.submit!=='deny'){
     const i=controls.findIndex(c=>c.ref===input.ref&&c.canSubmit&&c.label===clicked.label);
     if(i>=0){edit(i,0,true);return}
    }
    if(warning)message(warning.includes('inspect')?'화면이 바뀌었습니다. 새 화면에서 다시 선택하세요.':warning,true);
    return
   }
   if(key==='reload')dismiss();
   return frame(null,key==='poll'&&intent)
  }
  async function run(key,intent){
   if(loading||!valid()||hidden())return;
   loading=key;clearTimeout(timer);
   const page=s.page;
   if((key==='input'&&selected?.action==='scroll')||intent?.scroll)scrolling=page;
   // A few quick observations catch work completed after the first paint.
   // Idle tabs, hidden panels and editors keep their low-frequency behavior.
   if(['openAddress','navigate','refreshPage','input','surface','submit','back','forward'].includes(key)||key.startsWith('show-'))quick=3;
   box.setAttribute('aria-busy','true');
   try{await perform(key,intent)}
   catch(e){
    if(!valid()||hidden())return;
    pending=null;mark=null;resetMotion();
    if(offline(e)){
     if(s.page?.control){s.page.lastInput=Date.now();s.page.blocked=true}
     // Keep only the in-memory receipt. No input, click or old screen
     // survives a connection loss. Revalidate with a new frame on recovery.
     if(s.page)show();
     pending={recover:true};
     message('연결 중단 · 화면을 다시 확인하고 있어요. 이전 입력은 다시 보내지 않습니다.',true)
    }else{
     // A hidden tab can expire while heartbeats are paused. Only a
     // successful list for this room can distinguish that from a broken
     // browser. Never repeat navigation, login or a queued interaction.
     const old=s.page;
     const catalog=old&&(key==='resume'||key==='poll')?
      await rpc({action:'list'}).catch(()=>null):null;
     if(!valid()||hidden()||old!==s.page)return;
     const gone=catalog&&!catalog.pages.some(p=>p.page===old.page);
     if(r.tabOnly||gone&&r.local){r.closed();return}
     if(gone)big(false);
     picker(gone?'':String(e));
     await list(catalog).catch(()=>{})
    }
   }finally{
    loading=null;box.removeAttribute('aria-busy');
    const next=pending,delta=Math.round(travel);
    pending=null;travel=0;scrolling=null;
    if(valid()&&!hidden()&&!box.childElementCount)resume();
    else{
     if(next?.recover){if(valid()&&!hidden())timer=setTimeout(resume,2000);return}
     if(delta&&!next&&page===s.page&&page?.control&&valid()&&!hidden()&&!mark&&!selected&&page.interact==='auto'){
      if(edit(-1,delta))return run('input')
     }
     arm();
     // An input during a background poll is a single local intent. Discard
     // it on error, a replaced target, tab change, or lost connection.
     if(next&&valid()&&!hidden()&&box.contains(next.button)){
      if(next.address!=null){
       if(next.button.value===next.address)submitAddress(next.button).catch(addressError)
      }else if(next.intent)run('surface',next.intent);else next.button.click()
     }
    }
   }
  }
  let press;
  box.onwheel=e=>{
   if(!valid()||!e.target.closest('.peerImage')||zoom||selected||!e.deltaY||e.ctrlKey||s.page?.interact==='deny')return;
   e.preventDefault();
   // Preserve a trackpad gesture during a frame or scroll round trip.
   // Queue only a bounded distance, never an element action or a submission.
   const pixels=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?600:1);
   if(loading){
    if((scrolling===s.page||loading==='poll'&&s.page?.control)&&!pending&&s.page?.interact==='auto')
     travel=Math.max(-800,Math.min(800,travel+pixels));
    return
   }
   const scroll=Math.sign(pixels)*Math.min(800,Math.max(1,Math.round(Math.abs(pixels))));
   if(!s.page.control)run('surface',{scroll});
   else if(edit(-1,scroll))run('input')
  };
  box.onpointerdown=e=>{
   press=e.button===0&&e.target.closest('.peerSurface')?point(e):null
  };
  box.onpointercancel=()=>{press=null};
  box.onclick=e=>{
   const b=e.target.closest('[data-web]');if(!b||!valid()||b.disabled)return;
   e.stopPropagation();
   const key=b.dataset.web;
   if(key==='wide')return big(!panel.classList.contains('peerWide'));
   if(key==='zoom'){
    zoom=!zoom;el('.peerImage').classList.toggle('natural',zoom);b.textContent=zoom?'맞춤':'100%';return
   }
   let intent;
   if(key==='surface'){
    if(e.button!==0||e.ctrlKey||e.altKey||e.shiftKey||e.metaKey||e.detail>1)return;
    intent=e.detail===0?{keyboard:true}:press||point(e);
    press=null
   }
   if(loading){if(loading==='poll'&&!pending)pending={button:b,intent};return}
   if(key==='surface')return run(key,intent);
   if(key==='cancel'){dismiss();message('');return}
   if(key==='discard'&&s.page?.control&&s.page.actor!=='user'){
    dismiss();
    message('');selected={action:'discard'};
    const input=el('.peerInput');
    input.hidden=false;
    input.innerHTML='<b>이 탭을 닫으면 진행 중인 브라우저 작업이 중단됩니다.</b><div class="row wrap">'+
     button('cancel','취소','flatBtn')+button('close','페이지 닫기','flatBtn red end')+'</div>';
    el('[data-web=cancel]').focus();
    return
   }
   if(key==='up'||key==='down'||key.startsWith('target-')){
    const immediate=key.startsWith('target-')?edit(+key.slice(7)):edit(-1,key==='down'?420:-420);
    if(immediate)run('input');
    return
   }
   run(key)
  };
  box.oninput=e=>{
   if(!s.page&&e.target.matches('[data-web-address]')){
    const term=e.target.value.toLowerCase();
    box.querySelectorAll('.webEntry').forEach(b=>b.hidden=!b.textContent.toLowerCase().includes(term))
   }
  };
  // Never re-send a pending address after disconnect, tab change or newer edits.
  async function submitAddress(field){
   const text=field.value.trim(),p=s.page;
   if(!text||field.readOnly)return;
   // A typed address is a private viewer tab. The open-page list is only
   // for reconnecting to an actual page on the other end (e.g. an agent).
   if(!p&&r.nativeUrl&&/[.:/]/.test(text)){
    if(!valid()||hidden()||!box.contains(field))return;
    field.readOnly=true;
    try{return await r.nativeUrl(webLocation(text).url)}
    finally{field.readOnly=false}
   }
   if(loading){
    // The new address field is editable while the previous tab closes and
    // the host lists connections. Use the same one-shot intent as a poll.
    const listing=!p&&['close','list','resume','reload'].includes(loading);
    if((loading==='poll'||listing)&&(!pending||pending.button===field))pending={button:field,address:field.value};
    else message('잠시 후 다시 시도하세요.',true);
    return
   }
   const base=p?.base||p?.name;
   const go=path=>{
    if(!path.startsWith('/')||path.startsWith('//')||path.includes('\\'))throw Error('경로를 확인하세요.');
    field.blur();return run('navigate',path)
   };
   if(p&&(text.startsWith('/')||text.startsWith(base+'/')))return go(text.startsWith('/')?text:text.slice(base.length));
   if(!p){
    const hits=box.querySelectorAll('.webEntry:not([hidden]):not(:disabled)');
    if(hits.length===1&&(!/[.:/]/.test(text)||listData[+hits[0].dataset.web.slice(5)]?.name===text))return hits[0].click()
   }
   const {url,path,implicit}=webLocation(text);
   if(!p&&r.nativeUrl)return r.nativeUrl(url);
   const target=field.value;
   if(p?.connection==='@browser'&&url.origin===p.base)return go(path);
   const resolve=origin=>rpc({action:'resolve',origin});
   let {matches,acceptsUrl}=await resolve(url.origin);
   if(!matches.length&&implicit)matches=(await resolve(new URL((url.protocol==='http:'?'https':'http')+'://'+text).origin)).matches;
   if(!valid()||hidden()||s.page!==p||!box.contains(field)||target!==field.value)return;
   if(loading==='poll'&&!pending){pending={button:field,address:target};return}
   if(loading||field.readOnly)throw Error('화면 갱신 후 다시 시도하세요.');
   if(!matches.length&&acceptsUrl){
    if(p)throw Error('다른 사이트는 현재 탭을 닫고 열어 주세요.');
    return run('openAddress',url.href)
   }
   if(matches.length!==1)throw Error(matches.length?'같은 주소의 연결이 여러 개예요. 목록에서 선택하세요.':'실행 컴퓨터에서 공유한 웹 연결 주소를 입력하세요.');
   const same=row=>row.connection===matches[0].connection&&row.revision===matches[0].revision;
   if(p){
    if(!same(p))throw Error('다른 연결은 새 탭에서 열어 주세요.');
    return go(path)
   }
   const i=listData.findIndex(row=>same(row)&&(!row.page||row.actor==='user'));
   if(i<0||listData[i].held||listData[i].navigate==='deny')throw Error('현재 열 수 없는 연결입니다.');
   return run('show-'+i,path)
  }
  const addressError=e=>{if(valid())message(String(e.message||e),true)};
  box.onkeydown=e=>{
   if(!valid()||e.isComposing||e.keyCode===229)return;
   if(e.target.matches('[data-web-address]')&&['Escape','Enter'].includes(e.key)){
    e.preventDefault();e.stopPropagation();
    const field=e.target;
    if(e.key==='Escape'){field.value=field.dataset.current||'';field.dispatchEvent(new Event('input',{bubbles:true}));field.blur();return}
    if(!e.repeat)submitAddress(field).catch(addressError);return
   }
   if(mark&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){
    e.preventDefault();e.stopPropagation();run(e.shiftKey?'draw-redo':'draw-undo');return
   }
   if(mark&&e.key==='Escape'){e.preventDefault();e.stopPropagation();run('draw-cancel');return}
   if(e.key==='Escape'&&selected){e.preventDefault();e.stopPropagation();dismiss();message('')}
   else if(e.key==='Enter'&&e.target.matches('.peerInput input')){
    e.preventDefault();e.stopPropagation();
    if(!e.repeat)el('[data-web=input]')?.click()
   }
  };
  if(!hidden())resume()
 }
 return {mount,leave,unmount,renamed,canContinue,opened}
})();
