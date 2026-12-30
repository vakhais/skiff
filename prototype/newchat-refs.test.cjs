'use strict';
// The new conversation screen with its references: the shipped newchat.js and
// refs.js, on a page that only stands in for what surrounds them.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const read=name=>fs.readFileSync(require.resolve('./'+name+'.js'),'utf8');
const plain=v=>JSON.parse(JSON.stringify(v));

function screen(disk={},{hosts={mac:true},sessions=[]}={}){
 let n=0;
 const picked=[],toasts=[],sent=[],started=[];
 const roots=[{id:'front',name:'front',level:4},{id:'api',name:'api',level:4}];
 const targets=[{id:'t1',name:'front',scope:'p:1',choices:['codex','claude']},{id:'t2',name:'api',scope:'p:2',choices:['codex','claude']}];
 for(const t of targets){t.hosted=true;t.first={cap:4,models:{codex:'m1',claude:'m2'}}}
 const group={id:'g',key:'g',name:'앱',members:[{key:'local/g',local:{},roots},{key:'mac/g',peer:'mac',host:'Mac',targets}]};
 const p={on:{},TextEncoder,crypto:{randomUUID:()=>'uid'+Object.keys(disk).length+'-'+ ++n,subtle:crypto.subtle},queueOf:s=>s.queue||[],setTimeout:()=>0,clearTimeout(){},queueMicrotask(){},console,
  localStorage:{getItem:k=>disk[k]??null,setItem(k,v){disk[k]=v},removeItem(k){delete disk[k]}},
  document:{addEventListener:(type,f)=>(p.on[type]||=[]).push(f),createElement:()=>({}),activeElement:null},
  $:()=>null,$$:()=>[],esc:String,ic:()=>'',ib:()=>'',btn:()=>'',each:(a,f)=>a.map(f).join(''),toast:m=>toasts.push(String(m)),
  storageKey:'t',state:{sessions},ui:{},desktop:{enabled:true},knownOwners:{},providerNames:{},
  modelOf:s=>s.agentModel||'m1',executionModes:[2,4,5],defaultMode:cap=>cap>=5?5:cap>=4?4:2,liveDockBar:()=>'',dockModelLabel:String,
  agentProviders:[{id:'codex',ready:true},{id:'claude',ready:true}],cur:()=>({provider:'codex'}),
  localRoot:s=>p.roots.find(r=>r.id===s.localId),modeOf:s=>p.sessionModes.get(s.uid)??2,setMode:(s,mode)=>p.sessionModes.set(s.uid,mode),
  save:async()=>{disk.t=JSON.stringify(p.state.sessions.map(s=>s.uid))},closeModal(){p.ui.modal=''},
  asked:[],confirmChoice:(title,text,label,run)=>p.asked.push(run),roots,
  providerMark:()=>'',modelName:()=>'',levelName:()=>'',liveModeTools:()=>'',sourceApi:async()=>{throw Error('no Git here')},
  sessionModes:new Map(),planSessions:new Set(),pickedFiles:new Map(),composingFields:new Set(),
  nativeProjects:()=>true,explorerModel:()=>({groups:[group],forLocal:()=>group}),modelDefault:()=>null,projectFor:()=>null,finishMark(){},closeProjectPage(){},update(){},focusDraft(){},
  projectHome:()=>p.home!==false,openSession(){p.home=false},hostQueue:{on:()=>true},agentOn:()=>true,
  agentSession:(provider,root,uid)=>({uid,provider,localId:root.id,refs:[],messages:[],draft:''}),
  turnWorkspace:s=>({session:s.uid,project:s.localId,agent:true,token:'x'}),
  localHost:()=>({command:async(op,a)=>{picked.push(a);return {cite:'c'+picked.length,type:'file',label:a.source.path}}}),
  send:async()=>{const s=p.state.sessions.at(-1);sent.push({uid:s.uid,text:s.draft,first:s.first.id,refs:plain(s.refs)})},
  remoteUI:{current:()=>null,leave(){},offline:()=>false,keeps:()=>true,peers:()=>({}),machine:()=>'PC',isPrivate:()=>false,sharesLocal:()=>false,pendingPeer:()=>false,
   cites:peer=>hosts[peer],cite:async(peer,a)=>{picked.push({peer,...a});return {cite:'c'+picked.length,type:'file',label:a.source.path}},
   start:async(peer,target,provider,o)=>{started.push({peer,target,provider,id:o.id,text:o.text,cites:plain(o.cites)});return p.answer(o)}}
 };
 p.answer=o=>{o.opened('mac/room/1',true);return {}};
 vm.createContext(p);
 vm.runInContext(read('refs')+'\n'+read('model-picker')+'\n'+read('newchat')+'\nObject.assign(globalThis,{newChat,createCiteDrafts})',p);
 p.newChat.open(group);
 const pick=path=>p.pickedRefs.attach(p.pickedRefs.start(),[{kind:'file',source:{path}}]);
 // What is typed is kept by the page itself.
 const type=text=>p.newChat.insert(p.newChat.place(),text);
 return {p,disk,picked,toasts,sent,started,pick,type,drafts:key=>plain(p.createCiteDrafts(p.localStorage).get(key))}
}
// The text field: insert() needs one.
const field={focus(){},setSelectionRange(){},value:''};
const withField=x=>{x.p.$=q=>q==='#newChatText'?field:null;return x};

test('a new conversation suggests the last valid repository without moving to another computer',async()=>{
 const x=withField(screen()),{p}=x;
 const g=p.explorerModel().groups[0];
 p.newChat.choose('startRepo','api');
 x.type('remember this repository');await p.newChat.create(true);
 assert.equal(x.sent.length,1);
 const {p:q}=withField(screen(x.disk));
 assert.equal(q.newChat.view().root.id,'api');
 const project=q.explorerModel().groups[0];
 q.newChat.close();project.members[0].roots.pop();q.newChat.open(project);
 assert.equal(q.newChat.view().root.id,'front');
 p.newChat.close();p.remoteUI.current=()=>({peer:'mac',target:'t2',provider:'claude'});
 p.remoteUI.bookmark=()=>({});p.remoteUI.leave=()=>{};
 p.newChat.open(g);
 assert.equal(p.newChat.view().member.id,'local/g');
 assert.equal(p.newChat.view().root.id,'api');
 p.newChat.close();p.newChat.open(g,'mac');
 assert.equal(p.newChat.view().root.id,'t2');
 assert.equal(p.newChat.view().provider,'claude');
 g.members[1].targets.pop();
 assert.equal(p.newChat.view().root,null,'the fixed target must not change after a refresh')
});

test('a paired project offers its owner’s main preference only until a model is explicitly chosen',async()=>{
 const {p}=withField(screen());
 p.newChat.choose('startComputer','mac/g');
 const first=p.newChat.view().root.first;
 first.effortSupport=true;
 first.preferred={provider:'claude',model:'m2',effort:'high'};
 const page=p.newChat.view();
 assert.equal(page.provider,'claude');
 assert.equal(page.first.model,'m2');
 assert.equal(page.first.effort,'high');
 p.document.querySelector=()=>({});
 p.openModels=(_,m)=>m.select('m2',null,'claude');
 await p.newChat.action('models');
 assert.equal(p.newChat.view().first.effort,undefined);
 p.newChat.choose('startRepo','t2');
 assert.equal(p.newChat.view().first.effort,undefined);
 p.newChat.choose('startRepo','t1');
 assert.equal(p.newChat.view().first.effort,undefined)
});

test('models and explicit strengths return only on their own computer and repository',async()=>{
 const x=withField(screen()),{p}=x;
 const reads=[];
 p.remoteUI.rpc=async(peer,q)=>{reads.push([peer,plain(q)]);return {}};
 const pick=async(model,level)=>{
  p.document.querySelector=()=>({});
  p.openModels=(_,m)=>m.select(model,level,'codex');
  await p.newChat.action('models')
 };
 await pick('local-a','xhigh');
 const first=()=>plain(p.newChat.view().first);
 assert.equal(first().effort,'xhigh');
 p.newChat.choose('startComputer','mac/g');
 assert.equal(first().model,'m1');assert.equal(first().effort,undefined);
 // An old peer has no effort protocol. Do not silently fall back to default.
 await pick('peer-b','high');
 assert.match(p.newChat.view().block,/업데이트/);
 p.newChat.view().root.first.effortSupport=true;
 assert.equal(p.newChat.view().block,'');
 p.newChat.choose('startRepo','t2');
 assert.equal(first().model,'m1');assert.equal(first().effort,undefined);
 p.newChat.choose('startRepo','t1');
 assert.equal(first().model,'peer-b');assert.equal(first().effort,'high');
 p.newChat.refresh();
 assert.deepEqual(reads,[['mac',{op:'models',target:'t1',provider:'codex'}]]);
 p.newChat.choose('startComputer','local/g');
 assert.equal(first().model,'local-a');assert.equal(first().effort,'xhigh');
 assert.equal(x.sent.length+x.started.length,0)
});

test('changing computer keeps private intent and blocks both send and empty creation until explicitly shared',async()=>{
 const x=withField(screen()),{p}=x;
 p.document.querySelector=q=>q.includes('newChat:private')?{}:null;
 x.type('비공개 초안');
 await p.newChat.action('private');
 const body=p.newChat.state().text;
 p.newChat.choose('startComputer','mac/g');
 assert.equal(p.newChat.view().first.mode,2);
 assert.match(p.newChat.view().block,/비공개/);
 for(const submit of [false,true])await p.newChat.create(submit);
 assert.equal(x.started.length,0);
 p.newChat.choose('startComputer','local/g');
 assert.equal(p.newChat.state().hidden,true);
 assert.equal(p.newChat.state().text,body);
 await p.newChat.action('private');
 p.newChat.choose('startComputer','mac/g');
 let received;
 p.remoteUI.start=async(_peer,_target,_provider,o)=>{received=plain(o.first);o.opened('r',true)};
 await p.newChat.create(true);
 assert.deepEqual(received,{mode:2,plan:false,model:'m1'})
});

test('switching keeps full access only when the new repository permits it',async()=>{
 const x=withField(screen()),{p}=x;
 for(const r of p.roots)r.level=5;
 p.document.querySelector=()=>({});
 p.liveModeMenu=(_a,_mode,_cap,menu)=>menu.select(5);
 x.type('설명');
 await p.newChat.action('modes');
 assert.equal(p.newChat.view().first.mode,5);
 p.newChat.choose('startRepo','api');
 assert.equal(p.newChat.view().block,'');
 assert.equal(p.newChat.view().first.mode,5);
 for(const r of p.roots)r.level=4;
 assert.match(p.newChat.view().block,/실행 모드/);
 await p.newChat.create(true);
 assert.equal(x.sent.length,0);
 p.liveModeMenu=(_a,_mode,_cap,menu)=>menu.select(2);
 await p.newChat.action('modes');
 assert.equal(p.newChat.view().block,'');
 assert.equal(p.newChat.view().first.mode,2)
});

test('the same draft cannot silently use automatic approval on an older or more restricted computer',async()=>{
 const x=withField(screen()),{p}=x;
 x.type('설명');
 p.newChat.choose('startComputer','mac/g');
 const target=p.newChat.view().root;
 delete target.first;
 await p.newChat.create(true);
 assert.match(p.newChat.view().block,/업데이트/);
 assert.equal(x.started.length,0)
});

test('a first local request takes its references along, under the id they were picked for',async()=>{
 const x=withField(screen());
 await x.pick('a.txt');x.type('이 파일 설명');
 const uid=x.p.newChat.place().key;
 assert.equal(x.picked[0].session,uid);assert.ok(!('token' in x.picked[0].workspace));
 assert.equal(x.p.state.sessions.length,0,'picking makes no conversation');
 await Promise.all([x.p.newChat.create(true),x.p.newChat.create(true)]);
 assert.equal(x.sent.length,1);
 assert.equal(x.sent[0].uid,uid);assert.deepEqual(x.sent[0].refs.map(r=>[r.cite,r.session]),[['c1',uid]]);
 assert.deepEqual(x.drafts('@new'),[])
});

test('a draft that comes back after a crash is the same request, the next one is not',async()=>{
 const x=withField(screen());
 await x.pick('a.txt');x.type('이 파일 설명');
 x.disk['skiff.view.newChat.t']='이 파일 설명';
 const before={...x.disk};
 await x.p.newChat.create(true);
 // The app ended before anything it cleared was written.
 const y=withField(screen({...before}));
 await y.p.newChat.create(true);
 assert.deepEqual(y.sent,x.sent);assert.match(x.sent[0].first,/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
 // Other words of the same draft are another request.
 const other=withField(screen({...before}));other.type('그리고 고쳐 줘');await other.p.newChat.create(true);
 assert.equal(other.sent[0].uid,x.sent[0].uid);assert.notEqual(other.sent[0].first,x.sent[0].first);
 // The conversation was written, the cleared draft was not.
 const s={uid:x.sent[0].uid,draft:'',refs:[],messages:[{text:'이 파일 설명'}]};
 const z=withField(screen({...before},{sessions:[s]}));
 assert.equal(z.p.newChat.state().text,'');assert.deepEqual(z.drafts('@new'),[]);
 // The same words once more, on purpose.
 z.type('이 파일 설명');await z.p.newChat.create(true);
 assert.notEqual(z.sent[0].uid,x.sent[0].uid);assert.notEqual(z.sent[0].first,x.sent[0].first)
});

test('a list that is closed leaves no names in the page',async()=>{
 const x=screen(),{p}=x,jobs=[],box={x:0,top:500,width:500};
 const pop={innerHTML:'',style:{},replaceChildren(){this.innerHTML=''},querySelector:q=>q==='[data-cite]'&&/data-cite="/.test(pop.innerHTML)?{}:null};
 const area={id:'newChatText',value:'@a',selectionStart:2,selectionEnd:2,isConnected:true,matches:q=>q==='textarea',closest:()=>null,
  getBoundingClientRect:()=>box,focus(){},setSelectionRange(){},dispatchEvent(){}};
 Object.assign(p,{$:q=>q==='#pop'?pop:q==='#newChatText'?area:null,innerWidth:1000,innerHeight:800,Event:class{},setTimeout:f=>{jobs.push(f);return 0},
  localHost:()=>({command:async()=>({items:[{kind:'file',label:'secret.txt',source:{path:'secret.txt'}}]})}),sessionTitle:()=>'',refreshed:0});
 const dialogs=read('dialogs'),from=dialogs.indexOf('function closePop(){');
 vm.runInContext(read('mention')+'\n'+dialogs.slice(from,dialogs.indexOf('\n}',from)+2),p);
 const type=async()=>{jobs.length=0;for(const f of p.on.input)f({target:area,isTrusted:true,inputType:'insertText'});for(const f of [...jobs])await f()};
 const key=name=>{let taken=false;for(const f of p.on.keydown)f({key:name,target:area,preventDefault(){taken=true},stopImmediatePropagation(){}});return taken};
 await type();assert.match(pop.innerHTML,/secret\.txt/);
 // What every repaint of the page does.
 p.closePop();
 assert.equal(pop.innerHTML,'');assert.equal(p.ui.popup,'');assert.equal(pop.style.display,'none');
 assert.equal(key('Enter'),false,'a list nobody sees takes no keys');
 // Hidden by something else that opened over it.
 await type();p.ui.popup='menu';p.pickedRefs.close();assert.equal(pop.innerHTML,'')
});

test('a list is asked for again when what that computer shares has changed',async()=>{
 const x=screen(),{p}=x,jobs=[];let names=['secret.txt'],asked=0,locked=false;
 const pop={innerHTML:'',style:{},replaceChildren(){this.innerHTML=''},querySelector:()=>null};
 const area={id:'newChatText',value:'@',selectionStart:1,selectionEnd:1,isConnected:true,matches:()=>true,closest:()=>null,getBoundingClientRect:()=>({x:0,top:500,width:500})};
 vm.runInContext(read('mention'),p);
 p.newChat.choose('startComputer','mac/g');
 Object.assign(p,{$:q=>q==='#pop'?pop:q==='#newChatText'?area:null,innerWidth:1000,innerHeight:800,setTimeout:f=>{jobs.push(f);return 0}});
 p.remoteUI.cite=async()=>{asked++;return {items:names.map(n=>({kind:'file',label:n,source:{path:n},...(locked?{locked}:{})}))}};
 const run=async()=>{for(const f of jobs.splice(0))await f()};
 // Nothing is open: nothing is asked.
 p.pickedRefs.changed('mac');await run();assert.equal(asked,0);
 for(const f of p.on.input)f({target:area,isTrusted:true,inputType:'insertText'});
 await run();assert.match(pop.innerHTML,/secret\.txt/);
 p.pickedRefs.changed('other');await run();assert.equal(asked,1);
 assert.doesNotMatch(pop.innerHTML,/Git 조회/);
 // Only its name is shared now, and the row says so before it is chosen.
 locked=true;p.pickedRefs.changed('mac');await run();assert.match(pop.innerHTML,/secret\.txt<small>파일 · 내용은 Git 조회 권한 필요</);asked=1;
 // Withdrawn: the name goes at once, not when the answer is there.
 names=[];p.pickedRefs.changed('mac');
 assert.doesNotMatch(pop.innerHTML,/secret/);
 await run();assert.equal(asked,2);assert.doesNotMatch(pop.innerHTML,/secret/)
});

test('another start neither gets the references nor loses them',async()=>{
 const x=withField(screen());
 await x.pick('a.txt');x.type('설명');
 for(const [id,value] of [['startRepo','api'],['startComputer','mac/g']]){
  x.p.newChat.choose(id,value);
  await x.p.newChat.create(true);
  assert.match(x.toasts.at(-1),/front · PC.*되돌리거나/);
  assert.equal(x.sent.length+x.started.length,0);assert.equal(x.drafts('@new').length,1)
 }
 // Back to where they were picked, also after a restart.
 const y=withField(screen(x.disk));y.type('다시');
 await y.p.newChat.create(true);
 assert.deepEqual(y.sent[0].refs.map(r=>r.cite),['c1'])
});

test('a first request to another computer names one creation id throughout',async()=>{
 const x=withField(screen());
 x.p.newChat.choose('startComputer','mac/g');
 await x.pick('a.txt');x.type('설명');
 const {id,target}=x.picked[0].create;
 assert.deepEqual([x.picked[0].peer,target],['mac','t1']);
 // The answer was lost: the same id asks again, and nothing is dropped.
 x.p.answer=()=>{throw Error('remote_offline: 끊김')};
 await x.p.newChat.create(true);
 assert.equal(x.drafts('@new').length,1);
 const y=withField(screen(x.disk));
 y.p.newChat.choose('startComputer','mac/g');y.type('설명');
 y.p.answer=o=>{o.opened('mac/room/1',false);return {}};
 await y.p.newChat.create(true);
 assert.deepEqual([x.started[0].id,y.started[0].id,y.started[0].cites],[id,id,['c1']]);
 assert.deepEqual(y.drafts('@new'),[]);
 assert.deepEqual(y.drafts('mac/room/1').map(r=>[r.cite,r.session]),[['c1','mac/room/1']])
});

test('an older computer is not sent what it would ignore',async()=>{
 const x=withField(screen({},{hosts:{mac:false}}));
 x.p.newChat.choose('startComputer','mac/g');
 await assert.rejects(x.pick('a.txt'),/업데이트/);
 assert.equal(x.picked.length,0);
 // Picked before that computer went back to an older version.
 const y=withField(screen());y.p.newChat.choose('startComputer','mac/g');await y.pick('a.txt');
 const z=withField(screen(y.disk,{hosts:{mac:false}}));z.p.newChat.choose('startComputer','mac/g');z.type('설명');
 await z.p.newChat.create(true);
 assert.match(z.toasts.at(-1),/업데이트/);assert.equal(z.started.length,0);assert.equal(z.drafts('@new').length,1)
});

const SENT='skiff.view.newChat.sent.t',TEXT='skiff.view.newChat.t';
// The app ends at the moment a first message is handed over.
async function ended(x){
 let disk;
 x.p.send=async()=>{disk??={...x.disk}};
 x.p.remoteUI.start=async()=>{disk??={...x.disk};throw Error('끊김')};
 await x.p.newChat.create(true);
 return disk
}

test('a first message is on the disk before it goes anywhere',async()=>{
 for(const peer of [false,true]){
  const x=withField(screen());
  if(peer)x.p.newChat.choose('startComputer','mac/g');
  await x.pick('a.txt');x.type('설명');
  // The delayed write of the draft never ran.
  assert.equal(x.disk[TEXT],undefined);
  const id=peer?x.picked[0].create.id:x.p.newChat.place().key,disk=await ended(x);
  const kept=JSON.parse(disk[SENT]);
  assert.deepEqual([kept.id,kept.text,kept.cites,kept.member],[id,'설명',['c1'],peer?'mac/g':'local/g']);
  assert.equal(disk[TEXT].trim(),'설명');
  // The next start is at the same place and repeats the same request.
  const y=withField(screen({...disk}));
  if(peer){
   assert.equal(y.p.newChat.place().key,'@new:'+id);
   await y.p.newChat.create(true);
   assert.deepEqual([y.started[0].id,y.started[0].cites],[id,['c1']])
  }else{
   await y.p.newChat.create(true);
   assert.deepEqual([y.sent[0].uid,y.sent[0].first],[id,x.p.state.sessions[0].first.id])
  }
  assert.equal(y.p.asked.length,0);assert.equal(y.disk[SENT],undefined)
 }
});

test('nothing is sent when the draft or its id cannot be kept',async()=>{
 for(const lost of [SENT,TEXT,'skiff.view.newChat.ids.t'])for(const peer of [false,true]){
  const x=withField(screen()),set=x.p.localStorage.setItem;
  x.p.localStorage.setItem=(k,v)=>{if(k===lost)throw Error('full');set(k,v)};
  if(peer)x.p.newChat.choose('startComputer','mac/g');
  x.type('설명');await x.p.newChat.create(true);
  assert.equal(x.sent.length+x.started.length,0,lost);assert.match(x.toasts.at(-1),/저장하지 못해/);
  assert.equal(x.p.newChat.state().text.trim(),'설명');assert.equal(x.p.state.sessions.length,0)
 }
});

test('the draft stays on the disk until its conversation is there',async()=>{
 const x=withField(screen());let done;
 await x.pick('a.txt');x.type('설명');
 x.p.save=()=>new Promise(r=>{done=()=>{x.disk.t=JSON.stringify(x.p.state.sessions.map(s=>s.uid));r()}});
 const run=x.p.newChat.create(true);
 for(let i=0;i<20&&!done;i++)await new Promise(r=>setImmediate(r));
 assert.equal(x.sent.length,1);
 assert.equal(JSON.parse(x.disk[SENT]).id,x.sent[0].uid);assert.equal(x.disk[TEXT].trim(),'설명');assert.equal(x.drafts('@new').length,1);
 done();await run;
 assert.deepEqual([x.disk[SENT],x.disk[TEXT],x.drafts('@new')],[undefined,undefined,[]])
});

// The request ID is hashed on another thread, so a number of turns is no
// measure for it. The turns after it would show a second request.
const went=async y=>{
 for(const end=Date.now()+5000;!(y.sent.length+y.started.length)&&Date.now()<end;)await new Promise(r=>setImmediate(r));
 for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r))
};
test('what may have been sent goes elsewhere only when the user says so',async()=>{
 const x=withField(screen());x.type('설명');
 const disk=await ended(x),old=JSON.parse(disk[SENT]).id;
 for(const change of [y=>y.p.newChat.choose('startRepo','api'),y=>y.p.newChat.choose('startComputer','mac/g'),y=>y.p.newChat.choose('agent','claude')]){
  const y=withField(screen({...disk}));change(y);
  await y.p.newChat.create(true);
  assert.equal(y.sent.length+y.started.length,0,String(change));assert.equal(y.p.asked.length,1);
  // Declined: the words are still there, and so is what is known of them.
  assert.equal(y.p.newChat.state().text.trim(),'설명');assert.equal(JSON.parse(y.disk[SENT]).id,old);
  y.p.asked[0]();await went(y);
  const ids=[...y.sent.map(s=>s.uid),...y.started.map(s=>s.id)];
  assert.equal(ids.length,1,String(change));assert.notEqual(ids[0],old)
 }
 // The rights chosen for it go along to the new one.
 const z=withField(screen({...disk}));z.p.newChat.choose('agent','claude');
 const s=z.p.newChat.place().s;z.p.sessionModes.set(s.uid,0);z.p.planSessions.add(s.uid);
 await z.p.newChat.create(true);z.p.asked[0]();await went(z);
 const uid=z.sent[0].uid;
 assert.deepEqual([uid===s.uid,z.p.sessionModes.get(uid),z.p.planSessions.has(uid)],[false,0,true])
});

test('references of a message that may have been sent stay with its agent',async()=>{
 const x=withField(screen());await x.pick('a.txt');x.type('설명');
 const disk=await ended(x),y=withField(screen(disk));
 y.p.newChat.choose('agent','claude');await y.p.newChat.create(true);
 assert.deepEqual([y.sent.length,y.p.asked.length,y.drafts('@new').length],[0,0,1]);
 assert.match(y.toasts.at(-1),/에이전트를 되돌리거나/);
 y.p.newChat.choose('agent','codex');await y.p.newChat.create(true);
 assert.deepEqual(y.sent[0].refs.map(r=>r.cite),['c1'])
});

test('a request that comes back has the rights it was sent with, never wider ones',async()=>{
 const start=async(mode,plan,change=()=>{})=>{
  const x=withField(screen());x.type('설명');
  if(mode===5)x.p.roots[0].level=5; // it was available before the restart
  const s=x.p.newChat.place().s;x.p.sessionModes.set(s.uid,mode);if(plan)x.p.planSessions.add(s.uid);
   const disk=await ended(x);assert.ok(disk?.[SENT]);change(disk);
  const y=withField(screen(disk));return {y,s:y.p.newChat.place().s}
 };
 const same=await start(1,true);
 assert.deepEqual([same.y.p.sessionModes.get(same.s.uid),same.y.p.planSessions.has(same.s.uid)],[1,true]);
 await same.y.p.newChat.create(true);assert.equal(same.y.sent.length,1);
 // This folder now has a lower cap. What is unknown is not guessed.
 const unknown=disk=>{const v=JSON.parse(disk[SENT]);delete v.mode;disk[SENT]=JSON.stringify(v)};
 for(const [mode,change] of [[5],[1,unknown]]){
  const {y,s}=await start(mode,false,change);
  assert.ok(y.p.sessionModes.get(s.uid)<=2);
  await y.p.newChat.create(true);
  assert.equal(y.sent.length,0);assert.match(y.toasts.at(-1),/실행 모드를 선택/);
  assert.equal(y.p.newChat.state().text.trim(),'설명')
 }
});

test('labels saved with words of a message lose them',()=>{
 const old={cite:'c9',type:'message',session:'s',icon:'x',label:'@메시지 · 비밀 문장'},file={...old,cite:'c8',type:'file',label:'@파일 · a.txt'};
 const s={uid:'s',messages:[],refs:[old,file]};
 const x=screen({},{sessions:[s]});
 assert.deepEqual(plain(s.refs).map(r=>r.label),['@메시지','@파일 · a.txt']);
 x.p.createCiteDrafts(x.p.localStorage).set('s',[old]);
 assert.deepEqual(screen({...x.disk}).drafts('s').map(r=>r.label),['@메시지'])
});

// The search over all conversations, as shipped, above that screen.
function searching(x,{sample=true,rooms=1}={}){
 const {p}=x,el=()=>({innerHTML:'',value:'',classList:{toggle(){}},focus(){},setSelectionRange(){}}),els={'#hits':el(),'#searchActions':el(),'#query':el(),'#newChatText':field};
 const behind={uid:'behind',name:'뒤 대화',provider:sample?undefined:'codex',localId:'front',p:0,draft:'그대로',refs:[],messages:[{me:true,text:'재시도 해 줘',time:'10:00'}]};
 p.state.sessions.push(behind);
 const list=Array.from({length:rooms},(_,i)=>({peer:'mac',id:'r'+i,start:5,session:true,name:'원격'+i,scope:'p:1',host:'Mac'}));
 let shared=list;
 Object.assign(p,{$:q=>els[q]??null,cur:()=>behind,btn:(go,html)=>'['+go+']'+html,palette(name){p.ui.modal=name},options:()=>'',marked:v=>v,
  searchIndex:()=>({groups:[],samples:false,sessions:p.state.sessions.map((s,i)=>({s,i,group:null,sub:'',place:''}))}),
  requestTrail:()=>({repeats:()=>false,folded:new Set()}),recovery:{look(){},hidden:()=>false},isArchived:()=>false,agentMark:()=>'',sessionTime:()=>'',botName:()=>'',threads:[],references:()=>[],
  steerParts:()=>[],lay:()=>({mode:0}),peerIds:()=>[],perform:async()=>{},skiffMenus:{copy(){}},
  chatMemory:{offset:()=>0,search:async()=>({hits:[]}),at:async(s,pos)=>s.messages[pos]}});
 Object.assign(p.remoteUI,{rooms:()=>shared,searches:()=>true,title:r=>r.name,keyOf:r=>r.peer+'/'+r.id+'/'+r.start,
  search:async()=>({hits:list.map(r=>({session:r.id,start:5,run:'one',part:'text',at:0,count:1,version:'v',text:'재시도 본문'})),next:null}),
  read:async()=>({text:'재시도 본문',start:5})});
 const dialogs=read('dialogs');
 vm.runInContext(read('find')+'\n'+dialogs.slice(dialogs.indexOf('const palItem='),dialogs.indexOf('function layoutModal(){'))+
  '\nObject.assign(globalThis,{peerSearch,chatFind,search,updateHits})',p);
 const open=async()=>{p.search();p.ui.filter='재시도';await p.updateHits();await p.peerSearch.run('mac');await p.updateHits()};
 const ids=()=>[...els['#hits'].innerHTML.matchAll(/data-hit="([^"]+)"/g)].map(m=>m[1]);
 return {behind,open,ids,bar:()=>els['#searchActions'].innerHTML,share:rows=>{shared=rows},
  check:async list=>{p.ui.checked=list;await p.updateHits()},remote:()=>ids().filter(id=>id.startsWith('@'))}
}

test('what a search finds goes to the new conversation, whatever lies behind it',async()=>{
 for(const sample of [true,false])for(const peer of [true,false]){
  const x=withField(screen()),at=JSON.stringify([sample,peer]);
  if(peer)x.p.newChat.choose('startComputer','mac/g');
  x.type('쓰던 글');
  const s=searching(x,{sample,rooms:2});await s.open();
  const to=x.p.newChat.place();
  assert.equal(x.p.ui.quoteTo.key,to.key,at);
  // Two of the other computer, or the one here.
  const chosen=peer?s.remote():s.ids().filter(id=>!id.startsWith('@'));
  assert.equal(chosen.length,peer?2:1,at);
  await s.check(chosen);
  assert.match(s.bar(),new RegExp(chosen.length+'건 선택.*\\[attachHits\\].*\\[quoteHits\\]'),at);
  assert.doesNotMatch(s.bar(),/\[quotes\]/,at);
  await x.p.peerSearch.attach();
  assert.equal(x.p.ui.modal,'',at+x.toasts.join());
  assert.deepEqual(x.drafts('@new').map(r=>r.session),chosen.map(()=>to.key),at);
  assert.deepEqual(x.picked.map(a=>a.source.session),peer?['r0','r1']:['behind'],at);
  // Quoted, it lands behind what was there.
  await s.open();await s.check(peer?s.remote():s.ids().filter(id=>!id.startsWith('@')));
  await x.p.peerSearch.quote();
  assert.match(x.p.newChat.state().text,/^쓰던 글\n\n> 재시도/,at);
  assert.deepEqual([s.behind.draft,s.behind.refs.length,s.behind.messages.length],['그대로',0,1],at)
 }
});

test('a recipient that went away gets nothing, and nobody else does',async()=>{
 const x=withField(screen());
 x.p.newChat.choose('startComputer','mac/g');x.type('쓰던 글');
 const s=searching(x);await s.open();await s.check(s.remote());
 const before=x.p.ui.quoteTo;
 for(const [id,value] of [['startRepo','t2'],['startComputer','local/g']]){
  x.p.newChat.choose(id,value);x.p.peerSearch.check();
  assert.match(s.bar(),/1건 선택.*\[copyHits\]/);assert.doesNotMatch(s.bar(),/attachHits|quoteHits|\[quotes\]/);
  await x.p.peerSearch.attach();await x.p.peerSearch.quote();
  assert.equal(x.p.ui.quoteTo,before);
  assert.deepEqual(x.drafts('@new'),[]);assert.equal(x.p.newChat.state().text.trim(),'쓰던 글')
 }
 // Back where it was, it is the same one again.
 x.p.newChat.choose('startComputer','mac/g');x.p.newChat.choose('startRepo','t1');x.p.peerSearch.check();
 assert.match(s.bar(),/\[attachHits\]/);
 // Closed without a choice: the draft is as it was.
 x.p.closeModal();assert.equal(x.p.newChat.state().text.trim(),'쓰던 글')
});

test('a sample is a recipient only while it is on the screen, and only for samples',async()=>{
 const x=withField(screen()),s=searching(x);
 // The empty start page over it is nobody.
 x.p.newChat.close();await s.open();await s.check(s.remote());
 assert.equal(x.p.ui.quoteTo,null);assert.doesNotMatch(s.bar(),/attachHits|quoteHits|\[quotes\]/);assert.match(s.bar(),/\[copyHits\]/);
 x.p.home=false;x.p.nativeProjects=()=>false;await s.open();
 assert.equal(x.p.ui.quoteTo.demo,true);
 await s.check(s.ids().filter(id=>!id.startsWith('@')));assert.match(s.bar(),/\[quotes\]/);
 await s.check(['@1']);assert.doesNotMatch(s.bar(),/\[quotes\]/)
});

test('a selection beyond the first page keeps its rows, ids and count over a repaint',async()=>{
 const x=withField(screen());
 x.p.newChat.choose('startComputer','mac/g');
 const s=searching(x,{rooms:100});await s.open();
 await x.p.updateHits(true);
 const ids=s.remote(),chosen=ids.slice(-2);assert.ok(ids.length>80);
 await s.check(chosen);await x.p.updateHits();
 assert.deepEqual(s.remote(),ids);assert.deepEqual([...x.p.ui.checked],chosen);assert.match(s.bar(),/2건 선택/);
 await x.p.peerSearch.attach();assert.equal(x.drafts('@new').length,2);
 assert.deepEqual(x.picked.map(a=>a.source.session),['r98','r99'])
});

test('an answer for the place that was left is not attached to the next one',async()=>{
 const x=withField(screen());let answer;
 x.p.localHost=()=>({command:()=>new Promise(done=>answer=()=>done({cite:'late',type:'file',label:'a.txt'}))});
 const waiting=x.pick('a.txt');
 x.p.newChat.choose('startRepo','api');answer();
 await assert.rejects(waiting,/대화가 바뀌어/);
 assert.deepEqual(x.drafts('@new'),[])
});
