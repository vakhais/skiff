'use strict';
// Trying again and correcting (docs/39 F2, F7): what is shown of it, and that
// a correction is handed over once and never costs what was typed.
const {test}=require('node:test');
const assert=require('node:assert/strict');
Object.assign(globalThis,{esc:x=>String(x),btn:(go,label)=>'['+go+'|'+label+']',ib:(go,icon,label)=>'['+go+'|'+label+']',
 ic:n=>n,each:(l,f)=>l.map(f).join(''),providerNames:{codex:'Codex',claude:'Claude Code'}});
const {limitTime,recoverText,recoverRow,recoverHandover,recoverChosen,recoverEditBar,recoverMissing,requestTrail,recoverSend,recoverLook,recoverUnproven,recovery}=require('./recovery.js');
const UNPROVEN='이 대화에서 원래 요청을 확인하지 못했어요. 새 메시지로 보내세요.';
const failed={id:'a',run:'a2',state:'failed',version:3,class:'partial',act:'continue',redo:'continue',done:2,open:1,auto:{used:0,limit:3},text:'배포'};

// Two workers side by side with their main. `sent` is what reached the host.
function desk(){
 const talk=(uid,more)=>({uid,provider:'codex',draft:'',refs:[],messages:[{me:true,runId:'run-'+uid,text:'지시 '+uid}],...more});
 const [main,a,b]=[talk('main'),talk('a',{draft:'쓰던 글',refs:[{id:'mine'}]}),talk('b')];
 const d={main,a,b,open:main,sent:[],toasts:[],focused:[],rows:[]};
 Object.assign(globalThis,{state:{sessions:[main,a,b]},cur:()=>d.open,ui:{},remoteUI:{current:()=>null},save(){},update(){},
  focusDraft:()=>d.focused.push('draft'),toast:t=>d.toasts.push(t),turnText:s=>s.draft.trim(),turnRefs:s=>s.refs.map(r=>({...r})),
  document:{querySelector:q=>{const i=+/"(\d+)"/.exec(q)[1],s=state.sessions[i];return d.closed?null:{focus(){d.focused.push(s.uid);document.activeElement={tagName:'TEXTAREA',value:s.draft,setSelectionRange:(...at)=>{d.caret=at}}}}}},
  hostQueue:{recovers:()=>true,recovery:s=>d.rows.filter(r=>r.s===s.uid),problem:()=>'',known:async()=>'unseen',withdraw:async()=>({ok:true}),
   revise:async(s,id,of,version,x)=>{d.sent.push([s.uid,of,version,x.text,x.refs.length]);return {id,state:'waiting'}}}});
 return d
}
const button=(html,op)=>new RegExp('\\[recover:('+op+':[^|]*)\\|').exec(html)[1].split(':');

test('a correction in a worker pane stays with that worker',async()=>{
 const d=desk();
 recovery.look(d.a);
 const pencil=button(recovery.stamp(d.a,d.a.messages[0]),'edit');
 await recovery.action(...pencil);
 assert.deepEqual([d.a.draft,d.a.refs,d.main.edit,d.b.edit,d.focused],['지시 a',[],undefined,undefined,['a']]);
 const cancel=button(recovery.bar(d.a),'leave');
 // Another conversation is opened before the control is used.
 d.open=d.b;d.closed=true;
 await recovery.action(...cancel);
 assert.deepEqual([d.a.draft,d.a.refs,d.a.edit,d.b.draft],['쓰던 글',[{id:'mine'}],undefined,'']);
 d.open=d.main;d.closed=false;
 await recovery.action(...pencil);d.a.draft='고친 지시';
 await recovery.submit(d.a);
 assert.deepEqual(d.sent,[['a','run-a',undefined,'고친 지시',0]]);
 assert.deepEqual([d.a.draft,d.a.refs,d.a.edit],['쓰던 글',[{id:'mine'}],undefined]);
 // A conversation that is gone is not replaced by the open one.
 await recovery.action('edit','run-main','removed');
 assert.equal(d.main.edit,undefined)
});

test('a picture that cannot come along is left out only when the user says so',async()=>{
 const d=desk();
 d.a.messages[0].shots=2;
 await recovery.action('edit','run-a','a');
 assert.match(recovery.bar(d.a),/원래 화면 2개 없음.*\[recover:without:0:a\|제외\]/);
 await recovery.submit(d.a);
 assert.deepEqual([d.sent,d.a.draft,d.toasts.length],[[],'지시 a',1]);
 d.a.refs=[{id:'new'}];
 assert.match(recovery.bar(d.a),/원래 화면 1개 없음/);
 await recovery.action(...button(recovery.bar(d.a),'without'));
 assert.doesNotMatch(recovery.bar(d.a),/없음/);
 // One that goes missing later is noticed as well.
 assert.equal(recoverMissing(d.a.edit,0),1);
 await recovery.submit(d.a);
 assert.deepEqual(d.sent,[['a','run-a',undefined,'지시 a',1]]);
 // An original with its own pictures brings copies along.
 const own={browserImage:true,id:'own'};
 d.b.messages[0].refs=[own];
 await recovery.action('edit','run-b','b');
 assert.deepEqual([d.b.refs,d.b.refs[0]===own,recoverMissing(d.b.edit,1)],[[own],false,0]);
 assert.doesNotMatch(recoverEditBar('x','go'),/없음/)
});

test('each state has one main action',()=>{
 const row=(more,at)=>recoverRow({...failed,...more},at);
 assert.match(row({}),/완료 2건 · 미완료 1건.*\[recover:again:a\|이어서 진행\]\[recover:edit:a2\|고쳐서 보내기\]/);
 assert.match(row({class:'unsent',act:'retry',redo:'retry',done:0,open:0}),/전달하지 못함<.*\[recover:again:a\|다시 시도\]/);
 const waits=row({state:'retry',act:'cancel',auto:{used:1,limit:3},next:{kind:'auto'}});
 assert.match(waits,/연결 재시도 2\/3 대기.*\[recover:park:a\|재시도 취소\]/);assert.doesNotMatch(waits,/again/);
 // An open result is looked at before anything runs again, where it ran.
 const check=row({act:'check',hold:'보류'});
 assert.match(check,/실행 결과 확인 필요.*\[recover:check:a\|결과 확인\]/);assert.doesNotMatch(check,/again|edit/);
 const there=row({act:'check'},{go:'peer:recover:',host:'맥북'});
 // From here it can only be looked up again, not settled or repeated.
 assert.match(there,/맥북에서 확인/);assert.deepEqual(there.match(/\[[^\]]*\]/g),['[peer:recover:look:a|다시 조회]']);
 assert.match(row({act:'login'},{provider:'codex'}),/\[agentLogin:codex\|로그인\]\[recover:again:a/);
 assert.doesNotMatch(row({act:'login'},{go:'peer:recover:',host:'맥북'}),/agentLogin/);
 assert.equal(recoverText({...failed,hold:'작업 폴더의 브랜치나 커밋이 바뀌었어요.'}),'작업 폴더의 브랜치나 커밋이 바뀌었어요.')
});

test('an unknown outcome elsewhere is read again and never taken for a known one',async()=>{
 const open={...failed,act:'check'};let reads=0;
 const look=list=>recoverLook(open,'맥북',async()=>{reads++;return list});
 // Still open, and an answer that does not say.
 for(const list of [{recovery:[open]},{},null]){
  const out=await look(list);
  assert.equal(out.state,'unsure');assert.match(out.text,/맥북에서 확인하세요/)
 }
 const now={...failed,version:4};
 assert.deepEqual(await look({recovery:[{...open,id:'other'},now]}),{state:'known',request:now,text:''});
 assert.equal((await look({recovery:[{...open,id:'other'}]})).state,'gone');
 assert.equal(reads,5,'one reading for each press');
 // A lost connection is the caller's to report.
 await assert.rejects(recoverLook(open,'맥북',async()=>{throw Error('remote_offline:x')}),/remote_offline/)
});

// The third of October 2026, two in the afternoon where the user sits.
const at=(day,h,m=0,s=0)=>new Date(2026,9,day,h,m,s).getTime();
const clock=t=>{t.mock.timers.enable({apis:['Date','setTimeout'],now:at(3,14)})};
const plan=(limit,more)=>({...failed,class:'quota',redo:'continue',...more,
 limit:{provider:'claude',reset:at(3,16),expires:null,left:2,by:null,state:'known',over:null,handoff:true,...limit}});
const here={provider:'claude',tail:':s'},there={go:'peer:recover:',host:'맥북'};

test('a reset is named by the clock of the viewer',t=>{
 clock(t);
 assert.deepEqual([at(3,16),at(3,16,30),at(4,0),at(4,9,5),at(5,12),at(3,23,59,30),new Date(2027,0,1,16).getTime()].map(x=>limitTime(x)),
  ['오늘 오후 4시','오늘 오후 4시 30분','내일 오전 12시','내일 오전 9시 5분','10월 5일 오후 12시','내일 오전 12시','1월 1일 오후 4시']);
 assert.equal(limitTime(at(3,15,59,1)),'오늘 오후 4시','never earlier than it is')
});

test('a request that waits for its plan has one text and one main action, here and there',t=>{
 clock(t);
 const rows=[
  [{},'reserve','Claude Code · 오후 4시 이후 가능','reserve|풀리면 이어가기'],
  [{reset:at(4,16)},'reserve','Claude Code · 내일 오후 4시 이후 가능','reserve|풀리면 이어가기'],
  [{state:'reserved',by:'user'},'reserved','오늘 오후 4시 이후 재개 예정','park|예약 취소'],
  [{state:'reserved',by:'project',reset:at(5,9,30)},'reserved','10월 5일 오전 9시 30분 이후 재개 예정','park|예약 취소'],
  [{state:'paused',by:'user'},'resume','오늘 오후 4시 이후 재개 예정','resume|대기열 재개'],
  [{state:'checking',reset:null},'limit','한도 확인 중',''],
  [{state:'unknown',reset:null},'limit','한도 해제 시각을 확인할 수 없어요','limit|한도 확인'],
  [{state:'unknown',reset:null,over:'unknown'},'limit','한도 해제 시각을 확인할 수 없어요','limit|한도 확인'],
  // Ahead when the host sent it, and over by now.
  [{reset:at(3,13)},'reserve','한도 해제 시각을 확인할 수 없어요','limit|한도 확인'],
  [{state:'open',over:'open'},'continue','사용 한도 도달 · 완료 2건 · 미완료 1건','again|이어서 진행'],
  [{state:'open',over:'held'},'continue','사용 한도 도달 · 완료 2건 · 미완료 1건','again|이어서 진행'],
  [{state:'open',over:'moved'},'continue','그 사이 대화가 이어졌어요','again|이어서 진행'],
  [{over:'used',left:0},'reserve','자동 재개 2회를 모두 사용했어요 · 오후 4시 이후 가능','reserve|풀리면 이어가기'],
  [{state:'unknown',over:'used'},'limit','자동 재개 2회를 모두 사용했어요','limit|한도 확인'],
  [{state:'unknown',over:'expired'},'limit','예약이 만료됐어요','limit|한도 확인'],
  [{state:'unknown',over:'same'},'limit','해제 시각이 지났지만 아직 사용할 수 없어요','limit|한도 확인'],
  [{state:'unknown',over:'account'},'limit','로그인한 계정이 바뀌었어요','limit|한도 확인'],
  [{state:'unknown',over:'revoked'},'limit','공유 범위나 실행 권한이 바뀌었어요','limit|한도 확인']];
 for(const [limit,act,text,first] of rows)for(const [where,go,tail] of [[here,'recover:',':s'],[there,'peer:recover:','']]){
  const r=plan(limit,{act}),html=recoverRow(r,where),[op,label]=first.split('|');
  assert.equal(recoverText(r,where.host),text);
  const buttons=[...html.matchAll(/\[([^|]+)\|([^\]]+)\]/g)].map(m=>m.slice(1));
  assert.deepEqual(buttons,[...(first?[[go+op+':a'+tail,label]]:[]),[go+'edit:a2'+tail,'고쳐서 보내기'],[go+'more:a'+tail,'Ellipsis']],text)
 }
 // One that is on its way is only called off.
 for(const [kind,text,label] of [['limit','이어서 진행 대기','예약 취소'],['handoff','넘기기 대기','취소']])for(const where of [here,there]){
  const html=recoverRow(plan({state:'reserved',by:'user'},{state:'retry',act:'cancel',next:{kind}}),where);
  assert.match(html,new RegExp(text+'<.*recover:park:a[^|]*\\|'+label+'\\]'));
  assert.doesNotMatch(html,/more|again/)
 }
 // Nothing else is offered beside an open result or a mode to choose.
 assert.match(recoverRow(plan({state:'unknown'},{act:'check'}),here),/\[recover:check:a:s\|결과 확인\]<\/div>/);
 const mode=plan({state:'reserved',by:'user'},{act:'mode',hold:'전체 액세스가 끝났어요.'});
 // What is reserved starts after the mode is chosen: shown, and called off here.
 for(const where of [here,there])for(const state of ['reserved','paused'])assert.match(recoverRow({...mode,limit:{...mode.limit,state}},where),
  /전체 액세스가 끝났어요\. · 오늘 오후 4시 이후 재개 예정<.*mode:a[^|]*\|실행 모드 선택\]\[[^\]]*park:a[^|]*\|예약 취소\]\[[^\]]*고쳐서 보내기\]<\/div>/);
 for(const where of [here,there])assert.match(recoverRow(plan({},{act:'mode',hold:mode.hold}),where),/전체 액세스가 끝났어요\.<.*mode:a[^|]*\|실행 모드 선택\]\[[^\]]*고쳐서 보내기\]<\/div>/);
 // Signing in happens where the agent runs.
 const login=plan({state:'unknown',reset:null,over:'login'},{act:'limit'});
 assert.match(recoverRow(login,here),/로그인 필요<.*\[agentLogin:claude\|로그인\]\[recover:limit:a:s\|한도 확인\]/);
 assert.match(recoverRow(login,there),/로그인 필요<\/span><div class="row end">\[peer:recover:limit:a\|한도 확인\]/);
 // Neither a repeat beside itself nor a handover the host does not offer.
 assert.doesNotMatch(recoverRow(plan({state:'open',handoff:false},{act:'continue'}),here),/more/)
});

test('an older host keeps the row it had',()=>{
 const old={...failed,class:'quota',act:'limit'};
 assert.equal(recoverText(old),'사용 한도 도달 · 완료 2건 · 미완료 1건');
 assert.match(recoverRow(old,here),/\[settings:4\|한도 확인\]\[recover:again:a:s\|이어서 진행\]\[recover:edit:a2:s\|고쳐서 보내기\]<\/div>/);
 assert.match(recoverRow(old,there),/<\/span><div class="row end">\[peer:recover:again:a\|이어서 진행\]\[peer:recover:edit:a2\|고쳐서 보내기\]<\/div>/)
});

// The dialog as far as it is used. `press` is a click on what it shows.
function stage(r,replies){
 const d=desk(),told=[],menus=[],modes=[],dialogs=[],form={};
 Object.assign(d,{told,menus,modes,dialogs,form,row:r});
 d.rows=[{...r,s:'a'}];
 const select=name=>form[name]||={name,isConnected:true,html:'',set innerHTML(v){this.html=v;this.value=/value="([^"]*)" selected/.exec(v)?.[1]??/value="([^"]*)"/.exec(v)?.[1]??''},get innerHTML(){return this.html}};
 Object.assign(globalThis,{children:()=>[],dialog:{open:false},workerModels:async id=>id==='codex'?[{id:'gpt-a',name:'A'},{id:'gpt-b',name:'B'}]:Promise.reject(Error('no')),
  localRoot:()=>({level:4}),liveModeMenu:(anchor,n,cap,x)=>modes.push([anchor.go,n,cap,x]),skiffMenus:{list:(anchor,items,x)=>menus.push([anchor.go,items,x])},
  modal:(name,title,body)=>{dialogs.push([name,title,body]);dialog.open=true;ui.modal=name;for(const k in form)delete form[k];
   select('handoverAgent').innerHTML=/handoverAgent">(.*?)<\/select/.exec(body)?.[1]||''},
  closeModal:()=>{dialog.open=false;ui.modal=''},$:q=>select(q.slice(1)),
  document:{querySelector:q=>({go:/data-go="([^"]+)"/.exec(q)?.[1]})}});
 hostQueue.recover=async(s,action,row,more={})=>{told.push([s.uid,action,row.version,more]);const x=replies?.[action];return (Array.isArray(x)?x.shift():x)||{}};
 hostQueue.spare=()=>{};
 return d
}
const pause=()=>new Promise(r=>setImmediate(r));
const agents=[{provider:'codex',name:'Codex',model:'gpt-b'},{provider:'antigravity',name:'Antigravity',model:'gem'}];

test('the other ways are in one menu',async()=>{
 const d=stage(plan({reset:null,state:'unknown'},{act:'limit'}));
 await recovery.action('more','a','a');
 const [anchor,items]=d.menus[0];
 assert.equal(anchor,'recover:more:a:a');
 assert.deepEqual(items.map(i=>[i.go,i.label]),[['recover:again:a:a','이어서 진행'],['recover:handover:a:a','다른 에이전트로 넘기기']]);
 assert.deepEqual(d.told,[]);
 // The queue was stopped: going on with it is not the only way.
 const p=stage(plan({state:'paused',by:'user',handoff:false},{act:'resume'}));
 await recovery.action('more','a','a');
 assert.deepEqual(p.menus[0][1].map(i=>[i.go,i.label]),[['recover:again:a:a','이어서 진행'],['recover:park:a:a','예약 취소']])
});

test('a mode ends with the daemon and is chosen again, none beforehand',async()=>{
 const d=stage(plan({},{act:'mode'}));
 await recovery.action('mode','a','a');
 const [anchor,now,cap,x]=d.modes[0];
 assert.deepEqual([anchor,now,cap,d.told],['recover:mode:a:a',null,4,[]]);
 await x.select(4);
 assert.deepEqual(d.told,[['a','mode',3,{tier:4}]])
});

test('a handover shows what goes along and is one press of its own',async()=>{
 const v={agents,goal:'배포 준비',done:['npm test','빌드'],open:['게시'],files:Array.from({length:14},(_,i)=>'f'+i),unsure:[],whole:false};
 const d=stage(plan({}),{handover:v,handoff:[{moved:{from:'a',to:'b'},place:'p1'},{ok:true}]});
 await recovery.action('handover','a','a');await pause();
 const [name,title,body]=d.dialogs[0];
 assert.deepEqual([name,title],['handover','다른 에이전트로 넘기기']);
 for(const text of ['요청<small>배포 준비','완료 2건<small>npm test</small><small>빌드','미완료 1건<small>게시','변경 파일 14건','외 2건','[recover:handoff:a:a|넘기기]'])assert.ok(body.includes(text),text);
 assert.doesNotMatch(body,/확인되지 않음|autofocus|<form/);
 // Its own model first, and the list of this computer around it.
 assert.deepEqual(recoverChosen(),{provider:'codex',model:'gpt-b'});
 assert.match(d.form.handoverModel.html,/gpt-a.*gpt-b" selected/);
 assert.deepEqual(d.told,[['a','handover',3,{}]],'looking at it changes nothing');
 // Meanwhile the request became another one. The press is for what was shown.
 d.rows[0].version=4;d.form.handoverAgent.value='antigravity';d.form.handoverAgent.onchange();await pause();
 assert.deepEqual(recoverChosen(),{provider:'antigravity',model:'gem'},'also without a list');
 await recovery.action('handoff','a','a');
 assert.deepEqual(d.told.at(-1),['a','handoff',4,{version:3,provider:'antigravity',model:'gem'}]);
 assert.deepEqual(d.dialogs.at(-1).slice(0,1),['recoverMoved']);assert.match(d.dialogs.at(-1)[2],/recover:moved:a:a/);
 await recovery.action('moved','a','a');
 assert.deepEqual(d.told.at(-1),['a','handoff',4,{version:3,provider:'antigravity',model:'gem',place:'p1'}]);
 assert.equal(dialog.open,false);
 // A plain repeat later does not take the agent along.
 await recovery.action('again','a','a');assert.deepEqual(d.told.at(-1),['a','again',4,{}]);
 await recovery.action('moved','a','a');assert.deepEqual(d.told.at(-1),['a','again',4,{place:null}])
});

test('a main that leads workers shows how far each of them is',async()=>{
 const v={agents,goal:'배포 준비',done:[],open:[],files:[],unsure:[],workers:[{tag:'W1',name:'먼저 나눈 작업',state:'중단'}]};
 const d=stage(plan({}),{handover:v});
 // In the words of the workers' list, as they are while the dialog opens.
 const words={b:'선행 작업 대기'};
 Object.assign(globalThis,{children:i=>i===1?[2,0]:[],tag:i=>'W'+(i+1),workerState:t=>words[t.uid]||'완료',statusColor:v=>v==='중단'?'red':'muted'});
 d.b.name='API <정리>';d.main.name='화면';
 await recovery.action('handover','a','a');await pause();
 const row=(tag,name,color,state)=>'<div class="row crewRow"><span class="mono">'+tag+'</span><span class="cut grow" title="'+name+'">'+name+'</span><span class="'+color+'">'+state+'</span></div>';
 assert.ok(d.dialogs[0][2].includes('<div class="setting">워커 3명'+row('W3','API <정리>','muted','선행 작업 대기')+row('W1','화면','muted','완료')+row('W1','먼저 나눈 작업','red','중단')+'</div>'),d.dialogs[0][2]);
 // The newest ones, when there are many of them.
 recoverHandover(v,'go',null,Array.from({length:13},(_,i)=>({tag:'W'+(i+1),name:'n'+i,state:'완료'})));
 const many=d.dialogs.at(-1)[2];
 assert.match(many,/워커 14명<div/);assert.match(many,/외 2명/);
 assert.ok(!many.includes('>n1<')&&many.includes('>n2<')&&many.includes('>n12<'))
});

test('without another agent there is nothing to hand over to',async()=>{
 const d=stage(plan({}),{handover:{agents:[]}});
 await recovery.action('handover','a','a');
 assert.deepEqual([d.dialogs,d.toasts],[[],['넘길 수 있는 에이전트가 없어요.']])
});

test('a dialog whose answer comes late opens only where it was asked for',async()=>{
 const moved={moved:{from:'a',to:'b'},place:'p1'};
 for(const [op,reply] of [['handover',{agents}],['again',moved]])for(const [meanwhile,opens] of [[()=>{},1],[d=>{d.open=d.b},0],[()=>{modal('restore','선택 되돌리기','미리보기')},1]]){
  const d=stage(plan({}),{[op]:reply});let go;const answer=hostQueue.recover;
  hostQueue.recover=async(...a)=>{await new Promise(r=>go=r);return answer(...a)};
  const done=recovery.action(op,'a','a');meanwhile(d);go();await done;
  assert.equal(d.dialogs.length,opens,op);
  if(ui.modal==='restore')assert.equal(d.dialogs.at(-1)[0],'restore','the preview stays');
  assert.deepEqual(d.toasts,[])
 }
 // Another device was first: that is the reason, not a missing agent.
 const d=stage(plan({}),{handover:{conflict:true,queue:{}}});
 await recovery.action('handover','a','a');
 assert.deepEqual([d.dialogs,d.toasts],[[],['다른 곳에서 먼저 처리했어요.']])
});

test('a paired device gets counts and only the model it was given',()=>{
 const d=stage(plan({}));
 recoverHandover({agents:agents.slice(0,1),goal:'배포',done:2,open:0,files:3,unsure:['결과 확인 필요']},'peer:recover:handoff:a');
 const body=d.dialogs[0][2];
 assert.match(body,/완료 2건<\/div>.*변경 파일 3건<\/div>.*확인되지 않음 1건<small>결과 확인 필요/);assert.doesNotMatch(body,/미완료/);
 assert.equal(d.form.handoverModel.html,'<option value="gpt-b">gpt-b</option>')
});

test('every row is drawn again when its time is over, and at midnight',t=>{
 const now=new Date(2026,0,5,22,0).getTime(),hour=36e5;
 t.mock.timers.enable({apis:['setTimeout','Date'],now});
 const d=desk(),drawn=[];
 const wait=(s,id,reset)=>{const run='run-'+id;s.messages.push({runId:run});d.rows.push({...failed,id,s:s.uid,run,runs:[run],limit:{provider:'codex',state:'known',reset}})};
 wait(d.main,'m1',now+hour);wait(d.main,'m2',now+30*hour);wait(d.a,'a1',now+hour/2);
 const draw=s=>s.messages.map((m,j)=>recovery.row(s,m,j)).join('');
 hostQueue.redraw=s=>drawn.push([s.uid,(Date.now()-now)/hour,draw(s).match(/이후 가능/g)?.length||0]);
 draw(d.a);assert.match(draw(d.main),/오후 11시 이후 가능/);
 t.mock.timers.tick(hour/2);
 assert.deepEqual(drawn.find(x=>x[0]==='a'),['a',.5,0]);
 drawn.length=0;t.mock.timers.tick(hour/2);
 assert.deepEqual(drawn.find(x=>x[0]==='main'),['main',1,1],'the later one does not hide the earlier one');
 drawn.length=0;t.mock.timers.tick(hour);
 assert.deepEqual(drawn.find(x=>x[0]==='main'),['main',2,1],'another day')
});

test('one question for all attempts, and only what got out is shown',()=>{
 const again=(run,n,unsent)=>({runId:run,attempt:{n,first:'a',kind:'auto',unsent}});
 const list=[{me:true,runId:'a'},{runId:'a'},{me:true,...again('b',2,['a'])},again('b',2,['a']),{me:true,...again('c',3,['a'])},again('c',3,['a']),
  {me:true,runId:'d',revises:'c'},{runId:'d'}];
 const t=requestTrail(list);
 assert.deepEqual(list.filter(m=>m.me&&!t.repeats(m)).map(m=>m.runId),['a','d']);
 assert.deepEqual([...t.folded],['a']);
 assert.deepEqual(list.filter(m=>!m.me).map(t.count),[0,0,3,0]);
 assert.equal(t.mark(list[6]),'수정본');assert.equal(t.mark({runId:'c'}),'수정됨');
 // The first attempt is on a page that is not loaded, or it is a paired row.
 assert.equal(requestTrail([{me:true,...again('b',2)}]).repeats(again('b',2)),false);
 const rows=[{run:'a',prompt:'x'},{run:'b',prompt:'x',attempt:{n:2,first:'a'}}];
 assert.deepEqual(rows.map(requestTrail(rows).repeats),[false,true])
});

function host(){
 const h={rows:new Map(),calls:[],lose:false,reply:null,kept:0,n:0};
 h.io={id:()=>'n'+ ++h.n,keep:async()=>{h.kept++},state:async id=>h.rows.get(id)||'unseen',
  cancel:async id=>{h.calls.push('cancel '+id);if(h.late)h.rows.set(id,'running');if(h.rows.has(id)&&h.rows.get(id)!=='waiting')return {conflict:true};h.rows.set(id,'cancelled');return {}},
  revise:async(id,of,version)=>{
   h.calls.push(['revise',id,of,version??null].join(' '));
   if(h.lose==='request')throw 'connection reset';
   if(h.reply instanceof Error)throw h.reply;
   if(h.reply)return h.reply;
   h.rows.set(id,'waiting');
   if(h.lose)throw 'connection reset';
   return {id,state:'waiting'}
  }};
 return h
}

test('a lost answer never makes a second request',async()=>{
 const h=host(),e={of:'a',replaces:true};
 h.lose='reply';
 await assert.rejects(async()=>recoverSend(e,'고침',3,h.io));
 assert.equal(e.id,'n1');h.lose=false;
 // The original was replaced by it meanwhile, so there is no version left.
 assert.equal((await recoverSend({...e},'고침',undefined,h.io)).state,'sent');
 // Something else is written now. The host has the first one: it stays that.
 assert.equal((await recoverSend({...e},'다시 고침',undefined,h.io)).state,'changed');
 assert.deepEqual(h.calls,['revise n1 a 3'])
});

test('a request that did not arrive is called off before another is sent',async()=>{
 const h=host(),e={of:'a',replaces:true};
 h.lose='request';await assert.rejects(async()=>recoverSend(e,'고침',3,h.io));h.lose=false;
 assert.equal((await recoverSend(e,'다시 고침',3,h.io)).state,'sent');
 assert.deepEqual(h.calls,['revise n1 a 3','cancel n1','revise n2 a 3']);
 assert.equal(h.rows.get('n1'),'cancelled','a late copy is turned away');
 // It arrived and started between the question and the cancellation.
 const late=host(),f={of:'a',replaces:false};
 late.lose='request';await assert.rejects(async()=>recoverSend(f,'고침',undefined,late.io));late.lose=false;late.late=true;
 assert.equal((await recoverSend(f,'고침',undefined,late.io)).state,'sent');
 assert.equal(late.calls.length,2)
});

test('a correction that comes too late is said to be one',async()=>{
 const h=host(),e={of:'a',replaces:true};
 // It is gone from the list: nothing is sent until the user sends again.
 assert.equal((await recoverSend(e,'고침',undefined,h.io)).state,'next');
 assert.deepEqual([h.calls,e.replaces],[[],false]);
 h.reply={conflict:true,request:{state:'running'}};
 const f={of:'a',replaces:true};
 assert.equal((await recoverSend(f,'고침',3,h.io)).state,'next');
 assert.deepEqual([f.id,f.replaces],[undefined,false]);
 h.reply={conflict:true,request:{state:'replaced'}};
 assert.equal((await recoverSend({of:'a',replaces:true},'고침',3,h.io)).state,'draft');
 h.reply=Error(UNPROVEN);
 assert.ok(recoverUnproven(h.reply));
 const g={of:'z',replaces:false};
 assert.equal((await recoverSend(g,'고침',undefined,h.io)).state,'draft');assert.equal(g.id,undefined);
 // Any other refusal keeps the correction open.
 h.reply=Error('권한이 없습니다.');
 await assert.rejects(async()=>recoverSend({of:'a',replaces:false},'고침',undefined,h.io),/권한/)
});

test('a request with chosen material takes the field for itself and gives it back',async()=>{
 const d=desk(),refs=[{cite:'c1',type:'change'}];
 recovery.ask(d.a,'커밋 요청','선택한 변경을 커밋해 줘.',refs);
 assert.deepEqual([d.a.draft,d.a.refs,d.a.edit],['선택한 변경을 커밋해 줘.',refs,{ask:true,name:'커밋 요청',text:'선택한 변경을 커밋해 줘.',prior:{draft:'쓰던 글',refs:[{id:'mine'}]}}]);
 assert.equal('of' in d.a.edit,false,'it corrects nothing');
 assert.deepEqual(d.caret,[14,14],'what the user adds goes on after it');
 // Another conversation meanwhile, and a restart: it is kept with its own.
 d.open=d.b;assert.equal(d.b.edit,undefined);d.a=state.sessions[1]=JSON.parse(JSON.stringify(d.a));d.open=d.a;
 assert.match(recovery.bar(d.a),/커밋 요청/);assert.doesNotMatch(recovery.bar(d.a),/고쳐서/);
 // A correction does not take its place, and it does not take that of one.
 await recovery.action('edit','run-a','a');
 assert.equal(d.a.edit.ask,true);assert.match(d.toasts.at(-1),/작성 중인 요청/);
 await recovery.action(...button(recovery.bar(d.a),'leave'));
 assert.deepEqual([d.a.draft,d.a.refs,d.a.edit,d.sent],['쓰던 글',[{id:'mine'}],undefined,[]]);
 await recovery.action('edit','run-b','b');recovery.ask(d.b,'커밋 요청','x',refs);
 assert.deepEqual([d.b.edit.of,d.b.draft],['run-b','지시 b']);assert.match(d.toasts.at(-1),/수정 중인 요청/)
});
