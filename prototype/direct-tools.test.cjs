'use strict';
// The query and command pane of a paired computer. The shipped remote.js mounts
// it and its own buttons are pressed; only the page and the host are stand-ins.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {quiet,page}=require('./test-scope.cjs');
const esc=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
const settle=async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r))};
const DB='44444444-4444-4444-8444-444444444444',SHELL='55555555-5555-4555-8555-555555555555';

function element(){
 return {hidden:false,disabled:false,value:'',selectedIndex:0,kids:[],html:'',text:'',
  set innerHTML(v){this.html=v;this.kids=[]},get innerHTML(){return this.html},
  set textContent(v){this.text=String(v)},get textContent(){return this.text+this.kids.map(k=>k.textContent).join('')},
  replaceChildren(){this.html=this.text='';this.kids=[]},appendChild(x){this.kids.push(x);return x},
  querySelector:()=>({}),querySelectorAll:()=>[]}
}
// The parts mountDirect looks up in what it has just rendered.
function pane(){
 const [select,edit,adder,cancel,run,reload,info,out]=Array.from({length:8},element);
 const box=element();
 box.isConnected=true;box.className='';
 box.querySelector=q=>({select,textarea:edit,'[data-add-result]':adder,'[data-go]':reload,'[role=status]':info,'.peerOutput':out})[q];
 box.querySelectorAll=()=>[cancel,run];
 return {box,select,edit,adder,run,info,out}
}
function paired({tool='sql',cites=1,answer,confirm,find=()=>null}={}){
 const asked=[],added=[],notes=[],chosen={now:null},waits=[];
 const source=fs.readFileSync(path.join(__dirname,'remote.js'),'utf8'),end=source.lastIndexOf(' return {keeps,');
 assert.ok(end>0);
 const open=` const openForTest=(row,cites)=>{
  const feed={peer:'mac',host:'Mac',order:0,targets:[],live:1,hosted:1,loaded:true,cites};feeds.set('mac',feed);
  active={...roomOf(feed,row),rows:[]};active.key=keyOf(active);rooms=[active];return active
 };
 return {openForTest,updateTools,keeps,`;
 const remote=page(source.slice(0,end)+open+source.slice(end+' return {keeps,'.length)+'\nreturn remoteUI',{
  $:find,$$:()=>[],esc,ic:n=>'['+n+']',ib:()=>'',ui:{},dialog:{},mac:false,lay:()=>({mode:0,order:[]}),centre:{active:()=>null},
  btn:(go,html)=>`<button data-go="${go}">${html}</button>`,toolNames:[],toolIcons:[],toolTray:quiet({}),toolTab:()=>'',
  window:{setInterval(){},addEventListener(){}},document:{querySelector:()=>null,addEventListener(){},createElement:element,activeElement:null},
  createPeerQueue:()=>quiet({items:()=>[],unmade:()=>[],status:()=>({}),recovery:()=>[]}),createPeerTeam:()=>quiet({}),
  state:{sessions:[]},cur:()=>null,desktop:{enabled:true},executionModes:[2,4,5],providerNames:{codex:'Codex'},
  browserDrafts:quiet({}),chatFind:quiet({}),peerSearch:quiet({}),peerBrowser:quiet({}),browserComputer:quiet({button:()=>''}),gitView:quiet({}),reviewView:quiet({}),
  toast:v=>notes.push(v),noCells:'no cells',citedCells:()=>chosen.now,
  pickedRefs:quiet({chips:()=>'',noLines:'no lines',linesIn:()=>chosen.now,add:x=>{added.push(x)}}),
  localHost:()=>({command:async(kind,a)=>{
   const q=a.request;asked.push(q);
   if(q?.op!=='projectTool')return {};
   if(q.action==='list')return {connections:[{id:DB,revision:3,name:'db',driver:'postgres',environment:'dev',confirm},{id:SHELL,revision:2,name:'sh',driver:'local',environment:'dev',confirm}]};
   if(answer)return answer(q,waits);
   return q.action==='query'?{columns:['id','name'],rows:[['1','a'],['2','b']],result:'r1'}:{stdout:'one\r\ntwo',stderr:'',exitCode:0,durationMs:1,result:'o1'}
  }})},'now queueWait refreshRequests teamPhases');
 const room=remote.openForTest({id:'s',start:7,session:true,scope:'p:x',name:'n',repo:'repo',provider:'codex',directTools:true,directGeneration:1},cites);
 room.tool=tool;
 return {remote,room,asked,added,notes,chosen,waits}
}
for(const tool of ['sql','shell'])test(tool+' normal paired request runs once and explicit confirmation still waits',async()=>{
 for(const confirm of [true,false]){
  const t=paired({tool,confirm}),p=pane();
  await t.remote.mountDirect(t.room,p.box);
  p.run.click=()=>p.run.onclick();
  const enter=repeat=>p.edit.onkeydown({key:'Enter',ctrlKey:true,repeat,preventDefault(){},stopPropagation(){}});
  p.edit.value=tool==='sql'?'select 1':'echo ok';p.edit.oninput();
  enter(false);enter(true);
  if(confirm){
   assert.deepEqual(t.asked.map(q=>q.action),['list']);
   assert.match(p.run.textContent,/이번만/);enter(false)
  }
  assert.ok(p.run.disabled);enter(false);
  await settle();enter(true);
  assert.deepEqual(t.asked.map(q=>q.action),['list',tool==='sql'?'query':'command']);
  assert.equal(t.asked[1].confirmed,true)
 }
});
for(const tool of ['sql','shell'])test(tool+' Escape disarms without sending or losing a draft',async()=>{
 const t=paired({tool}),p=pane();
 await t.remote.mountDirect(t.room,p.box);
 p.run.click=()=>p.run.onclick();
 const key=(key,more={})=>p.edit.onkeydown({key,ctrlKey:key==='Enter',preventDefault(){},stopPropagation(){},...more});
 p.edit.value='sample';p.edit.oninput();
 key('Enter');assert.match(p.run.textContent,/이번만/);
 key('Escape',{isComposing:true});assert.match(p.run.textContent,/이번만/);
 let stopped=false;
 key('Escape',{stopPropagation(){stopped=true}});
 assert.equal(stopped,true);assert.doesNotMatch(p.run.textContent,/이번만/);
 assert.equal(p.edit.value,'sample');
 key('Enter');assert.match(p.run.textContent,/이번만/);
 key('Enter',{repeat:true});assert.deepEqual(t.asked.map(q=>q.action),['list'])
});
// Typed, armed and confirmed, as the user does it.
async function ask(p,text){
 p.edit.value=text;p.run.onclick();
 const done=p.run.onclick();
 await settle();
 return done
}
const press=(p)=>{p.adder.onpointerdown();return p.adder.onclick()};

test('a result of a paired computer can be added, and only then',async()=>{
 const t=paired(),p=pane();
 await t.remote.mountDirect(t.room,p.box);
 assert.match(p.box.innerHTML,/data-add-result[^>]* hidden>/);
 assert.equal(p.adder.hidden,true,'nothing was asked yet');
 assert.equal(p.box.textContent,'연결 확인 중…');
 await ask(p,'select 1');
 assert.equal(p.info.textContent,'2행');
 assert.equal(p.adder.hidden,false);
 press(p);
 const of={id:DB,revision:3,result:'r1'};
 assert.deepEqual(t.added.pop(),{kind:'rows',source:{...of,rows:[0,1],columns:[0,1]}});
 // Only what is selected, also when it is no rectangle.
 t.chosen.now={rows:[1],columns:[1]};press(p);
 assert.deepEqual(t.added.pop(),{kind:'rows',source:{...of,rows:[1],columns:[1]}});
 t.chosen.now={cells:[[0,[1]],[1,[0]]]};press(p);
 assert.deepEqual(t.added.pop(),{kind:'rows',source:{...of,cells:[[0,[1]],[1,[0]]]}});
 // A selection beside the cells is not the whole result.
 t.chosen.now={bad:true};press(p);
 assert.deepEqual([t.added,t.notes],[[],['no cells']]);
 // Another connection has shown nothing yet.
 p.select.onchange();
 assert.equal(p.adder.hidden,true);
 assert.equal(t.asked.filter(q=>q.action==='query').length,1,'adding asks nothing again')
});
test('lines of a command follow the same rule',async()=>{
 const t=paired({tool:'shell'}),p=pane();
 await t.remote.mountDirect(t.room,p.box);
 await ask(p,'dir');
 assert.equal(p.adder.hidden,false);
 press(p);
 t.chosen.now={from:2,to:2};press(p);
 assert.deepEqual(t.added.map(x=>[x.kind,x.source.from,x.source.to]),[['output',1,2],['output',2,2]])
});
test('a computer that keeps no results, or answers with none, offers no button',async()=>{
 const empty=()=>({columns:['id'],rows:[],result:'r1'}),unnamed=()=>({columns:['id'],rows:[['1']]});
 for(const given of [{cites:null},{answer:empty},{answer:unnamed}]){
  const t=paired(given),p=pane();
  await t.remote.mountDirect(t.room,p.box);
  await ask(p,'select 1');
  assert.match(p.info.textContent,/행/);
  assert.equal(p.adder.hidden,true)
 }
});
test('a pane borrowed from another conversation adds to none',async()=>{
 const t=paired(),p=pane();
 await t.remote.mountDirect({...t.room,borrowed:true},p.box);
 await ask(p,'select 1');
 assert.equal(p.info.textContent,'2행');
 assert.equal(p.adder.hidden,true)
});
test('an answer from before the tools were given again is not shown',async()=>{
 const t=paired({answer:(q,waits)=>new Promise(done=>waits.push(done))}),p=pane();
 await t.remote.mountDirect(t.room,p.box);
 const running=ask(p,'select 1');
 await settle();
 t.room.directGeneration=2;
 t.waits[0]({columns:['id'],rows:[['old']],result:'r1'});
 await running;await settle();
 assert.equal(p.adder.hidden,true);
 assert.ok(!p.out.innerHTML.includes('old'))
});
test('a result on the screen cannot be added under the next grant',async()=>{
 const t=paired(),p=pane();
 await t.remote.mountDirect(t.room,p.box);
 await ask(p,'select 1');
 t.room.directGeneration=2;press(p);
 assert.deepEqual(t.added,[])
});
test('tools given again get a new pane, another change keeps it',async()=>{
 const panel=Object.assign(element(),{dataset:{}});
 let p=pane();p.box.replaceWith=()=>{};
 const t=paired({find:q=>q==='#peerTools'?panel:q==='#peerToolForm'?p.box:null}),first=p.box;
 t.remote.updateTools();await settle();
 assert.deepEqual([...t.room.directForms.values()],[first]);
 t.room.name='renamed';t.remote.updateTools();await settle();
 assert.deepEqual([...t.room.directForms.values()],[first]);
 p=pane();t.room.directGeneration=2;t.remote.updateTools();await settle();
 assert.deepEqual([...t.room.directForms.values()],[p.box]);
 assert.equal(t.asked.filter(q=>q?.op==='projectTool').every(q=>q.action==='list'),true,'nothing runs by itself')
});
