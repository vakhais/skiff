'use strict';
// Runs the shipped scripts together, as one page does, and presses the button
// they render. A name in one of them that hides `places` fails here.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const esc=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');

// Whatever a script needs beyond `given` answers nothing.
function page(files,given,expose){
 const scope=new Proxy(given,{has:(t,k)=>typeof k==='string',get:(t,k)=>k in t?t[k]:k in globalThis?globalThis[k]:()=>undefined});
 return Function('scope','with(scope){return (function(){"use strict";'+files.join('\n')+'\nreturn '+expose+'})()}')(scope)
}
const quiet=given=>new Proxy(given,{get:(t,k)=>t[k]||(()=>undefined)});
const base=()=>({chatMarks:quiet({}),needLinks:{of:()=>[],row:()=>'',item:()=>null},applyDialog:{entry:()=>null,local:()=>({})},peerBrowser:quiet({}),reviewView:quiet({}),browserComputer:quiet({}),conversations:quiet({}),esc,ic:n=>'['+n+']',ui:{},dialog:{},mac:false,lay:()=>({mode:0}),centre:{active:()=>false},$$:()=>[],
 window:{setInterval(){},addEventListener(){}},document:{querySelector:()=>null,addEventListener(){}},
 btn:(go,html,cls='',title='',attrs='')=>`<button data-go="${go}" title="${esc(title)}" ${attrs}>${html}</button>`});
const placeButton=(html,go)=>html.match(new RegExp('<button data-go="'+go+'".*?</button>','s'))?.[0];

function paired(room={}){
 const menus=[],calls=[],notes=[],told=[],moved=[];
 const row={id:'s',start:1,session:true,scope:'p:x',name:'대화',repo:'repo',provider:'codex',gitRead:true,
  composer:{rev:1,mode:2,cap:4,model:'m'},place:{location:'auto',kind:'folder',git:true},...room};
 const foot={shown:null},dock={querySelector:()=>({})},list={contains:()=>false};
 const draft={value:'쓰던 글',closest:()=>dock,setAttribute(){},focus(){}};
 const find=q=>q==='#peerDraft'?draft:q==='#app>footer'?foot:['#peerTeam','#pendingQueue','#peerEdit','#peerNotes','#peerCites'].includes(q)?list:
  q.startsWith('[data-go=')&&foot.shown?.includes(q.slice(1,-1))?{go:q}:null;
 const queue=quiet({items:()=>[],unmade:()=>[],status:()=>({}),recovery:()=>[{id:'q',version:3}],
  tell:async(r,a)=>{told.push(a);return a.action==='again'&&!('place' in a)?{moved:{from:'a',to:'b'},place:'own:1'}:{}}});
 const host={command:async(kind,a)=>{
  const q=a.request;calls.push(q);
  if(q?.op==='setComposer'){
   assert.equal(q.field,'location');
   row.place={location:q.value,kind:'own',git:true,target:'main',branch:'skiff/s/1'};
   return {...row.composer}
  }
  if(q?.op==='list')return {revision:2,live:1,queue:1,targets:[],rooms:[{...row}]}
 }};
 // Only the way in is added; everything pressed below is the shipped code.
 const source=read('remote.js'),end=source.lastIndexOf(' return {keeps,');
 assert.ok(end>0);
 const open=` const openForTest=row=>{
  const feed={peer:'mac',host:'Mac',order:0,targets:[],live:1,hosted:1};feeds.set('mac',feed);
  active={...roomOf(feed,row),rows:[]};active.key=keyOf(active);rooms=[active];updatePeerDock(active)
 };
 return {openForTest,keeps,`;
 const remote=page([read('places.js'),source.slice(0,end)+open+source.slice(end+' return {keeps,'.length)],{...base(),
  $:find,
  createPeerQueue:()=>queue,createPeerTeam:()=>({bar:()=>'',tick(){},stop(){}}),localHost:()=>host,state:{sessions:[]},cur:()=>null,desktop:{enabled:true},executionModes:[2,4,5],
  browserDrafts:quiet({}),chatFind:quiet({}),peerSearch:quiet({}),pickedRefs:quiet({chips:()=>''}),providerNames:{codex:'Codex'},toast:v=>notes.push(v),
  recoverMoved:(reply,go)=>moved.push(go),
  skiffMenus:{list:(anchor,items,options)=>menus.push({anchor,items,options})}},'remoteUI');
 remote.openForTest(row);
 return {remote,foot,draft,menus,calls,notes,told,moved,button:()=>placeButton(foot.shown,'peer:dockPlace')}
}
// As app.js passes a click on.
const press=(t,html)=>t.remote.action(html.match(/data-go="peer:([^"]+)"/)[1]);
const settle=async()=>{for(let i=0;i<10;i++)await new Promise(r=>setImmediate(r))};

test('a paired conversation moves from its footer once the host agrees',async()=>{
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
test('the local footer has the button with and without a branch',()=>{
 for(const [branch,text] of [['main','main'],[null,'현재 폴더']]){
  const s={uid:'a',provider:'codex',localId:'r',parent:null};
  const footer=page([read('places.js'),read('workspace.js')],{...base(),state:{sessions:[s]},cur:()=>s,agentOn:()=>true,
   localRoot:()=>({name:'repo',branch}),desktop:{enabled:true},comparing:()=>false,localHost:()=>({command:async()=>null}),
   remoteUI:{machine:()=>'PC',privacyButton:()=>'',current:()=>null},usageBar:()=>'',contextStatus:()=>''},'footer');
  assert.match(placeButton(footer(),'place'),new RegExp('>'+text+'<'))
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
