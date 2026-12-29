'use strict';
// Settings are a view of this window: a tab in the strip, with the categories
// where the explorer is. The open conversation stays mounted underneath, so a
// running turn, an unsent draft and open terminals are never rebuilt for it.
const settingsBox=$('#settings');
const settingsFolds=new Map();
let settingsFrom=null;
const settingsTab=()=>ui.settingsPage?
 viewTab('settings:'+ui.settings,breadcrumb('Skiff')+'<span>설정</span>',true,'설정',{cls:'settingsTab',close:ib('closeSettings','X','설정 닫기','flatIc',13)}):'';
const setLine=(title,control,cls='',tag='div')=>'<'+tag+' class="setLine row '+cls+'"><span class="grow">'+title+'</span>'+control+'</'+tag+'>';
const setGroup=(title,lines)=>'<section class="setGroup">'+(title?'<h3>'+title+'</h3>':'')+'<div class="setRows">'+lines+'</div></section>';
const setMore=(id,title,lines)=>'<details class="setMore" data-part="'+id+'"'+(settingsFolds.get(id)?' open':'')+'><summary>'+ic('ChevronRight',14)+title+'</summary>'+lines+'</details>';
const setSwitch=(attrs,on,name)=>'<input type="checkbox" role="switch" class="setSwitch" '+attrs+' aria-label="'+esc(name)+'"'+(on?' checked':'')+'>';
const setToggle=(title,attrs,on)=>setLine(title,setSwitch(attrs,on,title),'','label');
const setChoice=(title,key,values,index)=>setLine(title,'<select class="setPick" data-select="'+esc(key)+'" aria-label="'+esc(title)+'">'+options(values,index)+'</select>','','label');

const themeSteps={size:[12,19,1],radius:[0,18,1],opacity:[70,100,5]};
function themeStep(key,dir){
 const [min,max,step]=themeSteps[key]||[];
 if(!step)return;
 const v=state.theme[key];
 state.theme[key]=clamp(dir>0?Math.floor(v/step)*step+step:Math.ceil(v/step)*step-step,min,max)
}
const themeFonts=['기본','맑은 고딕','돋움','Consolas'],densities=['좁게','보통','여유롭게'];
const permissionValues=['Auto','Ask','Deny'],permissionNames=['자동','승인 요청','차단'];
const keyGroups=[
 ['이동',['search','commands','inbox','nextAttention','parent']],
 ['작업',['new','term','mark','expandTool']]
];
function lookPage(){
 const t=state.theme;
 const step=(title,key,unit='')=>{
  const [min,max]=themeSteps[key],b=(d,icon,name,end)=>btn('themeStep:'+key+':'+d,ic(icon,14),'',title+' '+name,'aria-disabled="'+end+'"');
  return setLine(title,'<span class="setStep row" role="group" aria-label="'+title+'">'+b(-1,'Minus','줄이기',t[key]<=min)+
   '<output>'+t[key]+unit+'</output>'+b(1,'Plus','늘리기',t[key]>=max)+'</span>')
 };
 const ids=[neutralId,...accents.map((_,i)=>i+slateId).filter(i=>i!==neutralId),...themes.slice(0,slateId).map((_,i)=>i)];
 ids.sort((a,b)=>(themes[a][1]==='light')-(themes[b][1]==='light'));
 const swatches='<div class="themeGrid">'+each(ids,i=>{
  const c=themes[i][2].split(' '),on=t.id===i;
  return btn('color:'+i,'<i aria-hidden="true" style="--t0:#'+c[0]+';--t1:#'+c[1]+';--t3:#'+c[6]+'"></i><span class="cut">'+themes[i][0]+'</span>'+(on?ic('Check',14,'end'):''),on?'selected':'','','aria-pressed="'+on+'"')
 })+'</div>';
 const accent='<span class="row">'+(t.accent?ib('autoColor','RotateCcw','테마 기본 강조색으로','setIcon',14):'')+
  '<label class="setPick setColor row"><i aria-hidden="true"></i><span>'+(t.accent?esc(t.accent.toUpperCase()):'테마 기본')+'</span>'+
  '<input type="color" aria-label="강조색" value="'+(t.accent||'#'+themes[t.id][2].split(' ')[6])+'" data-theme="accent"></label></span>';
 const editor=editors.setting();
 return swatches+
  setGroup('',setChoice('글꼴','font',themeFonts,themeFonts.indexOf(t.font))+step('대화 글자 크기','size')+
   setChoice('화면 밀도','density',densities,densities.indexOf(t.density))+
   setChoice('패널 사이','appearance',['붙이기','띄우기'],+(state.appearance==='Tiled'))+
   setLine('강조색<small id="accentHelp" role="status"></small>',accent)+editor)+
  setGroup('패널 효과',step('모서리','radius')+step('불투명도','opacity','%')+
   setToggle('블러','data-theme="blur"',t.blur)+setToggle('배경 효과','data-theme="bg"',t.bg)+
   (t.id===auroraId?setToggle('사이드바 풍경','data-theme="scenery"',t.scenery):''))+
  setMore('themes','내 테마',each(state.custom,(x,i)=>setLine('<span class="cut">'+esc(x.name)+'</span>',
    ib('delTheme:'+i,'Trash2',x.name+' 삭제','setIcon',14)+btn('custom:'+i,'적용','setPick',x.name+' 적용')))+
   setLine('현재 모양 저장',btn('themeName','저장…','setPick','현재 모양 저장'))+
   setLine('이미지에서 색 가져오기',btn('extract','이미지 선택…','setPick'))+
   setLine('테마 파일',btn('import','가져오기…','setPick','테마 파일 가져오기')+btn('export','내보내기…','setPick','테마 파일 내보내기'))+
   setLine('모양 초기화',btn('resetTheme','초기화…','setPick','모양 초기화')))
}
function keysPage(){
 const line=k=>{
  const on=ui.record===k,v=state.keys[k];
  return setLine(keyNames[k],(v!==defaultKeys[k]&&!on?ib('keyReset:'+k,'RotateCcw',keyNames[k]+' 기본값 복원','setIcon',14):'')+
   btn('record:'+k,on?'키 입력 대기':esc(displayKey(v)),'setKey'+(on?' recording':'')+(v?'':' unset'),keyNames[k]+' · '+(on?'새 조합 입력 · Esc 취소 · Delete 해제':displayKey(v)),'aria-pressed="'+on+'"'),'keyLine')
 };
 const slots=Object.keys(keyNames).filter(k=>/^slot\d$/.test(k)),listed=new Set([...slots,...keyGroups.flatMap(g=>g[1])]);
 const rest=Object.keys(keyNames).filter(k=>!listed.has(k));
 return each(keyGroups,([name,keys],i)=>setGroup(name,each([...keys,...(i?rest:[])],line)+(i?'':
  setMore('slots','대화 1~9 바로 열기',each(slots,line)))))
}
function permsPage(){
 const sample=setLine('예시 연결',btn('links:all','관리…','setPick','예시 연결 관리'))+
  each(Object.entries(state.perms),([kind,profiles])=>each(Object.entries(profiles).filter(([id])=>profileOf(kind,id)),([id,values])=>
   setGroup(kind+' · '+esc(id),each(values,(v,i)=>setChoice(actions[kind][i],'perm:'+kind+':'+id+':'+i,permissionNames,permissionValues.indexOf(v))))))+
  setLine('환경별 기본값',btn('resetPerm','복원','setPick','환경별 기본 권한 복원'));
 return sample
}
const demoPage=()=>setGroup('',setLine('예시 대화와 설정<small>이 브라우저에 저장됩니다. 민감한 정보는 입력하지 마세요.</small>',btn('reset','초기화…','setPick','데모 초기화')));
// The numbers are part of saved shortcuts and links between screens; only the
// order on screen is free.
const settingsPages=()=>[
 [0,'모양','Palette',lookPage],[1,'단축키','Keyboard',keysPage],
 ...(notices.usable()?[[6,'알림','Bell',notices.view]]:[]),
 [4,'에이전트','Bot',agentSettings],
 ...(desktop.enabled&&!desktop.child?[
  [7,'컴퓨터','Monitor',()=>'<div id="computerPage" class="settingsDetail"></div>'],
  [2,'도구 연결','Cable',()=>'<div id="hostPage" class="settingsDetail"></div>']
 ]:[[2,'연결 권한','ShieldCheck',permsPage]]),
 ...(desktop.enabled?desktop.child?[]:[[5,'업데이트','Download',appUpdate.view]]:[[3,'데모','RotateCcw',demoPage]])
];
// The owning page unmounts its form (including unsaved secrets) on navigation.
function settingsDetail(tab,title,body){
 if(!settingsAt(tab))settings(tab);
 const slot=$('.settingsDetail',settingsBox);
 if(!slot)return;
 slot.innerHTML=(title?'<h3 tabindex="-1">'+title+'</h3>':'')+body;
 $('.settingsBody',settingsBox).scrollTop=0;
 slot.querySelector('h3')?.focus({preventScroll:true});
 return slot
}
// These links point to the existing editors, never a second editable copy.
function settingsLinks(){
 if(!nativeProjects())return '';
 const projects=projectCatalog(),bots=botPins.localRows();
 const link=(go,name)=>btn(go,'<span class="cut">'+esc(name)+'</span>','navRow',name+' 설정');
 return (projects.length?'<h3>프로젝트</h3>'+each(projects,g=>link('localEdit:'+g.id,g.name)):'')+
  (bots.length?'<h3>봇</h3>'+each(bots,i=>link('settingsBot:'+i,botName(i))):'')
}
function drawSettings(){
 const pages=settingsPages();
 // The desktop app has no demo page. Links to it lead to the example permissions.
 const page=pages.find(p=>p[0]===ui.settings)||pages.find(p=>p[0]===(ui.settings===3?2:0));
 const tab=ui.settings=page[0],old=$('.settingsBody',settingsBox),same=old?.dataset.panel===String(tab);
 if(same&&$('.settingsDetail',old))return placeSettings();
 if(old?.querySelector('#hostPage'))hostTools.reset();
 for(const el of $$('details[data-part]',settingsBox))settingsFolds.set(el.dataset.part,el.open);
 const active=document.activeElement,held=settingsBox.contains(active);
 const key=held&&['go','select','theme','notice'].find(k=>active.dataset[k]);
 const part=held&&active.matches('summary')&&active.parentElement.dataset.part;
 const provider=held&&same&&tab===4&&active.closest('.agentLine')?.dataset.provider;
 const at=key?'[data-'+key+'="'+CSS.escape(active.dataset[key])+'"]':part?'[data-part="'+part+'"]>summary':'';
 const y=same?old.scrollTop:0,navY=$('.settingsNav',settingsBox)?.scrollTop||0;
 settingsBox.innerHTML='<nav class="settingsNav" aria-label="설정 카테고리"><div class="panelTitle sideHead row"'+(desktop.enabled?' data-tauri-drag-region':'')+'><span class="wordmark skiffMark" role="img" aria-label="Skiff"></span></div>'+
  btn('closeSettings',ic('ArrowLeft',14)+'<span>돌아가기</span><kbd class="end">Esc</kbd>','navRow backFromSettings','이전 화면으로 돌아가기')+
  each(pages,([id,name,icon])=>btn('settings:'+id,ic(icon,15)+'<span>'+name+'</span>','navRow'+selected(id===tab),'',id===tab?'aria-current="page"':''))+settingsLinks()+'</nav>'+
  '<div class="settingsBody scroll" data-panel="'+tab+'"><div class="settingsPage"><h2>'+page[1]+'</h2>'+page[3]()+'</div></div>';
 const slot=$('.settingsDetail',settingsBox);
 if(slot)queueMicrotask(()=>{
  if(!slot.isConnected||slot.hasChildNodes())return;
  if(tab===7)remoteUI.open();
  if(tab===2)hostTools.action('list','all')
 });
 if($('#accentHelp'))paint();
 placeSettings();
 if(y)$('.settingsBody',settingsBox).scrollTop=y;
 if(navY)$('.settingsNav',settingsBox).scrollTop=navY;
 if(at){
  const target=$(at,settingsBox);
  const fallback=provider&&$('.agentLine[data-provider="'+CSS.escape(provider)+'"] button:not(:disabled)',settingsBox);
  (target&&!target.disabled?target:fallback||part&&$('.settingsNav .selected'))?.focus({preventScroll:true})
 }
}
// Redraw only while that page is on screen. A dialog above it stays open.
function refreshSettings(tab){
 if(ui.settingsPage&&(tab==null||ui.settings===tab))drawSettings()
}
const settingsAt=tab=>!!ui.settingsPage&&ui.settings===tab;
// The page covers what the shell shows, so its place comes from the shell.
function placeSettings(){
 if(!ui.settingsPage)return;
 const nav=$('.settingsNav',settingsBox),body=$('.settingsBody',settingsBox),stage=$('#app .stage'),bar=$('#app .appbar');
 if(!nav||!stage||!bar)return;
 const stack=innerWidth<=760,gap=state.appearance==='Tiled'?4:0;
 const tree=$('#app .desk>.tree'),t=!stack&&tree?.getBoundingClientRect(),side=t&&t.width?t:null;
 const s=stage.getBoundingClientRect(),width=side||stack?0:264;
 document.body.style.setProperty('--settings-side',width+(width?gap:0)+'px');
 const top=bar.getBoundingClientRect().bottom+(stack?0:gap);
 const put=(el,left,y,w,h)=>Object.assign(el.style,{left:left+'px',top:y+'px',width:w+'px',height:h==null?'':h+'px'});
 document.body.classList.toggle('settingsStack',stack);
 if(stack){
  put(nav,s.left,top,s.width);
  const current=$('.selected',nav);
  if(current){
   const item=current.getBoundingClientRect(),box=nav.getBoundingClientRect();
   if(item.left<box.left||item.right>box.right)nav.scrollLeft+=item.left-box.left-(box.width-item.width)/2
  }
  const h=nav.offsetHeight;
  return put(body,s.left,top+h,s.width,s.bottom-top-h)
 }
 const n=side||{left:s.left,top:s.top,width,height:s.height},left=s.left+(width?width+gap:0);
 put(nav,n.left,n.top,n.width,n.height);
 put(body,left,top,s.right-left,s.bottom-top)
}
function settings(tab=ui.settings){
 if(dialog.open)closeModal();
 closePop();
 const fresh=!ui.settingsPage;
 if(fresh){
  if(ui.expanded)toggleTool();
  const el=document.activeElement;
  settingsFrom={el,id:el.id,go:el.dataset?.go,range:el.matches('textarea,input[type=text],input:not([type])')?[el.selectionStart,el.selectionEnd]:null};
  ui.settingsPage=true;ui.drawer=ui.botDrawer=false
 }
 if(fresh||ui.settings!==tab){
  agentInventory=null;
  if(tab===4){discoverAgentInventory();loadProviders('settings')}
 }
 ui.settings=tab;
 if(!fresh)return drawSettings();
 editors.load().then(changed=>changed&&refreshSettings(0));
 settingsBox.hidden=false;document.body.classList.add('settingsOpen');
 drawSettings();render();
 $('.settingsNav .selected').focus({preventScroll:true})
}
// Any way to another screen ends the settings view. Only leaveSettings draws
// the covered screen again; the others are about to draw their own.
function closeSettings(){
 if(!ui.settingsPage)return false;
 skiffMenus.close();
 if($('#hostPage'))hostTools.reset();
 ui.settingsPage=false;ui.record='';agentInventory=null;
 settingsBox.hidden=true;settingsBox.replaceChildren();
 document.body.classList.remove('settingsOpen','settingsStack');
 return true
}
function leaveSettings(){
 const from=settingsFrom;settingsFrom=null;
 if(!closeSettings())return;
 render();
 const el=from?.el?.isConnected&&from.el!==document.body?from.el:from?.id?document.getElementById(from.id):from?.go?$('#app [data-go="'+CSS.escape(from.go)+'"]'):null;
 if(!el?.getClientRects().length)return ui.botPage?$('#botDraft')?.focus({preventScroll:true}):focusDraft();
 el.focus({preventScroll:true});
 if(from.range&&el.setSelectionRange)el.setSelectionRange(...from.range)
}
addEventListener('resize',placeSettings);
