'use strict';
// Runs the shipped scripts together, as one page does, and presses the button
// they render. A name in one of them that hides `places` fails here.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const scope=require('./test-scope.cjs'),{quiet}=scope;
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const esc=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');

// What the page has besides and these do not ask about.
const silent=`changeSummary changeTotal composerContext contextStatus contextUsage createFound ib inspectorHistory inspectorRequest isArchived levelName dockModelLabel pickedModel liveDockBar
 liveModeTools liveSend localRoot modelOf modeOf now patchLiveContent pendingQueue providerMark queueWait refreshRequests refreshTail rememberHistory
 renderReply replySender userBubble sessionTime statusColor storageKey syncProjectOwners tag teamPhases teamResult threadOf turnStatus unusedAssignment`;
const page=(files,given,expose)=>scope.page(files.join('\n')+'\nreturn '+expose,given,silent);
const base=()=>({chatMarks:quiet({}),needLinks:{of:()=>[],row:()=>'',item:()=>null},applyDialog:{entry:()=>null,local:()=>({})},peerBrowser:quiet({}),reviewView:quiet({}),browserComputer:quiet({}),conversations:quiet({}),esc,ic:n=>'['+n+']',ui:{},dialog:{},mac:false,lay:()=>({mode:0}),centre:{active:()=>false},$$:()=>[],localStorage:quiet({}),
 window:{setInterval(){},addEventListener(){}},document:{querySelector:()=>null,addEventListener(){}},
 btn:(go,html,cls='',title='',attrs='')=>`<button data-go="${go}" title="${esc(title)}" ${attrs}>${html}</button>`});
const placeButton=(html,go)=>html.match(new RegExp('<button data-go="'+go+'".*?</button>','s'))?.[0];

// `files` run on the page beside it, `queued` is what its queue answers.
function paired(room={},{files=[],queued={},given={},found={},more=[],setting}={}){
 const menus=[],calls=[],notes=[],told=[],moved=[];
 const row={id:'s',start:1,session:true,scope:'p:x',name:'대화',repo:'repo',provider:'codex',gitRead:true,
  composer:{rev:1,mode:2,cap:4,model:'m'},place:{location:'auto',kind:'folder',git:true},...room};
 const foot={get shown(){return this.rendered}},dock={querySelector:q=>q==='.compFoot'?foot:{}},list={contains:()=>false};
 const draft={value:'쓰던 글',closest:()=>dock,setAttribute(){},focus(){}};
 const find=q=>found[q]||(q==='#peerDraft'?draft:['#peerTeam','#pendingQueue','#peerEdit','#peerNotes','#peerCites'].includes(q)?list:
  q.startsWith('[data-go=')&&foot.shown?.includes(q.slice(1,-1))?{go:q}:null);
 const queue=quiet({items:()=>[],unmade:()=>[],status:()=>({}),recovery:()=>[{id:'q',version:3}],
  tell:async(r,a)=>{told.push(a);return a.action==='again'&&!('place' in a)?{moved:{from:'a',to:'b'},place:'own:1'}:{}},...queued});
 const host={command:async(kind,a)=>{
  const q=a.request;calls.push(q);
  if(q?.op==='setComposer'){
   if(setting)return setting(q,row);
   assert.equal(q.field,'location');
   row.place={location:q.value,kind:'own',git:true,target:'main',branch:'skiff/s/1'};
   return {...row.composer}
  }
  if(q?.op==='list')return {revision:2,live:1,queue:1,targets:[],rooms:[{...row}]}
 }};
 // Only the way in is added; everything pressed below is the shipped code.
 const source=read('remote.js'),end=source.lastIndexOf(' return {keeps,');
 assert.ok(end>0);
 const open=` const openForTest=(row,...more)=>{
  const feed={peer:'mac',host:'Mac',order:0,targets:[],live:1,hosted:1};feeds.set('mac',feed);
  active={...roomOf(feed,row),rows:row.rows||[]};active.key=keyOf(active);rooms=[active,...more.map(r=>roomOf(feed,r))];updatePeerDock(active)
 };
 return {openForTest,catalog,peerCrews,changeSetting,keeps,`;
 const remote=page([read('places.js'),...files.map(read),source.slice(0,end)+open+source.slice(end+' return {keeps,'.length)],{...base(),
  $:find,liveDockBar:bar=>bar.tools,
  createPeerQueue:()=>queue,createPeerTeam:()=>({progress:()=>null,bar:()=>'',tick(){},stop(){}}),localHost:()=>host,state:{sessions:[]},cur:()=>null,desktop:{enabled:true},executionModes:[2,4,5],
  browserDrafts:quiet({}),chatFind:quiet({}),peerSearch:quiet({}),pickedRefs:quiet({chips:()=>''}),providerNames:{codex:'Codex'},toast:v=>notes.push(v),
  recoverMoved:(reply,go)=>moved.push(go),
  skiffMenus:{list:(anchor,items,options)=>menus.push({anchor,items,options})},...given},'remoteUI');
 remote.openForTest(row,...more);
 return {remote,foot,draft,menus,calls,notes,told,moved,button:()=>placeButton(foot.shown,'peer:dockPlace')}
}
// As app.js passes a click on.
const press=(t,html)=>t.remote.action(html.match(/data-go="peer:([^"]+)"/)[1]);
const settle=async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r))};

test('enter after a graph change requires its actual acknowledgement, even when another device chose the same value',async()=>{
 for(const what of ['ours','lost','newer','stale']){
  const t=paired({composer:{rev:1,mode:2,cap:4,model:'m',effortSupport:true}},{setting:(q,row)=>{
   assert.equal(q.composerRevision,1);assert.equal(q.effort,'high');
   const next={...row.composer,effort:'high',rev:2};
   row.composer=what==='newer'?{...next,rev:3}:next;
   if(what==='lost')throw Error('unconfirmed');
   return next
  }});
  const room=t.remote.current();
  const ok=await t.remote.changeSetting(room,what==='stale'?0:1,'model','m','high');
  assert.equal(ok===true,what==='ours',what);
  if(what!=='stale')assert.equal(room.composer.effort,'high');
  assert.equal(t.calls.filter(q=>q?.op==='setComposer').length,what==='stale'?0:1);
  assert.equal(t.draft.value,'쓰던 글')
 }
});
test('a paired conversation moves from its input dock once the host agrees',async()=>{
 const t=paired({branch:'main'});
 assert.match(t.button(),/>main</);
 await press(t,t.button());
 assert.deepEqual(t.notes,[]);
 assert.equal(t.menus.length,1);assert.ok(t.menus[0].anchor);
 t.menus[0].items.find(i=>i.label==='독립 작업').run();
 assert.match(t.button(),/>main</,'the old place stays until the host answers');
 await settle();
 assert.deepEqual(t.calls.filter(q=>q?.op==='setComposer').map(q=>q.value),['separate']);
 assert.match(t.button(),/독립 작업 · main/);
 assert.equal(t.draft.value,'쓰던 글');assert.deepEqual(t.notes,[])
});
test('a paired folder without a visible branch has the button too',async()=>{
 for(const room of [{place:{location:'auto',kind:'folder',git:false}},{branch:'secret',gitRead:false}]){
  const t=paired(room);
  assert.match(t.button(),/>현재 폴더</);assert.doesNotMatch(t.foot.shown,/secret/);
  await press(t,t.button());assert.equal(t.menus.length,1)
 }
});
test('a retry after a move names the place the user was shown',async()=>{
 const t=paired();
 await t.remote.action('recover:again:q');
 assert.deepEqual(t.moved,['peer:recover:moved:q']);
 await t.remote.action('recover:moved:q');
 assert.deepEqual(t.told.map(a=>a.place),[undefined,'own:1']);
 assert.deepEqual(t.notes,[])
});
// What a paired device may ask for a request that waits for its plan (docs/39
// F9). The host decides all of it. Nothing of another agent is read here.
test('a paired request is reserved, given a mode and handed over by its version',async()=>{
 const told=[],dialogs=[],modes=[],replies={},form={'#handoverAgent':{value:'claude'},'#handoverModel':{value:'opus'}};
 const limit={provider:'codex',reset:null,left:2,by:null,state:'unknown',over:null,handoff:true};
 const q={id:'q',version:3,state:'failed',class:'quota',act:'limit',redo:'continue',limit};let reserves=true;
 const dialog={open:false},ui={};
 const t=paired({},{files:['recovery.js'],found:form,given:{dialog,ui,each:(l,f)=>l.map(f).join(''),document:{querySelector:x=>({go:x}),addEventListener(){}},
   modal:(...a)=>{dialogs.push(a);dialog.open=true;ui.modal=a[0]},closeModal:()=>{dialog.open=false},agentProviders:()=>assert.fail('of this computer'),workerModels:()=>assert.fail('of this computer'),
   liveModeMenu:(...a)=>modes.push(a)},
  queued:{recovery:()=>[q],reserves:()=>reserves,tell:async(r,a)=>{told.push(a);const x=replies[a.action];return (Array.isArray(x)?x.shift():x)||{}}}});
 const act=op=>t.remote.action('recover:'+op+':q');
 for(const op of ['reserve','limit','park'])await act(op);
 await act('resume');
 assert.deepEqual(told,[...['reserve','limit','park'].map(action=>({request:'q',version:3,action})),{action:'resume'}]);
 told.length=0;
 await act('more');
 assert.deepEqual(t.menus[0].items.map(i=>[i.go,i.label]),[['peer:recover:again:q','이어서 진행'],['peer:recover:handover:q','다른 에이전트로 넘기기']]);
 // Up to what the owner allows, and named after that computer.
 await act('mode');
 assert.deepEqual([modes[0][1],modes[0][2],modes[0][3].host],[null,4,'Mac']);
 await modes[0][3].select(2);
 assert.deepEqual(told.splice(0),[{request:'q',version:3,action:'mode',tier:2}]);
 // Counts only. Looking changes nothing, and the version is the one shown.
 replies.handover={agents:[{provider:'claude',name:'Claude Code',model:'opus'}],goal:'배포',done:2,open:0,files:3,unsure:[]};
 await act('handover');
 assert.match(dialogs[0][2],/완료 2건<\/div>.*변경 파일 3건<\/div>.*data-go="peer:recover:handoff:q"/);
 // The other computer is asked for the models of the agent that is chosen.
 assert.deepEqual(t.calls.at(-1),{op:'models',session:'s',start:1,composerRevision:1,provider:'claude'});
 q.version=5;
 replies.handoff=[{moved:{from:'a',to:'b'},place:'p1'},{ok:true}];
 await act('handoff');await act('moved');
 const handed={request:'q',version:3,action:'handoff',provider:'claude',model:'opus'};
 assert.deepEqual(told,[{request:'q',version:3,action:'handover'},handed,{...handed,place:'p1'}]);
 // Someone else was first.
 replies.reserve={conflict:true};await act('reserve');
 assert.match(t.notes.at(-1),/먼저 처리/);
 // An older host is asked for nothing it does not know.
 reserves=false;told.length=0;
 for(const op of ['reserve','limit','mode','handover','handoff','resume','more'])await act(op);
 assert.deepEqual(told,[]);
 await act('park');assert.equal(told.length,1)
});
test('a paired dialog whose answer comes late replaces no other, and a conflict is named',async()=>{
 const dialog={open:false},ui={},dialogs=[],replies={handover:{agents:[{provider:'claude',name:'Claude Code',model:'opus'}],done:0,open:0,files:0,unsure:[]},again:{moved:{from:'a',to:'b'},place:'p'}};
 const q={id:'q',version:3,state:'failed',class:'quota',act:'limit',redo:'continue',limit:{provider:'codex',state:'unknown',handoff:true}};let go;
 const t=paired({},{files:['recovery.js'],found:{'#handoverAgent':{value:'claude'},'#handoverModel':{value:'opus'}},given:{dialog,ui,each:(l,f)=>l.map(f).join(''),modal:name=>{dialogs.push(name);dialog.open=true;ui.modal=name},closeModal:()=>{dialog.open=false}},
  queued:{recovery:()=>[q],reserves:()=>true,tell:async(r,a)=>{await new Promise(r=>go=r);return replies[a.action]}}});
 for(const op of ['handover','again']){
  const done=t.remote.action('recover:'+op+':q');dialog.open=true;ui.modal='restore';go();await done;
  assert.deepEqual([dialogs,t.moved,ui.modal],[[],[],'restore'],op)
 }
 dialog.open=false;replies.handover={conflict:true};
 const done=t.remote.action('recover:handover:q');go();await done;
 assert.deepEqual([dialogs,t.notes],[[],['다른 곳에서 먼저 처리했어요.']])
});
// The owner's list and the conversation have them. The host is not asked.
test('only the current shared crew follows the main through integration and summary',()=>{
 const worker=(id,crewId)=>({id,crewId,session:true,name:id,parent:'s',provider:'codex',status:'완료'});
 const {remote}=paired({crewId:'new',blocked:true,crewComplete:true},{files:['team.js'],
  given:{group:(key,heading)=>heading,each:(rows,fn)=>rows.map(fn).join('')},
  more:[worker('a','old'),worker('b','new'),{...worker('c','new'),verification:true}]});
 const room=remote.current(),old={crewId:'old'},current={crewId:'new'},unshared={crewId:'private'};
 for(const [phase,title] of Object.entries({working:'결과 확인 중',integrating:'변경 통합 중',
  checking:'통합 검증 중',crosscheck:'레포 간 통합 테스트 중',finishing:'로컬 병합 중',synthesis:'결과 종합 중'})){
  room.crewPhase=phase;
  const lines=remote.peerCrews(room,[old,current,unshared]);
  assert.match(lines.get(old),/작업 기록/);
  assert.equal(lines.has(unshared),false);
  assert.ok(lines.get(current).includes(title),phase)
 }
 for(const patch of [{blocked:false},{offline:true},{crewPhase:null},{crewPhase:'unknown'}]){
  const lines=remote.peerCrews({...room,...patch},[current]);
  assert.doesNotMatch(lines.get(current),/워커|명 완료/);
  assert.match(lines.get(current),/작업 기록|결과 확인 중/)
 }
 const ask={prompt:'두 명에게 검토시켜 줘',userOnly:true};
 const progress=patch=>remote.peerCrews({...room,...patch},[ask,current]).get(current);
 assert.match(progress({}),/요청 2명 · 배정 1명/);
 assert.match(progress({crewComplete:false}),/공유된 작업만 표시/);
 assert.doesNotMatch(progress({crewComplete:false}),/명|완료/);
 assert.match(progress({offline:true}),/연결 중단/);
});

test('a paired handover shows the workers this device sees',async()=>{
 const dialogs=[],form={'#handoverAgent':{value:'claude'},'#handoverModel':{value:'opus'}},reset=Date.now()+90*60000;
 const q={id:'q',version:3,state:'failed',class:'quota',act:'limit',redo:'continue',runs:['one'],limit:{provider:'codex',state:'unknown',handoff:true}};
 const turn=(run,label,session,parent,more)=>({run,prompt:label+' 지시',worker:{label,session,parent},open:new Map(),...more});
 const room=(id,more)=>({id,start:1,session:true,scope:'p:x',provider:'codex',parent:'s',status:'완료',...more});
 const t=paired({rows:[turn('a','W1','x','one',{error:'한도'}),turn('b','W1','x','one',{}),turn('c','W9','y','other',{})]},{files:['recovery.js'],found:form,
  more:[room('w1',{worker:'W1',name:'화면'}),room('w2',{worker:'W2',name:'API',status:'재개 대기',waitsUntil:reset}),room('z',{worker:'W1',name:'남의 워커',parent:'else'})],
  given:{each:(l,f)=>l.map(f).join(''),statusColor:v=>v==='완료'?'muted':'gold',modal:(...a)=>dialogs.push(a),document:{querySelector:x=>({go:x}),addEventListener(){}}},
  queued:{recovery:()=>[q],reserves:()=>true,tell:async()=>({agents:[{provider:'claude',name:'Claude Code',model:'opus'}],goal:'배포',done:0,open:0,files:0,unsure:[]})}});
 await t.remote.action('recover:handover:q');
 const seen=[...dialogs[0][2].matchAll(/crewRow"><span class="mono">(.*?)<.*?title="(.*?)".*?<span class="(\w+)">(.*?)</g)].map(m=>m.slice(1));
 assert.deepEqual(seen.map(x=>x.slice(0,3)),[['W1','화면','muted'],['W2','API','gold'],['W1','W1 지시','muted']]);
 assert.equal(seen[0][3],'완료');assert.match(seen[1][3],/ 이후 재개 예정$/);assert.equal(seen[2][3],'완료')
});
// Nothing on the host changes at that moment, so nothing else would draw it.
test('a paired row is drawn again when its time is over',t=>{
 const now=new Date(2026,0,5,15,0).getTime(),shown=[];let hooks;
 t.mock.timers.enable({apis:['setTimeout','Date'],now});
 const q={id:'q',run:'r',version:3,state:'failed',class:'quota',act:'reserve',redo:'continue',limit:{provider:'codex',reset:now+36e5,left:2,by:null,state:'known',over:null}};
 const queue=quiet({items:()=>[],unmade:()=>[],status:()=>({}),recovers:()=>true,recovery:()=>[q]});
 const log={rendered:null,contains:()=>false,querySelector:()=>null,replaceChildren(){},insertAdjacentHTML(at,html){shown.push(html)},lastElementChild:{querySelector:()=>({})}};
 const {remote}=paired({hosted:true},{files:['recovery.js','restore.js'],found:{'#peerLog':log,'#history':{}},given:{asks:quiet({stack:()=>''}),steerRows:()=>[],createPeerQueue:o=>{hooks=o;return queue},each:(l,f)=>l.map(f).join(''),
  document:{querySelector:()=>null,addEventListener(){}},patchLiveContent:(el,html)=>shown.push(html)}});
 const room=remote.current();
 room.hosted=true;room.rows=[{run:'r',prompt:'배포',error:'한도',revision:1,open:new Map()}];
 const row=()=>shown.findLast(x=>/recoverRow/.test(x));
 hooks.changed(room.key);
 assert.match(row(),/오후 4시 이후 가능.*recover:reserve:q/s);
 t.mock.timers.tick(36e5);
 assert.match(row(),/recover:limit:q/);assert.doesNotMatch(row(),/이후 가능|recover:reserve/)
});
// The clock and the day are those of whoever looks.
test('a worker that waits for its plan is published with the time, not with words',()=>{
 const at=new Date(2026,0,5,16,0).getTime(),root={id:'root',level:4,name:'repo',branch:'main'},jobs={},html=[];
 const s=(uid,more)=>({uid,provider:'codex',localId:'root',parent:0,parentUid:'m',name:uid,messages:[],queue:[],status:'대기',...more});
 const words=new Function('providerNames',read('recovery.js').split('function recoverText')[0]+';return {limitText,limitOf}')({});
 const {remote}=paired({},{files:['bot-data.js','team.js'],found:{'#peerTasks':jobs},given:{...words,inspectorHistory:(_owner,_key,_items,_draw,jobs)=>jobs||'',providerOrder:[],localStorage:{getItem:()=>null,setItem(){}},agentProviders:[{id:'codex',ready:true}],profiles:[],
  modelDefault:(_g,worker)=>({provider:'codex',model:worker?'review':'first',effort:worker?'low':'high'}),
  projectCatalog:()=>[{id:'x',name:'X',ids:['root'],roots:[root]}],state:{botProfiles:[],botThreads:[],sessions:[s('m',{parent:null,parentUid:undefined}),s('w1',{waitsUntil:at,status:'실행 중'}),s('w2')]},
  mainState:()=>'실행 중',liveRuns:new Map(),pendingQuestion:()=>null,approvalIds:new Set(),patchLiveContent:(el,x)=>html.push(x),each:(l,f)=>l.map(f).join(''),pane:(a,b)=>b,group:()=>'',planSessions:new Set()}});
 const {items:[,one,two],targets:[target]}=remote.catalog();
 assert.deepEqual(target.choices,[{provider:'codex',model:'first',effort:'high',preferred:true}]);
 assert.deepEqual(target.workerDefault,{provider:'codex',model:'review',effort:'low'});
 assert.deepEqual([one.id,one.status,one.waitsUntil],['w1','재개 대기',at]);
 assert.deepEqual([two.id,two.status,'waitsUntil' in two],['w2','대기',false]);
 // As it comes back from the host, and from one that sends only the words.
 remote.openForTest({id:'m',start:1,session:true,scope:'p:x',name:'m',provider:'codex'},{id:'w1',parent:'m',name:'w1',status:one.status,waitsUntil:at},{id:'w3',parent:'m',name:'w3',status:'실행 중'});
 assert.deepEqual(remote.rooms().slice(1).map(remote.statusOf),[words.limitText({state:'reserved',reset:at}),'실행 중']);
 remote.current().rows=[];remote.refreshTasks();
 assert.ok(html.at(-1).includes(words.limitText({state:'reserved',reset:at})))
});
test('the local input dock has the button with and without a branch',()=>{
 for(const [branch,text] of [['main','main'],[null,'현재 폴더']]){
  const s={uid:'a',provider:'codex',localId:'r',parent:null};
  const location=page([read('places.js'),read('workspace.js')],{...base(),state:{sessions:[s]},cur:()=>s,agentOn:()=>true,
   localRoot:()=>({name:'repo',branch}),desktop:{enabled:true},comparing:()=>false,localHost:()=>({command:async()=>null}),
   remoteUI:{machine:()=>'PC',privacyButton:()=>'',current:()=>null},usageBar:()=>'',contextStatus:()=>''},'sessionLocation');
  assert.match(placeButton(location(s),'place'),new RegExp('>'+text+'<'))
 }
});
test('a local change keeps the focus on the button it replaces',async()=>{
 const s={uid:'a',provider:'codex',localId:'r',parent:null},focused=[];
 const document={querySelector:()=>node},node={outerHTML:'',focus(){focused.push(this.outerHTML)}};
 const places=page([read('places.js')],{...base(),document,state:{sessions:[s]},cur:()=>s,agentOn:()=>true,running:()=>false,
  desktop:{enabled:true},remoteUI:{current:()=>null},localHost:()=>({command:async()=>({location:'separate',kind:'own'})})},'places');
 await places.choose(s,'separate');assert.equal(focused.length,0,'focus elsewhere is left alone');
 document.activeElement=node;
 await places.choose(s,'separate');assert.match(focused[0],/독립 작업/)
});
