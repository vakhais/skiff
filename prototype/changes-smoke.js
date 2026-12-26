// The changes of one answer in the real window: review, one block back and
// again, then a request to commit it (docs/41). Real daemon, real Git; the
// provider is a script (agent.rs, `<registry>.fake/`). tests/native/git.cjs
// looks at the files and opens the gates.
async function changesSmoke({emit,pause,until,ensure,click,pictures}){
 // tests/native/git.cjs reads the file then. It waits for the next step.
 const read=async name=>{await emit('smoke-progress',{written:name});await pause(400)};
 const shot=async name=>{
  if(!pictures)return;
  for(const [id,light] of [[neutralId,''],[5,'-light']]){
   state.theme={...defaultTheme,id};paint();await pause(200);
   await emit('smoke-progress',{capture:name+light});await until(()=>window.captured===name+light,'picture '+name,600)
  }
  state.theme={...defaultTheme};paint()
 };
 const row=()=>$$('.restoreRow').map(r=>r.innerText.replace(/\s+/g,' ').trim());
 const box=()=>$('.liveComposer textarea'),type=text=>{const el=box();el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}))};
 // Whatever has the focus when a dialog opens: a key that is still down must
 // not decide.
 const decide=async(go,label)=>{
  await until(()=>dialog.open&&$('[data-go="'+go+'"]'),label);
  ensure(document.activeElement?.dataset.go==='close','the close button has the focus '+label)
 };
 newAgentChat('codex',localRoots.find(r=>r.name==='notes'));
 await until(box,'composer');setMode(cur(),4);render();
 const s=cur(),lines=n=>Array.from({length:30},(_,i)=>i+1).map(i=>n&&(i===3||i===27)?'고친 줄 '+i:'줄 '+i);
 type('[write:list.txt]\n'+lines(1).join('\n'));click('send');
 await until(()=>$('[data-go^="review:run:"]'),'the answer has changes',500);
 await shot('answer');
 click($('[data-go^="review:run:"]').dataset.go);
 const picks=()=>$$('[data-review-pick]');
 await until(()=>picks().length===2,'two blocks');
 ensure(!$$('.rvFiles input:checked').length&&!$('[data-go="review:back"]'),'nothing is chosen at first');
 // A file that cannot be chosen lines up with those that can.
 const file=$('.rvFiles>article'),bare=file.cloneNode(true),left=el=>el.querySelector('.rvName').getBoundingClientRect().left;
 bare.querySelector('header>.rvPick').remove();$('.rvFiles').append(bare);
 ensure(left(bare)===left(file),'names of files at '+left(bare)+' and '+left(file));bare.remove();
 picks()[1].click();
 await until(()=>$('[data-go="review:back"]')&&$('.rvBar').innerText.includes('1곳 선택'),'one is chosen');
 await shot('review');
 click('review:back');await decide('restore:go:files','the preview');
 ensure($('.restoreFile')?.innerText.includes('줄 27')&&!$('.restoreFile').innerText.includes('고친 줄 3\n'),'only the chosen block '+$('.restoreFile')?.innerText);
 await shot('preview');
 click('restore:go:files');
 await until(()=>row().some(t=>t.startsWith('복구 완료 · 1곳')),'taken back',400);
 await read('restored');
 click('showChat');await until(()=>$('[data-go^="restore:again:"]'),'the row in the conversation');
 ensure($('#history').innerText.includes('1곳 복구됨'),'the answer says so');
 await shot('restored');
 click($('[data-go^="restore:again:"]').dataset.go);await decide('restore:go:files','applying it again');
 click('restore:go:files');
 await until(()=>row().some(t=>t.startsWith('다시 적용 완료 · 1곳')),'applied again',400);
 await read('again');
 // The first one has lost its button by now.
 const high=$$('.restoreRow').map(r=>r.offsetHeight);
 ensure(high.length===2&&high[0]===high[1],'the rows move '+high);
 // A request about one block. The draft that was there comes back.
 type('쓰던 글');await pause(100);
 click($('[data-go^="review:run:"]').dataset.go);await until(()=>picks().length===2,'review again');
 if(!picks()[0].checked)picks()[0].click();if(picks()[1].checked)picks()[1].click();
 await until(()=>$('[data-go="review:asks"]')&&$('.rvBar').innerText.includes('1곳 선택'),'the other one is chosen');
 click('review:asks');await until(()=>$$('[role="menuitem"]').length===3,'the three requests');
 $$('[role="menuitem"]').find(x=>x.innerText.includes('커밋 요청')).click();
 await until(()=>box()?.value==='선택한 변경을 커밋해 줘.'&&s.refs.length===1,'a draft for the main');
 ensure($('.recoverEdit')?.innerText.includes('커밋 요청')&&s.messages.filter(m=>m.me).length===1,'not sent yet');
 ensure(document.activeElement===box()&&box().selectionStart===box().value.length,'what the user adds goes on after it '+box().selectionStart);
 await shot('request');
 click($('.recoverEdit [data-go^="recover:leave"]').dataset.go);
 await until(()=>box().value==='쓰던 글'&&!s.refs.length,'the draft is back');
 if(pictures)await changesSamples({shot,until,click,s});
 ensure(s.draft==='쓰던 글','the draft stayed');
 // The window asks for the usage by itself. Here it must not reach an account.
 await until(()=>!usageLoading.size&&!quotaRequests.size,'the usage was asked');
 ensure(Object.values(agentUsage).every(u=>u.error==='시험용 에이전트입니다.'),'an account was asked '+Object.keys(agentUsage))
}
// Results only a provider with tools brings, for the pictures: rows of what
// the main did, and what waits for the user.
async function changesSamples({shot,until,click,s}){
 const host=localHost(),command=host.command,run=s.messages.at(-1).runId,at=Math.floor(Date.now()/1000),id=n=>'00000000-0000-4000-8000-00000000000'+n;
 const op=(n,kind,more,part)=>({id:id(n),kind,by:'agent',of:null,after:run,state:'done',why:null,count:2,at,ended:at,again:false,...more,
  parts:[{n:0,name:'notes',project:s.localId,route:kind==='commit'?'commit':'remote',state:'done',why:null,files:3,done:0,kept:false,commit:null,apply:null,remote:false,...part}]});
 const ops=[op(6,'restore',{state:'preview',after:null,of:{run},ready:false,why:'overlap'},{route:'files',state:'open'}),op(5,'pr',{seen:'own'},{label:'origin · main ← feature/list',url:'https://github.com/example/notes/pull/7'}),
  op(4,'push',{state:'held',why:'extra'},{label:'origin · main'}),op(3,'push',{seen:'remote'},{label:'origin · feature/list'}),
  op(2,'commit',{state:'held',why:'review'},{commit:'89abcdef01234567'}),op(1,'commit',{},{commit:'0123456789abcdef',apply:id(1),land:'open'})];
 const line=(n,old,now)=>'@@ -'+n+' +'+n+' @@\n-'+old+'\n+'+now+'\n';
 const held={version:'v',state:'preview',ready:false,count:2,remote:false,independent:['b2'],why:'overlap',parts:[{n:0,project:s.localId,name:'notes',route:'files',branch:'skiff/s',target:'main',state:'open',why:null,remote:false,
  files:[{path:'list.txt',kind:'modified',text:'',why:null,blocks:[{id:'b1',state:'ready',why:'overlap'},{id:'b2',state:'ready',why:null}],
   sides:{undo:line(3,'고친 줄 3','줄 3')+line(27,'고친 줄 27','줄 27'),since:line(3,'고친 줄 3','직접 고친 줄 3')}}]}]};
 let unknown=false;
 host.command=async(kind,a,...rest)=>{
  if(kind==='restore'&&a.id===id(6))return {id:a.id,...held};
  if(kind==='restore'&&unknown&&a.action==='blocks')return {of:a.of,workers:[],why:'shared',files:['list.txt','src/labels.ts'].map(path=>({project:s.localId,worker:null,path,kind:'modified',text:'',blocks:[],why:'shared',clipped:false}))};
  const out=await command(kind,a,...rest);
  return kind==='restore'&&a.action==='status'?{ops:[...ops,...out.ops]}:out
 };
 restores.event(s.uid);click('showChat');
 await until(()=>$('#history').innerText.includes('PR 생성 완료'),'sample rows');
 await shot('rows');
 click('restore:review:'+id(6)+':'+s.uid);await until(()=>dialog.open&&dialog.innerText.includes('그 뒤에 바뀐 내용'),'a held preview');
 await shot('held');closeModal();
 // Nobody can say whose changes these are. The last answer opens with its
 // lines, and its files can still be named.
 unknown=true;click('review:run:'+run+':'+s.uid);
 await until(()=>$('.rvScope')?.innerText.includes('마지막 답변')&&$('.rvFiles .rvLine'),'the lines of the last answer');
 click('review:scopes');await until(()=>$('[role="menuitemradio"]'),'the scopes');
 $$('[role="menuitemradio"]').find(x=>x.innerText.includes('이 답변')).click();
 await until(()=>$$('.rvFiles>article').length===2,'the files without a known author');
 await shot('named');unknown=false;click('showChat');
 // Without the rows, so that the card is in the picture of a small window too.
 ops.length=0;restores.event(s.uid);await until(()=>!$('#history').innerText.includes('PR 생성 완료'),'no sample rows');
 const last=s.messages.at(-1),card={id:id(9),kind:'tool',tool:'Skiff · Git 푸시',summary:'origin · feature/list · 커밋 2개',cause:'mode',expires:Date.now()+45000,commits:[['0123456789abcdef','목록에서 고친 줄만 반영'],['fedcba9876543210','다른 사람이 만든 커밋 제목이 길면 다음 줄로 이어집니다']]};
 last.activity=[...last.activity||[],card];approvalIds.add(card.id);render();
 await until(()=>$('#history').innerText.includes('Skiff · Git 푸시'),'a sample card');
 await shot('card');
 last.activity=last.activity.filter(a=>a!==card);approvalIds.delete(card.id);render()
}
