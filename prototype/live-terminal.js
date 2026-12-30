'use strict';
// A pane stores a reconnect handle, never the screen or unsubmitted text.
// Only an explicit click starts a shell. Mounting reads a previous one.
const liveTerm=(()=>{
 const available=()=>desktop.enabled&&!desktop.child&&!remoteUI.current()&&localRoot(cur())?.level>=2;
 const viewers=new Map();
 let choices=[],busy=false;
 async function choose(){
  const root=localRoot(cur()),session=cur()?.uid;
  if(!available())return toast('메인 창에서 실행 레포를 선택하세요.');
  try{
   const {owner,profiles}=await localHost().command('tools',{op:'catalog'});
   if(!available()||cur()?.uid!==session||localRoot(cur())?.id!==root.id)return;
   choices=profiles.filter(({profile:p})=>p.enabled&&(p.repos.includes(root.id)||p.driver==='local'&&p.computerWide)&&['local','ssh'].includes(p.driver)&&p.overrides?.command!=='deny')
    .map(({id,revision,profile:p})=>({id,owner,revision,repo:root.id,name:p.name,driver:p.driver,env:p.environment}));
   const managed=profiles.some(({profile:p})=>p.driver==='local'&&(p.computerWide||p.repos.includes(root.id)));
   const anchor=$('[data-go="termPlus"]')||$('[data-go="termLive"]');
   if(!anchor||ui.settingsPage||dialog.open)return;
   if(!choices.length&&!managed)return local(owner);
   if(choices.length===1&&choices[0].driver==='local')return start(choices[0]);
   const items=choices.map((p,i)=>({go:'termLaunch:'+i,icon:p.driver==='ssh'?'Server':'SquareTerminal',label:p.name,
    description:[remoteUI.machine(),p.driver==='ssh'?'SSH':mac?'zsh':'PowerShell',env(p)].join(' · ')}));
   if(!managed)items.unshift({go:'termLocal',label:'기본 터미널',icon:'SquareTerminal'});
   items.push({go:'hostTools:list:all',icon:'Cable',label:'도구 연결 관리',divider:true});
   skiffMenus.list(anchor,items,{choice:true,name:'터미널 연결 · '+root.name,width:256})
  }catch(e){toast(String(e))}
 }
 async function local(knownOwner){
  if(busy||!available())return;
  const repo=localRoot(cur()).id,session=cur().uid;
  const here=()=>available()&&cur().uid===session&&localRoot(cur()).id===repo;
  busy=true;
  try{
   const owner=knownOwner||(await localHost().command('tools',{op:'catalog'})).owner;
   if(!here())return;
   busy=false;
   return await start({repo,id:'@terminal',revision:0,owner,name:'기본 터미널',driver:'local',env:'development'})
  }catch(e){toast(String(e))}finally{busy=false}
 }
 const env=p=>({production:'운영',development:'개발',staging:'스테이징'})[p.env];
 const send=async(n,action,data={})=>{
  const {owner,id,repo,epoch,revision}=n.live;
  const args={op:'terminal',action,owner,id,repo,revision,pane:n.id,epoch,...data};
  const r=await window.__TAURI__.core.invoke('host_command',{kind:'tools',id:crypto.randomUUID(),args});
  if(r.error)throw Error(r.error);return r
 };
 function close(n){
  if(!n?.live)return;
  viewers.get(n.id)?.dispose();
  send(n,'close').catch(e=>toast(String(e)))
 }
 async function start(profile,prior,axis){
  if(!profile||busy)return;
  if(!available()||localRoot(cur()).id!==profile.repo)return toast('연결을 선택한 메인 창에서 실행하세요.');
  const tab=currentTab(),t=terminalState(),n={...makeLeaf(),live:{...profile,repoName:localRoot(cur()).name,epoch:undefined}};
  busy=true;
  try{
   // A new shell starts where the conversation works, which the host looks up.
   // An open one stays. An older host only knows `session`.
   const result=await send(n,'open',{session:places.tree(cur())||null,seat:seatOf(cur())});n.live.epoch=result.epoch;
   if(!available()||localRoot(cur()).id!==profile.repo||t!==terminalState()||tab!==currentTab()||!leaves(tab.root).some(x=>x.id===(prior||activeLeaf(tab)).id)){close(n);return}
   if(prior){
    const change=x=>x===prior?(axis?{axis,panes:[prior,n]}:n):x.panes?{...x,panes:x.panes.map(change)}:x;
    tab.root=change(tab.root);tab.focus=n.id;
    if(!axis)close(prior)
   }else{
    const empty=tab.root.server==='local'&&!tab.root.live&&!termBuffers.get(tab.root.id)?.draft&&!termBuffers.get(tab.root.id)?.log.length;
    if(empty)t.tabs[t.index]={root:n,focus:n.id};
    else t.index=t.tabs.push({root:n,focus:n.id})-1
   }
   update();requestAnimationFrame(()=>focus(n.id))
  }catch(e){toast(String(e))}finally{busy=false}
 }
 // A project may contain several checkouts. The tab names the connection,
 // while each split identifies the repository that actually owns its PTY.
 const repoName=n=>localRoots.find(r=>r.id===n.live.repo)?.name||n.live.repoName||n.live.name;
 const html=(n,active)=>'<section class="termLeaf col liveLeaf'+(n.id===active?' focused':'')+'" data-tid="'+n.id+'"><div class="row termTop"'+(n.live.repo===toolSurface.repo()?' data-own':'')+'>'+
  '<b class="cut" title="'+esc(n.live.name+' · '+repoName(n))+'">'+esc(n.live.driver==='ssh'?n.live.name:repoName(n))+'</b><span class="small'+(n.live.env==='production'?' gold':'')+'">'+(n.live.driver==='ssh'?'SSH':'로컬')+' · '+env(n.live)+'</span>'+
  ib('termClose:'+n.id,'X','셸 종료','end',14)+'</div><div class="ptyMount"></div><div class="row ptyFoot"><small role="status">연결 중</small>'+
  (desktop.child?'':btn('termControl:'+n.id,'제어 넘기기','miniBtn end')+btn('termReopen:'+n.id,'다시 연결','miniBtn end'))+'</div>'+
  '<div class="termPick row" hidden>'+btn('termCopy','복사','flatBtn')+(n.live.repo===toolSurface.repo()&&agentOn(cur())?btn('termDraft','대화에 추가','flatBtn','선택한 출력을 대화에 추가'):'')+'</div></section>';
 async function control(id,confirm=false){
  const n=leaves(currentTab().root).find(x=>x.id===id),v=viewers.get(id);
  if(!n?.live||!v)return;
  try{
   if(v.granted)return await v.transfer();
   const s=cur();
   if(!s.uid||s.localId!==n.live.repo||!s.provider)return toast('같은 레포의 에이전트 대화를 선택하세요.');
   if(!confirm)return modal('handoff','이 셸에 한 줄 입력 허용',
     '<p>'+esc(n.live.name)+' → '+esc(s.name||'현재 대화')+'</p><p>빈 프롬프트인지 확인하세요. 3분 동안 사용자 입력이 잠깁니다. 명령 원문을 승인하면 한 줄만 전송하고 제어를 돌려줍니다. 화면과 기존 입력은 공유하지 않습니다.</p>'+
     btn('termGrant:'+id,'현재 대화에 한 번 허용','primary act'));
   closeModal();
   await v.transfer(s)
  }catch(e){toast(String(e))}
 }
 // What can be done with a selection sits just under it.
 function pick(el,term){
  const box=el.closest('.liveLeaf')?.querySelector('.termPick');
  if(!box)return;
  const at=term.hasSelection()&&term.getSelectionPosition();
  box.hidden=!at;
  if(at){
   const mount=el.parentNode,row=at.end.y-term.buffer.active.viewportY+1;
   box.style.top=mount.offsetTop+Math.max(4,Math.min(row*mount.clientHeight/term.rows+4,mount.clientHeight-40))+'px'
  }
 }
 function mount(box,n){
  let v=viewers.get(n.id);
  const mount=$('.ptyMount',box);
  if(v){v.move(mount);return}
  const el=document.createElement('div');el.className='ptySurface';mount.append(el);
  const palette=()=>{
   const css=getComputedStyle(el.closest('.liveLeaf'));
   return {background:css.backgroundColor,foreground:css.color,cursor:css.color,cursorAccent:css.backgroundColor}
  };
  const term=new window.Terminal({fontFamily:'Consolas, Menlo, monospace',fontSize:13,scrollback:3000,theme:palette(),allowProposedApi:false});
  const fit=new window.FitAddon.FitAddon();term.loadAddon(fit);term.open(el);
  let pos=0,seq=0,ready=false,dead=false,timer,chain=Promise.resolve(),delay=65,status='연결 중',finished=false;
  // PTY output contains cursor movements relative to the window at the time
  // they were written. Replaying those bytes at the new width loses output,
  // and echoing old terminal responses back to the shell can corrupt input.
  // The existing window transfer carries offsets and sizes only, never text.
  const layout=terminalBuffer(n),sizes=layout.sizes??=[];
  const through=layout.through||0;
  // Allow the initial prompt and pending input to drain while the new window
  // is still opening, then suspend idle background reads as usual.
  let restoring=through>0,awakeUntil=Date.now()+4000;
  const rememberSize=({cols,rows})=>{
   const last=sizes.at(-1);
   if(last?.cols===cols&&last.rows===rows)return;
   sizes.push({pos,cols,rows});
   if(sizes.length>128)sizes.shift()
  };
  const replay=async(bytes,from)=>{
   const write=part=>new Promise(resolve=>term.write(part,resolve));
   const until=from+bytes.length;
   let at=from;
   if(pos===0&&from){
    const prior=sizes.findLast(size=>size.pos<=from);
    if(prior)term.resize(prior.cols,prior.rows)
   }
   for(const size of sizes){
    if(size.pos>until)break;
    if(size.pos<from)continue;
    if(size.pos>at){
     await write(bytes.subarray(at-from,size.pos-from));
     if(dead)return;
     at=size.pos
    }
    term.resize(size.cols,size.rows)
   }
   if(at<until)await write(bytes.subarray(at-from))
  };
  // Keep the final output selectable. Only shorten unused rows of a stopped
  // shell, after xterm has parsed the final bytes (never resize a live PTY).
  const positionEnd=()=>{
   if(dead||!finished||!el.isConnected)return;
   const buffer=term.buffer.active,screen=$('.xterm-screen',el);
   if(!screen?.offsetHeight||!term.rows)return;
   let last=term.rows;
   if(!buffer.baseY&&buffer.type==='normal'){
    while(last>0&&!buffer.getLine(last-1)?.translateToString(true))last--;
   }
   if(last===term.rows)return;
   const height=Math.ceil((last+1)*screen.offsetHeight/term.rows);
   const parent=el.parentElement;
   parent.style.maxHeight=(height+parent.clientHeight-el.clientHeight+2)+'px'
  };
  let transferring=false,controlRevision=0;
  const show=s=>{
   status=s;
   const bar=el.closest('.termLeaf')?.querySelector('.ptyFoot');
   if(!bar)return;
   const note=$('small',bar);
   note.textContent=s;
   note.title=s;
   if(finished)positionEnd();
   bar.dataset.state=finished?'ended':v?.granted?'granted':ready?'user':'wait';
   const [control,reopen]=$$('button',bar);
   if(!control)return;
   const same=n.live.repo===toolSurface.repo();
   control.hidden=finished;control.textContent=v?.granted?'제어 회수':'제어 넘기기';
   control.disabled=transferring||(!v?.granted&&(!same||!agentOn(cur())||!ready));
   reopen.hidden=!finished;reopen.disabled=!same;
   control.title=reopen.title=same||v?.granted?'':repoName(n)+' 레포의 대화에서 사용할 수 있습니다.'
  };
  const stop=s=>{
   if(dead||finished)return;
   finished=true;ready=false;clearTimeout(timer);term.options.disableStdin=true;
   show(s);term.write('',positionEnd)
  };
  const queue=(op,data)=>{
   if(dead||!ready)return;
   chain=chain.then(()=>dead||finished?null:send(n,op,data)).catch(e=>stop(String(e)))
  };
  // Dragging a divider or rapidly opening and closing a split can otherwise
  // replay a shell's prompt redraw for the old width onto the new screen.
  let fitTimer,fitDue=false;
  const resize=()=>{if(!restoring&&!dead&&el.isConnected&&el.clientWidth>40&&el.clientHeight>24)fit.fit()};
  const scheduleFit=()=>{
   clearTimeout(fitTimer);
   fitTimer=setTimeout(()=>{
    if(dead||!el.isConnected)return;
    if(!ready||finished){resize();if(finished)positionEnd();return}
    // Read old-width output before changing the emulator width. Two zsh
    // prompt redraws may otherwise share the same (stale) byte offset.
    fitDue=true;awakeUntil=Date.now()+2000;clearTimeout(timer);poll()
   },85)
  };
  const obs=new ResizeObserver(scheduleFit);obs.observe(el);
  term.onSelectionChange(()=>pick(el,term));
  term.onResize(s=>{
   if(!ready||dead||finished)return;
   rememberSize(s);
   queue('resize',s);
   clearTimeout(timer);delay=35;timer=setTimeout(poll,35)
  });
  term.onData(text=>{
   if(!ready||transferring||v?.granted)return;
   awakeUntil=Date.now()+2000;
   queue('write',{seq:++seq,text});delay=35;clearTimeout(timer);timer=setTimeout(poll,35)
  });
  term.attachCustomKeyEventHandler(e=>!(e.ctrlKey&&e.key==='c'&&term.hasSelection()));
  el.addEventListener('keydown',e=>e.stopPropagation());
  let polling=false;
  async function poll(){
   if(dead||finished||polling)return;
   if(!el.isConnected||(ready&&document.hidden&&Date.now()>awakeUntil)){timer=setTimeout(poll,650);return}
   polling=true;
   try{
    const revision=controlRevision;
    const r=await send(n,'read',{from:pos});
    if(dead)return;
    if(r.from>pos)term.writeln('\r\n[이전 출력 생략]');
    const bytes=Uint8Array.from(atob(r.data),c=>c.charCodeAt(0));
    const replaying=restoring;
    if(replaying){
     await replay(bytes,r.from);
     if(dead)return;
     pos=r.next;
     if(pos<through&&bytes.length){
      timer=setTimeout(poll,0);return
     }
     restoring=false
    }
    if(!ready){
     seq=r.seq;resize();rememberSize(term);ready=true;queue('resize',{cols:term.cols,rows:term.rows});
     show('사용자 제어')
    }
    if(!transferring&&revision===controlRevision&&r.granted!==v.granted)v.mode(r.granted);
    pos=layout.through=r.next;
    if(!replaying&&bytes.length){
     if(fitDue)await new Promise(done=>term.write(bytes,done));
     else term.write(bytes)
    }
    if(dead)return;
    if(fitDue&&bytes.length<32768){fitDue=false;resize()}
    if(r.exit!=null)return stop('종료 코드 '+r.exit);
    delay=r.data?45:Math.min(750,delay+55)
   }catch(e){return stop(String(e))}finally{polling=false}
   clearTimeout(timer);timer=setTimeout(poll,delay)
  }
  v={term,granted:false,canPaste:()=>ready&&!dead&&!finished&&!transferring&&!v.granted&&el.isConnected,
   async transfer(s){
    if(!ready||transferring||dead||finished)return;
    // Drain accepted writes before granting. A late write would be refused
    // by the host and turn a live shell into an apparent closed terminal.
    transferring=true;controlRevision++;term.options.disableStdin=true;show(status);
    try{
     await chain;
     if(dead||finished||!el.isConnected)return;
     if(s){
      if(cur()?.uid!==s.uid||s.localId!==n.live.repo)return;
      await send(n,'grant',{session:s.uid,role:s.parent===null?'main':'worker'})
     }else await send(n,'reclaim');
     if(!dead&&!finished)v.mode(!!s)
    }finally{
     controlRevision++;transferring=false;
     if(!dead&&!finished){term.options.disableStdin=v.granted;show(status)}
    }
   },
   mode(value){if(finished)return;v.granted=value;term.options.disableStdin=value;show(value?'에이전트 입력 대기':'사용자 제어')},
   recolor(){
    if(!el.isConnected)return;
    const next=palette(),prior=term.options.theme;
    if(!prior||next.background!==prior.background||next.foreground!==prior.foreground)term.options.theme=next
   },
   move(target){if(el.parentNode!==target)target.append(el);v.recolor();show(status);scheduleFit()},
   dispose(){dead=true;clearTimeout(timer);clearTimeout(fitTimer);obs.disconnect();term.dispose();viewers.delete(n.id)}};
  viewers.set(n.id,v);show(status);poll()
 }
 function sync(){
  for(const box of $$('.liveLeaf')){
   const n=leaves(currentTab().root).find(x=>x.id===box.dataset.tid);
   if(n?.live)mount(box,n)
  }
  for(const [id,v] of viewers)if(!v.term.element?.isConnected)v.dispose()
 }
 let scheduled=false;
 new MutationObserver(records=>{
  if(scheduled||!records.some(r=>!r.target.closest?.('.ptySurface')&&[...r.addedNodes,...r.removedNodes].some(x=>x.nodeType===1&&(x.matches('.liveLeaf')||x.querySelector('.liveLeaf')))))return;
  scheduled=true;queueMicrotask(()=>{scheduled=false;sync()})
 }).observe(document.body,{childList:true,subtree:true});
 const focus=id=>viewers.get(id)?.term.focus();
 async function paste(id){
  const v=viewers.get(id),session=cur();
  if(!v?.canPaste()||currentTab().focus!==id)return;
  try{
   const text=(await navigator.clipboard.readText()).replace(/\r?\n$/,'');
   if(session!==cur()||currentTab().focus!==id||!v.canPaste())return;
   // Pasting via the menu never sends Enter or terminal control sequences.
   if(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(text))return toast('줄바꿈과 제어 문자 없이 한 줄만 붙여넣을 수 있어요.');
   if(!text)return;
   v.term.focus();v.term.paste(text)
  }catch{toast((mac?'⌘':'Ctrl+')+'V로 붙여넣을 수 있어요.')}
 }
 return {available,choose,local,control,launch:i=>start(choices[+i]),html,focus,close,split:(n,axis)=>start(n.live,n,axis),
  canPaste:id=>!!viewers.get(id)?.canPaste(),paste,
  recolor:()=>viewers.forEach(v=>v.recolor()),
  quick:id=>{
   const p=toolSurface.entries('terminal').find(p=>p.ref.id===id&&p.enabled&&p.rules.command!=='deny');
   if(p)return start({...p.ref,name:p.name,driver:p.driver,env:p.environment})
  },
  // The host compares it with what this terminal printed. Typed lines are in
  // the same screen, so nothing it does not recognize gets into a draft.
  draft:n=>{
   const seen=viewers.get(n.id)?.term.getSelection();
   if(!seen?.trim())return toast('추가할 출력을 드래그하세요.');
   if(n.live.repo!==toolSurface.repo())return toast('실행 레포가 같은 대화에서만 추가할 수 있어요.');
   const {id,revision,repo,epoch}=n.live;
   return pickedRefs.add({kind:'output',seen,source:{project:repo,id,revision,pane:n.id,epoch}})
  },
  reopen:id=>{const n=leaves(currentTab().root).find(n=>n.id===id);if(n?.live)return start(n.live,n)},
  selection:id=>viewers.get(id)?.term.getSelection(),selectAll:id=>viewers.get(id)?.term.selectAll(),
  copy:n=>{const text=viewers.get(n.id)?.term.getSelection();if(!text)return toast('복사할 출력을 드래그하세요.');
   return skiffMenus.copy(text)}}
})();
