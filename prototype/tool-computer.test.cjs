'use strict';
// Which computer the browser, terminal and DB tools run on. The shipped picker
// of browser.js; only the page and the paired computers are stand-ins.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {quiet,page}=require('./test-scope.cjs');
const text=fs.readFileSync(path.join(__dirname,'browser.js'),'utf8');
test('a personal browser tab uses the existing identity of a pre-link pairing',()=>{
 const binding=Function(text.slice(text.indexOf('function browserPeerRef('),text.indexOf('function focusWebAddress('))+';return browserPeerRef')();
 const pk=Buffer.alloc(32,1).toString('base64url');
 assert.deepEqual(binding('mac',{pk}),{via:'mac',peerKey:pk});
 assert.deepEqual(binding('mac',{pk,pairing:null,link:null}),{via:'mac',peerKey:pk});
 assert.deepEqual(binding('mac',{pk,pairing:'current',link:'active'}),{via:'mac',pairing:'current'});
 for(const peer of [null,{}, {pk:'broken'},{pk,link:'new'},{pk,pairing:''}])assert.throws(()=>binding('mac',peer))
});
const source=text.slice(text.indexOf('const browserComputer=(()=>{'));
const esc=v=>String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');

function setup({store=new Map(),peers={mac:{name:'Mac'},lab:{name:'Lab'}},rooms=[],child=false,save}={}){
 const at={session:{uid:'a',project:'one'},room:null,shown:'',peers,rooms,offline:new Set(),renders:0,notes:[],found:{}};
 at.ui={};at.dialog={open:false};at.reveals=[];
 const tool=page(source+'\nreturn browserComputer',{
  ui:at.ui,dialog:at.dialog,tool:(index,automatic)=>at.reveals.push([index,automatic]),
  localHost:()=>({command:(kind,request)=>{at.call=[kind,request];return at.hint}}),
  crypto:{randomUUID:()=>require('node:crypto').randomUUID()},
  storageKey:'test',localStorage:{getItem:k=>store.get(k)??null,setItem:save||((k,v)=>store.set(k,v))},
  desktop:{child},cur:()=>at.session,projectFor:s=>s?.project&&{id:s.project},
  remoteUI:quiet({current:()=>at.room,machine:()=>'Desk',peers:()=>at.peers,rooms:()=>at.rooms,
   keyOf:r=>r.peer+'/'+r.id+'/'+r.start,offline:id=>at.offline.has(id)}),
  explorerModel:()=>({forRoom:()=>({rooms:at.rooms}),forLocal:()=>({rooms:at.rooms})}),
  computerLabel:(_,name)=>esc(name),esc,ic:n=>'['+n+']',each:(list,fn)=>list.map(fn).join(''),
  btn:(go,html,cls='',title='',attrs='')=>`<button data-go="${esc(go)}" ${attrs}>${html}</button>`,
  toolPlace:o=>o,toolMachine:()=>'',skiffMenus:{devicePicker:(_,title,body)=>{at.shown=body}},
  $:q=>at.found[q]??null,$$:()=>[],document:{},queueMicrotask(){},
  liveBrowser:quiet({}),peerBrowser:quiet({}),render:()=>{at.renders++},toast:v=>at.notes.push(v)
 },'closeModal');
 const see=kind=>{tool.action('choose:'+kind);return at.shown};
 const folded=html=>html.match(/<details[\s\S]*<\/details>/)?.[0]||'';
 return {tool,at,store,see,folded,peer:kind=>tool.selected(kind)?.peer}
}
const mac=(id,more={})=>({peer:'mac',host:'Mac',id,start:1,session:true,scope:'p:x',target:'t1',repo:'api',name:id,directTools:true,browserAccess:true,browserGeneration:1,...more});

test('a browser handoff follows only the live page requested by this conversation',()=>{
 const {tool,at,store}=setup(),uuid=require('node:crypto').randomUUID;
 const room=at.room=mac('source',{key:'mac/source/1'});
 const show=(target,tab=uuid())=>tool.follow({target,tab},room);
 const tab=uuid();
 assert.equal(show('lab',tab),true);
 assert.equal(tool.selected().host,'Lab');
 assert.equal(tool.selected().id,'@computer:'+tab);
 assert.equal(tool.selected().tab,tab);
 assert.equal(tool.selected('shell'),undefined);
 tool.action('default:browser');
 assert.equal(show('lab',tab),false);
 assert.equal(tool.selected(),undefined);
 assert.equal(show('project'),true);
 assert.equal(tool.selected().peer,'mac');
 assert.equal(show('viewer'),true);
 assert.equal(tool.selected().peer,'');
 assert.equal(show('unknown'),false);
 assert.equal(show('lab','not-a-tab'),false);
 room.browserAccess=false;
 assert.equal(show('mac'),false);
 room.browserAccess=true;
 at.room=null;
 assert.equal(show('lab'),false);
 assert.equal(tool.selected(),undefined);
 assert.equal(tool.follow({target:'mac',tab},null),true);
 assert.equal(tool.selected().host,'Mac');
 assert.equal(store.size,0)
});

test('a local request reveals the remote tab once and never takes focus from another conversation or settings',async()=>{
 const {tool,at,store}=setup(),uuid=require('node:crypto').randomUUID;
 const session=at.session;
 at.hint={target:'mac',tab:uuid()};
 const pending=tool.showLocal(session);
 at.session={uid:'b',project:'one'};
 await pending;
 assert.deepEqual(at.call,['tools',{op:'browserPanel',session:'a'}]);
 assert.equal(tool.selected(),undefined);
 at.session=session;
 for(const [o,k] of [[at.ui,'settingsPage'],[at.ui,'botPage'],[at.dialog,'open']]){
  o[k]=true;await tool.showLocal(session);o[k]=false
 }
 at.room=mac('source',{key:'mac/source/1'});
 await tool.showLocal(session);
 at.room=null;
 assert.equal(tool.selected(),undefined);
 assert.deepEqual(at.reveals,[]);
 await tool.showLocal(session);
 await tool.showLocal(session);
 assert.deepEqual(at.reveals,[[2,true]]);
 assert.equal(tool.selected().peer,'mac');
 assert.equal(tool.selected().tab,at.hint.tab);
 assert.equal(store.size,0)
});
test('the computer of the conversation is the default, other sessions are folded',()=>{
 const t=setup({rooms:[mac('chat')]});
 for(const kind of ['browser','shell','sql']){
  assert.equal(t.tool.selected(kind),undefined);
  const html=t.see(kind),fold=t.folded(html),open=html.replace(fold,'');
  assert.match(open,/data-go="webComputer:default:\w+" aria-current="true">\[Monitor\]Desk<span[^>]*>이 기기/);
  assert.match(open,new RegExp('webComputer:device:'+kind+':mac'));
  assert.ok(fold.startsWith('<details><summary>'));
  assert.ok(fold.includes(encodeURIComponent('mac/chat/1')));
  assert.ok(!html.includes('webComputer:device:'+kind+':"'));
  assert.doesNotMatch(html,/기기 단위|프로젝트 연결|연결 관리|공용 연결/);
  assert.equal(open.match(/Desk/g).length,1);
  assert.equal(open.match(/aria-current/g).length,1);
  assert.ok(!html.includes('webComputer:keep')&&!html.includes('webComputer:release'))
 }
 t.at.offline.add('mac');
 assert.match(t.see('shell'),/Mac<span[^>]*>연결 끊김/)
});
test('a paired conversation shows its own host once and preserves independent scopes',()=>{
 const t=setup();
 t.at.room=mac('source',{key:'mac/source/1'});
 for(const kind of ['browser','sql','shell']){
  const html=t.see(kind),open=html.replace(t.folded(html),'');
  for(const name of ['Desk','Mac','Lab'])assert.equal(open.split(name).length,2);
  assert.match(open,/Mac<span[^>]*>대화 기기/);
  assert.ok(!html.includes('webComputer:device:'+kind+':mac'));
  assert.equal(t.folded(html),'');
  t.tool.action('device:'+kind+':mac');
  assert.equal(t.tool.selected(kind).independent,true);
  t.tool.action('default:'+kind);
  assert.equal(t.tool.selected(kind),undefined)
 }
});
test('a choice is of one conversation until the project is told to keep it',()=>{
 const t=setup();
 t.tool.action('device:shell:mac');
 assert.equal(t.peer('shell'),'mac');
 t.at.session={uid:'b',project:'one'};
 assert.equal(t.tool.selected('shell'),undefined);
 assert.equal(t.store.size,0);
 t.at.session={uid:'a',project:'one'};
 assert.match(t.see('shell'),/webComputer:keep:shell[^>]*>\[Pin\]이 프로젝트에서 계속 사용/);
 t.tool.action('keep:shell');
 assert.match(t.at.shown,/Mac<span[^>]*>프로젝트 고정/);
 assert.equal(t.at.shown.split('Mac').length,2);
 t.at.session={uid:'b',project:'one'};
 assert.equal(t.peer('shell'),'mac');
 assert.equal(t.tool.selected('sql'),undefined);
 assert.equal(t.tool.selected('browser'),undefined);
 t.at.session={uid:'c',project:'two'};
 assert.equal(t.tool.selected('shell'),undefined);
 // The same project id on another execution computer is another choice.
 t.at.session={uid:'b',project:'one'};
 t.at.room={key:'lab/r/1',peer:'lab',host:'Lab',id:'r',start:1,scope:'p:one'};
 assert.equal(t.tool.selected('shell'),undefined)
});
test('only the computer is stored, and each conversation has its own access',()=>{
 const t=setup({rooms:[mac('secret')]});
 t.tool.action(encodeURIComponent('mac/secret/1'));
 t.tool.action('keep:browser');
 const [[,raw]]=t.store;
 assert.deepEqual(Object.values(JSON.parse(raw)),[{peer:'mac',name:'Mac'}]);
 assert.equal(t.tool.selected('browser').id,'secret','the conversation keeps what it chose');
 const ids=['b','c'].map(uid=>{
  t.at.session={uid,project:'one'};
  const pin=t.tool.selected('browser');
  assert.equal(pin,t.tool.selected('browser'),'stable while it is shown');
  assert.ok(pin.independent&&pin.id.startsWith('@computer:'));return pin.id
 });
 assert.notEqual(ids[0],ids[1])
});
test('a kept computer that is away is never replaced, and comes back after a restart',()=>{
 const first=setup();
 first.tool.action('device:sql:mac');first.tool.action('keep:sql');
 const t=setup({store:first.store,peers:{}});
 assert.equal(t.peer('sql'),'mac');
 assert.match(t.tool.panel('sql'),/data-computer-gone="sql"/);
 assert.deepEqual([t.tool.button('Desk',false,'sql').host,t.tool.button('Desk',false,'sql').offline],['Mac',true]);
 assert.match(t.see('sql'),/프로젝트 고정 · Mac · 연결 해제됨/);
 assert.ok(!t.at.shown.includes('webComputer:keep'));
 t.at.found['[data-computer-gone]']={dataset:{computerGone:'sql'}};
 t.tool.reconcile();assert.equal(t.at.renders,0);
 t.at.peers={mac:{name:'Mac'}};
 t.tool.reconcile();assert.equal(t.at.renders,1);
 assert.match(t.tool.panel('sql'),/data-computer-tool="sql"/)
});
test('a checkout whose grant is taken back is not swapped for a device connection',()=>{
 const t=setup({rooms:[mac('chat')]});
 t.tool.action('checkout:shell:'+encodeURIComponent('mac/chat/1'));
 assert.match(t.see('shell'),/<details open>/);
 t.at.rooms=[mac('chat',{directTools:false})];
 assert.equal(t.tool.selected('shell').id,'chat');
 assert.match(t.tool.panel('shell'),/data-computer-gone/);
 t.tool.action('keep:shell');
 assert.equal(t.at.notes.length,1);assert.equal(t.store.size,0)
});
test('back to the default is of the conversation, release is of the project',()=>{
 const t=setup();
 t.tool.action('device:shell:mac');t.tool.action('keep:shell');
 t.at.session={uid:'b',project:'one'};
 t.tool.action('default:shell');
 assert.equal(t.tool.selected('shell'),undefined);
 t.tool.reconcile();t.tool.renamed('mac','Mini');
 assert.match(t.see('shell'),/프로젝트 고정/);
 t.at.session={uid:'c',project:'one'};
 assert.equal(t.tool.selected('shell').host,'Mini');
 t.at.session={uid:'d',project:'one'};
 assert.equal(t.peer('shell'),'mac');
 t.tool.action('release:shell');
 assert.equal(t.peer('shell'),'mac','the open conversation does not move');
 t.at.session={uid:'c',project:'one'};
 assert.equal(t.tool.selected('shell'),undefined);
 assert.deepEqual(JSON.parse([...t.store.values()][0]),{})
});
test('without a project there is nothing to keep, and bad storage is ignored',()=>{
 const t=setup({store:new Map([['skiff.view.toolComputer.test','{"x":3,']])});
 t.at.session={uid:'a'};
 t.tool.action('device:shell:mac');
 assert.ok(!t.see('shell').includes('webComputer:keep'));
 t.tool.action('keep:shell');
 t.at.session={uid:'b'};
 assert.equal(t.tool.selected('shell'),undefined);
 const full=setup({save(){throw Error('quota')}});
 full.tool.action('device:shell:mac');full.tool.action('keep:shell');
 assert.equal(full.peer('shell'),'mac')
});
