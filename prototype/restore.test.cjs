'use strict';
// Choosing changes of an answer, the preview, the one decision and what is
// shown of it (docs/41). The shipped scripts run together; the page, Git and
// the host are stood in for. The answers of the host are those of
// host/changes.rs.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const scope=require('./test-scope.cjs'),{quiet}=scope;
const read=f=>fs.readFileSync(path.join(__dirname,f+'.js'),'utf8');
const plain=v=>JSON.parse(JSON.stringify(v));
const settle=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r))};
const DENY='페어링과 공유 권한을 확인하세요.';
const attrs=tag=>Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
const text=html=>html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim();

// What the page has besides and these do not ask about.
const silent=`agentLabel askBar composerContext each group ib ic inspectorFiles inspectorHistory inspectorRequest isArchived dockModelLabel pickedModel liveDockBar liveSend now pane patchLiveContent
 pendingQueue providerMark providerNames queueWait refreshRequests refreshTail rememberHistory render requestTrail showsChanges stateOf
 syncProjectOwners teamPhases toolPlace toolTab`;
const page=(files,given,expose)=>scope.page(files.join('\n')+'\nreturn '+expose,given,silent);
const helpers=read('data').split('\n').filter(l=>/^const (esc|each|ic|btn|ib|selected) =/.test(l)).join('\n').replace(/^const glyphs.*$/m,'');

// Just enough of an element for what the review and the dialog do with one.
function element(){
 const e={dataset:{},kids:[],html:'',scrollTop:0,contains:()=>false,setAttribute(){},focus(){},replaceChildren(...k){e.kids=k},
  get children(){return e.kids},get firstChild(){return e.kids[0]},get lastChild(){return e.kids.at(-1)},
  get innerHTML(){return e.html},set innerHTML(v){
   e.html=v;e.kids=[];
   // The empty containers a view fills afterwards.
   if(/^(<(div|header)[^>]*><\/\2>)+$/.test(v))for(const m of v.matchAll(/<(?:div|header)([^>]*)><\/(?:div|header)>/g))e.kids.push(Object.assign(element(),{cls:attrs(m[1]).class}))
  },
  all:()=>e.kids.length?e.kids.map(k=>k.all()).join(''):e.html};
 return e
}
const block=(id,why=null)=>({id,why});
const hunk=(line,name)=>`@@ -${line},3 +${line},3 @@\n one ${name}\n-old ${name}\n+new ${name}\n`;
const file=(name,ids,more)=>({project:'app',worker:null,path:name,kind:'modified',text:ids.map((id,i)=>hunk(i?i*40:1,id)).join(''),blocks:ids.map(id=>block(id)),why:null,clipped:false,...more});
const part=more=>({n:0,project:'app',name:'api',route:'files',branch:'skiff/s/1',target:'main',state:'open',why:null,files:[],...more});
const op=more=>({id:'op1',kind:'restore',by:'user',of:{run:'r1'},after:'r1',state:'done',why:null,count:2,at:1,ended:2,again:true,
 parts:[{n:0,name:'api',project:'app',route:'files',state:'done',why:null,files:1,done:1,kept:false,commit:null,apply:null,remote:false}],...more});

// One local conversation beside its review.
function desk({files=[file('src/a.js',['b1','b2']),file('src/b.js',['b3'])],restore=1,peer=null,mode=3}={}){
 const s={uid:'main',localId:'app',provider:'codex',parent:null,parentUid:null,draft:'쓰던 글',refs:[{id:'mine'}],messages:[]};
 const d={s,sent:[],toasts:[],asked:[],events:{},boxes:new Map(),menus:[],cites:[],redrawn:0,ops:[],blocks:{files,workers:[],why:null},able:restore===1,
  preview:q=>({id:q.id,version:'v'+d.sent.length,state:'preview',ready:true,count:[].concat(q.pick).length,remote:false,independent:[],parts:[part({files:[{path:'src/a.js',kind:'modified',text:hunk(1,'x'),why:null,blocks:[].concat(q.pick).map(id=>({id,state:'ready',why:null}))}]})]}),
  apply:q=>op({id:q.id,state:'running',ended:null,parts:[{...op().parts[0],state:'applying'}]})};
 const call=async a=>{
  d.sent.push(plain(a));
  if(d.fail)throw d.fail;
  if(a.action==='blocks')return a.of.scope?plain({of:a.of,files:d.open_work||[],workers:[],why:d.open_work?null:'other'}):plain({of:a.of,...d.blocks,files:d.blocks.files.filter(f=>!a.worker||f.worker===a.worker)});
  if(a.action==='status')return plain({ops:d.ops,followups:d.followups});
  return plain(await d[a.action](a))
 };
 const root=element(),dialog=element(),doc={activeElement:null,addEventListener:(name,fn)=>{(d.events[name]??=[]).push(fn)},createElement:element,documentElement:{classList:{toggle(){}}},getSelection:()=>null};
 // A button of the dialog, as long as it is in there.
 const nodes=()=>[...dialog.html.matchAll(/<button[^>]*>/g)].map(([tag])=>{const go=attrs(tag)['data-go'];return {dataset:{go},focus(){doc.activeElement={go}},set disabled(v){d.disabled=v}}});
 Object.assign(dialog,{open:false,showModal(){dialog.open=true},querySelectorAll:q=>q.startsWith('[data-go^=')?nodes().filter(n=>n.dataset.go.startsWith('restore:')):[],
  querySelector:q=>q==='[data-go="close"]'?nodes().find(n=>n.dataset.go==='close'):null});
 const box=(kind,id)=>{const key=kind+':'+id;if(!d.boxes.has(key))d.boxes.set(key,{dataset:{[kind]:id},checked:false,indeterminate:false});return d.boxes.get(key)};
 const find=(q,el)=>{
  const at={'[data-review-pick]':'review-pick','[data-review-picks]':'review-picks'}[q];
  return at?[...el.all().matchAll(new RegExp('data-'+at+'="([^"]*)"','g'))].map(m=>box(at==='review-pick'?'reviewPick':'reviewPicks',m[1])):[]
 };
 const ui={};
 const given={state:{sessions:[s]},ui,dialog,document:doc,console:{info(){}},window:quiet({}),desktop:{enabled:true},storageKey:'t',localStorage:{getItem:()=>null,setItem(){}},glyphs:{},navigator:{platform:'Win'},
  setTimeout:(fn,ms)=>{if(ms<1000)setImmediate(fn);return 0},clearTimeout(){},cur:()=>s,lay:()=>({mode:d.mode}),modeOf:()=>4,localRoot:()=>({id:'app',level:4}),localRoots:[{id:'app',name:'app',level:4}],
  projectFor:()=>({roots:[{id:'app',name:'app',level:4}]}),projectHome:()=>false,nativeProjects:()=>false,agentOn:()=>true,composingFields:new Set(),tag:i=>'W'+i,
  $:(q,el)=>q==='[data-review]'&&!el?(d.mode===3?root:null):q==='#dialog'?dialog:el?find(q,el)[0]||null:q.startsWith('[data-go=')&&root.all().includes(q.slice(1,-1))?{}:null,$$:(q,el)=>el?find(q,el):[],
  toast:t=>d.toasts.push(t),highlightCode:String,perform:go=>{if(go==='mode:3'){d.mode=3;d.view.mount()}},save(){},render(){},update(){},focusDraft:()=>{d.focused='draft'},
  modal:(name,title,body)=>{ui.modal=name;dialog.innerHTML='<button data-go="close"></button><h2>'+title+'</h2>'+body;dialog.showModal()},closeModal:()=>{dialog.open=false;ui.modal=''},
  skiffMenus:{list:(anchor,items)=>d.menus.push(items)},places:{tree:()=>'',main:x=>d.main?.(x)||null},gitView:quiet({between:(...x)=>{d.compared=plain(x)}}),centre:quiet({}),
  hostQueue:quiet({on:()=>true,restores:()=>d.able,recovers:()=>true,redraw:()=>{d.redrawn++},recovery:()=>[]}),localHost:()=>({command:async(kind,a)=>{if(kind!=='restore')return {};const {session,project,...rest}=a;d.scope=[session,project];return call(rest)}}),
  sourceApi:async(_,{request})=>{d.asked.push(request);return request.action==='review'?{base:'HEAD',baseId:'1234567',added:1,removed:1,files:d.work||[]}:{stamp:'1',patches:(request.paths||[]).map(path=>({path,text:hunk(1,path)}))}},
  applyDialog:{local:t=>({local:t}),show:o=>{d.landing=o}},
  pickedRefs:{to:r=>({key:r.key,room:r}),make:async(to,items)=>{d.cites.push(plain(items));return items.map((x,i)=>({cite:'c'+d.cites.length+i,type:'change',session:to.key,label:'@변경'}))}},
  remoteUI:quiet({current:()=>peer,reviewable:r=>!!r?.gitRead,restores:()=>d.able,restoreCall:(r,a)=>d.able?call(a):Promise.reject(Error('업데이트')),asks:()=>true,free:()=>true,rooms:()=>[],keyOf:r=>r.key,notes:()=>[],
   applies:r=>({peer:r}),restored:()=>{d.redrawn++},ask:(...a)=>{d.told=a}})};
 d.mode=mode;
 Object.assign(d,{dialog,root,doc,ui,...page([helpers,read('git-model'),read('recovery'),read('restore'),read('review')],given,'{view:reviewView,restores,recovery}')});
 d.html=()=>root.all();
 d.bar=()=>root.children[0].html;
 d.act=go=>go.startsWith('review:')?d.view.act(go.slice(7)):d.restores.action(...go.split(':').slice(1));
 // Only what is on screen can be pressed.
 d.press=async go=>{assert.ok((dialog.open?dialog.html:d.html()).includes('data-go="'+go+'"'),go+' is offered');const done=d.act(go);await settle();return done};
 d.choose=(id,on=true)=>{for(const fn of d.events.change)fn({target:{dataset:{reviewPick:id},checked:on,hasAttribute:()=>false}})};
 d.chooseFile=(id,on=true)=>{for(const fn of d.events.change)fn({target:{dataset:{reviewPicks:id},checked:on,hasAttribute:()=>false}})};
 d.picks=()=>[...d.view.state().picks].sort();
 d.open=async(run='r1',uid=peer?'':'main')=>{d.view.act('run:'+run+(uid?':'+uid:''));await settle()};
 return d
}
const boxes=html=>[...html.matchAll(/data-review-pick="([^"]*)"/g)].map(m=>m[1]);

test('every block of an answer has a checkbox with a name, and none is chosen at first',async()=>{
 const d=desk({files:[file('src/a.js',['b1','b2']),file('one.js',['b3']),file('no.bin',[],{text:'',why:'binary'}),file('mix.js',['b4','b5'],{blocks:[block('b4'),block('b5','overlap')]}),
  file('new.js',['b6'],{kind:'added',text:'@@ -0,0 +1,1 @@\n+x\n'}),file('late.js',['b7'],{why:'expired',blocks:[block('b7','expired')]})]});
 await d.open();
 assert.deepEqual(d.scope,['main','app']);assert.deepEqual(d.sent[0],{action:'blocks',of:{run:'r1'}});
 // One hunk at line 1 included: its row is left out in the other scopes.
 assert.deepEqual(boxes(d.html()),['b1','b2','b3','b4','b6']);
 assert.deepEqual(d.picks(),[]);assert.ok([...d.boxes.values()].every(b=>!b.checked));
 assert.match(d.html(),/data-review-pick="b2" aria-label="src\/a\.js 40행 변경 선택"/);
 assert.match(d.html(),/data-review-picks="app\|\|one\.js" aria-label="one\.js 변경 모두 선택"/);
 assert.match(d.html(),/그 뒤에 같은 줄이 바뀌었어요/);assert.match(d.html(),/이 파일 형식은 되돌릴 수 없어요/);
 assert.equal(d.html().match(/복구 사본이 만료됐어요/g).length,1,'said once for the file');
 // Without a selection there is nothing to take back or to ask for.
 assert.doesNotMatch(d.bar(),/review:back|review:asks/);assert.match(d.bar(),/수정 요청/);
 assert.match(d.bar(),/이 답변/)
});
test('a selection survives a reload and closing the panel, and goes when a block is gone',async()=>{
 const d=desk();await d.open();
 d.choose('b1');d.choose('b3');
 assert.deepEqual(d.picks(),['b1','b3']);assert.match(text(d.bar()),/2곳 선택/);
 assert.deepEqual([d.boxes.get('reviewPicks:app||src/a.js').indeterminate,d.boxes.get('reviewPicks:app||src/b.js').checked],[true,true]);
 await d.view.act('reload');await settle();
 assert.deepEqual(d.picks(),['b1','b3']);
 // Another view and back: the same answer, with the same selection.
 d.mode=0;d.view.mount();assert.equal(d.view.state(),null);
 d.mode=3;d.view.mount();await settle();
 assert.deepEqual([d.view.state().scope,d.view.state().run,d.picks()],['run','r1',['b1','b3']]);
 assert.equal(d.boxes.get('reviewPick:b1').checked,true);
 d.blocks.files=[file('src/a.js',['b1','b2'])];await d.view.act('reload');await settle();
 assert.deepEqual(d.picks(),[],'never less than what was chosen');assert.doesNotMatch(d.bar(),/review:back/);
 d.chooseFile('app||src/a.js');assert.deepEqual(d.picks(),['b1','b2']);
 d.chooseFile('app||src/a.js',false);assert.deepEqual(d.picks(),[]);
 // Another answer starts without any.
 d.choose('b1');await d.open('r2');assert.deepEqual(d.picks(),[]);
 // An older host again: the view falls back to what it can show.
 d.mode=0;d.view.mount();d.able=false;d.mode=3;d.view.mount();await settle();
 assert.notEqual(d.view.state().scope,'run')
});
test('the same path of two workers stays apart, and a worker filter leaves out what it hides',async()=>{
 const d=desk({files:[file('a.js',['w1'],{worker:'one'}),file('a.js',['w2'],{worker:'two'})]});
 d.blocks.workers=[{session:'one',files:1},{session:'two',files:1}];
 await d.open();
 assert.deepEqual(d.root.children[2].children.map(el=>el.dataset.path),['app|one|a.js','app|two|a.js']);
 d.choose('w1');d.choose('w2');
 await d.press('review:only:two');
 assert.deepEqual(d.sent.at(-1),{action:'blocks',of:{run:'r1'},worker:'two'});
 assert.deepEqual(d.picks(),['w2']);assert.deepEqual(boxes(d.html()),['w2'])
});
test('the count is of blocks that will change, and what is already back is not in it',async()=>{
 const d=desk();await d.open();d.chooseFile('app||src/a.js');d.choose('b3');
 d.preview=q=>({id:q.id,version:'v',state:'preview',ready:true,count:2,remote:true,independent:[],parts:[part({files:[
  {path:'src/a.js',kind:'modified',text:hunk(1,'x'),why:null,blocks:[{id:'b1',state:'ready',why:null},{id:'b2',state:'already',why:null}]},
  {path:'src/b.js',kind:'modified',text:hunk(9,'y'),why:null,blocks:[{id:'b3',state:'ready',why:null}]}]})]});
 await d.press('review:back');
 const {id,...sent}=d.sent.at(-1);
 assert.match(id,/^[0-9a-f-]{36}$/);assert.deepEqual(sent,{action:'preview',of:{run:'r1'},pick:['b1','b2','b3']});
 const html=d.dialog.html;
 assert.match(text(html),/선택 2곳 되돌리기/);assert.match(text(html),/1곳 이미 복구됨/);assert.match(html,/skiff\/s\/1/);
 assert.doesNotMatch(html,/restore:go:prepare/);assert.doesNotMatch(html,/@@/);
 // All of it is back already: said, and nothing to press.
 const same=desk();await same.open();same.choose('b1');
 same.preview=q=>({id:q.id,version:'v',state:'preview',ready:false,count:0,remote:false,independent:[],parts:[part({files:[{path:'src/a.js',kind:'modified',text:'',why:null,blocks:[{id:'b1',state:'already',why:null}]}]})]});
 await same.press('review:back');
 assert.match(text(same.dialog.html),/이미 복구됨/);assert.doesNotMatch(same.dialog.html,/restore:(go|some|fix)/)
});
test('the close button has the focus and Enter never decides',async()=>{
 const d=desk();await d.open();d.choose('b1');await d.press('review:back');
 assert.equal(d.doc.activeElement.go,'close');
 assert.equal(d.dialog.html.indexOf('<button'),d.dialog.html.indexOf('<button data-go="close"'),'first in the order of the keyboard too');
 // Drawn again while it is open: still not on the action.
 d.apply=q=>op({id:q.id,state:'preview',after:null,why:'running'});
 await d.press('restore:go:files');
 assert.equal(d.doc.activeElement.go,'close');assert.ok(d.dialog.open);assert.match(text(d.dialog.html),/실행이 끝나면 확인할 수 있어요/);
 assert.deepEqual(d.sent.filter(a=>a.action==='apply').length,1);
 // Pressing Enter on it closes, and that is all.
 d.dialog.open=false;await d.act('restore:go:files');await settle();
 assert.equal(d.sent.filter(a=>a.action==='apply').length,1);assert.deepEqual(d.picks(),['b1'])
});
test('the decision names the preview on screen, goes once and is reported when it is over',async()=>{
 const d=desk();await d.open();d.choose('b1');d.choose('b2');await d.press('review:back');
 const seen=d.sent.at(-1),version='v'+d.sent.length;
 let answer;const real=d.apply;d.apply=q=>new Promise(r=>{answer=()=>r(real(q))});
 const one=d.act('restore:go:files');d.act('restore:go:files');await settle();
 assert.equal(d.disabled,true);d.ops=[op({id:seen.id})];answer();await one;await settle();
 assert.deepEqual(d.sent.filter(a=>a.action==='apply'),[{action:'apply',id:seen.id,version,way:'files'}]);
 assert.equal(d.dialog.open,false);assert.deepEqual(d.picks(),[]);
 assert.deepEqual(d.toasts,['복구 완료 · 2곳']);assert.ok(d.redrawn>=2)
});
test('a preview that no longer holds is made again and waits for another press',async()=>{
 const d=desk();await d.open();d.choose('b1');await d.press('review:back');
 const first=d.sent.at(-1).id;
 d.apply=q=>op({id:q.id,state:'stale',why:'edited',after:null});
 await d.press('restore:go:files');
 const again=d.sent.filter(a=>a.action==='preview');
 assert.equal(again.length,2);assert.notEqual(again[1].id,first);assert.deepEqual(again[1].pick,['b1']);
 assert.equal(d.sent.filter(a=>a.action==='apply').length,1);assert.ok(d.dialog.open);
 assert.match(text(d.dialog.html),/그 뒤에 파일이 바뀌었어요/);assert.deepEqual(d.picks(),['b1'])
});
test('what can be done apart is offered, never done instead',async()=>{
 const d=desk();await d.open();d.chooseFile('app||src/a.js');d.choose('b3');
 d.preview=q=>q.pick.length===1?({id:q.id,version:'v2',state:'preview',ready:true,count:1,remote:false,independent:[],parts:[part({files:[]})]}):
  ({id:q.id,version:'v1',state:'preview',ready:false,count:3,remote:false,independent:['b3'],parts:[part({files:[{path:'src/a.js',kind:'modified',text:'',why:null,blocks:[{id:'b1',state:'ready',why:'overlap'},{id:'b2',state:'ready',why:null}]}]}),part({n:1,name:'web',why:'staged'})]});
 await d.press('review:back');
 assert.doesNotMatch(d.dialog.html,/restore:go/);assert.match(text(d.dialog.html),/스테이징한 파일이에요/);assert.match(text(d.dialog.html),/수정 요청/);
 await d.act('restore:go:files');await settle();assert.equal(d.sent.filter(a=>a.action==='apply').length,0,'nothing on screen offered it');
 await d.press('restore:some');
 assert.deepEqual(d.sent.at(-1).pick,['b3']);assert.match(text(d.dialog.html),/선택 1곳 되돌리기/);
 assert.equal(d.sent.filter(a=>a.action==='apply').length,0)
});
test('a change that landed is taken back by a commit or only prepared',async()=>{
 const d=desk();await d.open();d.choose('b1');
 d.preview=q=>({id:q.id,version:'v',state:'preview',ready:true,count:1,remote:true,independent:[],parts:[part({route:'commit',target:'develop',remote:true})]});
 await d.press('review:back');
 assert.match(text(d.dialog.html),/develop.*후보만 준비 복구 커밋으로 로컬 반영/);assert.doesNotMatch(d.dialog.html,/restore:go:files/);
 await d.press('restore:go:prepare');assert.equal(d.sent.find(a=>a.action==='apply').way,'prepare')
});

const strings=require('./restore.js');
test('a result stands once, below the answer it came after',()=>{
 const runs=['r1','r1','r2','r2','r3'],at=ops=>[...strings.restorePlaces(ops,runs)].map(([i,list])=>[i,list.map(o=>o.id)]);
 assert.deepEqual(at([op({id:'b',after:'r2'}),op({id:'a',after:'r2'}),op({id:'c',after:'r1'})]),[[1,['c']],[3,['a','b']]]);
 // Its answer is on a page that is not loaded. A commit stands below the answer that made it.
 assert.deepEqual(at([op({after:'old'}),op({id:'k',kind:'commit',of:null,after:'r3'})]),[[4,['k']]]);
 assert.deepEqual(at([op({id:'p',by:'agent',state:'preview',after:null,of:{run:'r1'}})]),[[4,['p']]])
});
test('a result after a run without a row stands before the next answer',()=>{
 // A question, its answer and the summary of a team. Then the next question.
 const runs=['r1','r1',undefined,'r2','r2'],began=[undefined,1000,undefined,undefined,9000];
 const at=(op,n=5,own=true)=>[...strings.restorePlaces([op],runs.slice(0,n),own,began.slice(0,n)).keys()];
 for(const after of ['plan','summary'])assert.deepEqual([at(op({after,at:5}),3),at(op({after,at:5})),at(op({after,at:20}))],[[2],[2],[4]]);
 // It belongs to an older page, or to another conversation in the folder.
 assert.deepEqual([at(op({after:'plan',at:0})),at(op({after:'plan',at:5}),5,false)],[[],[]])
});
test('a result after a run without a row is there when nothing says when the rows began',()=>{
 // The question, plan and summary of two teams, as the window keeps them.
 const runs=Array(6).fill(undefined),at=(op,began=[],older=false,own=true)=>[...strings.restorePlaces([op],runs,own,began,older).keys()];
 const last=op({after:'summary',of:{run:'w1'},at:5});
 assert.deepEqual([at(last),at(last,[],true),at(last,[],false,false)],[[5],[],[]]);
 // Below the first team it stays there, also with an older page.
 const began=[1000,undefined,undefined,9000];
 assert.deepEqual([at(last,began),at(last,began,true),at(op({after:'summary',at:20}),began)],[[2],[2],[5]]);
 // What came right after an answer is where that one is: with a worker here.
 const again=op({id:'op2',of:{op:'op1'},after:'w1'});
 assert.deepEqual([at(op({after:'w1',of:{run:'w1'}})),[...strings.restorePlaces([again,op({of:{run:'w1'},after:'w1'})],runs,true,[],false)]],[[],[]])
});
test('a paired computer that reads the saved conversation has the result as well',()=>{
 const {sessionHistory,projectSessionRows}=require('./session-sync.js');
 const answer=(runId,startedAt)=>[{me:true,runId,text:'q',time:'1'},{runId,text:'a',time:'1',startedAt,outcome:'completed'}];
 const saved=[...answer('r1',1000),{me:true,text:'목표',time:'1',at:3000},{text:'정리',time:'1',teamSummary:true},...answer('r2',9000)];
 const place=(op,older)=>{
  const rows=projectSessionRows({provider:'codex'},JSON.parse(JSON.stringify(sessionHistory(saved))),[]);
  return [...strings.restorePlaces([op],rows.map(t=>t.run),true,rows.map(t=>t.startedAt),older).keys()].map(i=>rows[i].text||rows[i].prompt)
 };
 for(const older of [false,true])assert.deepEqual([place(op({after:'summary',at:5}),older),place(op({after:'summary',at:20}),older)],[['정리'],['a']])
});
test('the row names each part, what is left and why',()=>{
 globalThis.esc=String;globalThis.btn=(go,label)=>'['+go+'|'+label+']';
 const {restoreText,restoreRow,restoreReason}=strings,p=op().parts[0];
 const two=op({state:'partial',why:'staged',parts:[{...p,name:'API',route:'commit',remote:true},{...p,n:1,name:'웹',state:'held',why:'staged'}]});
 assert.equal(restoreText(two),'API 복구 완료 · 웹 보류 · 원격 미반영 · 스테이징한 파일이에요.');
 assert.equal(restoreText(op()),'복구 완료 · 2곳');
 assert.equal(restoreText(op(),{again:true}),'다시 적용 완료 · 2곳');
 assert.match(restoreRow(op(),{tail:':main'}),/\[restore:again:op1:main\|다시 적용\]/);
 assert.doesNotMatch(restoreRow(op(),{stands:false}),/다시 적용\]/);
 assert.doesNotMatch(restoreRow(op({again:false})),/다시 적용\]/,'the host cannot do it any more');
 const unsure=op({state:'unknown',again:false,parts:[{...p,state:'unknown'}]});
 assert.match(restoreRow(unsure),/확인 필요.*restore:check:op1/);
 // On another computer there is nothing to look at from here.
 assert.doesNotMatch(restoreRow(unsure,{host:'Mac'}),/restore:check/);assert.match(restoreRow(unsure,{host:'Mac'}),/실행 컴퓨터에서 확인하세요/);
 assert.match(restoreRow(op({kept:true,parts:[{...p,kept:true}]})),/밀려난 파일 보관됨.*restore:check/);
 assert.match(restoreRow(op({state:'waiting',again:false,parts:[{...p,route:'commit',state:'ready',apply:'op1'}]})),/반영 대기.*restore:land/);
 assert.match(restoreRow(op({by:'agent',state:'preview',after:null,again:false})),/restore:review:op1\|되돌리기 검토/);
 // A reason that was not sent is only a paired computer's.
 assert.equal(restoreReason('index-lock','Mac'),'실행 컴퓨터에서 확인하세요.');assert.doesNotMatch(restoreReason('index-lock'),/실행 컴퓨터/);
 assert.equal(restoreReason('level','Mac'),'이 프로젝트에 쓸 권한이 없어요.')
});
test('the answer says how much of it was taken back, until it is applied again',()=>{
 const left=ops=>strings.restoreLeft(ops,'r1'),first=op(),again=op({id:'op2',of:{op:'op1'},count:2}),back=op({id:'op3',of:{op:'op2'}});
 assert.equal(left([]),'');assert.equal(left([first]),'2곳 복구됨');
 assert.equal(left([op({id:'x',count:1}),first]),'3곳 복구됨');
 assert.equal(left([again,first]),'');assert.equal(left([back,again,first]),'2곳 복구됨');
 assert.equal(left([op({state:'held'})]),'');assert.equal(left([op({state:'partial'})]),'일부 복구됨')
});

// The transcript itself: rows are kept by their key and compared by what they say.
function transcript(d,ops){
 const roots=html=>{
  const out=[];let depth=0,from=0;
  for(const m of html.matchAll(/<(\/?)[\w-]+[^>]*>/g)){if(!m[1]&&!depth)from=m.index;depth+=m[1]?-1:1;if(!depth)out.push(html.slice(from,m.index+m[0].length))}
  return out
 };
 const inner={kids:[],get firstElementChild(){return inner.kids[0]||null},replaceChildren(f){inner.kids=[];for(const n of [...(f?.kids||[])])inner.insertBefore(n,null)},
  insertBefore(n,at){n.remove();inner.kids.splice(at?inner.kids.indexOf(at):inner.kids.length,0,n);n.parentNode=inner}};
 const node=html=>{const n={html,dataset:{},parentNode:null,remove(){const p=n.parentNode;if(p){p.kids.splice(p.kids.indexOf(n),1);n.parentNode=null}},get nextElementSibling(){return n.parentNode?.kids[n.parentNode.kids.indexOf(n)+1]||null}};return n};
 const doc={createElement:()=>{const t={content:{kids:[],get firstElementChild(){return t.content.kids[0]||null}},set innerHTML(v){t.content.kids=roots(v).map(node);for(const n of t.content.kids)n.parentNode=t.content}};return t}};
 let offset=0;
 const s={uid:'main',localId:'app',provider:'codex',parent:null,messages:[]};
 const src=read('timeline');
 const update=page([src.slice(src.indexOf('function replyStamp'))+'\nconst s=state.sessions[0],message=(m,j)=>"<article>"+(m.me?"Q "+m.runId:"A "+m.runId+(/> *(\\d+)곳 복구됨/.exec(restores.head(s,m.runId,m.workspaceChanges?.record))?.[1]?" -"+RegExp.$1:""))+"</article>";'],
  {document:doc,state:{folds:{},sessions:[s]},chatMemory:{offset:()=>offset,count:x=>offset+x.messages.length,failed:()=>false,PAGE:20},readingPositions:new Map(),historyLimits:new Map(),historyStarts:new Map(),
   nativeProjects:()=>true,recovery:{look(){},hidden:()=>false,stamp:()=>'',count:()=>'',row:()=>''},restores:d.restores,changeTotal:()=>1,inlineWorkers:()=>'',btn:()=>'<b></b>',workerSummary:(x,j,end)=>'<section>'+j+'-'+end+'</section>'},'updateHistory');
 return {s,draw:(start=0)=>{offset=start;update(s,inner)},shown:()=>inner.kids.map(n=>text(n.html)),nodes:()=>inner.kids}
}
test('the transcript shows a result once, also after paging, and redraws only its row',async()=>{
 const d=desk({mode:0}),t=transcript(d);
 const talk=n=>['r1','r2','r3'].slice(n).flatMap(runId=>[{me:true,runId,text:'q'},{runId,text:'a',workspaceChanges:{record:true}}]);
 t.s.messages=talk(1);d.ops=[op({after:'r2'}),op({id:'old',after:'r1'})];
 t.draw(2);await settle();t.draw(2);
 assert.deepEqual(t.shown(),['','Q r2','A r2','복구 완료 · 2곳 다시 적용','Q r3','A r3']);
 // The earlier page arrives with the answer the other one belongs to.
 t.s.messages=talk(0);t.draw(0);
 assert.deepEqual(t.shown(),['Q r1','A r1 -4','복구 완료 · 2곳 다시 적용','Q r2','A r2','복구 완료 · 2곳 다시 적용','Q r3','A r3']);
 const all=t.nodes().slice();
 d.ops=[op({after:'r2',state:'unknown',again:false,parts:[{...op().parts[0],state:'unknown'}]}),d.ops[1]];
 d.restores.event('main');await settle();t.draw(0);
 assert.equal(t.shown().filter(x=>/확인 필요/.test(x)).length,1);assert.equal(t.shown()[1],'A r1 -2');
 // The answer it was taken from says so too; the others stay the same nodes.
 assert.deepEqual(t.nodes().map((n,i)=>n===all[i]),[true,false,true,true,true,false,true,true]);
 // Reports of workers share one row. What came after them stands below it.
 t.s.messages=[...talk(2),{workerReport:true,runId:'w1'},{workerReport:true,runId:'w2'},{me:true,runId:'r4'}];
 d.ops=[op({after:'w1'})];d.restores.event('main');await settle();t.draw(4);
 assert.deepEqual(t.shown(),['','Q r3','A r3','2-4','복구 완료 · 2곳 다시 적용','Q r4']);
 // A team alone, then an answer: what followed the summary stands between.
 const team=[{me:true,text:'목표',at:1000},{text:'정리',teamSummary:true}];
 t.s.messages=[...team];d.ops=[op({after:'summary',of:{run:'w1'},at:5})];d.restores.event('main');await settle();t.draw(0);
 assert.deepEqual(t.shown().map(x=>x.includes('복구 완료')),[false,false,true]);
 t.s.messages=[...team,{me:true,runId:'r5'},{runId:'r5',text:'a',startedAt:9000}];t.draw(0);
 assert.deepEqual(t.shown().map(x=>x.includes('복구 완료')),[false,false,true,false,false])
});

test('applying it again takes back exactly that restore',async()=>{
 const d=desk({mode:0});d.ops=[op()];
 d.restores.rows(d.s,['r1']);await settle();
 assert.match(d.restores.head(d.s,'r1',true),/2곳 복구됨.*data-go="review:run:r1:main"/);
 await d.act('restore:again:op1:main');await settle();
 const {id,...sent}=d.sent.at(-1);
 assert.deepEqual(sent,{action:'preview',of:{op:'op1'},pick:'all'});assert.match(text(d.dialog.html),/선택 \d+곳 다시 적용/);
 // Done: the answer is as it was, and that one can be taken back in turn.
 d.dialog.open=false;d.ops=[op({id:'op2',of:{op:'op1'},after:'r1'}),op()];d.restores.event('main');await settle();
 assert.doesNotMatch(d.restores.head(d.s,'r1',true),/복구됨/);
 const rows=d.restores.rows(d.s,['r1']).get(0).map(([,html])=>html);
 assert.match(rows[1],/다시 적용 완료.*restore:again:op2:main.*다시 되돌리기/);assert.doesNotMatch(rows[0],/restore:again/)
});
test('an unproven result is asked about and settled by the user',async()=>{
 const d=desk({mode:0}),p=op().parts[0];
 d.ops=[op({state:'unknown',again:false,parts:[{...p,state:'unknown'}]})];
 d.restores.rows(d.s,['r1']);await settle();
 // The host can tell now.
 d.check=()=>op();await d.act('restore:check:op1:main');await settle();
 assert.equal(d.dialog.open,false);assert.deepEqual(d.toasts,['복구 완료 · 2곳']);
 // It cannot: which file, and what it is now beside the one put aside.
 const kept=op({state:'unknown',again:false,parts:[{...p,state:'unknown'}]});
 d.ops=[kept];d.restores.event('main');await settle();
 d.check=()=>kept;d.kept=()=>({files:[{path:'src/a.js',text:hunk(1,'mine')},{path:'src/b.js',text:'@@ -0,0 +1 @@\n+only\n',old:false},{path:'src/c.js',text:'',old:false}]});d.resolve=()=>op();
 await d.act('restore:check:op1:main');await settle();
 assert.deepEqual(d.sent.find(a=>a.action==='kept'),{action:'kept',id:'op1',n:0});
 assert.match(text(d.dialog.html),/a\.js.*보관된 파일 → 현재 파일.*new mine.*b\.js src 현재 파일.*only.*c\.js src 현재 파일 확인함/);
 assert.doesNotMatch(d.dialog.html,/내용 차이가 없습니다/);assert.equal(d.doc.activeElement.go,'close');
 await d.press('restore:settle:0');
 assert.deepEqual(d.sent.find(a=>a.action==='resolve'),{action:'resolve',id:'op1',n:0});assert.equal(d.dialog.open,false)
});

test('a result whose files cannot be read is still settled, a kept file is not',async()=>{
 const d=desk({mode:0}),p=op().parts[0],lost=op({state:'unknown',again:false,parts:[{...p,state:'unknown'}]});
 d.ops=[lost];d.restores.rows(d.s,['r1']);await settle();
 d.check=()=>lost;d.kept=()=>{throw '작업 폴더를 찾을 수 없습니다.'};d.resolve=()=>op();
 await d.act('restore:check:op1:main');await settle();
 assert.match(text(d.dialog.html),/작업 폴더를 찾을 수 없습니다\. 확인함/);
 await d.press('restore:settle:0');assert.equal(d.sent.at(-1).action,'resolve');
 d.ops=[op({state:'partial',parts:[{...p,state:'held',kept:true}]})];d.restores.event('main');await settle();
 await d.act('restore:check:op1:main');await settle();
 assert.equal(d.dialog.open,false);assert.match(d.toasts.at(-1),/작업 폴더를 찾을 수 없습니다/)
});
test('a commit a hook changed opens what the hook changed',async()=>{
 const d=desk({mode:0}),p={...op().parts[0],state:'held',commit:'c'.repeat(40),files:3};
 const held=more=>op({kind:'commit',by:'agent',again:false,state:'held',why:'review',parts:[{...p,...more}]});
 d.ops=[held({tree:'e'.repeat(40)})];d.restores.rows(d.s,['r1']);await settle();
 const [[,html]]=d.restores.rows(d.s,['r1']).get(0);
 assert.match(html,/커밋 확인 필요.*data-go="restore:compare:op1:main".*변경 보기/);
 await d.act('restore:compare:op1:main');await settle();
 assert.deepEqual(d.compared,['app',{from:'e'.repeat(40),to:'c'.repeat(40)},'훅이 바꾼 내용']);
 // Nothing to compare with: the files went on, or it is another computer.
 d.ops=[{...held(),why:'changed'}];d.restores.event('main');await settle();
 const [[,plainRow]]=d.restores.rows(d.s,['r1']).get(0);
 assert.match(plainRow,/그 뒤에 파일이 바뀌었어요/);assert.doesNotMatch(plainRow,/restore:compare/)
});
test('a commit a hook changed goes on when the user says so, on its own computer only',async()=>{
 const d=desk({mode:0}),p={...op().parts[0],state:'held',tree:'e'.repeat(40),commit:'c'.repeat(40),files:3};
 const held=more=>op({kind:'commit',by:'agent',again:false,state:'held',why:'review',parts:[{...p,...more}]});
 // The host says whether it can still be taken.
 d.ops=[held()];d.restores.rows(d.s,['r1']);await settle();
 assert.doesNotMatch(d.restores.rows(d.s,['r1']).get(0)[0][1],/restore:proceed/);
 await d.act('restore:proceed:op1:main');assert.ok(!d.sent.some(a=>a.action==='proceed'));
 d.ops=[held({pass:true})];d.restores.event('main');await settle();
 const row=d.restores.rows(d.s,['r1']).get(0)[0][1];
 assert.match(row,/restore:compare:op1:main".*변경 보기.*restore:proceed:op1:main".*이대로 진행/);
 assert.doesNotMatch(row,/primary/);
 d.proceed=()=>op({kind:'commit',by:'agent',again:false,accepted:true,parts:[{...p,state:'done',land:'open',apply:'a1'}]});
 await d.act('restore:proceed:op1:main');await settle();
 assert.deepEqual(d.sent.filter(a=>a.action==='proceed'),[{action:'proceed',id:'op1',commit:'c'.repeat(40)}]);
 const after=d.restores.rows(d.s,['r1']).get(0)[0][1];
 assert.match(after,/커밋 완료 · ccccccc · 파일 3개 · 직접 확인함/);assert.match(after,/restore:land:op1:main/);assert.doesNotMatch(after,/restore:proceed/);
 // Another computer has the button.
 globalThis.esc=String;globalThis.btn=(go,label)=>'['+go+'|'+label+']';
 assert.doesNotMatch(strings.restoreRow(held({pass:true}),{host:'맥'}),/proceed/)
});
test('a result that is looked up late opens nothing over what was opened meanwhile',async()=>{
 const d=desk({mode:0}),p={...op().parts[0],state:'unknown',kept:true},kept=op({state:'unknown',again:false,parts:[p]});
 d.ops=[kept];d.restores.rows(d.s,['r1']);await settle();
 let go;d.check=()=>new Promise(r=>go=()=>r(kept));d.kept=()=>({files:[{path:'src/a.js',text:hunk(1,'mine')}]});
 const done=d.act('restore:check:op1:main');await settle();
 d.ui.modal='handover';d.dialog.open=true;go();await done;await settle();
 assert.equal(d.ui.modal,'handover')
});
test('what the main did about chosen changes says how it is known, and why not',()=>{
 globalThis.esc=String;globalThis.btn=(go,label)=>'['+go+'|'+label+']';
 const {restoreText,restoreRow,gitReason}=strings,p={...op().parts[0],commit:'0123456789abcdef',apply:'op1',land:'open',files:3};
 const commit=more=>op({kind:'commit',by:'agent',again:false,parts:[p],...more});
 assert.equal(restoreText(commit()),'커밋 완료 · 0123456 · 파일 3개');
 assert.match(restoreRow(commit(),{tail:':main'}),/^<div[^>]*aria-label="커밋 결과".*\[restore:land:op1:main\|반영\]<\/div>$/);
 const landed=commit({parts:[{...p,land:'done'}]});
 assert.equal(restoreText(landed),'커밋 완료 · 0123456 · 파일 3개 · 로컬 반영됨');assert.doesNotMatch(restoreRow(landed),/restore:/);
 assert.equal(restoreText(commit({parts:[{...p,state:'already',land:undefined}]})),'이미 커밋됨 · 0123456');
 assert.equal(restoreText(commit({state:'held',why:'review'})),'커밋 확인 필요 · 0123456 · 훅이 선택한 내용을 바꿨어요.');
 assert.equal(restoreText(commit({state:'held',why:'timeout',parts:[{...p,commit:null,land:undefined}]})),'커밋 보류 · 제한 시간 안에 끝나지 않았어요.');
 assert.equal(restoreText(commit({state:'running',parts:[{...p,commit:null,land:undefined}]})),'커밋 중');
 const sent=(kind,more,part)=>op({kind,by:'agent',again:false,count:2,parts:[{...op().parts[0],route:'remote',label:'origin · main',...part}],...more});
 assert.equal(restoreText(sent('push',{seen:'own'})),'푸시 완료 · origin · main · 커밋 2개');
 // Found there later is not the same as having seen it done.
 assert.equal(restoreText(sent('push',{seen:'remote'})),'원격에 반영됨 · origin · main');
 assert.equal(restoreText(sent('push',{seen:'user'})),'푸시 완료 · origin · main · 커밋 2개 · 직접 확인함');
 assert.equal(restoreText(sent('push',{state:'unknown'})),'푸시 결과 확인 필요 · origin · main');
 assert.equal(restoreText(sent('push',{state:'held',why:'extra'})),'푸시 보류 · origin · main · 선택하지 않은 커밋이 함께 있어요.');
 const url='https://github.com/owner/name/pull/7',pr=sent('pr',{seen:'own'},{label:'origin · main ← topic',url});
 assert.equal(restoreText(pr),'PR 생성 완료 · origin · main ← topic · #7');assert.match(restoreRow(pr),/restore:link:op1\|주소 복사/);
 assert.match(restoreText(sent('pr',{seen:'remote'},{state:'already',url})),/^열린 PR 있음 .* #7$/);
 // Its commits are in the base already. There is no pull request.
 assert.equal(restoreText(sent('pr',{seen:'own'},{state:'already',label:'origin · main ← topic'})),'원격에 반영됨 · origin · main ← topic');
 // It is looked up on the card of what waits for the user, not here.
 assert.doesNotMatch(restoreRow(sent('push',{state:'unknown'})),/restore:/);
 assert.equal(gitReason('auth'),'원격 로그인을 확인하세요.');assert.equal(gitReason('x','Mac'),'실행 컴퓨터에서 확인하세요.');
 // What the host can say of a push has words of its own.
 for(const why of ['many','unknown'])for(const host of ['','Mac'])assert.doesNotMatch(gitReason(why,host),/실행/,why);
 assert.equal(gitReason('review'),'훅이 선택한 내용을 바꿨어요.');
 assert.equal(gitReason('review','Mac'),'훅이 선택한 내용을 바꿨어요. 실행 컴퓨터에서 확인하세요.')
});
test('only a preview made of commits alone can be prepared without applying it',async()=>{
 const d=desk();await d.open();d.choose('b1');
 d.preview=q=>({id:q.id,version:'v',state:'preview',ready:true,count:1,remote:false,independent:[],parts:[part({route:'commit'}),part({n:1,name:'web'})]});
 await d.press('review:back');
 assert.match(d.dialog.html,/restore:go:commit/);assert.doesNotMatch(d.dialog.html,/후보만 준비/)
});
test('a request for Git carries the chosen parts of each repository and what is wanted',async()=>{
 const d=desk({files:[file('a.js',['b1','b2']),file('b.js',['b3'],{project:'web'})]});await d.open();
 d.choose('b2');d.choose('b3');
 await d.press('review:asks');
 assert.deepEqual(d.menus.at(-1).map(x=>x.label),['커밋 요청','푸시 요청','PR 요청']);
 d.act('review:ask:commit');await settle();
 assert.deepEqual(d.cites,[[{kind:'change',source:{project:'app',of:{run:'r1'},pick:['b2'],want:'commit'}},{kind:'change',source:{project:'web',of:{run:'r1'},pick:['b3'],want:'commit'}}]]);
 assert.deepEqual([d.s.draft,d.s.refs.map(x=>x.cite),d.s.edit.prior],['선택한 변경을 커밋해 줘.',['c10','c11'],{draft:'쓰던 글',refs:[{id:'mine'}]}]);
 assert.equal(d.sent.filter(a=>a.action==='apply').length,0)
});

test('requests in the draft field: the host refuses, and an open correction is not replaced',async()=>{
 const d=desk();await d.open();d.choose('b1');
 d.s.edit={of:'r1',text:'원문',prior:{draft:'앞 글',refs:[]}};
 await d.act('review:ask:commit');
 assert.deepEqual([d.cites.length,d.s.draft,d.toasts],[0,'쓰던 글',['수정 중인 요청을 먼저 보내거나 취소하세요.']]);
 delete d.s.edit;
 // One request may take the place of another, until something is written into it.
 await d.act('review:ask:commit');await d.act('review:ask:pr');
 assert.deepEqual([d.s.edit.name,d.s.edit.prior.draft],['PR 요청','쓰던 글']);
 d.s.draft+=' 제목은 짧게';await d.act('review:ask:push');
 assert.deepEqual([d.s.edit.name,d.s.draft],['PR 요청','선택한 변경으로 PR을 만들어 줘. 제목은 짧게']);
 assert.deepEqual(d.picks(),['b1'],'nothing was sent yet')
});
test('uncommitted work can be named in a request as a whole, and is never restored',async()=>{
 const d=desk({mode:0});d.work=[{path:'a.js',added:1,removed:1,mark:'m'}];
 d.view.act('open');await settle();
 assert.equal(d.view.state().scope,'work');assert.doesNotMatch(d.bar(),/review:back/);
 assert.deepEqual(boxes(d.html()),[],'the host does not name its blocks yet');
 await d.act('review:ask:commit');
 assert.deepEqual(d.cites,[[{kind:'change',source:{project:'app',of:{scope:'work'},pick:'all',want:'commit'}}]])
});

test('blocks of uncommitted work are chosen for a request only',async()=>{
 const d=desk({mode:0});d.work=[{path:'a.js',added:2,removed:2,mark:'m'},{path:'.env',added:1,removed:0,mark:'n',locked:true}];
 d.open_work=[file('a.js',['w1','w2'])];
 d.view.act('open');await settle();
 assert.deepEqual(d.sent.at(-1),{action:'blocks',of:{scope:'work'}});
 assert.deepEqual(boxes(d.html()),['w1','w2']);
 d.choose('w2');
 assert.match(text(d.bar()),/1곳 선택/);assert.doesNotMatch(d.bar(),/review:back/);
 await d.press('review:asks');assert.deepEqual(d.menus.at(-1).map(x=>x.label),['커밋 요청','푸시 요청','PR 요청']);
 await d.act('review:ask:push');
 assert.deepEqual(d.cites,[[{kind:'change',source:{project:'app',of:{scope:'work'},pick:['w2'],want:'push'}}]])
});

const room=more=>({key:'mac/s',id:'s',start:1,peer:'mac',host:'Mac',session:true,gitRead:true,live:true,provider:'codex',name:'대화',...more});
test('only the last queued edit shows its own live review and landing on both computers',async()=>{
 for(const peer of [null,room({changes:'1'})]){
  const d=desk({peer}),s=peer?{peer}:d.s;
  for(const [state,label] of [['checking','메인 검증 중'],['held','반영 보류'],['applying','반영 중'],['applied','자동 반영 완료']]){
   d.followups=[{run:'r2',state}];
   if(peer){peer.changes=state;await d.restores.sync(peer)}
   else if(!d.sent.length){d.restores.rows(s,['r1','r2']);await settle()}
   else{d.restores.event('main');await settle()}
   assert.equal(text(d.restores.head(s,'r2',true)),label+' 변경 검토');
   assert.equal(text(d.restores.head(s,'r1',true)),'변경 검토');
   assert.equal(d.restores.head(s,'r2',false),'')
  }
 }
});
test('an older version offers nothing of it, here and on a paired computer',async()=>{
 for(const peer of [null,room()]){
  const d=desk({restore:0,peer}),s=peer?{peer}:d.s;
  assert.equal(d.restores.head(s,'r1',true),'');assert.equal(d.restores.rows(s,['r1']).size,0);
  if(peer){peer.changes='1';await d.restores.sync(peer)}else{d.restores.event('main');await settle()}
  d.work=[{path:'a.js',added:1,removed:1,mark:'m'}];d.view.act('open');await settle();
  assert.doesNotMatch(d.bar(),/review:asks|review:back/);assert.deepEqual(d.sent,[])
 }
});
test('a paired conversation reads results when its stamp changes, and says ids for all',async()=>{
 const peer=room({changes:'1'}),d=desk({peer,mode:0});
 d.ops=[op({parts:[{...op().parts[0],kept:true}]})];
 await d.restores.sync(peer);await d.restores.sync(peer);
 assert.equal(d.sent.length,1,'once for each stamp');assert.equal(d.redrawn,1);
 const [[,html]]=d.restores.rows({peer},['r1']).get(0);
 assert.match(html,/data-go="restore:again:op1"/);assert.doesNotMatch(html,/restore:check/,'its files are looked at there');
 assert.match(d.restores.head({peer},'r1',true),/2곳 복구됨.*data-go="review:run:r1"/);
 // What failed is asked for again later, not at once.
 peer.changes='2';d.fail='remote_offline: 끊김';await d.restores.sync(peer);await d.restores.sync(peer);
 assert.equal(d.sent.length,2);assert.equal(d.restores.rows({peer},['r1']).size,1);
 // The system error behind it is not for the screen.
 d.fail='remote_offline: IO error (os error 10060)';await d.act('restore:again:op1');await settle();
 assert.match(text(d.dialog.html),/연결이 끊겨 결과를 받지 못했어요\./);assert.doesNotMatch(d.dialog.html,/os error/);
 d.dialog.open=false;d.fail=null;await d.act('restore:again:op1');await settle();
 assert.deepEqual(d.sent.slice(-2).map(({id,...a})=>a),[{action:'blocks',of:{op:'op1'}},{action:'preview',of:{op:'op1'},pick:['b1','b2','b3']}]);
 assert.match(text(d.dialog.html),/Mac · 독립 작업 · main/)
});
test('a selection on a paired computer goes to its main as a request',async()=>{
 const peer=room(),d=desk({peer,mode:0});
 await d.open();d.choose('b1');assert.match(d.bar(),/review:back.*review:asks/);
 await d.act('review:ask:push');
 assert.equal(d.told[0],peer);assert.deepEqual(d.told.slice(1,3),['푸시 요청','선택한 변경을 푸시해 줘.']);
 assert.deepEqual([d.s.draft,d.s.edit],['쓰던 글',undefined])
});

test('a file that cannot be chosen still shows its lines before a commit',async()=>{
 const whys=['filter','encoding','mode','size','eol','busy'],d=desk({mode:0});
 d.work=[...whys,'free'].map(name=>({path:name+'.c',added:1,removed:1,mark:'m'}));
 d.open_work=[...whys.map(why=>file(why+'.c',[],{text:'',why})),file('free.c',['w1'])];
 d.view.act('open');await settle();
 assert.deepEqual(d.asked.filter(q=>q.action==='reviewPatch').flatMap(q=>q.paths),whys.map(w=>w+'.c'));
 for(const why of whys)assert.match(d.html(),new RegExp('new '+why+'\\.c'),why);
 // Nothing is restored here, so nobody is told that it cannot be.
 assert.deepEqual(boxes(d.html()),['w1']);assert.doesNotMatch(text(d.html()),/되돌릴 수 없어요|사용 중이에요/)
});
test('a held place shows what was chosen and what came after it',async()=>{
 const d=desk();await d.open();d.chooseFile('app||src/a.js');
 d.preview=q=>({id:q.id,version:'v',state:'preview',ready:false,count:2,remote:false,independent:['b2'],why:'overlap',parts:[part({files:[
  {path:'src/a.js',kind:'modified',text:'',why:null,blocks:[{id:'b1',state:'ready',why:'overlap'},{id:'b2',state:'ready',why:null}],sides:{undo:hunk(2,'chosen'),since:hunk(2,'later')}},
  {path:'src/b.js',kind:'modified',text:'',why:null,blocks:[{id:'b3',state:'ready',why:'overlap'}],sides:{undo:hunk(9,'only'),since:''}}]})]});
 await d.press('review:back');
 assert.match(text(d.dialog.html),/그 뒤에 같은 줄이 바뀌었어요\. 되돌릴 내용 .*new chosen.* 그 뒤에 바뀐 내용 .*new later.*b\.js.*되돌릴 내용 .*new only/);
 assert.equal(d.dialog.html.match(/그 뒤에 바뀐 내용/g).length,1,'nothing is said about a side without a difference');
 assert.doesNotMatch(d.dialog.html,/restore:go/)
});
test('an answer nobody can prove is shown with its files, and the last one with its lines',async()=>{
 const why='shared',all=['a.js','b.js'].map(name=>file(name,[],{text:'',why}));
 const d=desk({files:all});d.blocks.why=why;d.s.messages=[{me:true,runId:'r1'},{runId:'r1'},{me:true,runId:'r2'},{runId:'r2'}];
 await d.open('r1');
 assert.equal(d.view.state().scope,'run');assert.match(text(d.html()),/a\.js.*b\.js/);
 assert.equal(text(d.html()).match(/작성자를 확인할 수 없어요/g).length,1,'one reason for all of them');
 assert.match(text(d.bar()),/파일 2개/);assert.doesNotMatch(text(d.bar()),/\+0|−0/);assert.match(d.bar(),/수정 요청/);
 assert.deepEqual(d.asked.filter(q=>q.action==='review').length,0);
 // What is in the folder since the last answer began is known.
 d.work=[{path:'a.js',added:1,removed:1,mark:'m'}];
 await d.open('r2');
 assert.equal(d.view.state().scope,'last');assert.match(text(d.html()),/new a\.js/);
 // Chosen by name it stays what was chosen.
 await d.act('review:scope:run');await settle();
 assert.equal(d.view.state().scope,'run');assert.match(text(d.html()),/작성자를 확인할 수 없어요/);
 // Nothing there either: the files are named.
 d.work=[];await d.open('r2');
 assert.equal(d.view.state().scope,'run');assert.match(text(d.html()),/a\.js.*b\.js/)
});
test('only an answer the host has a record of is offered',async()=>{
 const d=desk({mode:0}),{sharedFiles}=require('./session-sync.js');
 assert.match(d.restores.head(d.s,'r1',true),/변경 검토/);
 for(const record of [undefined,false])assert.equal(d.restores.head(d.s,'r1',record),'');
 // It goes along with the names a paired computer gets.
 const row={path:'a.js',kind:'modified',tracked:true};
 assert.deepEqual(sharedFiles({rows:[row],partial:false,record:true}),{rows:[row],partial:false,record:true});
 assert.deepEqual(sharedFiles({rows:[row],partial:false}),{rows:[row],partial:false})
});
test('applying it again on a paired computer leaves nothing out without a word',async()=>{
 const peer=room({changes:'1'}),d=desk({peer,mode:0});d.ops=[op()];await d.restores.sync(peer);
 d.blocks.files=[file('a.js',['b1']),file('b.js',['b2'],{blocks:[block('b2','expired')]})];
 d.preview=q=>({id:q.id,version:'v',state:'preview',ready:false,count:2,remote:false,independent:['b1'],parts:[part({files:[
  {path:'a.js',kind:'modified',text:hunk(1,'x'),why:null,blocks:[{id:'b1',state:'ready',why:null}]},{path:'b.js',kind:'modified',text:'',why:null,blocks:[{id:'b2',state:'ready',why:'expired'}]}]})]});
 await d.act('restore:again:op1');await settle();
 assert.deepEqual(d.sent.at(-1).pick,['b1','b2']);
 assert.match(text(d.dialog.html),/b\.js 복구 사본이 만료됐어요\. .*가능한 1곳만 선택/);assert.doesNotMatch(d.dialog.html,/restore:go/);
 // One without any part to name is said beside what is left.
 d.dialog.open=false;d.blocks.files[1]=file('b.js',[],{text:'',why:'expired'});
 d.preview=q=>({id:q.id,version:'v',state:'preview',ready:true,count:1,remote:false,independent:[],parts:[part({files:[{path:'a.js',kind:'modified',text:hunk(1,'x'),why:null,blocks:[{id:'b1',state:'ready',why:null}]}]})]});
 await d.act('restore:again:op1');await settle();
 assert.match(text(d.dialog.html),/파일 1개 제외 · 복구 사본이 만료됐어요\..*선택 1곳 다시 적용/)
});
test('a preview the agent made that is held says why and leads to the lines',async()=>{
 const d=desk({mode:0}),held=op({id:'p1',by:'agent',state:'preview',after:null,again:false,ready:false,why:'overlap',count:1});
 d.ops=[held];d.restores.rows(d.s,['r1']);await settle();
 const [[,html]]=d.restores.rows(d.s,['r1']).get(0);
 assert.match(text(html),/^되돌리기 보류 · 그 뒤에 같은 줄이 바뀌었어요\. 되돌리기 검토$/);assert.match(html,/ gold"/);
 assert.equal(strings.restoreText({...held,ready:true,why:null}),'되돌리기 1곳 준비됨');assert.equal(strings.restoreText({...held,why:null}),'이미 복구됨');
 d.preview=q=>({id:q.id,version:'v',state:'preview',ready:false,count:1,remote:false,independent:[],parts:[part({files:[{path:'src/a.js',kind:'modified',text:'',why:null,blocks:[{id:'b1',state:'ready',why:'overlap'}]}]})]});
 await d.act('restore:review:p1:main');await settle();
 assert.match(text(d.dialog.html),/수정 요청/);
 await d.press('restore:fix');
 // The answer it is about, at its first line.
 assert.equal(d.dialog.open,false);assert.deepEqual([d.view.state().scope,d.view.state().run],['run','r1']);
 assert.deepEqual([d.view.state().edit.path,d.view.state().edit.run],['src/a.js','r1']);
 // And from a restore that cannot be applied again.
 d.act('review:cancel');d.ops=[op()];d.restores.event('main');await settle();
 await d.act('restore:again:op1:main');await settle();await d.press('restore:fix');
 assert.deepEqual([d.view.state().run,d.view.state().edit.path],['r1','src/a.js'])
});
test('what the agent prepared is offered in its own conversation only',async()=>{
 const d=desk({mode:0}),worker={uid:'w',localId:'app',provider:'codex',parent:0,parentUid:'main',messages:[]};
 d.main=s=>s.uid==='w'?d.s:null;d.ops=[op({id:'p',by:'agent',state:'preview',after:null,ready:true}),op({id:'a',after:'w1',of:{run:'w1'}})];
 d.restores.rows(d.s,['r1','r2']);await settle();
 const ids=(s,runs)=>[...d.restores.rows(s,runs)].map(([i,list])=>[i,list.map(([key])=>key)]);
 assert.deepEqual(ids(d.s,['r1','r2']),[[1,['restore-p']]]);assert.deepEqual(ids(worker,['w1']),[[0,['restore-a']]])
});
test('comments and picks stay with what they were made for',async()=>{
 const d=desk();await d.open();
 const note={id:'n',path:'src/a.js',line:1,side:'b',code:'new b1',text:'의견',repo:'app',workerId:'',run:'r1',scope:'run'};
 d.s.notes=[note];d.choose('b1');
 // A request for Git says nothing about the lines.
 await d.act('review:ask:commit');d.view.attach(d.s);
 assert.deepEqual([d.s.draft,d.s.notes.length,d.view.sending(d.s)],['선택한 변경을 커밋해 줘.',1,'']);
 d.recovery.leave(d.s);d.view.attach(d.s);
 assert.match(d.s.draft,/^쓰던 글\n\n변경 검토 의견\n\n- .*src\/a\.js 1행/);assert.deepEqual(d.s.notes,[]);
 // Other changes are another choice, also where a part has the same name.
 d.work=[{path:'src/a.js',added:1,removed:1,mark:'m'}];d.open_work=[file('src/a.js',['b1','b2'])];d.choose('b1');await d.act('review:scope:work');await settle();
 assert.deepEqual(d.picks(),[]);await d.act('review:scope:run');await settle();assert.deepEqual(d.picks(),[]);
 // A request for a change starts at a line: of what is chosen, or the first.
 d.choose('b2');await d.act('review:fix');assert.equal(d.view.state().edit.line,41);
 await d.act('review:cancel');d.choose('b2',false);await d.press('review:fix');
 assert.deepEqual([d.view.state().edit.path,d.view.state().edit.run,d.view.state().edit.line],['src/a.js','r1',2]);
 // What is being written stays, whatever is opened.
 for(const fn of d.events.input)fn({target:{id:'reviewNote',value:'쓰는 중'}});
 await d.open('r2');
 assert.deepEqual([d.view.state().run,d.view.state().edit.text],['r1','쓰는 중']);assert.match(d.toasts.at(-1),/쓰던 의견/)
});

// The draft of a paired conversation, with the shipped remote.js, queue and
// references. Only the page and the other computer are stood in for.
const {createPeerQueue}=require('./peer-queue.js');
async function distant({restore=1,refuse='',far=null,kept=null,row}={}){
 const asked=[],toasts=[],disk=new Map(),store={};
 const any=()=>new Proxy(function(){},{get:(t,k)=>k===Symbol.toPrimitive?()=>'':any(),apply:()=>any(),set:()=>true});
 const box={value:'쓰던 글',focus(){},setAttribute(){},closest:()=>any()};
 const host=async q=>{
  asked.push(plain(q));
  if(q.op==='list')return {revision:asked.length,live:1,queue:1,search:1,cites:1,...(restore?{restore}:{}),rooms:[],targets:[]};
  if(q.op==='restore'){if(refuse)throw refuse;return {ops:far?.ops||[]}}
  if(q.op==='sync'&&far)return {start:1,events:[],next:0,...plain(typeof far.sync==='function'?far.sync(q):far.sync)};
  if(q.op==='queue')return {id:q.id,state:'done',...kept?.replies?.[q.action],queue:{version:asked.length,items:[],recovery:[],...plain(kept?.queue||{})}};
  return {start:1,events:[],next:0}
 };
 const given={ui:{},toolTray:quiet({}),toolNames:[],toolIcons:[],dialog:{},state:{sessions:[]},desktop:{enabled:true},document:{querySelector:()=>null,addEventListener(){},activeElement:any()},window:quiet({}),
  $:q=>far?.at?.[q]?far.at[q]:q==='#peerDraft'?box:q==='#peerLog'&&far?far.log:q.startsWith('#peer')||q==='#pendingQueue'?any():undefined,$$:()=>[],lay:()=>({mode:0}),cur:()=>null,setTimeout:()=>0,clearTimeout(){},toast:t=>toasts.push(String(t?.message??t)),
  localStorage:{getItem:k=>store[k]??null,setItem(k,v){store[k]=v}},localHost:()=>({command:async(kind,a)=>a.op==='rpc'?host(a.request):{}}),
  pairedTurnPayload:(r,text)=>({op:'turn',id:'q1',prompt:text}),reviewMessage:(text,own)=>text+'\n\n의견 '+own.length,
  createPeerQueue:io=>createPeerQueue({...io,store:{load:async()=>[...disk],put:async rows=>{for(const [k,v] of rows)v?disk.set(k,structuredClone(v)):disk.delete(k);return true}}}),createPeerTeam:()=>quiet({})};
 for(const k of ['chatMarks','newChat','notices','gitView','chatMemory','hostQueue','liveBrowser','applyDialog','peerBrowser','reviewView','browserComputer','conversations','recovery','browserDrafts','chatFind','peerSearch','skiffMenus','restores','places','centre','asks'])given[k]=quiet({});
 given.needLinks=quiet({steps:()=>[],take:()=>null});
 const src=read('remote'),end=src.lastIndexOf(' return {keeps,'),refs=read('refs').replace('else globalThis.pickedRefs=','else given.pickedRefs=');
 given.given=given;
 // With `far` the transcript is drawn: its own rows and those of restore.js.
 const drawn=far?[helpers.replace(/^const (btn|ib|ic) =.*$/gm,''),"const btn=(go,label)=>'<button data-go=\"'+go+'\">'+label+'</button>',ic=()=>'';",/const deltaLabels=[\s\S]*?\n}\n/.exec(read('projects'))[0],read('session-sync').replace(/^if\(typeof module.*$/m,''),read('recovery').replace(/const recovery=[\s\S]*$/,''),read('restore')]:[];
 if(far)Object.assign(given,far.given);
 const r=await page([refs,...drawn,src.slice(0,end)+` const openForTest=async row=>{
   status={peers:{mac:{pairing:'one'}}};const feed={peer:'mac',host:'Mac',order:0,targets:[],loaded:true};feeds.set('mac',feed);
   await queue.ready;applyFeed(feed,await rpc('mac',{op:'list'}));
   active={...roomOf(feed,row),rows:[]};active.key=keyOf(active);rooms=[active];drafts.set(active.key,'쓰던 글');return active
  };
  const take=result=>applyFeed(feeds.get('mac'),result);
  return {openForTest,poll,take,queue,keeps,`+src.slice(end+' return {keeps,'.length)],given,'remoteUI');
 const at=await r.openForTest(room(row));
 return {r,at,box,asked,toasts,refs:given.pickedRefs,sent:()=>asked.filter(q=>q.op==='queue')}
}
// The log of a paired conversation, by its rows.
function paper(){
 const log=element();
 const node=html=>{
  const n={html,className:'',parentNode:null,remove(){if(n.parentNode)log.rows.splice(log.rows.indexOf(n),1);n.parentNode=null},
   get nextSibling(){return n.parentNode&&log.rows[log.rows.indexOf(n)+1]||null},get previousSibling(){return n.parentNode&&log.rows[log.rows.indexOf(n)-1]||null},
   after(x){x.remove();log.rows.splice(log.rows.indexOf(n)+1,0,x);x.parentNode=log},before(x){x.remove();log.rows.splice(log.rows.indexOf(n),0,x);x.parentNode=log},
   querySelector:()=>({innerHTML:'',closest:()=>n})};
  return n
 };
 Object.assign(log,{rows:[],replaceChildren(){for(const n of [...log.rows])n.remove()},querySelector:()=>null,insertAdjacentHTML(where,html){const n=node(html);n.parentNode=log;log.rows.push(n)}});
 Object.defineProperty(log,'lastElementChild',{get:()=>log.rows.at(-1)});
 const given={document:{querySelector:()=>null,addEventListener(){},activeElement:{dataset:{},closest:()=>null},createElement:()=>node('')},patchLiveContent:(n,html)=>{if(n?.parentNode||n?.className==='restoreRows')n.html=html},
  group:(id,head)=>'<section>'+head+'</section>',userBubble:(text,stamp,refs,source,run)=>'<article data-key="user-'+run+'">'+text+'</article>',renderReply:t=>'<p>'+t.text+'</p>',replySender:()=>'',turnLabel:()=>'완료',turnStatus:()=>'',providerNames:{},steerRows:()=>[],asks:{held:()=>null,stack:()=>'',settle(){}}};
 return {log,given,ops:[],shown:()=>log.rows.map(n=>text(n.html)),html:()=>log.rows.map(n=>n.html).join('')}
}
test('a paired answer offers its review, and results are read once and stand below it',async()=>{
 const files=(names,record=true)=>({rows:names.map(path=>({path,kind:'modified',tracked:true})),counts:[0,names.length,0],partial:false,...(record?{record}:{})}),far=paper();
 const turn=(run,more)=>({run,prompt:'Q '+run,text:'A '+run,outcome:'completed',...more});
 far.sync={history:[turn('r1',{files:files(['a.js'])}),turn('r2'),turn('r3',{files:files(['b.js'],false)})],historyAfter:1,changes:'1'};
 far.ops=[op({after:'r1'})];
 const t=await distant({far}),reads=()=>t.asked.filter(q=>q.op==='restore').length;
 await t.r.poll(t.at);await settle();
 // Without a change, or without a record of it, there is nothing to look at.
 assert.deepEqual([...far.html().matchAll(/data-go="(review:run:[^"]*)"/g)].map(m=>m[1]),['review:run:r1']);
 assert.deepEqual(far.shown(),['Q r1','A r1 파일 1개 변경 수정 1 2곳 복구됨 변경 검토','복구 완료 · 2곳 다시 적용','Q r2','A r2','Q r3','A r3 파일 1개 변경 수정 1']);
 assert.equal(reads(),1);
 // The same stamp says that nothing came to it.
 far.sync={history:[],historyAfter:1,changes:'1'};await t.r.poll(t.at);await settle();
 assert.equal(reads(),1);
 far.sync.changes='2';far.ops=[op({id:'op2',after:'r2',of:{op:'op1'}}),op({after:'r1'})];
 await t.r.poll(t.at);await settle();await t.r.poll(t.at);await settle();
 assert.equal(reads(),2);
 assert.deepEqual(far.shown(),['Q r1','A r1 파일 1개 변경 수정 1 변경 검토','복구 완료 · 2곳','Q r2','A r2','다시 적용 완료 · 2곳 다시 되돌리기','Q r3','A r3 파일 1개 변경 수정 1'])
});
test('what followed an attempt that is not shown any more still stands in a paired conversation',async()=>{
 const far=paper(),turn=(run,n,more)=>({run,prompt:'Q',text:'A '+run,outcome:'completed',...(n?{attempt:{first:'a1',n,...more}}:{})});
 // Two attempts never got out and are folded, another agent did the third.
 far.sync={history:[turn('r0'),turn('a1',1,{unsent:['a1']}),turn('a2',2,{unsent:['a1','a2']}),{...turn('a3',3,{unsent:['a1','a2'],kind:'handoff',agent:{model:'opus'}}),provider:'claude'}],historyAfter:1,changes:'1'};
 far.ops=[op({after:'a2'})];
 const t=await distant({far});
 await t.r.poll(t.at);await settle();
 assert.deepEqual(far.shown(),['Q','A r0','Q','복구 완료 · 2곳 다시 적용','A a3']);
 // One after each of them: one place, in their order, and it stays there.
 far.ops=[op({id:'op2',after:'a2',of:{op:'op1'}}),op({after:'a1'})];
 for(const changes of ['2','3']){
  far.sync={history:[],historyAfter:1,changes};await t.r.poll(t.at);await settle();await t.r.poll(t.at);await settle();
  assert.equal(far.shown().length,5);assert.match(far.shown()[3],/^복구 완료 · 2곳.*다시 적용 완료 · 2곳/)
 }
});
test('an open paired answer shows its changed files once the owner shares Git',async()=>{
 const far=paper();let git=false;Object.assign(far.given,{explorerModel:()=>quiet({}),lay:()=>({mode:0,order:[]})});
 // As its host has it: nothing is sent twice, and file names only with the grant.
 far.sync=q=>({historyAfter:1,changes:'1',history:q.historyAfter?[]:[{run:'r1',prompt:'Q r1',text:'A r1',outcome:'completed',
  ...(git?{files:{rows:[{path:'a.js',kind:'modified',tracked:true}],counts:[0,1,0],partial:false,record:true}}:{})}]});
 const t=await distant({far,row:{gitRead:false}}),first=()=>t.asked.filter(q=>q.op==='sync'&&!q.historyAfter).length;
 const share=async on=>{const {key,...now}=room({gitRead:git=on});t.r.take({revision:t.asked.length+1,live:1,queue:1,restore:1,rooms:[now],targets:[]});await t.r.poll(t.at);await settle()};
 await t.r.poll(t.at);await settle();
 assert.deepEqual([far.shown(),first()],[['Q r1','A r1'],1]);
 await share(true);
 assert.deepEqual([far.shown(),first()],[['Q r1','A r1 파일 1개 변경 수정 1 변경 검토'],2]);
 // Read once for that, and not when anything else about it changes.
 await share(true);assert.equal(first(),2);
 // Withdrawn it is read again as well, now without them.
 await share(false);
 assert.deepEqual([far.shown(),first()],[['Q r1','A r1'],3]);
 assert.deepEqual([t.box.value,t.toasts],['쓰던 글',[]])
});
test('what an open request would change leaves a paired screen with the Git grant',async()=>{
 const far=paper(),src=read('projects'),chips={innerHTML:'',contains:()=>false};
 const card=page([helpers,/^const fileKinds=.*$/m.exec(src)[0],src.slice(src.indexOf('function approvalFlags('),src.indexOf('const fileKinds='))],{approvalIds:new Set()},'approvalCard');
 Object.assign(far.given,{explorerModel:()=>quiet({}),lay:()=>({mode:0,order:[]}),approvalCard:card,taskRequest:()=>'',pickedWay:()=>'',steerProviders:[],asks:{held:()=>null,stack:(id,items)=>items.map(i=>i.html).join(''),settle(){}}});
 far.at={'#peerCites':chips};
 const ask=diff=>({id:'a',kind:'fileChange',changes:[{path:'src/a.js',kind:'update',diff}],...(diff?{}:{unread:true})});
 let git=true;
 far.sync=q=>q.from?{next:2,historyAfter:0}:{next:2,historyAfter:0,events:[{seq:1,run:'r1',body:{prompt:'고쳐 줘'}},{seq:2,run:'r1',body:{approval:ask(git?'-old\n+geheim':'')}}]};
 const t=await distant({far}),open=()=>JSON.stringify([...t.at.turns?.values()||[]].map(x=>[...x.open.values()]));
 const file={cite:'c1',type:'file',session:'s',icon:'FileCode2',label:'@파일 · src/a.js'},words={cite:'c2',type:'message',session:'s',icon:'MessageSquare',label:'@메시지'};
 t.refs.set(t.at.key,[file,words]);
 const share=on=>{const {key,...now}=room({gitRead:git=on});t.r.take({revision:t.asked.length+1,live:1,queue:1,cites:1,restore:1,rooms:[now],targets:[]})};
 const poll=async()=>{await t.r.poll(t.at);await settle()};
 await poll();
 assert.match(far.html(),/\+geheim/);assert.match(open(),/geheim/);
 share(true);assert.doesNotMatch(chips.innerHTML,/gold/);
 // At once, before anything is asked again.
 share(false);
 assert.doesNotMatch(far.html(),/geheim/);assert.match(far.html(),/src\/a\.js.*내용은 Git 조회 권한 필요/s);
 // The reason stands in the title of what has to be picked again.
 assert.equal(chips.innerHTML.match(/ref gold/g).length,1);
 assert.match(chips.innerHTML,/title="Git 조회 권한이 꺼졌어요\. 켠 뒤 파일을 다시 선택하세요\."[^]*@파일 · src\/a\.js/);
 await poll();
 assert.doesNotMatch(open(),/geheim/);assert.match(open(),/src\/a\.js/);assert.doesNotMatch(far.html(),/geheim/);
 share(true);await poll();
 assert.match(far.html(),/\+geheim/)
});
test('the change summary says what can be done once there are changes and the answer is over',()=>{
 const sum=page([helpers,/const deltaLabels=[\s\S]*?\n}\n/.exec(read('projects'))[0]],{group:(id,head,rows)=>'<s>'+head+'</s>'},'changeSummary');
 const m=(counts,more)=>({runId:'r',workspaceChanges:{counts,rows:[],partial:false},...more}),more='<b>변경 검토</b>';
 assert.match(sum(m([1,0,0]),'chat',more),/변경 검토/);
 assert.doesNotMatch(sum(m([1,0,0],{streaming:true}),'chat',more),/변경 검토/);
 assert.equal(sum(m([0,0,0]),'chat',more),'');
 // It could not look everywhere and found nothing: there is no answer to it.
 const part=m([0,0,0],{activity:[{command:'x'}]});part.workspaceChanges.partial=true;
 assert.match(sum(part,'chat',more),/변경 확인 제한/);assert.doesNotMatch(sum(part,'chat',more),/변경 검토/)
});
test('an answer of a worker beside its main is reviewed from there',()=>{
 const src=read('panels'),heads=[];
 const run=page([helpers,src.slice(src.indexOf('function peerHistory'),src.indexOf('function peerPanel'))],{state:{sessions:[{},{uid:'w',provider:'codex',messages:[{runId:'w1',text:'a',workspaceChanges:{record:true}},{runId:'w2',text:'b'}]}]},ui:{},chatMemory:{offset:()=>0},
  approvalIds:new Set(),recovery:quiet({hidden:()=>false,count:()=>'',row:()=>'',stamp:()=>''}),steerRows:()=>[],renderReply:()=>'',liveRuns:new Map(),agentActivity:()=>'',agentMark:()=>'',agentLabel:()=>'',asksUser:()=>false,
  restores:{head:(...a)=>{heads.push(a.slice(1));return a[2]?'변경 검토':''}},changeSummary:(m,scope,more)=>'['+more+']'},'peerHistory')(1);
 assert.deepEqual(heads,[['w1',true],['w2',undefined]]);assert.match(run,/\[변경 검토\].*\[\]/)
});
test('a request for Git keeps the draft and references of a paired conversation',async()=>{
 const t=await distant(),key=t.at.key;
 const cite=(id,label)=>({cite:id,type:'file',session:key,icon:'FileText',label});
 t.refs.set(key,[cite('old','@파일 · a')]);t.r.notes(key,[{id:'n',text:'의견'}]);
 assert.equal(t.r.restores('mac'),true);
 t.r.ask(t.at,'커밋 요청','선택한 변경을 커밋해 줘.',[cite('c1','@변경 · 커밋 요청')]);
 assert.deepEqual([t.box.value,t.refs.ids(key)],['선택한 변경을 커밋해 줘.',['c1']]);assert.equal(t.r.asking(key),true);
 // Called off: everything is as it was.
 await t.r.action('recover:leave:0');await settle();
 assert.deepEqual([t.box.value,t.refs.ids(key),t.r.asking(key),t.sent().length],['쓰던 글',['old'],false,0]);
 t.r.ask(t.at,'커밋 요청','선택한 변경을 커밋해 줘.',[cite('c1','@변경 · 커밋 요청')]);
 await t.r.action('send');await settle();
 assert.deepEqual(t.toasts,[]);
 const [sent]=t.sent();
 assert.deepEqual([t.sent().length,sent.action,sent.prompt,sent.cites],[1,'submitCited','선택한 변경을 커밋해 줘.',['c1']],'a new request, without the open comments');
 assert.deepEqual([t.box.value,t.refs.ids(key),t.r.asking(key),t.r.notes(key).length],['쓰던 글',['old'],false,1]);assert.deepEqual(t.toasts,[])
});
test('a correction, a request for Git and what comes back share the field of a paired conversation',async()=>{
 const cite=(id,label)=>({cite:id,type:'file',session:'mac/s',icon:'FileText',label}),mine=cite('mine','@파일 · a'),picked=cite('c1','@변경 · 커밋 요청');
 const failed={id:'q0',run:'r1',runs:['r1'],state:'failed',version:3,class:'partial',act:'continue',redo:'continue',text:'배포',cites:['its']};
 const kept={queue:{recover:1,pause:'failed',items:[{id:'w1',text:'다음 일',state:'waiting',version:1}],recovery:[failed]},replies:{again:{draft:'남은 작업'}}};
 const t=await distant({kept,far:paper()}),key=t.at.key,now=()=>[t.box.value,t.refs.ids(key)];
 t.at.hosted=true;t.at.rows=[{run:'r1',prompt:'배포',error:'끊김',open:new Map()}];
 await t.r.queue.tell(t.at,{action:'list'});
 assert.deepEqual([t.r.queue.recovery(key).length,t.r.queue.items(key).length],[1,1]);
 // A correction has its own references. Those of the draft wait below it.
 t.refs.set(key,[mine]);
 await t.r.action('recover:edit:r1');assert.deepEqual(now(),['배포',['its']]);
 await t.r.action('recover:leave:0');assert.deepEqual(now(),['쓰던 글',['mine']]);
 await t.r.action('recover:edit:r1');await t.r.action('send');await settle();
 const sent=t.sent().at(-1);
 assert.deepEqual([sent.action,sent.of,sent.prompt,sent.cites],['reviseCited','r1','배포',['its']]);assert.deepEqual(now(),['쓰던 글',['mine']]);
 // A request for Git whose field is empty still has it.
 let below='쓰던 글';
 for(const open of [()=>t.r.ask(t.at,'커밋 요청','선택한 변경을 커밋해 줘.',[picked]),()=>t.r.action('recover:edit:r1')]){
  await open();t.box.value='';await t.r.action('q:restoreQueued:0');await settle();
  assert.deepEqual([t.box.value,t.sent().filter(q=>q.action==='claim'||q.action==='cancel').length],['',0]);assert.match(t.toasts.at(-1),/초안을 먼저 비워/);
  // Work that comes back waits below it as well.
  await t.r.action('recover:again:q0');await settle();assert.equal(t.box.value,'');
  await t.r.action('recover:leave:0');below='남은 작업\n\n'+below;assert.deepEqual(now(),[below,['mine']])
 }
});
test('a computer that knows only a part offers only that part',async()=>{
 const failed={id:'q0',run:'r1',runs:['r1'],state:'failed',version:3,class:'quota',act:'limit',redo:'continue',text:'배포',limit:{provider:'codex',state:'known',reset:Date.now()+36e5}};
 // It takes corrections and knows nothing of limits or restores.
 const t=await distant({restore:0,far:paper(),kept:{queue:{recover:1,recovery:[{...failed,limit:undefined}]}}});
 t.at.rows=[{run:'r1',prompt:'배포',error:'한도',open:new Map()}];await t.r.queue.tell(t.at,{action:'list'});
 const before=t.asked.length;
 for(const op of ['reserve','limit','mode','handover','handoff','more'])await t.r.action('recover:'+op+':q0');
 assert.equal(t.asked.length,before);assert.equal(t.r.restores('mac'),false);
 await t.r.action('recover:edit:r1');assert.equal(t.box.value,'배포');
 // It takes changes back and knows no corrections: a request for Git still
 // goes, and can be called off.
 const r=await distant({far:paper(),kept:{queue:{recovery:[failed]}}});
 r.at.hosted=true;r.at.rows=[{run:'r1',prompt:'배포',error:'한도',open:new Map()}];await r.r.queue.tell(r.at,{action:'list'});
 assert.equal(r.r.queue.recovery(r.at.key).length,0);
 await r.r.action('recover:edit:r1');assert.equal(r.box.value,'쓰던 글');
 const cite={cite:'c1',type:'change',session:r.at.key,icon:'FileText',label:'@변경 · 커밋 요청'};
 r.r.ask(r.at,'커밋 요청','커밋해 줘.',[cite]);await r.r.action('recover:leave:0');assert.equal(r.box.value,'쓰던 글');
 r.r.ask(r.at,'커밋 요청','커밋해 줘.',[cite]);await r.r.action('send');await settle();
 assert.deepEqual([r.sent().at(-1).action,r.sent().at(-1).prompt,r.box.value],['submitCited','커밋해 줘.','쓰던 글'])
});
test('a computer without it is not asked, and one that refuses says what to do',async()=>{
 const old=await distant({restore:0});
 assert.equal(old.r.restores('mac'),false);
 await assert.rejects(old.r.restoreCall(old.at,{action:'status'}),/업데이트하거나 공유 권한을 확인/);
 assert.ok(!old.asked.some(q=>q.op==='restore'));
 // It went back to an older version since its last list.
 const back=await distant({refuse:DENY});
 await assert.rejects(back.r.restoreCall(back.at,{action:'status'}),/업데이트하거나 공유 권한을 확인/);
 assert.deepEqual(plain(back.asked.at(-1).call),{action:'status'});
 const other=await distant({refuse:'다른 문제'});
 await assert.rejects(other.r.restoreCall(other.at,{action:'status'}),e=>/다른 문제/.test(String(e?.message??e)))
});
