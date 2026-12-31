'use strict';
// Private, on-demand native pages. The workspace owns only IDs for explicitly
// attached stills. Navigation state and unfinished marks live in this window.
// Only HTTP(S). Never turn a URL containing credentials into a saved profile.
function webLocation(raw,base){
 const text=raw.trim();
 if(!text||/[\x00-\x1f\\]/.test(text)||text.startsWith('//'))throw Error('웹 주소를 확인하세요.');
 const relative=base&&(/^[/?#]/.test(text)||/^\.\.?\//.test(text));
 const absolute=/^https?:\/\//i.test(text)&&!relative;
 if(!relative&&!absolute&&(/^[a-z][\w+.-]*:(?!\d+(?:[/?#]|$))/i.test(text)||text.startsWith('/')))throw Error('HTTP 또는 HTTPS 주소를 입력하세요.');
 const host=text.split(/[/?#]/)[0];
 const local=/^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)(:\d+)?$/i.test(host);
 let url;
 try{
  url=relative?new URL(text,base):new URL(absolute?text:(local?'http':'https')+'://'+text)
 }catch{throw Error('웹 주소를 확인하세요.')}
 if(!/^https?:$/.test(url.protocol)||url.username||url.password||url.port==='0'||url.pathname.startsWith('//'))throw Error('계정 정보가 없는 HTTP 또는 HTTPS 주소를 입력하세요.');
 const path=url.pathname+url.search+url.hash;
 return {url,path,implicit:!absolute&&!relative}
}
// A pairing made before per-link IDs is still pinned by its public key.
// Never substitute that key for a missing ID on a newer link.
function browserPeerRef(via,peer){
 if(typeof peer?.pairing==='string'&&peer.pairing)return {via,pairing:peer.pairing};
 if(peer?.pairing==null&&peer?.link==null&&typeof peer?.pk==='string'&&/^[A-Za-z0-9_-]{43}$/.test(peer.pk))
  return {via,peerKey:peer.pk};
 throw Error('선택한 컴퓨터와의 연결을 확인하세요.')
}
function focusWebAddress(e){
 if(dialog.open||e.isComposing||e.keyCode===229||e.altKey||e.shiftKey||!(e.ctrlKey||e.metaKey)||e.key.toLowerCase()!=='l')return;
 const field=$$('[data-new-address],[data-page-url],[data-web-address]').find(x=>x.offsetWidth);
 if(!field)return;
 e.preventDefault();e.stopImmediatePropagation();field.focus();field.select()
}
window.addEventListener('keydown',focusWebAddress,true);
// Less used marking commands. Their buttons hold the current state.
function markMore(){
 const anchor=$$('.markMore').find(b=>b.offsetWidth);
 if(!anchor)return;
 skiffMenus.list(anchor,$$('.markExtra button',anchor.closest('.pageDraw')).map(b=>({label:b.title,disabled:b.disabled,run:()=>b.click()})),{name:'마킹 메뉴',width:190,choice:true})
}
const liveBrowser=(()=>{
 const tabs=new Map(),selectedTab=new Map();
 // The viewer owns the WebView. Its network follows the selected computer,
 // including the conversation's default computer when no pin was chosen.
 const device=()=>{
  if(!desktop.enabled||desktop.child)return null;
  const pin=browserComputer.selected();
  if(pin)return pin;
  const r=remoteUI.current();
  return r?.peer&&r.browserAccess?r:null
 };
 const key=()=>device()?.key||(cur()?.uid?cur().uid+'|'+toolSurface.repo():'');
 const current=()=>tabs.size&&(device()||!browserComputer.selected())?tabs.get(selectedTab.get(key())):null;
 const valid=t=>!!t&&tabs.get(t.id)===t&&t.key===key()&&(t.device?!!device():toolSurface.live());
 const active=t=>valid(t)&&current()===t&&!!viewport(t);
 const viewport=t=>t&&document.querySelector('[data-page-id="'+t.id+'"]');
 const origin=p=>p.driver+'://'+(p.address.includes(':')?'['+p.address+']':p.address)+':'+p.port;
 const tools=data=>localHost().command('tools',{op:'browser',...data});
 const native=(t,action,opts={})=>window.__TAURI__.core.invoke('browser_view',{
  request:{action,source:t.source,tab:t.id,...opts}
 });
 const control=(action,icon,title,off=false,on=false)=>btn('page:'+action,ic(icon,14),'icon flatIc'+selected(on),title,
  (off?'disabled ':'')+(action.startsWith('pen:')?'aria-pressed="'+on+'"':''));
 const same=(p,ref)=>p.enabled&&p.ref.id===ref.id&&p.ref.revision===ref.revision&&p.ref.owner===ref.owner;
 function rememberAddress(){
  const input=$('[data-new-address],[data-page-url]');
  if(!input||!(device()||toolSurface.live()))return;
  const owner=key(),tab=selectedTab.get(owner),text=input.value,focused=document.activeElement===input;
  const start=input.selectionStart,end=input.selectionEnd;
  return ()=>{
   if(input.isConnected||owner!==key()||tab!==selectedTab.get(owner)||!(device()||toolSurface.live()))return;
   const next=$(input.hasAttribute('data-new-address')?'[data-new-address]':'[data-page-url]');
   if(!next)return;
   if(focused||input.hasAttribute('data-new-address'))next.value=text;
   if(focused&&!dialog.open){next.focus({preventScroll:true});next.setSelectionRange(start,end)}
  }
 }
 function picker(rows){
  const choices=each(rows,p=>{
   const info=[p.enabled?p.env:'사용 중지',origin(p),p.actors].filter(Boolean).join(' · ');
   const label=!p.enabled?'사용 중지':(p.prod?p.env+' · ':'')+origin(p).replace(/^https?:\/\//,'');
   return '<div class="pageConnection row">'+
    btn('page:open:'+p.ref.id,webEntry(p.name,label,false,p.prod),'webEntry toolRow start grow',p.name+' 열기 · '+info,
     'aria-label="'+esc(p.name+' 열기 · '+info)+'"'+(p.enabled?'':' disabled'))+
    ib('webAddress:'+p.ref.id,'Copy','주소 복사','flatIc',14)+
    control('import:'+p.ref.id,'Camera','Chrome · Edge에서 기존 탭 가져오기',!p.enabled||p.rules.capture==='deny')+'</div>'
  });
  return '<div class="servicePanel"><div class="row pageBar webAddressBar"><input data-new-address class="grow" placeholder="주소 입력" aria-label="웹 주소" autocomplete="off" spellcheck="false"></div>'+
   (choices?'<div class="webShortcuts">'+choices+'</div>':'')+'</div>'
 }
 function drawing(m,recipient=cur().name,newTab=false){
  const tools=[['pen','PenLine','펜'],['box','Square','사각형'],['arrow','ArrowUpRight','화살표'],['element','MousePointer2','요소 선택'],['erase','Eraser','마킹 하나 지우기']];
  return `<div class="row wrap pageBar pageDraw" role="group" aria-label="화면 마킹">
   ${each(tools,([id,icon,label])=>{const b=control('pen:'+id,icon,label,m.saving||id==='element'&&!m.targets.length,id===m.pen);return id==='erase'?'<span class="markExtra">'+b+'</span>':b})}
   <input type="color" value="${esc(m.ink)}" aria-label="표시 색상" data-page-ink>
   ${control('undo','Undo2','실행 취소',!m.history.length)}<span class="markExtra">${control('redo','Redo2','다시 실행',!m.redo.length)+control('clear','Trash2','모두 지우기',!m.strokes.length)}
    ${newTab?control('list','Plus','새 탭',m.saving):''}</span>
   ${btn('page:more',ic('Ellipsis',15),'flatIc markMore','마킹 메뉴','aria-haspopup="menu" aria-expanded="false"')}
   <div class="row end">${btn('page:cancel','취소','flatBtn','화면 마킹 취소',m.saving?'disabled':'')}
    ${btn('page:attach',(m.saving?'추가 중':'첨부'),'primary act',recipient+' 초안에 첨부',m.saving?'disabled':'')}</div></div>`
 }
 function zoomBar(m){
  return control('smaller','Minus','축소',!m.zoom)+
   btn('page:fit',m.zoom?m.zoom*100+'%':'맞춤','pageZoom','화면에 맞춤')+
   control('larger','Plus','확대',m.zoom>=4)
 }
 function zoom(t,op){
  const m=t.mark,box=viewport(t).querySelector('.markFrame'),c=box.querySelector('canvas');
  const center=()=>[box.scrollLeft+box.clientWidth/2,box.scrollTop+box.clientHeight/2];
  const [x,y]=center(),xr=x/box.scrollWidth,yr=y/box.scrollHeight;
  m.zoom=op==='larger'?Math.min(4,(m.zoom||.5)*2):op==='smaller'&&m.zoom>1?m.zoom/2:0;
  m.changed?.();
  box.classList.toggle('zoomed',!!m.zoom);
  c.style.width=m.zoom?m.viewport[0]*m.zoom+'px':'';
  box.scrollLeft=box.scrollWidth*xr-box.clientWidth/2;
  box.scrollTop=box.scrollHeight*yr-box.clientHeight/2;
  viewport(t).parentNode.querySelector('.pageZoomBar').innerHTML=zoomBar(m)
 }
 // Live pages use the same tab strip as WebViews. Keep receipts window-local.
 function remember(t){
  browserDrafts.track('local/'+t.key,t.id,t.mark,{connection:t.source.id,revision:t.source.revision,owner:t.source.owner,previewOrigin:t.source.previewOrigin})
 }
 function forget(t){
  browserDrafts.remove('local/'+t.key,t.id);t.mark=null
 }
 // Recover stills only, never a login or navigation. A live managed tab
 // restores in its original panel. Expired pages remain editable as stills.
 async function recover(k,rows,ticket){
  const scope='local/'+k,valid=()=>monitor===ticket&&key()===k&&toolSurface.live();
  const keys=await browserDrafts.keys(scope);
  if(!valid()||!keys?.length)return;
  const managed=keys.some(id=>id.startsWith('live-'));
  const session=cur().uid,repo=toolSurface.repo();
  const catalog=managed?await localHost().command('tools',{op:'pageView',action:'list',session,repo}):null;
  let newest,added=false;
  for(const id of keys){
   if(!valid())return;
   if(tabs.has(id)||id===selectedTab.get(k))continue;
   const row=await browserDrafts.get(scope,id);
   if(!row||!valid())continue;
   const p=row.previewOrigin?previewSite({owner:row.owner,id:row.connection,revision:row.revision,repo,previewOrigin:row.previewOrigin}):
    rows.find(p=>p.enabled&&p.ref.id===row.connection&&p.ref.revision===row.revision);
   if(!p||p.rules.capture==='deny'||row.owner&&row.owner!==p.ref.owner){
    browserDrafts.remove(scope,id);continue
   }
   const live=id.startsWith('live-');
   if(live&&!browserDrafts.allows(catalog.connections,row)){browserDrafts.remove(scope,id);continue}
   if(!live||!catalog.pages.some(page=>page.page===row.page)){
    const policy=live?{capture:'auto'}:await tools({...p.ref,action:'access'}).catch(()=>null);
    if(!policy||!valid())continue;
    if(policy.capture==='deny'){browserDrafts.remove(scope,id);continue}
    const mark=await browserDrafts.decode(scope,id,row);
    if(!valid())return;
    tabs.set(id,{id,key:k,session,name:p.name+' · 마킹',env:p.env,prod:p.prod,source:p.ref,policy,external:true,live,mark});
    added=true
   }
   if(!newest||row.time>newest.time)newest={id,time:row.time}
  }
  if(!valid())return;
  if(newest&&!selectedTab.has(k)){selectedTab.set(k,newest.id);added=true}
  if(added){watch();redraw()}
 }
 let monitor=0;
 function watchTabs(k,session,repo,tab,ticket){
  const rpc=data=>localHost().command('tools',{op:'pageView',session,repo,...data});
  queueMicrotask(async()=>{
   const strip=document.querySelector('[data-live-tabs]');
   const valid=()=>strip?.isConnected&&monitor===ticket&&key()===k&&toolSurface.live();
   if(!valid())return;
   const box=strip.closest('.pagePanel').querySelector('#peerBrowser');
   if(tab&&box){
    const closed=()=>{if(valid()){selectedTab.delete(k);redraw()}};
    peerBrowser.mount(box,{key:k,start:0,local:true,tab,host:remoteUI.machine(),name:remoteUI.machine(),browserAccess:true,closed,
     recipient:cur().name,attach:async data=>{
      const s=cur();
      if(!valid()||!agentOn(s)||canAskMain(s))throw Error('첨부할 작업 대화를 확인하세요.');
      if(shotRefs(s.refs).length>=4)throw Error('화면은 최대 4개까지 첨부할 수 있어요.');
      const {image}=await rpc({action:'attach',connection:data.connection,revision:data.revision,jpeg:data.jpeg,confirmed:true});
      const ref={browserImage:image,session,repo,icon:'Image',viewport:data.viewport,label:data.label};
      if(!valid()||s!==cur()||shotRefs(s.refs).length>=4||canAskMain(s)){discard([ref]);throw Error('대화가 바뀌어 첨부를 취소했어요.')}
      s.refs.push(ref);
      queueMicrotask(()=>{if(cur()===s){ui.mobileTool=false;ui.expanded=false;update();focusDraft()}})
     }},rpc)
   }
   async function refreshTabs(){
    if(!valid())return;
    if(!document.hidden)try{
     const {pages}=await rpc({action:'list'});
     if(!valid())return;
     const html=each(pages,p=>'<div class="row pageTab'+selected(p.page===tab)+'">'+
      btn('page:live:'+p.page,ic('Globe',13)+'<span class="cut">'+esc(p.name)+(p.offered?' · 입력 대기':'')+'</span>',
       'grow',p.name+' · '+remoteUI.machine(),'aria-pressed="'+(tab===p.page)+'"')+'</div>');
     if(strip.rendered!==html){strip.innerHTML=html;strip.rendered=html}
    }catch{if(valid())strip.replaceChildren();strip.rendered=null}
    if(valid())setTimeout(refreshTabs,1600)
   }
   refreshTabs()
  })
 }
 function panel(rows,localPicker){
  const pages=[...tabs.values()].filter(t=>t.key===key()&&!t.closed);
  const t=current(),id=t?.id;
  const activeId=selectedTab.get(key()),tab=!t&&activeId?.startsWith('live-')?activeId.slice(5):null;
  const ticket=++monitor;
  if(!localPicker&&toolSurface.repo()&&toolSurface.catalogState?.(toolSurface.repo())==='ready')
   recover(key(),rows,ticket).catch(e=>{if(ticket===monitor)toast(String(e))});

  if(!localPicker&&toolSurface.repo())watchTabs(key(),cur().uid,toolSurface.repo(),tab,ticket);
  const strip=`<div class="row pageTabStrip"><div class="row pageTabs grow"><div style="display:contents" data-live-tabs></div>${!t&&!tab?'<span class="row pageTab selected">'+ic('Globe',13)+' 새 탭</span>':''}${each(pages,p=>`<div class="row pageTab${selected(p===t)}">
    ${btn('page:select:'+p.id,ic(p.mark?'PenLine':'Globe',13)+'<span class="cut">'+esc(p.name)+'</span>','grow',p.name,'aria-pressed="'+(p===t)+'"')}
    ${control('close:'+p.id,'X',p.name+' 탭 닫기')}</div>`)}</div>${tab?control('list','Plus','새 탭'):''}
    </div>`;
  if(localPicker&&!t)return pages.length?'<div class="pagePanel col" data-device-browser>'+strip+localPicker+'</div>':localPicker;
  if(tab)return '<div class="pagePanel col" data-service="browser">'+strip+'<div id="peerBrowser" class="col" role="region" aria-label="브라우저"></div></div>';
  if(!t)return '<div class="pagePanel col" data-service="browser">'+strip+'<div class="scroll">'+picker(rows)+'</div></div>';
  const buttons=control('back','ChevronLeft','뒤로',!t.back)+control('forward','ChevronRight','앞으로',!t.forward)+control('reload','RefreshCw','새로고침');
  return `<div class="pagePanel col" ${t.device?'id="peerBrowser" data-device-browser':'data-service="browser"'}>
    ${strip}
    ${t.mark?drawing(t.mark,cur().name,true):`<div class="row pageBar">
     ${buttons}
     <input type="text" class="grow" data-page-url placeholder="경로 입력" spellcheck="false" autocomplete="off" aria-label="웹 주소 또는 경로" value="${esc(t.edit??t.url)}">
     <span data-page-status class="cut" role="status">${esc(status(t))}</span>
     ${t.prod||t.env!=='개발'?'<small class="pageEnv'+(t.prod?' gold':'')+'">'+esc(t.env)+'</small>':''}
     ${(t.device?'':control('capture','SquareMousePointer','화면에 표시해서 첨부',!t.ready||t.loading||t.busy||t.policy.capture==='deny'))+control('list','Plus','새 탭')+
      '<span class="loneClose">'+control('close:'+t.id,'X','탭 닫기')+'</span>'}
    </div>`}
    <div class="pageView" data-page-id="${id}">${t.mark?'<div class="markFrame'+(t.mark.zoom?' zoomed':'')+'"><canvas tabindex="0" aria-label="마킹할 화면"'+(t.mark.zoom?' style="width:'+t.mark.viewport[0]*t.mark.zoom+'px"':'')+'></canvas></div>':'<span class="small">페이지 여는 중…</span>'}</div>
    ${t.mark?`<div class="row pageStatus small">${t.env!=='개발'?'<span class="cut'+(t.prod?' gold':'')+'">'+esc(t.env)+'</span>':''}
     <span data-page-status class="cut" role="status">${esc(status(t))}</span>
     <div role="group" aria-label="화면 배율" class="row pageZoomBar end">${zoomBar(t.mark)}</div></div>`:''}
   </div>`
 }
 function status(t){
  return t.mark?(t.mark.strokes.length?'마킹 '+t.mark.strokes.length+'개':'화면에 드래그해 표시하세요'):t.busy?'캡처 중…':t.loading?'로드 중…':!t.device&&t.policy.capture==='deny'?'캡처 제한':''
 }
 function redraw(){
  const el=$('[data-service="browser"]');
  const local=device()&&$('[data-device-browser],[data-linked-web]');
  if(local&&remoteUI.current())remoteUI.redrawBrowser();
  else if(local){peerBrowser.unmount();local.outerHTML=browserComputer.panel()}
  else if(el&&toolSurface.live())el.outerHTML=webPanel();
  schedule()
 }
 function refresh(t,info){
  if(info){
   if(info.url){
    t.url=info.url;
    if(t.policy.personal){
     const host=new URL(info.url).host;
     if(host!==t.name){
      t.name=host;
      const head=document.querySelector('[data-go="page:select:'+t.id+'"]');
      if(head){head.title=host;head.querySelector('.cut').textContent=host}
     }
    }
   }
   if(info.document>(t.document??-1)){t.document=info.document;report()}
   for(const k of ['back','forward','loading'])if(typeof info[k]==='boolean')t[k]=info[k]
  }
  if(!active(t))return;
  const el=viewport(t).parentNode;
  const off={back:!t.back,forward:!t.forward,capture:!t.ready||t.loading||t.busy||t.policy.capture==='deny',
   undo:!t.mark?.history.length,redo:!t.mark?.redo.length,clear:!t.mark?.strokes.length};
  for(const [name,value] of Object.entries(off)){
   const b=el.querySelector('[data-go="page:'+name+'"]');
   if(b)b.disabled=!!value
  }
  const input=el.querySelector('[data-page-url]');
  if(input&&t.edit==null&&input!==document.activeElement)input.value=t.url;
  const line=el.querySelector('[data-page-status]');
  if(line.textContent!==status(t))line.textContent=status(t)
 }
 // The host cannot see these tabs. It is told which are open and at which
 // document (a count), so that a reference to one does not outlast it.
 let telling=Promise.resolve();
 const report=()=>telling=telling.then(()=>localHost().command('tools',{op:'browser',action:'tabs',tabs:[...tabs.values()]
  .filter(t=>t.ready&&!t.external&&t.source&&!t.policy.personal&&!t.source.previewOrigin&&Number.isInteger(t.document))
  .map(t=>({tab:t.id,id:t.source.id,revision:t.source.revision,project:t.source.repo,document:t.document}))})).catch(()=>{});
 // Asks every tab first: one that is not on the screen may have moved too.
 async function settle(){
  await Promise.all([...tabs.values()].filter(t=>t.ready&&!t.closed&&!t.external).map(t=>native(t,'status').then(info=>refresh(t,info)).catch(()=>{delete t.document})));
  await report()
 }
 function close(t){
  if(!t||t.closed)return;
  t.closed=true;tabs.delete(t.id);
  if(t.ready)report();
  if(selectedTab.get(t.key)===t.id){
   const next=[...tabs.values()].reverse().find(p=>p.key===t.key);
   if(next)selectedTab.set(t.key,next.id);else selectedTab.delete(t.key)
  }
  if(t.mark)forget(t);
  if(t.ready)native(t,'close').catch(()=>{});
  if(!tabs.size){clearInterval(tick);tick=null;clearInterval(beat);beat=null}
 }
 function claimsSite(p,site){
  return !p.shortcut&&['http','https'].includes(p.driver)&&new URL(origin(p)).origin===site
 }
 // An address can become a managed site while its personal tab is open.
 function claimed(t,profiles){
  if(t.source.via)return false;
  const initial=t.source.previewOrigin;
  if(initial&&profiles.some(p=>claimsSite(p,initial)))return true;
  if(!t.policy.personal||!t.url)return false;
  const current=new URL(t.url).origin;
  return current!==new URL(t.policy.origin).origin&&profiles.some(p=>claimsSite(p,current))
 }
 function checkSources(repo,profiles){
  for(const t of tabs.values())if(t.source.repo===repo&&
   (claimed(t,profiles)||!t.source.previewOrigin&&!profiles.some(p=>same(p,t.source))))close(t)
 }
 function checkCatalog(catalog){
  const profiles=catalog.profiles.filter(p=>!p.shortcut).map(p=>p.profile);
  for(const t of tabs.values()){
   if(catalog.owner!==t.source.owner||claimed(t,profiles)||!t.source.previewOrigin&&
    !catalog.profiles.some(p=>p.id===t.source.id&&p.revision===t.source.revision&&p.profile.enabled&&p.profile.repos.includes(t.source.repo)))close(t)
  }
 }
 function checkRoots(roots){
  for(const t of tabs.values())if(!t.device&&!roots.some(r=>r.id===t.source.repo&&r.level>=2))close(t)
 }
 function bounds(el){
  const r=el.getBoundingClientRect(),d=window.devicePixelRatio||1;
  const x=Math.ceil(r.left*d),y=Math.ceil(r.top*d);
  if(r.width<20||r.height<20||r.left<0||r.top<0||r.right>innerWidth+1||r.bottom>innerHeight+1)return;
  return [x,y,Math.floor(r.right*d)-x,Math.floor(r.bottom*d)-y]
 }
 let shown,stamp,dirty=false,busy=false,observed,tick,beat,polling=false,started=false;
 const resize=new ResizeObserver(()=>schedule());
 // The native child sits above HTML. Never leave it above an overlay, another
 // session, a different pane, or a frozen snapshot. Serialize show/hide/resize
 // so a slow authorization reply cannot bring a previous tab back on top.
 async function sync(){
  if(busy)return;
  busy=true;
  try{
   while(dirty){
    dirty=false;
    for(const t of tabs.values())if(t.device?!browserComputer.hasPin(t.key):!state.sessions.some(s=>s.uid===t.session&&s.localId===t.source.repo))close(t);
    const t=current(),el=active(t)?viewport(t):null;
    if(observed!==el){
     resize.disconnect();observed=el;
     if(el){
      resize.observe(el);
      el.parentNode.querySelector('.pageTab.selected')?.scrollIntoView({block:'nearest',inline:'nearest'});
      if(t.mark)browserCanvas.mount(el.querySelector('canvas'),t.mark,()=>refresh(t))
     }
    }
    const obscured=el?.closest('.trayClosed')||dialog.open||ui.settingsPage||ui.popup||$('.skiffMenu')||document.body.classList.contains('dragTab')||document.hidden;
    const rect=el&&t.ready&&!t.mark&&!obscured&&bounds(el);
    if(shown&&(!rect||shown!==t)){
     const prev=shown;shown=null;stamp=null;
     if(!prev.closed)await native(prev,'hide').catch(()=>{});
     dirty=true;continue
    }
    if(!rect||stamp===rect.join(','))continue;
    try{
     const info=await native(t,shown?'resize':'show',{bounds:rect});
     if(t.closed)continue;
     stamp=rect.join(',');shown=t;refresh(t,info)
    }catch(e){
     close(t);redraw();toast(String(e))
    }
   }
  }finally{busy=false}
 }
 function schedule(){
  if(!dirty){dirty=true;queueMicrotask(sync)}
 }
 async function pollVisible(){
  const t=shown;
  if(!active(t)||t.mark||polling)return;
  polling=true;
  try{
   const info=await native(t,'status');
   if(valid(t)&&info.document>=(t.document??-1))refresh(t,info)
  }catch(e){if(valid(t)){close(t);redraw();toast(String(e))}}
  finally{polling=false}
 }
 function watch(){
  if(!started){
   started=true;
   const observer=new MutationObserver(()=>{if(tabs.size||shown||observed)schedule()});
   observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['open','hidden','style','class']});
   window.addEventListener('resize',schedule);
   window.addEventListener('scroll',schedule,true);
   document.addEventListener('visibilitychange',schedule);
   window.__TAURI__.event.listen('preview-state',({payload:p})=>{
    const t=tabs.get(p.tab);if(!t)return;
    if(p.blocked&&active(t))toast(t.source.via?'이 주소는 선택한 컴퓨터를 통해 열 수 없어요.':t.policy.personal?'이 주소는 직접 열 수 없어요. 등록한 사이트라면 연결 목록에서 열어 주세요.':'등록된 웹 연결 안에서만 이동할 수 있어요.');
    refresh(t,p);
    // Update the address and history on load, including after login redirects.
    // SPA URLs without a load event are still covered by the slow poll.
    if(p.loading===false&&t===shown)pollVisible()
   }).catch(()=>{})
  }
  // SPA pushState and native back/forward may change the address without a
  // load event. Poll only one visible view, without rerendering the toolbar.
  // The host forgets tabs of a window that is silent for 90 seconds.
  beat??=setInterval(settle,15000);
  tick??=setInterval(pollVisible,1250)
 }
 function ask(title,desc,button,apply){
  confirmChoice(title,desc,button,()=>{closeModal();apply().catch(e=>toast(String(e)))})
 }
 function previewSite(ref){
  return {ref,name:new URL(ref.previewOrigin).host,env:'개발',rules:{}}
 }
 async function openDevice(pin,url){
  if(!device()||device().key!==pin.key)return;
  const {owner}=await localHost().command('tools',{op:'catalog'});
  if(device()?.key!==pin.key)return;
  const ref={owner,repo:'@computer',id:crypto.randomUUID(),revision:0,previewOrigin:url.origin};
  if(pin.peer)Object.assign(ref,browserPeerRef(pin.peer,remoteUI.peers()[pin.peer]));
  try{return await open(ref.id,true,url.pathname+url.search+url.hash,previewSite(ref))}
  catch(e){
   // Opening the native child replaces the address picker. Its status area
   // may no longer exist by the time the other computer replies.
   if(device()?.key===pin.key)toast(String(e.message||e))
  }
 }
 async function open(id,nativeOnly=false,path="/",preview=null){
  const p=preview||toolSurface.entries('browser').find(p=>p.ref.id===id&&p.enabled);
  const local=preview?.ref.repo==='@computer';
  if(!p||(local?!device():!cur()?.uid))return;
  const session=local?device().id:cur().uid,owner=key();
  const sharedView=!nativeOnly&&p.actors&&p.rules.capture!=='deny'&&p.rules.inspect!=='deny';
  const grant=sharedView?{origin:origin(p),ask:false}:await tools({...p.ref,action:'access'});
  const fresh=()=>owner===key()&&(local?!!$('[data-linked-web] [data-web-address]'):
   toolSurface.live()&&!browserComputer.selected()&&
   (preview||toolSurface.entries('browser').some(a=>same(a,p.ref)))&&!!$('[data-service="browser"]'));
  if(!fresh()||dialog.open)return;
  const launch=async()=>{
   if(!fresh())return;
   if(sharedView){
    const repo=p.ref.repo,send=data=>localHost().command('tools',{op:'pageView',session,repo,...data});
    const {pages,connections}=await send({action:'list'});
    if(!fresh())return;
    const existing=pages.find(v=>v.connection===id&&v.actor==='user');
    if(existing&&path!=='/')throw Error('이미 열린 탭의 주소창에서 경로를 입력하세요.');
    if(existing){selectedTab.set(owner,'live-'+existing.page);return redraw()}
    const conn=connections.find(v=>v.connection===id&&v.revision===p.ref.revision);
    if(conn){
     const start=async()=>{
      if(!fresh())return;
      const v=await send({action:'open',connection:id,revision:conn.revision,path,confirmed:true});
      if(!fresh()){await send({action:'close',connection:id,revision:conn.revision,page:v.page,control:v.control,confirmed:true});return}
      peerBrowser.opened(owner,{...conn,...v,base:origin(p)});
      selectedTab.set(owner,'live-'+v.page);redraw()
     };
     if(conn.navigate==='deny')throw Error('페이지 이동이 제한된 연결입니다.');
     if(conn.navigate==='ask'&&!grant.ask)return ask('웹 연결 열기',p.name+' · '+remoteUI.machine()+' · '+p.env+' · '+grant.origin,'열기',start);
     return start()
    }
    throw Error('웹 연결의 조회 및 캡처 권한을 확인하세요.')
   }
   const t={id:crypto.randomUUID(),key:owner,session,device:local,name:p.name,env:p.env,prod:p.prod,source:p.ref,
    url:grant.origin,policy:grant,ready:false,loading:true};
   tabs.set(t.id,t);selectedTab.set(owner,t.id);watch();redraw();
   try{
    const rect=bounds(viewport(t));
    if(!rect)throw Error('브라우저 패널을 넓힌 뒤 다시 시도하세요.');
    const info=await native(t,'open',{bounds:rect,confirmed:grant.ask,url:new URL(path,grant.origin).href});
    if(t.closed){await native(t,'close');return}
    t.ready=true;refresh(t,info);report();schedule()
   }catch(e){close(t);redraw();throw e}
  };
  if(grant.ask&&grant.prompt!==false)return ask('브라우저 열기',remoteUI.machine()+' · '+p.env+' · '+new URL(grant.origin).host+
   '에서 이 탭을 닫을 때까지 입력과 제출을 허용할까요?','허용하고 열기',launch);
  return launch()
 }
 // User-selected, one-shot import. It never creates a native preview or
 // remembers the browser port, URL, title, or debugger target in the session.
 async function importTab(id){
  const p=toolSurface.entries('browser').find(p=>p.ref.id===id&&p.enabled);
  if(!p||!cur().uid)return;
  const t={id:crypto.randomUUID(),session:cur().uid,key:key(),name:p.name+' · 외부 탭',
   env:p.env,prod:p.prod,source:p.ref,external:true};
  t.policy=await tools({...p.ref,action:'access'});
  if(key()!==t.key||dialog.open)return;
  if(t.policy.capture==='deny')throw Error('이 연결은 캡처가 제한되어 있어요.');
  modal('browserImport','Chrome · Edge 탭 가져오기',
   '<p>'+esc(p.name+' · '+remoteUI.machine()+' · '+p.env+' · '+t.policy.origin)+'</p>'+
   '<p>별도 개발용 브라우저에서 직접 허용한 로컬 디버깅 포트를 입력하세요. 등록한 주소와 일치하는 탭만 표시합니다.</p>'+
   '<form class="row" id="externalPages"><label class="grow row">127.0.0.1 <input type="number" class="text grow" required min="1025" max="65535" placeholder="포트" aria-label="로컬 개발용 브라우저 포트"></label><button class="softBtn" type="submit">탭 목록 확인</button></form>'+
   '<div id="externalTargets" aria-live="polite"></div>'+
   '<p class="small">선택한 탭의 현재 화면 한 장만 가져옵니다. 이 탭에서 직접 클릭하거나 입력할 수는 없습니다.</p>');
  const form=$('#externalPages'),field=form.querySelector('input'),results=$('#externalTargets');
  const fresh=()=>form.isConnected&&dialog.open&&t.key===key()&&toolSurface.entries('browser').some(a=>same(a,t.source));
  field.focus();field.oninput=()=>results.replaceChildren();
  form.onsubmit=async e=>{
   e.preventDefault();e.stopPropagation();
   if(!fresh()||!form.reportValidity())return;
   const port=field.valueAsNumber;
   results.textContent='확인 중…';field.disabled=form.querySelector('button').disabled=true;
   try{
    const {pages}=await native(t,'tabList',{port,confirmed:true});
    if(!fresh())return;
    results.innerHTML=each(pages,(page,i)=>'<button type="button" class="menuItem">'+ic('Globe',16)+'<span class="grow cut">'+esc(page.title||p.name)+' · '+(i+1)+'</span><span>이 탭 캡처</span></button>')||'<p>해당 주소에서 열린 탭이 없어요.</p>';
    [...results.querySelectorAll('button')].forEach((b,i)=>{
     b.onclick=async()=>{
      if(!fresh()||field.valueAsNumber!==port||field.disabled)return;
      results.textContent='캡처 중…';field.disabled=form.querySelector('button').disabled=true;
      try{
       const frame=await native(t,'tabCapture',{port,target:pages[i].id,confirmed:true});
       if(!fresh())return;
       t.mark=await browserCanvas.frame(frame.png,null,[Math.round(frame.width),Math.round(frame.height)]);
       if(!fresh())return;
       if(tabs.size>=8)throw Error('열린 탭을 닫은 뒤 다시 시도하세요.');
       remember(t);tabs.set(t.id,t);selectedTab.set(t.key,t.id);closeModal();watch();redraw()
      }catch(e){results.textContent=String(e)}
      finally{field.disabled=form.querySelector('button').disabled=false}
     }
    })
   }catch(e){results.textContent=String(e)}
   finally{field.disabled=form.querySelector('button').disabled=false}
  }
 }
 async function capture(t){
  if(!active(t)||t.busy||t.mark)return;
  if(!t.ready||t.loading)return toast('페이지가 열린 뒤 다시 시도하세요.');
  if(t.policy.capture==='deny')return toast('이 연결은 캡처가 제한되어 있어요.');
  const take=async()=>{
   if(!active(t)||t.busy||t.mark)return;
   t.busy=true;refresh(t);
   try{
    // Dismissing a permission dialog schedules a re-show of the native page.
    if(shown!==t){schedule();await visible(t)}
    const frame=viewport(t).getBoundingClientRect();
    const {png,positions}=await native(t,'capture',{confirmed:t.policy.capture==='ask'});
    const mark=await browserCanvas.frame(png,positions,[Math.round(frame.width),Math.round(frame.height)]);
    if(active(t)){t.mark=mark;remember(t);redraw()}
   }finally{t.busy=false;refresh(t)}
  };
  if(t.policy.capture==='ask')return ask('화면 캡처',t.name+' · '+t.env+' · '+t.policy.origin+'의 현재 화면을 마킹합니다. 마킹 초안은 이 기기에 저장합니다.','캡처',take);
  return take()
 }
 async function visible(t){
  const until=Date.now()+4000;
  while(shown!==t&&active(t)&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,25));
  if(!active(t)||shown!==t)throw Error('브라우저 화면이 보일 때 다시 시도하세요.')
 }
 async function attach(t){
  const m=t.mark,s=cur();
  if(!m||m.saving)return;
  if(!agentOn(s)||canAskMain(s))return toast('이 화면은 에이전트 작업 대화에 첨부할 수 있어요. 진행 중 질문에는 텍스트만 보낼 수 있습니다.');
  if(shotRefs(s.refs).length>=4)return toast('한 메시지에 화면을 4개까지 첨부할 수 있어요.');
  const recipient=()=>active(t)&&s===cur()&&t.mark===m&&agentOn(s)&&shotRefs(s.refs).length<4;
  m.saving=true;redraw();
  try{
   const jpeg=browserCanvas.jpeg(m);
   const {image}=t.live?await localHost().command('tools',{op:'pageView',session:s.uid,repo:t.source.repo,
    action:'attach',connection:t.source.id,revision:t.source.revision,jpeg,confirmed:true}):
    await tools({...t.source,action:'attach',session:s.uid,jpeg,confirmed:t.policy.capture==='ask'});
   if(!recipient()){
    discard([{browserImage:image,session:s.uid,repo:t.source.repo}]);
    return toast('화면이나 수신자가 바뀌어 첨부를 취소했어요.')
   }
   s.refs.push({browserImage:image,session:s.uid,repo:t.source.repo,icon:'Image',
    viewport:m.viewport,label:t.name+' · '+(m.strokes.length?'마킹 '+m.strokes.length+'개':'화면 캡처')});
   forget(t);if(t.external)close(t);
   ui.mobileTool=false;ui.expanded=false;update();focusDraft()
  }finally{m.saving=false;if(t.mark===m&&active(t))redraw()}
 }
 function discard(refs){
  const images=refs?.filter(r=>r?.browserImage);
  if(!images?.length||!desktop.enabled||desktop.child)return;
  // Remove only explicitly discarded, unreferenced composites after the
  // document/queue write. The host checks its own saved copies too.
  setTimeout(async()=>{
   try{
    await save();await hostStore.flush();
    for(const r of images)await tools({action:'discard',session:r.session,repo:r.repo,image:r.browserImage})
   }catch{ /* A retained copy is safer than dropping an unsynced image. */ }
  },0)
 }
 async function preview(r){
  const s=cur();
  if(!r||r.session!==s.uid||!toolSurface.live())return toast('원래 대화에서 열어 주세요.');
  try{
   const {jpeg}=await tools({action:'image',session:s.uid,repo:r.repo,image:r.browserImage});
   if(s===cur()&&!dialog.open&&toolSurface.live())modal('preview',esc(r.label),
    '<img class="imagePreview browserPreview" src="data:image/jpeg;base64,'+jpeg+'" alt="'+esc(r.label)+'">'+
    (r.viewport?'<small class="muted">캡처한 화면 · '+esc(r.viewport.join(' × '))+'</small>':''),true)
  }catch(e){toast(String(e))}
 }
 async function command(op,arg){
  const t=current();
  if(op==='live'){selectedTab.set(key(),'live-'+arg);return redraw()}
  if(op==='list'){selectedTab.set(key(),'');return redraw()}
  if(op==='open'||op==='preview')return open(arg,op==='preview');
  if(op==='import')return importTab(arg);
  if(op==='select'||op==='close'){
   const page=tabs.get(arg);if(!valid(page))return;
   if(op==='select')selectedTab.set(key(),arg);
   else if(page.mark)return ask('탭 닫기','대화에 첨부하지 않은 마킹이 사라집니다.','닫기',async()=>{close(page);redraw()});
   else close(page);
   return redraw()
  }
  if(op==='mark'){
   ui.webExample=null;
   // A collapsed browser still has a viewport. Reveal the existing tab
   // before asking the native view (or the paired renderer) for its frame.
   const reveal=!!$('.pair.trayClosed');
   if(reveal)tool(2);
   const pen=$('#peerBrowser [data-web="mark"]');
   if(pen)return pen.click();
   if(!reveal&&!active(t))tool(2);
   if(t&&!t.mark)return capture(t);
   return
  }
  if(!active(t))return;
  if(t.mark){
   if(t.mark.saving)return;
   if(op==='attach')return attach(t);
   if(['smaller','larger','fit'].includes(op))return zoom(t,op);
   if(op==='cancel'){forget(t);if(t.external)close(t);return redraw()}
   browserCanvas.change(t.mark,op,arg);
   if(op==='pen'){
    for(const b of viewport(t).parentNode.querySelectorAll('[data-go^="page:pen:"]')){
     const pressed=b.dataset.go==='page:pen:'+t.mark.pen;
     b.classList.toggle('selected',pressed);b.setAttribute('aria-pressed',String(pressed))
    }
    return
   }
   browserCanvas.paint(viewport(t).querySelector('canvas'),t.mark);refresh(t);
   return
  }
  if(op==='capture')return capture(t);
  if(!['navigate','reload','back','forward'].includes(op))return;
  let opts={};
  if(op==='navigate'){
   const text=arg.trim();
   const relative=/^[^.:/?#]+(?:[/?#]|$)/.test(text)&&!/^localhost(?:[/?#]|$)/i.test(text);
   const u=relative?new URL(text,t.url):webLocation(text,t.url).url;
   if(!t.device&&u.origin!==new URL(t.policy.origin).origin&&(!t.policy.personal||toolSurface.entries('browser').some(p=>claimsSite(p,u.origin)))){
    delete t.edit;
    const field=viewport(t).parentElement.querySelector('[data-page-url]');
    if(field)field.value=t.url;
    return visit(text)
   }
   opts.url=u.href
  }
  delete t.edit;
  refresh(t,await native(t,op,opts))
 }
 async function visit(text){
  const repo=toolSurface.repo(),owner=key(),rows=toolSurface.entries('browser');
  const named=rows.filter(p=>p.name===text);
  if(named.length===1&&named[0].enabled)return open(named[0].ref.id);
  if(named.length)throw Error('연결 목록에서 사용할 항목을 선택하세요.');
  const {url,path,implicit}=webLocation(text);
  const matches=rows.filter(p=>!p.shortcut).filter(p=>{
   const candidate=implicit?new URL(p.driver+'://'+text):url;
   return new URL(origin(p)).origin===candidate.origin
  });
  if(matches.length){
   const active=matches.filter(p=>p.enabled);
   if(active.length!==1)throw Error(active.length?'같은 주소의 연결이 여러 개예요. 목록에서 선택하세요.':'사용 중지된 웹 연결입니다.');
   return open(active[0].ref.id,false,path)
  }
  if(!repo||!owner||!toolSurface.live())return;
  const data=await localHost().command('tools',{op:'catalog'});
  if(key()!==owner||toolSurface.repo()!==repo||browserComputer.selected()||dialog.open)return;
  const ref={owner:data.owner,repo,id:crypto.randomUUID(),revision:0,previewOrigin:url.origin};
  return open(ref.id,true,path,previewSite(ref))
 }
 const action=(...args)=>command(...args).catch(e=>toast(String(e)));
 dialog.addEventListener('close',()=>{
  if(!dialog.open&&dialog.querySelector('.browserPreview'))dialog.replaceChildren()
 });
 document.addEventListener('input',e=>{
  const t=current();
  if(!t||!e.target.closest('.pagePanel'))return;
  if(e.target.hasAttribute('data-page-url'))t.edit=e.target.value;
  if(e.target.hasAttribute('data-page-ink')&&t.mark){t.mark.ink=ui.ink=e.target.value;t.mark.changed?.()}
 });
 document.addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229||dialog.open)return;
  if(e.target.matches('[data-new-address]')&&['Enter','Escape'].includes(e.key)){
   e.preventDefault();e.stopPropagation();
   if(e.key==='Escape'){e.target.value='';return}
   if(!e.repeat)visit(e.target.value.trim()).catch(err=>toast(String(err)));return
  }
  const t=current();if(!active(t))return;
  if(e.target.matches('[data-page-url]')&&['Enter','Escape'].includes(e.key)){
   e.preventDefault();e.stopPropagation();
   if(e.repeat)return;
   if(e.key==='Enter')action('navigate',e.target.value);
   else{delete t.edit;e.target.value=t.url}
   e.target.blur()
  }
  if(t.mark&&e.target.closest('.pagePanel')&&(e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='z'){
   e.preventDefault();e.stopPropagation();action(e.shiftKey?'redo':'undo')
  }
 },true);
 // Tabs that are open for this conversation, to name one of them. It is not
 // selected, loaded or captured by that.
 function openTabs(){
  const at=key();
  return at?[...tabs.values()].filter(t=>t.key===at&&!t.closed&&!t.mark&&!t.loading&&!t.external&&t.source&&!t.policy.personal&&!t.source.previewOrigin).map(t=>({id:t.id,name:t.name,env:t.env,source:t.source,document:t.document})):[]
 }
 return {openDevice,device,openTabs,settle,rememberAddress,syncView:schedule,panel,drawing,action,preview,discard,checkSources,checkCatalog,checkRoots}
})();

// Session-local pin. Never copy the viewer's grant or the host's cookies to another session.
const browserComputer=(()=>{
 // null: this conversation was put back on its own computer.
 const pins=new Map();
 const source=()=>remoteUI.current()?.key||cur()?.uid;
 const pinKey=kind=>JSON.stringify([source(),kind]);
 const titles={browser:'브라우저',shell:'터미널',sql:'DB'};
 // Which computer a project keeps using for a tool, only when asked to. Nothing
 // but the computer is remembered: each conversation gets an access id, tabs and
 // approvals of its own.
 const keptStorage='skiff.view.toolComputer.'+storageKey,kept=new Map();
 try{
  for(const [key,v] of Object.entries(JSON.parse(localStorage.getItem(keptStorage))||{}))
   if(typeof v?.peer==='string')kept.set(key,{peer:v.peer,name:String(v.name||'')})
 }catch{}
 function saveKept(){
  try{localStorage.setItem(keptStorage,JSON.stringify(Object.fromEntries(kept)))}catch{}
 }
 function keepKey(kind){
  const r=remoteUI.current(),g=r?null:projectFor(cur());
  const scope=r?r.scope:g&&'p:'+g.id;
  return scope?.startsWith('p:')?JSON.stringify([r?.peer||'',scope,kind]):null
 }
 function devicePin(kind,peer,host){
  const id='@computer:'+crypto.randomUUID();
  return {id,key:peer+'/'+id,peer,host,name:'기기 연결',independent:true,borrowed:true,start:0,tool:kind,directTools:true,browserAccess:true}
 }
 // A computer that is gone stays selected. Another one never takes its place.
 function selected(kind='browser'){
  const at=pinKey(kind),own=pins.get(at);
  if(own===null)return;
  if(own&&!own.project)return own;
  const key=kept.size&&!desktop.child&&titles[kind]?keepKey(kind):null,want=key&&kept.get(key);
  if(!want){pins.delete(at);return}
  if(own?.peer===want.peer)return own;
  const pin={...devicePin(kind,want.peer,want.name),project:true};
  pins.set(at,pin);return pin
 }
 function devices(){
  return [['',remoteUI.machine()],...Object.entries(remoteUI.peers()).map(([id,p])=>[id,p.name])]
 }
 // A user asked to see an actual page. Follow its id once in that conversation
 // only. Never save this as a project preference or fall back to a local URL.
 const followed=new Map();
 function pagePin(hint,room){
  const {target,tab}=hint||{};
  if(typeof tab!=='string'||!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(tab)||!target)return false;
  const peer=target==='project'?room?.peer||'':target==='viewer'?'':target;
  const entry=devices().find(([id])=>id===peer);
  if(!entry)return false;
  const id='@computer:'+tab;
  return {...devicePin('browser',peer,entry[1]),id,key:peer+'/'+id,tab,follow:true}
 }
 function follow(hint,room){
  if(!source()||desktop.child||room&&(!room.browserAccess||room!==remoteUI.current()))return false;
  const at=pinKey('browser');
  if(followed.get(at)===hint?.tab)return false;
  const pin=pagePin(hint,room);
  if(!pin)return false;
  pins.set(at,pin);
  followed.set(at,pin.tab);
  return true
 }
 async function showLocal(session){
  const hint=await localHost().command('tools',{op:'browserPanel',session:session.uid});
  if(!hint||cur()!==session||remoteUI.current()||ui.botPage||ui.settingsPage||dialog.open)return;
  if(follow(hint,null))tool(2,true)
 }
 function choices(kind='browser'){
  const active=remoteUI.current();
  const model=explorerModel(),group=active?model.forRoom(active):model.forLocal(projectFor(cur())?.id);
  return (group?.rooms||[]).filter(r=>r.peer&&!r.parent&&!r.blocked&&!r.plan&&!r.limited&&!r.worktree&&
   (kind==='browser'?r.browserAccess&&remoteUI.keyOf(r)!==active?.key:
    r.directTools&&r.session&&!(active?.peer===r.peer&&active.target===r.target)))
 }
 function resolve(pin){
  if(!pin)return;
  if(pin.independent){
   const entry=devices().find(([peer])=>peer===pin.peer);
   if(entry){pin.host=entry[1];return pin}
   return
  }
  const r=choices(pin.tool).find(r=>remoteUI.keyOf(r)===pin.key&&(pin.tool!=='browser'||r.browserGeneration===pin.generation));
  if(r)pin.host=r.host;
  return r
 }
 function button(host,offline,kind='browser',peer='',synced=''){
  const pin=selected(kind);
  return toolPlace({host:pin?(resolve(pin)||pin).host:host,offline:pin?!resolve(pin):offline,peer:pin?pin.peer||'':peer,synced:pin?'':synced,
   network:kind==='browser'&&!desktop.child&&!!(pin?pin.peer:peer)&&!pin?.follow,
   go:desktop.child?'':'webComputer:choose'+(kind==='browser'?'':':'+kind)})
 }
 function action(op){
  const [cmd,kind='browser',peer='']=op.split(':');
  const pin=selected(kind),active=remoteUI.current(),rows=choices(kind);
  // The computer the conversation runs on. It needs no keeping.
  const home=active?.peer||'',project=keepKey(kind);
  if(cmd==='choose'){
   const name=active?.host||remoteUI.machine();
   // Browser tabs belong to a conversation. For one-shot SQL and shell
   // actions show each authorized checkout once, preserving its exact grant.
   const web=kind==='browser',byTarget=new Map();
   if(!web)for(const r of rows){
    const key=JSON.stringify([r.peer,r.scope,r.target]);
    if(!byTarget.has(key)||remoteUI.keyOf(r)===pin?.key)byTarget.set(key,r)
   }
   const linked=web?rows:[...byTarget.values()];
   const row=(go,id,host,notes,on)=>btn('webComputer:'+go,ic(id?'Server':'Monitor')+computerLabel(id,host)+
    '<span class="cut small">'+esc([...(id?[]:['이 기기']),...notes,remoteUI.offline(id)?'연결 끊김':''].filter(Boolean).join(' · '))+'</span>'+
    (on?ic('Check',13,'end'):''),'treeItem','',on?'aria-current="true"':'');
   const all=devices(),other=all.filter(([id])=>id!==home);
   const stay=project&&kept.get(project),known=stay&&all.find(([id])=>id===stay.peer);
   const device=([id,host])=>row('device:'+kind+':'+id,id,host,stay?.peer===id?['프로젝트 고정']:[],pin?.peer===id);
   const anchor=$('[data-go="webComputer:choose'+(web?'':':'+kind)+'"]')||$('.work [data-go="toolMore"]')||$('#peerTools .toolMachine')||$('.work .toolMachine');
   return skiffMenus.devicePicker(anchor,web?'브라우저 네트워크':titles[kind]+' 실행 컴퓨터',
    row('default:'+kind,home,name,home?['대화 기기']:[],!pin||pin.peer===home)+
    each(other,device)+
    // Keep access to a particular checkout or already-open agent page.
    // Personal browsing never requires choosing one of these.
    (linked.length?'<details'+(pin&&!pin.independent?' open':'')+'><summary>'+ic('ChevronRight',13,'caret')+(web?'다른 대화의 탭':'다른 작업 폴더')+'</summary>'+
    each(linked,r=>row((web?'':'checkout:'+kind+':')+encodeURIComponent(remoteUI.keyOf(r)),r.peer,r.host,web?[r.repo,r.name]:[r.repo||r.name],pin?.key===remoteUI.keyOf(r)))+
    '</details>':'')+
    (stay?(known?'':'<div class="setting gold">프로젝트 고정 · '+computerLabel(stay.peer,stay.name||'알 수 없는 컴퓨터')+' · 연결 해제됨</div>')+
     btn('webComputer:release:'+kind,ic('Pin',13)+'프로젝트 고정 해제','treeItem'):'')+
    (project&&pin&&pin.peer!==home&&stay?.peer!==pin.peer&&resolve(pin)?
     btn('webComputer:keep:'+kind,ic('Pin',13)+'이 프로젝트에서 계속 사용','treeItem'):''))
  }
  if(cmd==='keep'||cmd==='release'){
   if(!project)return;
   if(cmd==='keep'){
    if(!pin||pin.peer===home||!resolve(pin))return toast('이 컴퓨터의 공유 상태가 바뀌었습니다.');
    kept.set(project,{peer:pin.peer,name:pin.host})
   }else{
    kept.delete(project);
    // What is on the screen does not move to another computer by this.
    if(pin)delete pin.project
   }
   saveKept();action('choose:'+kind);
   $('[data-go="webComputer:'+(cmd==='keep'?'release':'keep')+':'+kind+'"]',$('.devicePicker')||document)?.focus();return
  }
  if(op==='chat'){
   const r=pin&&resolve(pin);
   if(!r)return toast('대화 공유 상태를 확인하세요.');
   pins.delete(pinKey(kind));return remoteUI.view({...r,tool:'browser'})
  }
  if(cmd==='default')pins.set(pinKey(kind),null);
  else if(cmd==='device'){
   const entry=devices().find(([id])=>id===peer);
   if(!entry||!titles[kind])return;
   if(!pin?.independent||pin.peer!==peer)pins.set(pinKey(kind),devicePin(kind,peer,entry[1]));
   else delete pin.project
  }
  else{
   const r=rows.find(x=>remoteUI.keyOf(x)===decodeURIComponent(cmd==='checkout'?peer:op));
   if(!r)return toast('이 컴퓨터의 공유 상태가 바뀌었습니다.');
   pins.set(pinKey(kind),{key:remoteUI.keyOf(r),host:r.host,generation:r.browserGeneration,
    tool:kind,borrowed:true,peer:r.peer,id:r.id,start:r.start,repo:r.repo,directTools:r.directTools})
  }
  closeModal();render();liveBrowser.syncView()
 }
 function panel(kind='browser'){
  const pin=selected(kind),from=source(),r=resolve(pin);
  if(!r)return '<div class="pad gold" data-computer-gone="'+kind+'">기기 연결이 해제되었습니다. 실행 컴퓨터를 선택하세요.</div>';
  if(kind!=='browser'){
   queueMicrotask(()=>{
    const box=$('[data-computer-tool="'+kind+'"]');
    if(!box||source()!==from||pin!==selected(kind)||!resolve(pin))return;
    if(pin.form?.querySelector('textarea'))remoteUI.restoreDirect(box,pin.form,pin);
    else {pin.form=box;remoteUI.mountDirect(pin,box)}
   });
   return '<div class="scroll pad" data-computer-tool="'+kind+'"></div>'
  }
  const room={...r,key:pin.key,borrowed:true,attach:null};
  if(liveBrowser.device()===pin)room.nativeUrl=url=>liveBrowser.openDevice(pin,url);
  queueMicrotask(()=>{
   const box=$('[data-linked-web]');
   if(!box||source()!==from||pin!==selected()||!resolve(pin))return;
   peerBrowser.mount(box,room,args=>{
    if(!box.isConnected||source()!==from||pin!==selected()||!resolve(pin))throw Error('브라우저 연결이 바뀌었습니다.');
    return remoteUI.rpc(room.peer,{op:'browser',session:room.id,start:room.start,browserGeneration:room.browserGeneration,...args})
   })
  });
  const picker=(r.independent?'':'<div class="row pageBar"><span class="grow cut">'+esc(r.repo||r.name)+'</span>'+btn('webComputer:chat',computerLabel(r.peer,r.host)+' 대화 열기 '+ic('ArrowUpRight',12),'flatBtn')+'</div>')+'<div id="peerBrowser" data-linked-web class="col" role="region" aria-label="다른 컴퓨터의 브라우저"></div>';
  return room.nativeUrl?liveBrowser.panel([],picker):picker
 }
 function renamed(peer,name){
  for(const item of pins.values())if(item?.peer===peer)item.host=name;
  let changed=false;
  for(const item of kept.values())if(item.peer===peer&&item.name!==name){item.name=name;changed=true}
  if(changed)saveKept();
  peerBrowser.renamed(peer,name);
  for(const el of $$('.toolMachine'))if(el.dataset.peer===peer)patchLiveContent(el,toolMachine(name,'offline' in el.dataset,peer))
 }
 function reconcile(){
  const pin=selected();
  for(const item of pins.values())if(item?.peer&&(!remoteUI.peers()[item.peer]||
   (!item.independent&&!remoteUI.rooms().some(r=>remoteUI.keyOf(r)===item.key&&(item.tool==='browser'?r.browserAccess:r.directTools))))){
   item.form=null;item.toolDrafts?.clear()
  }
  const box=$('[data-computer-tool]'),direct=box&&selected(box.dataset.computerTool);
  // After a restart the kept computer is known only once the pairings are read.
  const gone=$('[data-computer-gone]'),back=gone&&selected(gone.dataset.computerGone);
  if((pin&&$('[data-linked-web]')&&!resolve(pin))||(direct&&!resolve(direct))||(back&&resolve(back))){peerBrowser.unmount();render()}
 }
 const hasPin=key=>[...pins.values()].some(pin=>pin?.key===key)||
  remoteUI.rooms().some(r=>r.peer&&r.browserAccess&&remoteUI.keyOf(r)===key);
 return {selected,button,action,panel,reconcile,renamed,follow,pagePin,showLocal,hasPin}
})();
