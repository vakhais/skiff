// Hooks around commits of chosen changes in the real window (docs/41): one of
// the user makes something else of a commit, then the work changes the hook.
// tests/native/git.cjs calls the tools for the scripted provider, counts what
// ran and kills the daemon right after the second decision.
async function hooksSmoke(step,{emit,pause,until,ensure,click}){
 const box=()=>$('.liveComposer textarea'),type=text=>{const el=box();el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}))};
 // The script reads the files at that moment. This waits for it.
 const look=async name=>{await emit('smoke-progress',{look:name});await pause(400)};
 const button=name=>$$('#history [data-go^="'+name+':"]').at(-1);
 const rows=()=>$$('#history .restoreRow').map(r=>r.innerText.replace(/\s+/g,' ').trim());
 const row=(text,label)=>until(()=>rows().some(t=>t.startsWith(text)),label+' '+text,500);
 const lines=(at,had)=>Array.from({length:30},(_,i)=>(at.includes(i+1)?'fix line ':had===i+1?'Fix line ':'line ')+(i+1)).join('\n');
 const chat=async mode=>{newAgentChat('codex',localRoots.find(r=>r.name==='app'));await until(box,'composer');setMode(cur(),mode);render();return cur()};
 const over=s=>!s.messages.some(m=>m.streaming);
 const asked=s=>s.messages.flatMap(m=>m.activity||[]).filter(a=>a.kind==='tool');
 const card=()=>$('#history .approval');
 const shown=async(text,label)=>{
  await until(()=>$('[data-read="git"]')?.innerText.includes(text),label);
  const all=$('[data-read="git"]').innerText;click('showChat');await until(()=>rows().length||card(),'back in the conversation');return all
 };
 // What waits goes to the branch the user has, by the usual dialog.
 const land=async cut=>{
  const at=name=>dialog.open&&$('[data-apply="'+name+'"]');
  await until(()=>button('restore:land'),'something to apply',400);button('restore:land').click();
  // It opens with its settings here. They stay open and the result is followed all the same.
  await until(()=>dialog.open&&dialog.querySelector('details.group')?.open,'its settings');
  // The daemon ended in between: nothing is taken further by itself.
  if(cut){await until(()=>at('resume')&&dialog.innerText.includes('호스트가 다시 시작돼'),'held by the restart');ensure(!at('approve'),'approved without a check');at('resume').click()}
  await until(()=>at('approve'),'its result',400);at('approve').click();
  await until(()=>!button('restore:land')&&rows().some(t=>t.includes('로컬 반영됨')),'the row says so',400);closeModal()
 };
 // One block of two, and a request for a commit and a push of it.
 const altered=async(s,name,at,had)=>{
  type('[write:list.txt]\n'+lines(at,had));click('send');
  await until(()=>button('review:run'),'the answer has changes',500);button('review:run').click();
  const picks=()=>$$('[data-review-pick]');
  await until(()=>picks().length===2,'two blocks');picks()[1].click();
  await until(()=>$('[data-go="review:asks"]')&&$('.rvBar').innerText.includes('1곳 선택'),'one is chosen');
  click('review:asks');await until(()=>$$('[role="menuitem"]').length===3,'the three requests');
  $$('[role="menuitem"]').find(x=>x.innerText.includes('커밋 요청')).click();
  await until(()=>box()?.value==='선택한 변경을 커밋해 줘.'&&s.refs.length===1,'a draft for the main');
  type(box().value+' 푸시도 해 줘. [tools] [until:'+name+']');click('send');
  await row('커밋 확인 필요',name);await until(()=>over(s),'the turn is over');
  ensure(rows().at(-1).includes('훅이 선택한 내용을 바꿨어요.')&&button('restore:compare')?.innerText==='변경 보기'&&button('restore:proceed')?.innerText==='이대로 진행','what can be done '+rows());
  ensure(!asked(s).length,'nobody was asked '+JSON.stringify(asked(s)))
 };
 const taken=()=>rows().some(t=>t.startsWith('커밋 완료')&&t.includes('파일 1개 · 직접 확인함'));
 // The push that had to wait. It asks as any other does, not about hooks.
 const pushed=async(s,name)=>{
  await until(()=>button('localAccept'),'the push asks',500);
  ensure(card().innerText.includes('Skiff · Git 푸시')&&!asked(s).at(-1).hooks,'only about the push '+card().innerText);
  button('localAccept').click();await row('푸시 완료',name);await until(()=>over(s),'the push is over')
 };

 if(step==='one'){
  const s=await chat(4);
  await altered(s,'own',[3,27]);await look('review');
  button('restore:compare').click();
  const diff=await shown('Fix line 27','the difference of the hook');
  ensure(diff.includes('훅이 바꾼 내용')&&diff.includes('fix line 27')&&!diff.includes('fix line 3\n'),'only what the hook did '+diff);
  ensure(button('restore:proceed'),'looking decides nothing');
  button('restore:proceed').click();await until(taken,'taken as it is');
  ensure(!button('restore:proceed')&&!rows().some(t=>t.startsWith('커밋 확인 필요')),'decided once '+rows());
  await pushed(s,'own');await look('pushed');
  await land();await look('landed');
  const t=await chat(4);
  await altered(t,'cut',[5,15],27);localStorage.setItem('hooks-smoke',t.uid);await save();await hostStore.flush();
  await emit('smoke-progress',{cut:'soon'});await pause(1500);
  button('restore:proceed').click();
  // It ends here.
  await pause(60000);throw Error('nobody stopped it')
 }
 const t=state.sessions.find(x=>x.uid===localStorage.getItem('hooks-smoke'));
 openSession(state.sessions.indexOf(t));await until(()=>rows().length,'its rows',400);
 await until(taken,'taken before the end',400);
 ensure(!button('restore:proceed'),'nothing is left to decide '+rows());
 await pushed(t,'cut');await look('again');await land(true);

 // The work changes the hook itself, with all rights in the project. Each time
 // another conversation: it begins with what is on the branch by then.
 const change=async(name,cards)=>{
  const s=await chat(5);type('[tools] [until:'+name+']');click('send');
  if(cards){
   await until(()=>button('localAccept'),'asked about '+name,500);
   const a=asked(s).at(-1),open=()=>button('localAccept')&&!a.status;
   ensure(button('localAccept').innerText.trim()==='바뀐 훅 실행 허용'&&card().innerText.includes('바뀐 훅 파일 · .githooks/pre-commit'),'the card '+card().innerText);
   ensure(!card().contains(document.activeElement)&&!card().querySelector('[autofocus]'),'nothing is chosen beforehand');
   for(const el of [document.activeElement,card(),document])el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}));
   await pause(300);ensure(open(),'a key decides nothing');
   button('localHooks').click();
   const diff=await shown('echo '+name,'the change of the hook');
   ensure(diff.includes('바뀐 훅')&&diff.includes('pre-commit')&&!diff.includes('list.txt'),'only the hook '+diff);
   await until(()=>button('localAccept'),'the card is still there');ensure(open(),'looking answers nothing');
   await look(name);button('localAccept').click()
  }
  await row('커밋 완료',name);await until(()=>over(s),'the turn is over');
  ensure(asked(s).length===cards&&!button('localAccept'),name+' asked '+asked(s).length+' times')
 };
 await change('one',1);await land();
 await change('same',0);await land();
 await change('two',1);await look('end')
}
