'use strict';
// Files and folders in an editor (F10): the shipped scripts on a page with real
// markup and real menus. Only the host answers from here.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const plain=v=>JSON.parse(JSON.stringify(v));

// Elements, and the selectors the scripts ask with.
function tinyDom(){
 const entity={amp:'&',lt:'<',gt:'>',quot:'"','#39':"'",nbsp:' '},plainText=s=>s.replace(/&(#?\w+);/g,(all,k)=>entity[k]??all);
 const camel=k=>k.replace(/-(\w)/g,(_,c)=>c.toUpperCase()),dashed=k=>k.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
 const simple=part=>{
  const tests=[];
  const rest=part.replace(/:not\(([^)]*)\)|\[([\w-]+)(?:([\^$*]?)=(?:"([^"]*)"|([^\]]*)))?\]|([.#]?)([\w-]+)|\*/g,(all,not,attr,op,quoted,bare,kind,word)=>{
   if(not!==undefined){const f=simple(not);tests.push(el=>!f(el))}
   else if(attr){
    const v=quoted??bare;
    tests.push(el=>{
     const has=el.getAttribute(attr);
     return has!==null&&(v===undefined||(op==='^'?has.startsWith(v):op==='$'?has.endsWith(v):op==='*'?has.includes(v):has===v))
    })
   }else if(word)tests.push(kind==='.'?el=>el.classList.contains(word):kind==='#'?el=>el.id===word:el=>el.tag===word);
   return ''
  });
  assert.equal(rest,'','selector '+part);
  return el=>tests.every(f=>f(el))
 };
 const cache=new Map();
 const selector=text=>{
  if(!cache.has(text))cache.set(text,text.match(/(?:\[[^\]]*\]|[^,[])+/g).map(one=>{
   const steps=one.trim().match(/>|(?:\[[^\]]*\]|\([^)]*\)|[^\s>[(])+/g).map(x=>x==='>'?x:simple(x));
   const from=(el,i)=>{
    if(!steps[i](el))return false;
    if(!i)return true;
    if(steps[i-1]==='>')return !!el.parentElement&&from(el.parentElement,i-2);
    for(let up=el.parentElement;up;up=up.parentElement)if(from(up,i-1))return true;
    return false
   };
   return el=>from(el,steps.length-1)
  }));
  return el=>cache.get(text).some(f=>f(el))
 };
 class Text{constructor(data){this.data=data;this.nodeType=3}get textContent(){return this.data}}
 class Element{
  constructor(tag){
   this.tag=tag;this.nodeType=1;this.attrs={};this.childNodes=[];this.parentElement=null;this.style={setProperty(){}};this.on={};this.scrollTop=0;
   const at=()=>(this.attrs.class||'').split(/\s+/).filter(Boolean),set=list=>{this.attrs.class=list.join(' ')};
   this.classList={contains:c=>at().includes(c),add:(...c)=>set([...new Set([...at(),...c])]),remove:(...c)=>set(at().filter(x=>!c.includes(x))),
    toggle:(c,on=!at().includes(c))=>{set(on?[...new Set([...at(),c])]:at().filter(x=>x!==c));return on}};
   this.dataset=new Proxy({},{get:(_,k)=>typeof k==='string'?this.attrs['data-'+dashed(k)]:undefined,has:(_,k)=>'data-'+dashed(k) in this.attrs,
    set:(_,k,v)=>{this.attrs['data-'+dashed(k)]=String(v);return true},deleteProperty:(_,k)=>delete this.attrs['data-'+dashed(k)]})
  }
  getAttribute(k){return k in this.attrs?this.attrs[k]:null}
  setAttribute(k,v){this.attrs[k]=String(v)}
  removeAttribute(k){delete this.attrs[k]}
  hasAttribute(k){return k in this.attrs}
  get tagName(){return this.tag.toUpperCase()}
  get children(){return this.childNodes.filter(n=>n.nodeType===1)}
  get firstChild(){return this.childNodes[0]||null}
  get lastChild(){return this.childNodes.at(-1)||null}
  get firstElementChild(){return this.children[0]||null}
  get lastElementChild(){return this.children.at(-1)||null}
  get content(){return this}
  get isConnected(){for(let el=this;el;el=el.parentElement)if(el===root)return true;return false}
  get offsetWidth(){return 10} get offsetHeight(){return 10} get scrollHeight(){return 10}
  get textContent(){return this.childNodes.map(n=>n.textContent).join('')}
  set textContent(v){this.replaceChildren(String(v))}
  get innerText(){return this.textContent}
  set innerHTML(html){this.replaceChildren();fill(this,html)}
  get innerHTML(){return this.html||''}
  matches(q){return selector(q)(this)}
  closest(q){const f=selector(q);for(let el=this;el;el=el.parentElement)if(f(el))return el;return null}
  querySelectorAll(q){const f=selector(q),out=[],walk=el=>{for(const c of el.children){if(f(c))out.push(c);walk(c)}};walk(this);return out}
  querySelector(q){return this.querySelectorAll(q)[0]||null}
  contains(el){for(;el;el=el.parentElement)if(el===this)return true;return false}
  append(...list){for(const n of list){const node=typeof n==='object'?n:new Text(n);node.parentElement?.drop(node);if(node.nodeType===1)node.parentElement=this;this.childNodes.push(node)}}
  drop(node){this.childNodes=this.childNodes.filter(n=>n!==node);node.parentElement=null}
  remove(){this.parentElement?.drop(this)}
  replaceChildren(...list){for(const c of this.children)c.parentElement=null;this.childNodes=[];this.append(...list)}
  replaceWith(el){const up=this.parentElement,i=up.childNodes.indexOf(this);up.childNodes[i]=el;el.parentElement=up;this.parentElement=null}
  insertAdjacentHTML(_,html){const box=new Element('div');box.innerHTML=html;this.parentElement.append(...box.childNodes)}
  addEventListener(type,f){(this.on[type]||=[]).push(f)}
  click(){for(const f of this.on.click||[])f({target:this,stopPropagation(){},preventDefault(){}})}
  focus(){document.activeElement=this}
  getBoundingClientRect(){return {left:0,top:0,right:10,bottom:10,width:10,height:10,x:0,y:0}}
  scrollIntoView(){}
  showModal(){this.open=true}
  close(){this.open=false}
 }
 for(const k of ['id','title','type'])Object.defineProperty(Element.prototype,k,{get(){return this.attrs[k]||''},set(v){this.attrs[k]=String(v)}});
 for(const k of ['disabled','hidden'])Object.defineProperty(Element.prototype,k,{get(){return k in this.attrs},set(v){if(v)this.attrs[k]='';else delete this.attrs[k]}});
 Object.defineProperty(Element.prototype,'className',{get(){return this.attrs.class||''},set(v){this.attrs.class=v}});
 Object.defineProperty(Element.prototype,'ariaExpanded',{get(){return this.getAttribute('aria-expanded')}});
 function fill(root,html){
  root.html=html;
  let at=root;
  for(const [,close,tag,attrs,text] of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g)){
   if(text!==undefined)at.append(plainText(text));
   else if(close)at=at.closest(tag)?.parentElement||root;
   else{
    const el=new Element(tag);
    for(const [,k,a,b] of attrs.matchAll(/([\w-]+)(?:=(?:"([^"]*)"|([^\s"'/>]+)))?/g))el.attrs[k]=plainText(a??b??'');
    at.append(el);
    if(!['input','br','img'].includes(tag)&&!attrs.trim().endsWith('/'))at=el
   }
  }
 }
 const root=new Element('html'),body=new Element('body'),events={};
 root.append(body);
 const document={body,documentElement:root,activeElement:body,hidden:false,createElement:t=>new Element(t),addEventListener:(type,f)=>(events[type]||=[]).push(f),
  querySelector:q=>root.querySelector(q),querySelectorAll:q=>root.querySelectorAll(q),hasFocus:()=>true,getSelection:()=>null,createRange:()=>({})};
 return {document,Element,body,fire:(type,e)=>{for(const f of events[type]||[])f({type,preventDefault(){},stopPropagation(){},stopImmediatePropagation(){},...e})}}
}

const scripts=['icons.js','runs.js','data.js','found.js','workspace.js','dialogs.js','settings.js','centre.js','projects.js','places.js','environments.js','project-roles-editor.js','project-mcp.js','editors.js','recovery.js','refs.js','restore.js','review.js','git-model.js','git.js','menus.js'];
const code=scripts.map(name=>new vm.Script(read(name),{filename:name}));
const lookup={list:{host:'here',editors:[{id:'cursor',name:'Cursor'}]}};
const PATCH='diff --git a/src/a.ts b/src/a.ts\n@@ -10,3 +10,4 @@ fn\n a\n-old\n+new\n+x\n b\n';

// Two repositories, a conversation with work of its own and its two workers.
async function setup({editors=lookup.list.editors,host='here',child=false,native=true,old=false,disk={},level=4}={}){
 const dom=tinyDom(),{document,body}=dom,sent=[],told=[],asked=[],x={sent,told,asked,disk,room:null,answers:[],text:'one\ntwo\n',copied:[],lists:0};
 body.innerHTML='<dialog id="dialog"></dialog><div id="settings" hidden></div><div id="notice"></div><div id="pop"></div><main id="view"></main>';
 const g=vm.createContext({console,document,navigator:{platform:'Win32',clipboard:{writeText:async t=>{x.copied.push(t)}}},crypto:{randomUUID:()=>randomUUID(),subtle:{digest:async(_,bytes)=>new Uint8Array(createHash('sha256').update(bytes).digest()).buffer}},TextEncoder,structuredClone,queueMicrotask,setTimeout:()=>0,clearTimeout(){},
  setInterval:()=>0,localStorage:{getItem:k=>disk[k]??null,setItem(k,v){disk[k]=String(v)},removeItem(k){delete disk[k]}},addEventListener(){},getSelection:()=>null,innerWidth:1200,innerHeight:800,
  Element:dom.Element,HTMLSelectElement:class{},MutationObserver:class{observe(){}disconnect(){}},CSS:{escape:v=>v},location:{protocol:'app:',search:''},matchMedia:()=>({matches:false,addEventListener(){}})});
 g.window=g;g.globalThis=g;
 Object.assign(g,{botPins:{localRows:()=>[]},desktop:{enabled:native,child,ready:true,keys:{}},toast:t=>told.push(t),chatMemory:{view(){},schedule(){}},conversations:{prepare(){}},chatFind:{target:()=>null},
  render(){x.draws=(x.draws||0)+1;g.editors_.check()},update(){},save(){},perform:go=>x.pressed.push(go),finishMark(){},notices:{usable:()=>false},appUpdate:{view:()=>''},agentSettings:()=>'',agentInventory:null,running:()=>false,ui_:null,
  displayKey:k=>k,clamp:(n,a,b)=>Math.min(Math.max(n,a),b),composingFields:new Set(),
  remoteUI:{current:()=>x.room,texts:r=>!!r?.texts,text:async()=>({text:x.text}),cites:()=>true,isPrivate:()=>false,rooms:()=>[],registeredAt:()=>1,changed(){},machine:()=>'PC',reviewable:()=>false,notes:()=>[],targets:()=>[]},
  newChat:{active:()=>false,place:()=>null},explorerModel:()=>({forLocal:()=>null}),liveBrowser:{checkRoots(){}},pgPanel:{opened:()=>false,centreTabs:()=>''},
  hostQueue:{on:()=>true,choices:()=>[],reserves:()=>true,resumes:()=>false,recovers:()=>true,recovery:()=>[],restores:()=>!!x.restore,redraw(){}},needLinks:{of:()=>[],item:()=>null,local:u=>g.api.state.sessions.find(s=>s.uid===u)?.name||''},applyDialog:{entry:()=>null,local:()=>({})},
  turnWorkspace:s=>({session:s.uid,project:s.localId}),asks:{},treeOf:()=>({dirs:new Map(),open:new Set()}),archived:()=>false,archiveMenu(){},renameDialog(){},closeSession(){},
  sharedSnapshot:()=>null,modelName:()=>'',paint(){},desktopKey:'',highlight:{},keyNames:{},
  localHost:()=>({command:async(kind,args)=>{
   asked.push(plain([kind,args]));
   if(kind==='workspace'){const p=x.places[args.session];if(x.slow)await x.slow;if(p===undefined)throw Error('offline');return p}
   if(kind==='cite')return x.cite;
   if(kind==='environment')return {prepare:'',resources:[],keep:false,approved:true,remove:false,folders:x.folders||[]};
   if(kind==='editor'){if(x.refuse)throw x.refuse;return {ok:true}}
   if(kind==='restore')return args.action==='status'?{ops:x.ops||[]}:await x.restore(args);
  }}),
  __TAURI__:{core:{invoke:async(name,args)=>{
   if(name==='local_projects')return x.roots;
   if(name==='preview_text'||name==='list_tree')return x.look(plain(args),name==='list_tree');
   if(name==='git_history')return {review:()=>({base:'main',baseId:'1234567',added:2,removed:1,files:x.files||[]}),stamp:()=>({stamp:'1'}),patch:()=>({text:PATCH,version:x.version(plain(args.request))}),reviewPatch:()=>({patches:x.files.map(f=>({path:f.path,...x.patch||{text:PATCH}}))})}[args.request.action]?.()||{};
   if(name!=='editor')return {};
   if(args.action==='list'){x.lists++;if(old)throw 'unknown command';return {host,editors}}
   sent.push(plain([args.action,args.args]));
   if(x.wait)await x.wait;
   const next=x.answers.shift()||{state:'open',path:'C:/x',line:null,column:null,use:null,folder:null};
   if(next.fail)throw next.fail;
   return next
  }}}});
 x.pressed=[];x.looks=[];
 // The version a reference gets, if a Git view shows the folder it is taken from.
 x.version=({worker,seat})=>{
  const at=x.place(seat),team=g.api.state.sessions.some(s=>s.uid===worker&&s.worktree);
  return (at.branch||at.kind)===(worker?x.place({session:worker,owner:worker,team}).branch:'folder')?'v1':null
 };
 // As the host finds the files of a conversation.
 x.place=seat=>x.found?.[seat?.session]||(seat?.team?{kind:'team',worker:seat.session,branch:'skiff/'+seat.session}:
  x.places[seat?.owner]?.kind==='own'?{kind:'own',id:x.places[seat.owner].work,generation:x.places[seat.owner].generation,branch:x.places[seat.owner].branch}:{kind:'folder'});
 x.look=async(args,list)=>{
  x.looks.push(args);
  const place=x.place(args.seat);
  return list?{dir:args.dir,entries:x.rows?.(args)||[],truncated:false,place}:{text:x.text,place}
 };
 for(const s of code)s.runInContext(g);
 // The lightweight DOM fixture reuses its mount point for the project tab.
 vm.runInContext(`projectDetail=(edit,body)=>{modal('fixture','프로젝트',body);return dialog};var editors_=editors;var api={state,ui,dialog,editors,places,centre,skiffMenus,pickedRefs,reviewView,restores,projectEnvironments,gitView,renderFileTree,changeSummary,reviewRows,reviewCode,lookPage,refreshRoots,cur,
  sessionModes,roots:()=>localRoots,setRoots(v){localRoots=v},viewMenu}`,g);
 const {state}=g.api;
 const chat=(uid,more={})=>({uid,name:'대화 '+uid,p:0,h:0,provider:'codex',localId:'front',parent:null,messages:[],refs:[],draft:'',queue:[],approvals:[],...more});
 state.sessions.splice(0,Infinity,chat('main',{messages:[{runId:'run-1'}]}),chat('other'),chat('tree',{parent:0,parentUid:'main',worktree:true,messages:[{runId:'run-2'}]}),
  chat('shared',{parent:0,parentUid:'main',messages:[{runId:'run-3'}]}),chat('example',{provider:null,localId:null}));
 state.current=0;state.repoGroups=[];
 x.roots=[{id:'front',name:'front',level,branch:'main'},{id:'db',name:'db',level:4,branch:'main'}];
 g.api.setRoots(x.roots);
 x.places={main:{kind:'own',location:'separate',work:'w2',generation:2,branch:'skiff/s/2'},other:{kind:'folder',location:'current',git:true}};
 await g.api.editors.load();
 await g.api.places.load(state.sessions[0]);
 const {places:places_,...api}=g.api;
 return Object.assign(x,{g,...api,places_,dom,document,body,view:document.querySelector('#view'),
  settle:async()=>{for(let i=0;i<30;i++)await new Promise(r=>setImmediate(r))},
  show(html){x.view.innerHTML=html;return x.view},
  menu(el){dom.fire('contextmenu',{target:el,clientX:5,clientY:5});return x.labels()},
  labels:()=>document.querySelectorAll('.skiffMenu button').map(b=>b.querySelector('span').textContent),
  async pick(label){const b=document.querySelectorAll('.skiffMenu button').find(b=>b.querySelector('span').textContent===label);assert.ok(b,label+' in '+x.labels());b.click();await x.settle()},
  // The review of the open conversation, as its host answers.
  async review(files,patch,scope){
   Object.assign(x,{files,patch});g.api.state.layouts[0].mode=3;
   x.show(g.api.reviewView.slot());g.api.reviewView.mount();await x.settle();
   if(scope){g.api.reviewView.act('scope:'+scope);await x.settle()}
   return x.view
  },
  // One commit, comparison or list of changes that is read in the centre.
  git(item,text=PATCH){
   g.api.centre.open({kind:'git',id:'front',worker:'main',remote:false,start:0,key:'k',title:'t',open:new Map([[0,true]]),
    patches:new Map([[0,g.api.reviewRows({text})]]),...item});
   x.show(g.api.centre.view());g.api.centre.mount();
   return x.view
  },
  async file(more={}){
   g.api.centre.open({kind:'file',uid:g.api.cur().uid,repo:'front',path:'src/a.txt',key:'f',title:'a.txt',...more});
   x.show(g.api.centre.view());g.api.centre.mount();await x.settle();
   return x.view
  },
  tree(entries,{mention=true}={}){return x.show('<div class="localFiles">'+g.api.renderFileTree('front',{dirs:new Map([['',{entries}]]),open:new Set()},()=>{},mention,new Set(),x.room?'peer:file':'local')+'</div>')}
 })
}
const file={path:'src/공 백#.ts',name:'공 백#.ts'},folder={path:'src',name:'src',dir:true};
const both=['편집기로 열기','폴더에서 보기'],none=list=>!list.some(l=>both.includes(l));
const place={id:'w2',generation:2};
const target=(more={})=>({host:'here',project:'front',session:'main',place,path:'src/a.ts',...more});

const COMMIT={id:'c1',parents:['p1','p2'],subject:'s',author:'a',date:'2026-01-01T00:00:00',refs:''};
const changed=(change='M',more={})=>({path:'src/a.ts',change,mark:'1',added:2,removed:1,...more});
const delta={runId:'run-1',workspaceChanges:{counts:[0,1,0],rows:[{path:'src/a.ts',kind:'modified'}]}};
const deltaRow=(x,more={},scope)=>x.show(x.changeSummary({...delta,...more},scope)).querySelector('.fileDelta');

test('a file and a folder of the tree open where the conversation works',async()=>{
 const x=await setup(),view=x.tree([file,folder]);
 assert.deepEqual(x.menu(view.querySelector('[data-go^="localPreview:"]')),['열기','메시지에 경로 추가',...both,'상대 경로 복사','이름 복사']);
 await x.pick('편집기로 열기');
 assert.deepEqual(x.menu(view.querySelector('[data-go^="localDir:"]')),['폴더 열기',...both,'상대 경로 복사','이름 복사']);
 await x.pick('폴더에서 보기');
 assert.deepEqual(x.sent,[['open',{target:target({path:file.path}),editor:'cursor',seen:null}],['reveal',{target:target({path:'src'})}]]);
 assert.deepEqual(x.told,[])
});

test('each surface offers both entries and the relative path',async()=>{
 const x=await setup();
 let view=await x.review([changed()]);
 assert.deepEqual(x.menu(view.querySelectorAll('.rvLine')[2]),['코드 줄 복사',...both,'상대 경로 복사']);
 assert.deepEqual(x.menu(view.querySelector('.rvName')),[...both,'상대 경로 복사']);
 x.state.layouts[0].mode=0;
 view=x.git({type:'log',commit:COMMIT,files:[changed()],detail:{}});
 assert.deepEqual(x.menu(view.querySelectorAll('.rvLine')[2]),['코드 줄 복사',...both,'상대 경로 복사']);
 assert.deepEqual(x.menu(deltaRow(x)),[...both,'상대 경로 복사']);
 view=await x.file();
 assert.deepEqual(x.menu(view.querySelector('.srcLine')),both);
 assert.equal(view.querySelectorAll('[data-go="editor:file"]').length,1);
 view=x.show('<div class="tree"><button data-go="session:0">x</button></div>');
 assert.ok(both.every(l=>x.menu(view.querySelector('button')).includes(l)))
});

test('entries are absent wherever nothing can be opened',async()=>{
 const tree=x=>x.menu(x.tree([file]).querySelector('.fileNode')),review=async(x,files)=>x.menu((await x.review(files)).querySelector('.rvName'));
 assert.ok(none(tree(await setup({child:true}))),'a detached window');
 assert.ok(none(tree(await setup({native:false}))),'the browser build');
 assert.ok(none(tree(await setup({old:true}))),'an app without the command');
 assert.ok(none(tree(await setup({editors:null}))),'a host without it');
 assert.ok(none(tree(await setup({level:1}))),'a level below reading');
 let x=await setup({editors:[]});
 assert.deepEqual(tree(x).filter(l=>both.includes(l)),['폴더에서 보기'],'no editor installed');
 x=await setup();x.setRoots([]);
 assert.ok(none(tree(x)),'a project that is not registered any more');
 x=await setup();x.sessionModes.set('main',1);
 assert.ok(none(tree(x)),'a conversation that only gets chosen files');
 x=await setup();x.state.current=4;
 assert.ok(none(tree(x)),'an example');
 x=await setup();x.room={key:'mac/r',peer:'mac',id:'r',start:1,host:'Mac',name:'r'};
 assert.ok(none(tree(x)),'a conversation of another computer');
 assert.ok(none(x.menu(deltaRow(x))),'a changed file while one is open');
 x=await setup();
 const view=x.tree([{path:'.env',name:'.env',blocked:'보호 경로'},{path:'ln',name:'ln',blocked:'연결 경로'},{path:'big.txt',name:'big.txt',blocked:'192KB 초과'}]);
 const rows=view.querySelectorAll('.fileNode').map(el=>x.menu(el));
 assert.deepEqual(rows[0],[],'a protected row');
 assert.deepEqual(rows[1],[],'a linked row');
 assert.deepEqual(rows[2],[...both,'상대 경로 복사','이름 복사'],'only too big to be shown here');
 assert.deepEqual(await review(await setup(),[changed('M',{locked:true})]),[],'a locked file of the review');
 x=await setup();
 assert.deepEqual(x.menu(x.git({type:'log',commit:COMMIT,files:[changed('M',{locked:true})],detail:{}}).querySelector('.rvName')),[],'a locked file of a commit');
 assert.deepEqual(x.menu(x.git({type:'log',commit:COMMIT,files:[changed()],detail:{},worker:'nobody',key:'n'}).querySelector('.rvName')),['상대 경로 복사'],'a folder of a conversation that is not here');
 assert.deepEqual(x.menu(x.git({type:'log',commit:COMMIT,files:[changed()],detail:{},worker:'other',key:'o'}).querySelector('.rvName')),['상대 경로 복사'],'a work folder nobody can name');
 assert.deepEqual(x.menu(deltaRow(x,{runId:'run-elsewhere'})),['상대 경로 복사'],'an answer of a conversation that is not here');
 assert.ok(!(await setup({editors:[]})).editors.button(x.cur(),'front'),'no button without an editor')
});

test('one editor is used, of several the user picks and the choice stays on this device',async()=>{
 const two=[{id:'code',name:'VS Code'},{id:'cursor',name:'Cursor'}],key='skiff.view.editor.skiff-demo-v1';
 let x=await setup();
 assert.equal(x.editors.setting(),'','nothing to choose from one');
 x=await setup({editors:two});
 const row=()=>x.tree([file]).querySelector('.fileNode');
 x.menu(row());await x.pick('편집기로 열기');
 assert.equal(x.sent.length,0);
 assert.deepEqual(x.labels(),['VS Code','Cursor']);
 assert.equal(x.document.querySelectorAll('.skiffMenu [aria-checked="true"]').length,0,'none is chosen for the user');
 assert.match(x.editors.setting(),/<option value="0" selected>열 때 선택</);
 await x.pick('Cursor');
 assert.equal(x.sent.at(-1)[1].editor,'cursor');
 assert.equal(x.disk[key],'cursor');
 x.menu(row());await x.pick('편집기로 열기');
 assert.equal(x.sent.length,2,'not asked again');
 assert.match(x.lookPage(),/data-select="editor".*<option value="2" selected>Cursor</);
 x.editors.choose(0);
 assert.ok(!(key in x.disk),'the first entry forgets it');
 x.editors.choose(1);assert.equal(x.disk[key],'code');
 const gone=await setup({editors:two,disk:{[key]:'zed'}});
 assert.match(gone.editors.setting(),/<option value="0" selected>열 때 선택</);
 gone.menu(gone.tree([file]).querySelector('.fileNode'));await gone.pick('편집기로 열기');
 assert.equal(gone.sent.length,0,'one that is not installed counts as none');
 // Installed while the app is open: looked for whenever the settings open.
 two.push({id:'antigravity',name:'Antigravity IDE'});
 const before=gone.lists;
 gone.g.settings(0);await gone.settle();
 assert.equal(gone.lists,before+1);
 assert.match(gone.document.querySelector('#settings').innerHTML,/>Antigravity IDE</)
});

test('a file beside the tree has the button as well',async()=>{
 const x=await setup();x.ui.expanded=true;
 x.show('<div class="localFiles" data-preview="true"></div>');
 await x.g.openFilePreview(x.cur(),encodeURIComponent('src/a.txt'));await x.settle();
 assert.equal(x.view.querySelectorAll('.fileRead [data-go="editor:file"]').length,1);
 await x.editors.act('file');await x.settle();
 assert.deepEqual(x.sent.map(([,a])=>[a.target.path,Object.keys(a.seen)]),[['src/a.txt',['version']]])
});

test('a menu or an answer of another conversation does nothing',async()=>{
 let x=await setup(),row=()=>x.tree([file]).querySelector('.fileNode');
 x.menu(row());x.state.current=1;
 await x.pick('편집기로 열기');
 assert.equal(x.sent.length,0,'switched while the menu was open');
 for(const [name,move] of [['a paired conversation',x=>{x.room={key:'mac/r'}}],['a bot',x=>{x.ui.botPage=true}],['the start of a project',x=>{x.g.newChat.active=()=>true}]]){
  x=await setup();x.menu(row());move(x);
  await x.pick('폴더에서 보기');
  assert.equal(x.sent.length,0,name+' opened meanwhile')
 }
 for(const answer of [{state:'changed',current:true,kept:{from:'run',text:'then'}},{state:'changed',current:false,kept:null},{fail:'failed'}]){
  x=await setup();let go;x.wait=new Promise(r=>go=r);x.answers=[answer];
  x.menu(row());await x.pick('편집기로 열기');
  assert.equal(x.sent.length,1);
  x.state.current=1;go();await x.settle();
  assert.ok(!x.dialog.open,'no dialog in the other conversation');
  assert.deepEqual(x.told,[]);assert.equal(x.sent.length,1,'and no second request')
 }
 // Pressed twice while the first is on its way.
 x=await setup();let go;x.wait=new Promise(r=>go=r);
 x.menu(row());await x.pick('편집기로 열기');x.menu(row());await x.pick('편집기로 열기');
 go();await x.settle();
 assert.equal(x.sent.length,1)
});

test('the version of then is shown with its label, and closes with its conversation',async()=>{
 for(const [from,label] of [['run','당시 버전'],['commit','커밋본 · 미커밋 변경 제외']]){
  const x=await setup();
  x.answers=[{state:'changed',current:true,kept:{from,text:'<b>then</b>'}}];
  x.menu(deltaRow(x));await x.pick('편집기로 열기');
  assert.equal(x.dialog.querySelector('h2').textContent,'a.ts');
  assert.equal(x.dialog.querySelector('small').textContent,label);
  assert.equal(x.dialog.querySelector('pre.filePreview').textContent,'<b>then</b>');
  const now=x.dialog.querySelector('[data-go="editor:now"]');
  assert.equal(now.textContent,'현재 파일 열기');
  assert.ok(!now.hasAttribute('autofocus')&&x.document.activeElement!==now);
  x.sent.length=0;await x.editors.act('now');await x.settle();
  assert.ok(!x.dialog.open);
  assert.deepEqual(x.sent,[['open',{target:target(),editor:'cursor',seen:null}]],'the file of today, without a line')
 }
 const x=await setup();
 const ask=async answer=>{x.answers=[answer];x.menu(deltaRow(x));await x.pick('편집기로 열기')};
 await ask({state:'removed',current:true,kept:null});
 assert.match(x.dialog.textContent,/당시 버전이 남아 있지 않아요\./);
 assert.ok(!x.dialog.querySelector('pre'));
 x.g.closeModal();
 await ask({state:'removed',current:false,kept:null});
 assert.ok(!x.dialog.open);assert.deepEqual(x.told,['원본을 열 수 없어요.']);
 await ask({fail:'레포 권한이 변경됐습니다.'});
 assert.equal(x.told.at(-1),'레포 권한이 변경됐습니다.');
 const kept={state:'removed',current:false,kept:{from:'run',text:'t'}};
 await ask(kept);assert.ok(x.dialog.open&&!x.dialog.querySelector('[data-go="editor:now"]'));
 x.roots=[{id:'front',name:'front',level:1}];await x.refreshRoots();
 assert.ok(!x.dialog.open&&!x.dialog.querySelector('pre'),'the level was lowered');
 x.roots=[{id:'front',name:'front',level:4}];await x.refreshRoots();
 await ask(kept);x.roots=[];await x.refreshRoots();
 assert.ok(!x.dialog.open,'the project was removed');
 x.roots=[{id:'front',name:'front',level:4}];await x.refreshRoots();
 await ask(kept);x.state.current=1;x.g.render();
 assert.ok(!x.dialog.open,'another conversation is open')
});

test('only lines that are there now are sent, and only one of them as the line',async()=>{
 const rows=[[10,'a'],[11,'new'],[12,'x'],[13,'b']];
 // What pressing the row with that text sends, or the header without one.
 const sent=async(text,patch,change='M',scope)=>{
  const x=await setup(),view=await x.review([changed(change)],patch,scope);
  x.menu(text?view.querySelectorAll('.rvLine').find(el=>el.lastElementChild.textContent===text):view.querySelector('.rvName'));
  await x.pick('편집기로 열기');
  assert.equal(x.sent.length,1);assert.deepEqual(x.sent[0][1].target,target());
  const {seen,line}=x.sent[0][1];
  return line===undefined?[seen]:[seen,line]
 };
 assert.deepEqual(await sent('new'),[{rows},11]);
 assert.deepEqual(await sent(),[{rows}],'the header');
 // Cut inside its last line.
 const cut={text:PATCH.replace(' b\n',' b that go'),clipped:true};
 assert.deepEqual(await sent('b that go',cut),[{rows:rows.slice(0,3)}]);
 assert.deepEqual(await sent('x',cut),[{rows:rows.slice(0,3)},12]);
 // What was removed is only in the version before.
 const before={before:'1234567',session:'main'},gone={text:'@@ -1,2 +0,0 @@\n-p\n-q\n'};
 assert.deepEqual(await sent('old'),[before,11],'as it was before the answer');
 assert.deepEqual(await sent('q',gone,'D'),[before,2]);
 assert.deepEqual(await sent('',gone,'D'),[before]);
 for(const scope of ['work','branch']){
  assert.deepEqual(await sent('old',undefined,'M',scope),[{commit:'1234567'},11],scope);
  assert.deepEqual(await sent('q',gone,'D',scope),[{commit:'1234567'},2],scope)
 }
 // Line ends of a checkout on Windows are none of the text.
 assert.deepEqual(await sent('new\r',{text:'@@ -1 +1 @@\n-old\r\n+new\r\n'}),[{rows:[[1,'new']]},1])
});

test('a deleted file has no place in a folder',async()=>{
 const x=await setup(),view=await x.review([changed('D')],{text:'@@ -1 +0,0 @@\n-p\n'});
 for(const q of ['.rvName','.rvLine'])assert.deepEqual(x.menu(view.querySelector(q)).filter(l=>both.includes(l)),['편집기로 열기'],q);
 assert.deepEqual(x.menu(x.git({type:'changes',head:'h1',files:[changed('D')]}).querySelector('.rvName')),['편집기로 열기','상대 경로 복사']);
 // One that a commit deleted may be back.
 assert.deepEqual(x.menu(x.git({type:'log',commit:COMMIT,files:[changed('D')],detail:{},key:'c'}).querySelector('.rvName')),[...both,'상대 경로 복사'])
});

test('what is read of Git names its commit, and the other side of what is gone',async()=>{
 const x=await setup();
 const open=async(item,q='.rvLine')=>{x.sent.length=0;const all=x.git(item).querySelectorAll(q);x.menu(all[Math.min(2,all.length-1)]);await x.pick('편집기로 열기');return x.sent[0][1]};
 const log={type:'log',commit:COMMIT,detail:{}},compare={type:'compare',range:{},detail:{from:'c0',to:'c9'}};
 assert.deepEqual(await open({...log,files:[changed()],key:'1'}),{target:target(),editor:'cursor',seen:{commit:'c1'},line:11});
 assert.deepEqual(await open({...log,files:[changed('D')],key:'2'}),{target:target(),editor:'cursor',seen:{commit:'p1'}});
 assert.deepEqual(await open({...compare,files:[changed()],key:'3'}),{target:target(),editor:'cursor',seen:{commit:'c9'},line:11});
 assert.deepEqual(await open({...compare,files:[changed('D')],key:'4'}),{target:target(),editor:'cursor',seen:{commit:'c0'}});
 assert.deepEqual((await open({type:'changes',files:[changed()],key:'5'})).seen,{rows:[[10,'a'],[11,'new'],[12,'x'],[13,'b']]});
 assert.deepEqual((await open({type:'changes',head:'h1',files:[changed('D')],key:'5d'})).seen,{commit:'h1'});
 assert.deepEqual(await open({...log,files:[changed()],key:'1r'},'.rvLine.remove'),{target:target(),editor:'cursor',seen:{commit:'p1'},line:11});
 assert.deepEqual(await open({...compare,files:[changed()],key:'3r'},'.rvLine.remove'),{target:target(),editor:'cursor',seen:{commit:'c0'},line:11});
 assert.deepEqual((await open({...log,files:[changed()],worker:'',key:'6'})).target,target({place:null}),'the registered folder, not the work');
 assert.deepEqual((await open({...log,files:[changed()],worker:'tree',key:'7'})).target,target({session:'tree',place:{worker:'tree'}}))
});

test('an open file is sent as the host counts its text',async()=>{
 const x=await setup();x.text='one\r\ntwo\r\n';
 const view=await x.file(),version=createHash('sha256').update('one\ntwo\n').digest('hex');
 x.menu(view.querySelectorAll('.srcLine')[1]);await x.pick('편집기로 열기');
 await x.editors.act('file');await x.settle();
 const sent={target:target({path:'src/a.txt'}),editor:'cursor',seen:{version}};
 assert.deepEqual(x.sent,[['open',{...sent,line:2}],['open',sent]])
});

test('a changed file of an answer is asked for by its run, under the conversation that keeps it',async()=>{
 const x=await setup();
 const open=async runId=>{x.sent.length=0;x.menu(deltaRow(x,{runId}));await x.pick('편집기로 열기');return x.sent[0][1]};
 const own=await open('run-1'),shared=await open('run-3'),tree=await open('run-2');
 assert.deepEqual([own.seen,own.target.session],[{run:'run-1'},'main']);
 assert.deepEqual([shared.seen,shared.target.session],[{run:'run-3'},'main'],'a worker without a folder of its own');
 assert.deepEqual([tree.seen,tree.target.session],[{run:'run-2'},'tree'])
});

test('a reference opens in its own version, not in that of the lines on the screen',async()=>{
 const x=await setup();
 x.cite={type:'file',text:'only these',lines:[3,4],path:'src/a.ts',project:'front',place,version:'v1',commit:'c1',from:3};
 const [main]=x.state.sessions;main.refs=[{cite:'1',label:'a.ts'}];
 await x.pickedRefs.view(main,main.refs[0]);
 assert.equal(x.dialog.querySelectorAll('[data-go="editor:file"]').length,1);
 await x.editors.act('file');await x.settle();
 assert.deepEqual(x.sent,[['open',{target:target(),editor:'cursor',seen:{version:'v1',commit:'c1'},line:3}]]);
 assert.deepEqual(x.menu(x.dialog.querySelector('pre')),both);
 x.cite={type:'file',text:'t',lines:null};
 await x.pickedRefs.view(main,main.refs[0]);
 assert.ok(!x.dialog.querySelector('[data-go="editor:file"]'),'an older host says no place');
 assert.deepEqual(x.menu(x.dialog.querySelector('pre')),[])
});

test('a conversation opens its folder, and of several repositories the one the user names',async()=>{
 const x=await setup(),tree=id=>x.show('<div class="tree"><button data-go="session:'+id+'">x</button></div>').querySelector('button');
 x.menu(tree(0));await x.pick('편집기로 열기');
 assert.deepEqual(x.sent,[['open',{target:target({path:''}),editor:'cursor',seen:null}]]);
 x.state.repoGroups=[{id:'g',name:'앱',ids:['front','db']}];
 x.menu(tree(0));await x.pick('폴더에서 보기');
 assert.deepEqual(x.labels(),['front','db']);
 await x.pick('db');
 assert.deepEqual(x.sent.at(-1),['reveal',{target:target({project:'db',place:null,path:''})}]);
 x.menu(tree(0));await x.pick('편집기로 열기');x.state.current=1;
 await x.pick('db');
 assert.equal(x.sent.length,2,'another conversation was opened while the names were shown')
});

test('an older window that saves a project does not take its remote runs away',async()=>{
 const x=await setup(),{g,state}=x,run=code=>vm.runInContext(code,g),on=()=>run('projectCatalog()').find(p=>p.id==='g').remoteTeam;
 Object.assign(g,{projectNotes:{group:()=>'',mount(){},pending:()=>false},projectInUse:()=>false,syncConnections(){}});
 run('projectEnvironments').pending=()=>false;
 const edit=async(checked)=>{
  await run("localAction('localEdit','g')");
  const field=id=>x.dialog.querySelector(id),box=field('#projectRemote'),shown='checked' in box.attrs;
  for(const el of [field('#projectTitle'),field('#projectCommand'),...x.dialog.querySelectorAll('[data-role]')])el.value=el.attrs.value||'';
  box.checked=checked??shown;await run("localAction('localSave','')");return shown
 };
 state.repoGroups=[{id:'g',name:'앱',ids:['front','db'],roles:{},testCommand:'node check.js',integration:''}];
 assert.equal(await edit(true),false);assert.equal(on(),true);
 // What v0.4.2 writes: the fields it knows, and nothing else of the project.
 const older=ids=>{const {id,name,roles,testCommand,integration,registeredAt}=state.repoGroups[0];state.repoGroups=[{id,name:name+' 2',ids,roles,testCommand,integration,registeredAt}]};
 older(['db','front']);assert.equal(on(),true);assert.equal(await edit(),true);assert.equal(on(),true);
 // It cannot show the setting, so a repository added there is not included.
 older(['front','db','new']);assert.equal(on(),false);
 older(['front','db']);assert.equal(await edit(false),true);assert.equal(on(),false);
 assert.deepEqual(plain(state.remoteTeams),{})
});

// The project dialog over a host that only answers.
async function registration(){
 const x=await setup(),{g}=x,run=code=>vm.runInContext(code,g),calls=[],replies={};
 x.roots=x.roots();
 Object.assign(g,{projectNotes:{group:()=>'',mount(){},pending:()=>false},projectInUse:()=>false,syncConnections(){},explorerModel:()=>({forLocal:()=>null}),update(){run('closeModal()')}});
 const invoke=g.__TAURI__.core.invoke;
 g.__TAURI__.core.invoke=async(name,args)=>{
  if(name!=='local_projects'||args.action==='list')return invoke(name,args);
  calls.push(plain(args));return replies[args.action]?.(args)??null
 };
 const act=async(action,key='')=>{
  // A browser gives a field the value of its markup.
  for(const el of x.dialog.querySelectorAll('input'))el.value??=el.attrs.value||'';
  await run('localAction('+JSON.stringify(action)+','+JSON.stringify(key)+')');
  for(const el of x.dialog.querySelectorAll('input'))el.value??=el.attrs.value||''
 };
 const repo=(id,name,path,more={})=>({id,name,path,level:4,role:'',registered:false,...more});
 return Object.assign(x,{act,calls,replies,repo,edit:()=>run('projectEdit'),shown:()=>x.dialog.textContent})
}

test('folders of a new project are only shown until it is saved',async()=>{
 const x=await registration(),{repo,replies}=x;
 const repos=[repo('n1','api','C:/one/api'),repo('n2','api','C:/two/api'),repo('n3','web','C:/one/web'),repo('db','db','C:/db',{level:1,registered:true})];
 x.roots[1].level=1;
 replies.previewFolders=()=>({token:'t1',name:'one',repos,picked:repos.map(r=>r.id),testCommand:''});
 await x.act('localCreate');await x.act('localAdd');
 assert.deepEqual(x.calls,[{action:'previewFolders',id:null}]);
 assert.equal(x.dialog.querySelector('#projectTitle').value,'one');
 assert.deepEqual(plain(x.edit().ids),['n1','n2','n3','db']);
 for(const path of ['C:/one/api','C:/two/api'])assert.ok(x.shown().includes(path),'equal names stay apart');
 assert.ok(x.shown().includes('자동 승인 3개 · 변경 제안 1개'));
 assert.ok(x.dialog.querySelectorAll('[data-repo-more]').every(el=>!('open' in el.attrs)));
 assert.ok(!x.dialog.querySelector('[data-cap="db"]'),'a registered folder keeps its ceiling');
 assert.ok(!x.dialog.querySelector('[data-cap="n1"] option[value="5"]'));
 // Closing drops all of it.
 vm.runInContext('closeProjectPage();closeModal()',x.g);
 assert.equal(x.calls.length,1);assert.deepEqual(plain(x.state.repoGroups),[]);
 // Again, with another default repository, one left out and one starting lower.
 await x.act('localCreate');assert.deepEqual(plain(x.edit().ids),[]);
 await x.act('localAdd');await x.act('localLead','n2');await x.act('localDetach','n3');
 const cap=x.dialog.querySelector('[data-cap="n1"]');cap.value='2';cap.onchange();
 assert.ok(x.shown().includes('자동 승인 1개 · 승인 요청 1개 · 변경 제안 1개'));
 replies.applyManifest=()=>{x.roots.push({...repos[0],level:2},repos[1])};
 x.dialog.querySelector('#projectTitle').value='서비스';await x.act('localSave');
 assert.deepEqual(x.calls.at(-1),{action:'applyManifest',id:'t1',kept:{n1:2,n2:null,db:null}});
 assert.equal(x.calls.filter(c=>c.action==='applyManifest').length,1);
 assert.deepEqual(plain(x.state.repoGroups).map(p=>[p.name,p.ids]),[['서비스',['n2','n1','db']]]);
 assert.equal(x.edit(),null)
});

test('a refused or cancelled choice leaves the projects as they were',async()=>{
 const x=await registration(),{repo,replies}=x;
 x.state.repoGroups=[{id:'g',name:'앱',ids:['front','db']}];
 const before=plain(x.state.repoGroups),repos=[repo('n1','앱','C:/new'),repo('db','db','C:/db',{registered:true})];
 await x.act('localCreate');await x.act('localAdd');
 assert.deepEqual(plain(x.edit().ids),[],'the picker was cancelled');
 replies.previewFolders=()=>({token:'t1',name:'앱',repos,picked:['n1','db'],testCommand:''});
 await x.act('localAdd');
 assert.deepEqual(plain(x.edit().ids),['n1']);assert.match(x.told.at(-1),/^db · 다른 프로젝트/);
 assert.equal(x.edit().name,'앱 2','a project of the same name is another one');
 await x.act('localAdd');assert.equal(x.calls.at(-1).id,'t1','added to the same preview');
 replies.applyManifest=()=>{throw '경로가 변경됐습니다.'};
 await x.act('localSave');
 assert.ok(x.shown().includes('경로가 변경됐습니다.'));
 assert.deepEqual(plain(x.state.repoGroups),before);assert.ok(x.edit())
});

test('closing the project tab while it is being saved does not lose the project',async()=>{
 const x=await registration(),{repo,replies}=x,made=repo('n1','api','C:/api');let go;
 replies.previewFolders=()=>({token:'t1',name:'api',repos:[made],picked:['n1'],testCommand:''});
 replies.applyManifest=()=>new Promise(r=>go=()=>{x.roots.push(made);r(null)});
 await x.act('localCreate');await x.act('localAdd');
 const saving=x.act('localSave');
 await x.act('localSave');assert.match(x.told.at(-1),/끝난 뒤/);
 assert.equal(x.calls.filter(c=>c.action==='applyManifest').length,1);
 vm.runInContext('closeProjectPage();closeModal()',x.g);go();await saving;
 assert.deepEqual(plain(x.state.repoGroups).map(p=>[p.name,p.ids]),[['api',['n1']]])
});

test('a saved project says that its permissions change at once',async()=>{
 const x=await registration();
 x.state.repoGroups=[{id:'g',name:'앱',ids:['front','db'],roles:{front:'화면'}}];
 await x.act('localEdit','g');
 assert.ok(x.shown().includes('권한 변경은 즉시 적용'));
 const more=x.dialog.querySelector('[data-repo-more="front"]'),cap=x.dialog.querySelector('[data-cap="front"]');
 more.open=true;cap.value='2';cap.onchange();
 await x.act('localSave');assert.match(x.told.at(-1),/권한을 적용/);assert.equal(x.calls.length,0);
 x.replies.level=()=>{x.roots[0].level=2};
 await x.act('localCap','front');
 assert.deepEqual(x.calls,[{action:'level',id:'front',level:2}]);
 assert.ok('open' in x.dialog.querySelector('[data-repo-more="front"]').attrs,'it stays unfolded');
 assert.deepEqual(plain(x.edit().roles),{front:'화면',db:''})
});

test('nothing is opened in a guessed folder',async()=>{
 const x=await setup(),row=()=>x.show('<div class="tree"><button data-go="session:1">x</button></div>').querySelector('button');
 // This window has not asked for that conversation yet.
 x.menu(row());await x.pick('편집기로 열기');
 assert.deepEqual(x.sent[0][1].target,target({session:'other',place:null,path:''}));
 const lost=await setup();delete lost.places.other;
 lost.menu(lost.show('<div class="tree"><button data-go="session:1">x</button></div>').querySelector('button'));
 await lost.pick('편집기로 열기');
 assert.equal(lost.sent.length,0);assert.match(lost.told[0],/작업 위치/);
 // The conversation moved on, and only this window did not know.
 const moved=await setup();
 moved.places.main={kind:'own',work:'w3',generation:3};
 moved.menu(moved.tree([file]).querySelector('.fileNode'));await moved.pick('편집기로 열기');
 assert.deepEqual(moved.sent.map(s=>s[1].target.place),[{id:'w3',generation:3}])
});

test('a conversation opens where it works by now, whatever this window knew',async()=>{
 const x=await setup(),other=x.state.sessions[1],own=(work,generation)=>({kind:'own',location:'auto',work,generation});
 const row=()=>x.show('<div class="tree"><button data-go="session:1">x</button></div>').querySelector('button');
 // It got a folder of its own, and later the next one, while "main" is open.
 await x.places_.load(other);
 for(const [work,generation,label] of [['w8',1,'편집기로 열기'],['w9',2,'폴더에서 보기']]){
  x.places.other=own(work,generation);x.places_.refresh();await x.settle();
  x.menu(row());await x.pick(label);
  assert.deepEqual(x.sent.at(-1)[1].target.place,{id:work,generation},label)
 }
 // The open one, while its new place is on the way: a file, then a line of the review.
 let generation=3;
 for(const view of [()=>x.tree([file]).querySelector('.fileNode'),async()=>(await x.review([changed()])).querySelector('.rvLine')]){
  const el=await view();
  x.places.main=own('w'+generation,generation);let go;x.slow=new Promise(r=>go=r);
  x.places_.refresh();x.sent.length=0;
  x.menu(el);await x.pick('편집기로 열기');go();x.slow=null;await x.settle();
  assert.deepEqual(x.sent.map(s=>s[1].target.place),[{id:'w'+generation,generation:generation++}])
 }
 // What was seen of a work folder is not looked for in the registered one.
 x.places.main=x.places.other={kind:'folder',location:'current'};x.sent.length=0;
 x.menu(x.view.querySelector('.rvLine'));await x.pick('편집기로 열기');
 x.menu(row());await x.pick('편집기로 열기');
 assert.deepEqual(x.sent.map(s=>s[1].target.place),[{id:'w4',generation:4},null])
});

test('the file panel of a worker shows its worktree, and that is what opens',async()=>{
 const x=await setup();x.state.current=2;
 const view=await x.file();
 assert.deepEqual(x.looks,[{project:'front',file:'src/a.txt',seat:{session:'tree',owner:'tree',worker:true,team:true}}]);
 const own=(path,more)=>({target:target({session:'tree',place:{worker:'tree'},path}),editor:'cursor',...more});
 const seen={version:createHash('sha256').update('one\ntwo\n').digest('hex')};
 x.answers=[{state:'changed',current:true,kept:null}];
 x.menu(view.querySelector('.srcLine'));await x.pick('편집기로 열기');
 await x.editors.act('now');await x.settle();
 await x.editors.act('file');await x.settle();
 x.menu(x.tree([file]).querySelector('.fileNode'));await x.pick('편집기로 열기');
 assert.deepEqual(x.sent.map(s=>s[1]),[own('src/a.txt',{seen,line:1}),own('src/a.txt',{seen:null}),own('src/a.txt',{seen}),own(file.path,{seen:null})]);
 // Its conversation is its own folder, and so is the file of today in its review.
 x.sent.length=0;
 x.menu(x.show('<div class="tree"><button data-go="session:2">x</button></div>').querySelector('button'));await x.pick('편집기로 열기');
 x.answers=[{state:'changed',current:true,kept:null}];
 x.menu(x.git({type:'log',commit:COMMIT,files:[changed()],detail:{},worker:'tree'}).querySelector('.rvLine'));await x.pick('편집기로 열기');
 await x.editors.act('now');await x.settle();
 assert.deepEqual(x.sent.map(s=>s[1].target.place),[{worker:'tree'},{worker:'tree'},{worker:'tree'}])
});

test('a folder that was taken is offered back, by project and folder only',async()=>{
 const x=await setup();
 x.answers=[{state:'open',line:null,column:null,folder:'f-1'}];x.asked.length=0;
 x.places.main={...x.places.main,editor:true,folder:'f-1'};
 x.menu(x.tree([file]).querySelector('.fileNode'));await x.pick('편집기로 열기');
 const ask=['workspace',{session:'main',project:'front'}];
 assert.deepEqual(x.asked,[ask,ask],'the place is asked for before it is opened, and again as it is in use now');
 x.view.innerHTML='<button data-go="place">x</button>';
 x.places_.open(x.cur(),x.view.querySelector('button'));await x.pick('편집기 사용 해제');
 assert.deepEqual(x.asked.find(([kind])=>kind==='editor'),['editor',{action:'release',project:'front',folder:'f-1'}]);
 x.places.main={...x.places.main,editor:undefined};
 await x.places_.fresh(x.cur());x.places_.open(x.cur(),x.view.querySelector('button'));
 assert.ok(!x.labels().includes('편집기 사용 해제'))
});

test('the folder list gives a folder back and draws what the host then says',async()=>{
 const x=await setup();
 x.folders=[{id:'w',session:'main',state:'kept',why:'편집기에서 사용 중',folder:'f-1',editor:'cursor'},{id:'v',session:'gone',state:'ready',why:null}];
 x.show(x.projectEnvironments.group([{id:'front',name:'front'}],{ids:['front']}));
 const box=x.view.querySelector('[data-environments]');box.open=true;x.projectEnvironments.mount(x.view);await x.settle();
 const buttons=()=>x.view.querySelectorAll('[data-go^="environment:release:"]');
 assert.deepEqual(buttons().map(b=>[b.dataset.go,b.textContent]),[['environment:release:front:f-1','사용 해제']]);
 assert.match(box.textContent,/편집기에서 사용 중/);
 // As app.js passes the click on.
 const press=()=>{const [,op,id,name]=buttons()[0].dataset.go.split(':');return x.projectEnvironments.act(op,id,name)};
 x.refuse='작업 폴더를 정리하는 중입니다.';x.asked.length=0;
 await press();
 assert.deepEqual(x.told,[x.refuse]);assert.equal(buttons().length,1);
 x.refuse=null;x.folders=[];x.asked.length=0;
 await press();
 assert.deepEqual(x.asked.filter(([kind])=>kind!=='workspace'),[['editor',{action:'release',project:'front',folder:'f-1'}],['environment',{project:'front'}]]);
 assert.deepEqual(x.asked.find(([kind])=>kind==='workspace'),['workspace',{session:'main',project:'front'}],'the menu of the place learns it as well');
 assert.equal(buttons().length,0)
});

// --- the files of each conversation ---
// The page of the open conversation, with its tree beside what is read. Two
// more workers, in the other repository, share the folder of the first.
async function panel(options){
 const x=await setup(options),{g}=x;
 const more=uid=>({...plain(x.state.sessions[1]),uid,name:uid,localId:'db',parent:0,parentUid:'main',lead:'lead'});
 x.state.sessions.push(more('lead'),more('next'));
 x.places.lead={kind:'own',work:'w9',generation:1,branch:'skiff/s/9'};
 const at=args=>x.place(args.seat),of=args=>{const p=at(args);return p.kind+(p.worker||p.id||'')};
 // Every folder has the same name with a text of its own, and one more name.
 x.rows=args=>args.dir?[{path:args.dir+'/deep.txt',name:'deep.txt'}]:[{path:'src',name:'src',dir:true},{path:'same.txt',name:'same.txt'},{path:of(args)+'.txt',name:of(args)+'.txt'}];
 x.texts=args=>of(args);
 x.look=async(args,list)=>{
  x.looks.push(args);
  // The host looks when it is asked, and the answer may take its time.
  const got=list?{dir:args.dir,entries:x.rows(args),truncated:false,place:at(args)}:{text:x.texts(args),place:at(args)};
  await x.slow_?.(args);
  if(x.fails?.(args))throw 'failed';
  return got
 };
 g.render=()=>{x.show('<div class="work">'+x.centre.view()+g.projectFiles(x.cur())+'</div>');x.centre.mount()};
 return Object.assign(x,{
  async go(i){x.state.current=i;x.room=null;g.refreshFileTree(x.cur().localId);g.render();await x.settle()},
  async tick(){await g.checkVisibleTree();await x.settle()},
  async read(path='same.txt'){await g.openFilePreview(x.cur(),encodeURIComponent(path));await x.settle()},
  files:()=>x.view.querySelectorAll('.fileTree .fileNode').map(r=>decodeURIComponent(r.dataset.go.split(':')[1])),
  note:()=>x.view.querySelector('.treeNote')?.textContent,
  text:()=>x.view.querySelector('[data-read="file"] .filePreview')?.textContent,
  head:()=>x.view.querySelector('.toolLine .dimText').textContent,
  bar:()=>x.view.querySelector('.readBar').textContent,
  editor:()=>!!x.view.querySelector('.readBar [data-go="editor:file"]')
 })
}
const seat=(session,owner,worker=false,team=false)=>({session,owner,worker,team});

test('each conversation shows the files of its own folder, asked for by who it is',async()=>{
 const x=await panel(),sees=['ownw2','folder','teamtree','ownw2','','ownw9','ownw9'];
 const seats=[seat('main','main'),seat('other','other'),seat('tree','tree',true,true),seat('shared','main',true),null,seat('lead','lead',true),seat('next','lead',true)];
 const heads=['독립 작업','main','독립 작업','독립 작업','','독립 작업','독립 작업'];
 for(const i of [0,1,2,3,5,6,0]){
  await x.go(i);x.looks.length=0;await x.read();
  assert.deepEqual(x.files(),['src','same.txt',sees[i]+'.txt'],x.cur().uid);
  assert.deepEqual([x.text(),x.head()],[sees[i],heads[i]],x.cur().uid);
  assert.deepEqual(x.looks.map(l=>[l.file,l.seat]),[['same.txt',seats[i]]]);
 }
 // Shown without being opened, as after another one was removed.
 x.state.current=2;x.g.render();await x.settle();
 assert.deepEqual([x.files(),x.head()],[['src','same.txt','teamtree.txt'],'독립 작업']);
 await x.g.localText({uid:'main',repo:'front',path:'same.txt'});
 assert.deepEqual(x.looks.at(-1).seat,seats[0]);
 // One that only gets chosen files picks them in the registered folder.
 x.sessionModes.set('main',1);await x.go(0);
 assert.deepEqual([x.looks.at(-1).seat,x.head()],[null,'main'])
});

test('a late answer never lands in another conversation',async()=>{
 const x=await panel(),late=(uid,list)=>{let go;const wait=new Promise(r=>go=r);x.slow_=args=>args.seat.session===uid&&'dir' in args===list?wait:null;return ()=>{x.slow_=null;go();return x.settle()}};
 for(const [from,to,seen] of [[0,2,'teamtree'],[2,0,'ownw2'],[2,1,'folder'],[0,5,'ownw9']]){
  const uid=x.state.sessions[from].uid,was=()=>[x.files(),x.head(),x.text()];
  // A folder.
  await x.go(to);
  let go=late(uid,true);
  await x.go(from);await x.go(to);
  let now=was();await go();
  assert.deepEqual(was(),now,uid);assert.ok(x.files().includes(seen+'.txt'));
  // The text of a file of the same name.
  await x.go(from);go=late(uid,false);await x.read();await x.go(to);await x.read();
  assert.equal(x.text(),seen);
  now=was();await go();
  assert.deepEqual(was(),now,uid);
  await x.go(from);assert.notEqual(x.text(),seen);
  x.centre.action('close');await x.go(to);x.centre.action('close')
 }
});

test('a folder that always fails costs its own row, and is asked for once in a while',async()=>{
 const x=await panel();await x.go(2);
 x.fails=args=>args.dir==='src';
 await x.g.localAction('localDir','src');await x.settle();
 const all=()=>[x.files(),x.head(),x.view.querySelector('.treeNote.red')?.textContent];
 const shown=[['src','same.txt','teamtree.txt'],'독립 작업','failed'];
 assert.deepEqual(all(),shown);
 x.looks.length=0;
 for(let i=1;i<=4;i++){await x.tick();assert.equal(x.looks.length,i*2);assert.deepEqual(all(),shown)}
 // The others stay when the place cannot be told at all, and once it can.
 x.fails=args=>!args.dir;await x.tick();
 assert.equal(x.view.querySelector('.treeNote.red').textContent,'failed');
 assert.ok(x.g.treeOf(x.cur()).dirs.get('src').entries);
 x.fails=null;x.looks.length=0;await x.tick();
 assert.deepEqual([x.files(),x.head(),x.looks.length],[['src','src/deep.txt','same.txt','teamtree.txt'],'독립 작업',2])
});

test('a tidied worker shows what was kept, and nothing of the registered folder',async()=>{
 const x=await panel();await x.go(2);await x.read();
 await x.g.localAction('localDir','src');await x.settle();
 assert.ok(x.editor());
 const kept=(more={})=>x.found={tree:{kind:'kept',commit:'0123456789abcdef',branch:'skiff/tree',partial:false,...more}};
 kept();await x.tick();
 assert.deepEqual([x.head(),x.view.querySelector('.toolLine .dimText').title],['보존된 결과 · 0123456','skiff/tree']);
 assert.deepEqual([x.files(),x.text()],[['src','src/deep.txt','same.txt','kept.txt'],'kept']);
 assert.match(x.bar(),/보존된 결과 · 0123456/);
 // Nothing to open in an editor. The rest is there.
 assert.ok(!x.editor());
 assert.deepEqual(x.menu(x.view.querySelector('.fileNode[data-go^="localPreview:"]')),['열기','메시지에 경로 추가','상대 경로 복사','이름 복사']);
 assert.deepEqual(x.menu(x.view.querySelector('.srcLine')),[]);
 await x.editors.act('file');assert.equal(x.sent.length,0);
 // A commit does not change. The top says when its folder is back.
 x.looks.length=0;await x.tick();
 assert.deepEqual(x.looks.map(l=>l.dir),['']);
 kept({partial:true});await x.tick();
 assert.equal(x.head(),'커밋본 · 미커밋 변경 제외');assert.match(x.bar(),/커밋본 · 미커밋 변경 제외/);
 x.found={tree:{kind:'none'}};x.rows=()=>[];x.fails=args=>'file' in args;await x.tick();
 assert.deepEqual([x.head(),x.files(),x.note(),x.text()],['',[],'작업 결과 없음','failed']);
 x.found=null;x.fails=null;x.rows=()=>[{path:'same.txt',name:'same.txt'}];await x.tick();
 assert.deepEqual([x.head(),x.files(),x.text(),x.editor()],['독립 작업',['same.txt'],'teamtree',true])
});

test('a file that is open catches up with its folder once nothing is selected',async()=>{
 const x=await panel(),select=text=>{x.document.getSelection=()=>({toString:()=>text});x.dom.fire('selectionchange')};
 await x.go(2);await x.read();select('team');
 x.found={tree:{kind:'kept',commit:'0123456789abcdef',branch:'skiff/tree',partial:false}};await x.tick();
 assert.deepEqual([x.head(),x.text(),x.editor()],['보존된 결과 · 0123456','teamtree',true]);
 x.looks.length=0;select('tree');await x.settle();
 assert.deepEqual([x.looks,x.text()],[[],'teamtree']);
 select('');await x.settle();
 assert.deepEqual([x.text(),x.editor()],['kept',false]);assert.match(x.bar(),/보존된 결과 · 0123456/);
 // Once.
 x.looks.length=0;select('');await x.settle();assert.deepEqual(x.looks,[])
});

test('an open file follows its folder, and an older answer does not replace a newer one',async()=>{
 const x=await panel();await x.go(0);await x.read();
 x.texts=()=>'edited';await x.tick();
 assert.equal(x.text(),'edited');
 // The main goes on in its next folder while the text of the one before is on its way.
 let go;const wait=new Promise(r=>go=r);
 x.texts=args=>x.place(args.seat).id;x.slow_=args=>'file' in args?wait:null;
 x.centre.refresh('front');x.slow_=null;
 x.places.main={...x.places.main,work:'w3',generation:3};await x.places_.fresh(x.cur());
 await x.tick();
 assert.deepEqual([x.text(),x.files()],['w3',['src','same.txt','ownw3.txt']]);
 go();await x.settle();
 assert.equal(x.text(),'w3');
 // Clicked twice, while the first answer is on its way. The page keeps its view.
 x.centre.action('close');
 let two;const slow=new Promise(r=>two=r);x.slow_=()=>slow;
 await x.read();x.g.render=()=>x.centre.mount();await x.read();x.slow_=null;two();await x.settle();
 assert.equal(x.text(),'w3')
});

test('the names of a folder it has left do not come back',async()=>{
 const x=await panel(),name=()=>x.files().filter(f=>f.startsWith('src/'));
 x.rows=args=>args.dir?[{path:'src/'+x.place(args.seat).id,name:'n'}]:[{path:'src',name:'src',dir:true}];
 await x.go(0);await x.g.localAction('localDir','src');await x.settle();
 let go;const wait=new Promise(r=>go=r);x.slow_=args=>args.dir?wait:null;
 x.g.refreshFileTree('front');await x.settle();x.slow_=null;
 x.places.main={...x.places.main,work:'w3',generation:3};await x.tick();
 assert.deepEqual(name(),['src/w3']);
 x.looks.length=0;go();await x.settle();
 assert.deepEqual([name(),x.g.treeOf(x.cur()).place.id,x.looks],[['src/w3'],'w3',[]])
});

test('a changed file goes along from the folder the conversation works in only',async()=>{
 const x=await panel(),offered=async()=>{
  const out=[];
  for(const worker of ['main','tree','']){
   x.git({type:'changes',given:[changed('M',{kind:'work'})],worker,patches:new Map(),open:new Map()});
   assert.ok(!x.view.querySelector('[data-go="vcs:readCite:file:0"]'),'nothing is shown yet');
   await x.settle();
   if(x.view.querySelector('[data-go="vcs:readCite:file:0"]'))out.push(worker)
  }
  return out
 };
 for(const [i,own] of [[0,'main'],[1,''],[2,'tree'],[3,'main']]){
  await x.go(i);await x.places_.load(x.cur());
  assert.deepEqual(await offered(),[own],x.cur().uid)
 }
 // A worker that shares the registered folder with its main.
 x.places.main={kind:'folder',location:'current',git:true};await x.places_.fresh(x.state.sessions[0]);
 assert.deepEqual([x.cur().uid,await offered()],['shared',['']]);
 // Read again meanwhile, any other version is refused by the host.
 await x.gitView.act('readCite','file',0);await x.settle();
 assert.deepEqual(x.asked.at(-1)[1],{action:'pick',kind:'file',seen:'v1',source:{project:'front',path:'src/a.ts'},session:'shared',workspace:x.asked.at(-1)[1].workspace});
 // Its files are what was kept, or work before that of the main.
 for(const [kind,main] of [['kept',{kind:'folder',location:'separate'}],['own',{kind:'own',work:'w3',generation:3,branch:'skiff/s/3'}]]){
  x.found={shared:{kind,branch:'skiff/s/2'}};x.places.main=main;await x.places_.fresh(x.state.sessions[0]);
  assert.deepEqual(await offered(),[],kind)
 }
});

test('a changed file of another computer goes along in the version shown there, or not at all',async()=>{
 // An older host says nothing of it, and takes the file from what it shows.
 for(const [version,offered] of [['v1',true],[null,false],[undefined,true]]){
  const x=await paired();
  x.shared=({action})=>action==='patch'?{text:PATCH,version}:{stamp:'1',branch:'main',branches:[],trees:[],commits:[],files:[changed('M',{kind:'work'})]};
  x.ui.expanded=true;x.show('<textarea id="peerDraft"></textarea>'+x.gitView.slot());x.gitView.mount();await x.settle();
  for(const a of [['changes'],['file',0]]){x.gitView.act(...a);await x.settle()}
  assert.ok(x.view.querySelector('[data-go="vcs:mention:file"]'));
  assert.equal(!!x.view.querySelector('[data-go="vcs:cite:file"]'),offered,String(version));
  x.gitView.act('cite','file');await x.settle();
  assert.deepEqual(x.calls.filter(c=>c.action==='pick').map(c=>[c.seen,c.source]),offered?[[version,{path:'src/a.ts'}]]:[]);
  assert.ok(!x.calls.some(c=>c.request?.seat),'the host knows whose files they are')
 }
});

test('a changed file of another conversation is not offered, one of a shared worktree is',async()=>{
 const x=await panel(),list=x.state.sessions,invoke=x.g.__TAURI__.core.invoke;
 // Without a worktree every one carries the name of its repository.
 for(const s of list)if(s.provider)s.branch=s.worktree?'skiff/tree':'front';
 list.push({...plain(list[2]),uid:'after',name:'after'});
 x.places.other={kind:'own',work:'w3',generation:1,branch:'skiff/s/3'};
 x.found={after:{kind:'team',worker:'after',branch:'skiff/tree'}};
 for(const i of [0,1])await x.places_.load(list[i]);
 const trees=[['front','main'],['a','skiff/s/2'],['b','skiff/s/3'],['tree','skiff/tree']].map(([label,branch],i)=>({label,branch,current:!i}));
 x.g.__TAURI__.core.invoke=async(name,args)=>name!=='git_history'?invoke(name,args):args.request.action==='patch'?{text:PATCH,version:x.version(plain(args.request))}:
  {stamp:'1',branch:'main',branches:[],commits:[],trees:plain(trees),files:[changed('M',{kind:'work'})]};
 x.ui.expanded=true;
 for(const [me,of,offered] of [[0,1,true],[1,1,false],[1,2,true],[0,2,false],[3,1,true],[2,3,true],[list.length-1,3,true],[0,3,false]]){
  x.state.current=me;x.asked.length=0;
  x.show(x.gitView.slot());x.gitView.mount();await x.settle();
  for(const a of [['trees'],['tree',of],['file',0]]){x.gitView.act(...a);await x.settle()}
  const why=x.cur().uid+' '+of;
  assert.ok(x.view.querySelector('[data-go="vcs:mention:file"]'),why);
  assert.equal(!!x.view.querySelector('[data-go="vcs:cite:file"]'),offered,why);
  x.gitView.act('cite','file');await x.settle();
  assert.equal(x.asked.some(a=>a[0]==='cite'),offered,why)
 }
});

test('a worker opens what its tree shows, also when the main has gone on',async()=>{
 const x=await panel();
 x.found={shared:{kind:'own',id:'w2',generation:2,branch:'skiff/s/2'}};
 x.places.main={...x.places.main,work:'w3',generation:3};await x.places_.fresh(x.state.sessions[0]);
 await x.go(3);await x.read();
 x.menu(x.view.querySelector('.fileNode[data-go^="localPreview:"]'));await x.pick('편집기로 열기');
 await x.editors.act('file');await x.settle();
 assert.deepEqual(x.sent.map(s=>[s[1].target.session,s[1].target.place]),[['main',{id:'w2',generation:2}],['main',{id:'w2',generation:2}]])
});

test('the changes of an open file are those of the folder it is in',async()=>{
 const x=await panel(),list=[{path:'same.txt',change:'M',added:1,removed:0}],review=x.g.__TAURI__.core.invoke,asked=[];
 x.g.__TAURI__.core.invoke=async(name,args)=>{
  if(name!=='git_history'||args.request.action!=='review')return review(name,args);
  asked.push(args.request.worker);return {base:'main',baseId:'1',added:1,removed:0,files:list}
 };
 for(const [i,worker] of [[0,'main'],[3,'main'],[2,'tree'],[1,null]]){
  await x.go(i);x.state.layouts[0].mode=0;await x.places_.load(x.cur());
  x.reviewView.refresh('front');await x.settle();await x.read();
  assert.equal(asked.at(-1),worker,x.cur().uid);
  assert.ok(x.view.querySelector('[data-go="centre:changes"]'),x.cur().uid);
  x.centre.action('changes');
  x.state.layouts[0].mode=3;x.show(x.reviewView.slot());x.reviewView.mount();await x.settle();
  assert.equal(x.reviewView.state().worker,worker||'');
  x.state.layouts[0].mode=0
 }
 // What was kept, or work before that of the main, is not in there.
 for(const place of [{kind:'kept',commit:'0123456789',partial:false},{kind:'own',id:'w1',generation:1}]){
  x.found={shared:place};await x.go(3);await x.read();await x.tick();
  assert.ok(!x.view.querySelector('[data-go="centre:changes"]'),place.kind);
  assert.equal(x.centre.action('changes'),false)
 }
});

// The shipped remote.js too, with one shared conversation of a Mac open. Only
// the way in is added, and its composer is not drawn.
async function paired(room={},feed={}){
 const x=await setup(),{g}=x,quiet=new Proxy({},{get:(_,k)=>k==='then'?undefined:()=>undefined});
 const source=read('remote.js').replace('function updatePeerDock(r){','$&return;'),end=source.lastIndexOf(' return {keeps,');
 assert.ok(end>0);
 const row={id:'r',start:1,session:true,scope:'p:x',name:'대화',repo:'repo',provider:'codex',fileRead:true,gitRead:true,...room};
 const list=change=>({revision:list.at=(list.at||0)+1,live:1,queue:1,cites:1,fileText:1,targets:[],rooms:[{...row,...change}],...feed});
 const calls=[];
 Object.assign(x,{calls,replies:[]});
 x.looks=op=>calls.filter(c=>c.op===op);
 for(const k of ['chatFind','browserDrafts','peerSearch','peerBrowser','browserComputer','chatMarks'])g[k]=quiet;
 Object.assign(g,{queueWait:0,teamPhases:{},toolTray:{sync(){},close:()=>'',select(){}},toolIcons:[],toolNames:{},toolTab:(i,go,on,attrs,reason)=>'<'+go+'|'+reason+'>',toolPlace:()=>'',asks:{held(){},settle(){}},refreshTail(){},createPeerQueue:()=>({items:()=>[],unmade:()=>[],status:()=>({}),recovery:()=>[],recovers:()=>false,ready:Promise.resolve(),clear(){},prune(){},dropShots(){},tick(){}}),createPeerTeam:()=>({progress:()=>null,bar:()=>'',tick(){},stop(){}}),
  conversations:{prepare(){},migrate(){}},syncProjectOwners(){},isArchived:()=>false,refreshRequests(){},Event:class{constructor(type){this.type=type}},
  localHost:()=>({command:async(kind,{request})=>{const {op}=request;calls.push(plain(request));
   if(op==='list')throw 'remote_offline: gone';
   if(op==='fileTree'){const got=x.dirs?.(request)||{entries:[{path:'src',name:'src',dir:true},{path:'src/a.txt',name:'a.txt'}]};if(got.fail)throw got.fail;return got}
   if(op==='cite')return {cite:'c',type:'file',label:'a.txt'};
   if(op==='gitRead')return x.shared?.(request.request)||{};
   if(op==='fileText'){const got=x.replies.shift()||{text:'one\r\ntwo\n',version:'v'};if(x.wait)await x.wait;if(got.fail)throw got.fail;return got}
   return {}
  }})});
 delete g.remoteUI;
 vm.runInContext(source.slice(0,end)+`
  const enter=row=>{feeds.set('mac',{peer:'mac',host:'Mac',order:0,targets:[]});rooms=[roomOf(feeds.get('mac'),row)];active={...rooms[0],rows:[],tool:'files',tree:{dirs:new Map(),open:new Set()}};active.key=keyOf(active)};
  const told=result=>applyFeed(feeds.get('mac'),result);
  return {enter,told,tick:refreshPeerTree,tabs:()=>sharedTools(active),ended:()=>{active.run='r';paint(active,[])},keeps,`+source.slice(end+' return {keeps,'.length),g);
 const remote=vm.runInContext('remoteUI',g);
 g.render=()=>{
  x.show('<div class="sharedPair">'+x.centre.view()+'<div id="peerNetwork"></div><textarea id="peerDraft"></textarea><div id="peerFiles"></div><div id="peerLog"></div></div>');
  const draft=x.view.querySelector('#peerDraft');
  Object.assign(draft,{value:x.typed||'',selectionStart:0,selectionEnd:0,setRangeText(t){x.typed=this.value+=t},dispatchEvent(){}});
  x.centre.mount()
 };
 remote.enter(row);remote.told(list());g.render();await remote.action('fileRefresh');await x.settle();
 return Object.assign(x,{remote,change:async more=>{more?remote.told(list(more)):remote.reloadPeer('mac');await x.settle()},
  text_:()=>x.view.querySelector('[data-read="file"] .filePreview')?.textContent,
  tab:id=>remote.tabs().match(new RegExp('<peer:tool:'+id+'\\|([^>]*)>'))[1],
  names:()=>x.view.querySelectorAll('#peerFiles [data-go]').map(b=>b.dataset.go).filter(go=>!/Refresh|filter/.test(go))})
}

test('a tracked file of another computer is read there, in the centre',async()=>{
 const x=await paired();
 assert.deepEqual(x.names(),['peer:fileDir:src','cite:folder:src','peer:filePreview:src%2Fa.txt','cite:file:src%2Fa.txt']);
 assert.deepEqual(x.menu(x.view.querySelector('[data-go^="peer:filePreview:"]')),['열기','메시지에 경로 추가','상대 경로 복사','이름 복사']);
 assert.deepEqual(x.menu(x.view.querySelector('[data-go^="peer:fileDir:"]')),['폴더 열기','상대 경로 복사','이름 복사']);
 x.calls.length=0;
 await x.remote.action('filePreview:src%2Fa.txt');await x.settle();
 assert.deepEqual(x.calls,[{op:'fileText',path:'src/a.txt',session:'r',start:1}]);
 assert.equal(x.view.querySelector('[data-read="file"] .filePreview').textContent,'one\ntwo');
 const bar=()=>x.view.querySelectorAll('.readBar [data-go]').map(b=>b.dataset.go);
 assert.deepEqual(bar(),['centre:copyPath','peer:fileMention:src%2Fa.txt','cite:shown:src%2Fa.txt']);
 assert.deepEqual(x.menu(x.view.querySelector('.srcLine')),[],'no editor for it');
 // Its name goes into the draft of that conversation, whatever tool is open.
 await x.remote.action('fileMention:src%2Fa.txt');
 assert.equal(x.typed,'@"src/a.txt" ');
 assert.equal(x.state.sessions[0].draft,'');
 // The host fills in the project. Another one named here would be refused.
 x.calls.length=0;
 await x.pickedRefs.act('cite:shown:src%2Fa.txt');await x.settle();
 const cite=x.calls.find(c=>c.action==='pick');
 assert.deepEqual(cite.source,{path:'src/a.txt'});
 assert.equal(cite.seen,createHash('sha256').update('one\ntwo\n').digest('hex'))
});

test('a paired file leaves the screen with its grant, and a late answer brings nothing back',async()=>{
 for(const change of [{fileRead:false},{gitRead:false},null]){
  const x=await paired();
  await x.remote.action('filePreview:src%2Fa.txt');await x.settle();
  assert.ok(x.view.querySelector('.srcLine'));
  await x.change(change);
  assert.ok(!x.view.querySelector('[data-read="file"]'),JSON.stringify(change)||'offline');
  assert.equal(x.centre.read(),null);
  const y=await paired();let go;y.wait=new Promise(r=>go=r);
  await y.remote.action('filePreview:src%2Fa.txt');
  await y.change(change);go();await y.settle();
  assert.ok(!y.view.querySelector('.filePreview')&&!y.view.textContent.includes('two'))
 }
 const x=await paired();x.replies=[{fail:'이 파일은 표시할 수 없습니다.'}];
 await x.remote.action('filePreview:src%2Fa.txt');await x.settle();
 assert.equal(x.view.querySelector('.filePreview').textContent,'이 파일은 표시할 수 없습니다.');
 // Opened again it is read again: nothing tells when it changes there. The
 // page keeps the view it has.
 x.g.render=()=>x.centre.mount();
 await x.remote.action('filePreview:src%2Fa.txt');await x.settle();
 assert.equal(x.view.querySelector('.filePreview').textContent,'one\ntwo')
});

test('without that grant or on an older host a name is only mentioned',async()=>{
 for(const [room,feed] of [[{},{fileText:undefined}],[{gitRead:false},{}]]){
  const x=await paired(room,feed);
  assert.deepEqual(x.names().filter(go=>go.endsWith('a.txt')),['peer:fileMention:src%2Fa.txt',...(room.gitRead===false?[]:['cite:file:src%2Fa.txt'])],JSON.stringify([room,feed]));
  assert.ok(x.names().includes('cite:folder:src'),'a folder is only its name');
  await x.remote.action('filePreview:src%2Fa.txt');await x.settle();
  assert.ok(!x.calls.some(c=>c.op==='fileText')&&!x.centre.read())
 }
});

test('the files of a worker there are its own, if that host can tell',async()=>{
 for(const worker of [{parent:'main-room'},{parent:'main-room',worktree:true}]){
  const x=await paired(worker,{fileWork:1});
  assert.ok(x.names().includes('peer:filePreview:src%2Fa.txt'));
  await x.remote.action('filePreview:src%2Fa.txt');await x.settle();
  assert.equal(x.text_(),'one\ntwo');
  // It would list the registered folder, so nothing is asked for.
  const old=await paired(worker);
  assert.deepEqual(old.names(),[]);
  await old.remote.action('filePreview:src%2Fa.txt');await old.settle();
  assert.deepEqual([old.looks('fileTree'),old.looks('fileText'),old.centre.read()],[[],[],null]);
  assert.match(old.tab('files'),/실행 컴퓨터의 Skiff를 업데이트하세요\.$/);
  assert.equal(x.tab('files'),'');
  assert.match((await paired({...worker,fileRead:false},{fileWork:1})).tab('files'),/공유 범위와 대화 권한/)
 }
});

test('a worker there that was tidied shows its result, and an open file goes along',async()=>{
 const x=await paired({parent:'main-room',worktree:true},{fileWork:1}),rows=name=>[{path:'src',name:'src',dir:true},{path:'a.txt',name:'a.txt',size:1},{path:name,name}];
 let place={kind:'team',branch:'skiff/w'},size=1;
 x.dirs=a=>({entries:a.dir?[{path:'src/b.txt',name:'b.txt',size}]:rows(place.kind+'.txt'),place});
 const files=()=>x.names().filter(go=>/Dir|Preview/.test(go)).map(go=>go.split(':').at(-1)),head=()=>x.view.querySelector('.toolLine .dimText').textContent;
 const next=async text=>{x.replies=[{text,version:'v'}];x.calls.length=0;await x.remote.tick();await x.settle()};
 await x.remote.action('fileRefresh');await x.remote.action('fileDir:src');await x.settle();
 assert.deepEqual([files(),head()],[['src','src%2Fb.txt','a.txt','team.txt'],'독립 작업']);
 await x.remote.action('filePreview:src%2Fb.txt');await x.settle();
 // Its row says that it changed. Another folder says nothing of it.
 size=2;await next('more');await next('more');
 assert.equal(x.text_(),'more');
 await next('never');await next('never');
 assert.deepEqual([x.text_(),x.looks('fileText')],['more',[]]);
 place={kind:'kept',commit:'012345678',branch:'skiff/w',partial:false};await next('kept');
 await x.settle();
 assert.deepEqual([files(),head(),x.text_()],[['src','src%2Fb.txt','a.txt','kept.txt'],'보존된 결과 · 0123456','kept']);
 assert.match(x.view.querySelector('.readBar').textContent,/보존된 결과 · 0123456/);
 // Only its top is asked for from now on.
 await next();await next();assert.deepEqual(x.looks('fileTree').map(c=>c.dir),['']);
 place={kind:'kept'};await next('names only');assert.equal(head(),'보존된 결과');
 place={kind:'none'};x.dirs=()=>({entries:[],place});await next();
 assert.deepEqual([files(),x.view.querySelector('.treeNote').textContent],[[],'작업 결과 없음'])
});

test('a file open there catches up with its folder once nothing is selected',async()=>{
 const x=await paired({},{fileWork:1}),select=text=>{x.document.getSelection=()=>({toString:()=>text});x.dom.fire('selectionchange')};
 let place={kind:'own',generation:1};
 x.dirs=()=>({entries:[{path:'a.txt',name:'a.txt',size:1}],place});
 await x.remote.action('fileRefresh');await x.settle();
 x.replies=[{text:'own',version:'v',place}];await x.remote.action('filePreview:a.txt');await x.settle();
 select('own');place={kind:'folder'};x.replies=[{text:'folder',version:'v',place}];x.calls.length=0;
 await x.remote.tick();await x.settle();
 assert.deepEqual([x.text_(),x.looks('fileText')],['own',[]]);
 select('');await x.settle();
 assert.deepEqual([x.text_(),x.centre.read().place,x.looks('fileText').length],['folder',{kind:'folder'},1])
});

test('a folder there that cannot be read leaves the others, and is not asked for without end',async()=>{
 const x=await paired({parent:'main-room'},{fileWork:1}),place={kind:'own',generation:1};
 x.dirs=a=>a.dir?{fail:'no'}:{entries:[{path:'src',name:'src',dir:true},{path:'a.txt',name:'a.txt'}],place};
 await x.remote.action('fileRefresh');await x.remote.action('fileDir:src');await x.settle();
 const all=()=>[x.names().length,x.view.querySelector('.treeNote.red')?.textContent,x.view.querySelector('.toolLine .dimText').textContent];
 const shown=[4,'폴더를 열지 못했습니다. 목록을 새로고침하세요.','독립 작업'];
 assert.deepEqual(all(),shown);
 x.calls.length=0;
 for(let i=1;i<=6;i++){await x.remote.tick();await x.settle();assert.equal(x.calls.length,i);assert.deepEqual(all(),shown)}
});

test('an open file there is read again by hand and once its turn has ended',async()=>{
 const x=await paired();
 await x.remote.action('filePreview:src%2Fa.txt');await x.settle();
 x.replies=[{text:'by hand',version:'v'}];await x.remote.action('fileRefresh');await x.settle();
 assert.equal(x.text_(),'by hand');
 x.replies=[{text:'after the turn',version:'v'}];x.remote.ended();await x.settle();
 assert.equal(x.text_(),'after the turn')
});

// --- the changes of one answer, and what a restore shows ---
const block=(id,why=null)=>({id,why}),HUNK=PATCH.slice(PATCH.indexOf('@@'));
const part=(more={})=>({project:'front',worker:null,path:'src/a.ts',kind:'modified',text:HUNK,clipped:false,why:null,blocks:[block('b1')],...more});
const side={now:[[10,'a'],[11,'new'],[12,'x'],[13,'b']],then:[[10,'a'],[11,'old'],[12,'b']]};
// The review of the answer `run`, as the host lists its files.
async function answerOf(files,{run='run-1',current=0,rows=['src/a.ts'],workers=[],room=null,roots,...more}={}){
 const x=await setup(more);
 x.state.current=current;
 for(const s of x.state.sessions)for(const m of s.messages)m.workspaceChanges={counts:[0,rows.length,0],rows:rows.map(path=>({path,kind:'modified'})),record:true};
 if(roots)x.setRoots(roots);
 x.state.repoGroups=[{id:'g',name:'앱',ids:['front','db']}];
 x.restore=async a=>a.action==='blocks'?{of:a.of,why:null,workers,files:files.filter(f=>!a.worker||f.worker===a.worker)}:x.preview;
 x.state.layouts[0].mode=3;x.g.perform=()=>{};x.g.openSession=()=>{};
 x.reviewView.act('run:'+run);
 x.show(x.reviewView.slot());x.reviewView.mount();await x.settle();
 return x
}
const lineOf=(box,text)=>box.querySelectorAll('.rvLine').find(el=>el.lastElementChild.textContent===text);
async function opened(x,el){
 x.sent.length=0;x.menu(el);await x.pick('편집기로 열기');
 assert.equal(x.sent.length,1);
 const {target:to,seen,line}=x.sent[0][1];
 return line===undefined?{to,seen}:{to,seen,line}
}

test('a file of one answer is asked for by its run, and what it removed by its lines',async()=>{
 const x=await answerOf([part()]);
 assert.deepEqual(x.menu(x.view.querySelector('.rvName')),[...both,'상대 경로 복사']);
 assert.deepEqual(await opened(x,x.view.querySelector('.rvName')),{to:target(),seen:{run:'run-1'}});
 assert.deepEqual(await opened(x,lineOf(x.view,'new')),{to:target(),seen:{run:'run-1'},line:11});
 assert.deepEqual(await opened(x,lineOf(x.view,'b')),{to:target(),seen:{run:'run-1'},line:13});
 // Never as line 11 of what the answer left.
 assert.deepEqual(await opened(x,lineOf(x.view,'old')),{to:target(),seen:{rows:side.then},line:11});
 // Closed, it is still the same file.
 x.reviewView.act('toggle:front||src/a.ts');
 assert.ok(!x.view.querySelector('.rvLine'));
 assert.deepEqual((await opened(x,x.view.querySelector('.rvName'))).seen,{run:'run-1'})
});

test('what may be of another run is compared line by line',async()=>{
 const check=async(files,options,at=0)=>{
  const x=await answerOf(files,options),article=x.view.querySelectorAll('.rvFiles>article')[at];
  assert.deepEqual((await opened(x,article.querySelector('.rvName'))).seen,{rows:side.now});
  assert.deepEqual(await opened(x,lineOf(article,'new')),{to:target(options?.to),seen:{rows:side.now},line:11});
  return x
 };
 // The same path of a worker, of an earlier try, and one this run did not name.
 await check([part({worker:'shared'})],{workers:[{session:'shared',files:1}]});
 for(const at of [0,1])await check([part(),part({blocks:[block('b2')]})],{},at);
 await check([part()],{rows:['src/other.ts']});
 await check([part({project:'db'})],{to:{project:'db',place:null}});
 // Chosen by its chip, the worker's file is still not the one of this run.
 const x=await check([part(),part({worker:'shared',blocks:[block('b2')]})],{workers:[{session:'shared',files:1}]},1);
 x.reviewView.act('only:shared');await x.settle();
 assert.equal(x.view.querySelectorAll('.rvFiles>article').length,1);
 assert.deepEqual((await opened(x,lineOf(x.view,'new'))).seen,{rows:side.now});
 // In its own conversation it is.
 const own=await answerOf([part({worker:'shared'})],{run:'run-3',current:3});
 assert.deepEqual(await opened(own,lineOf(own.view,'new')),{to:target(),seen:{run:'run-3'},line:11})
});

test('a file an answer deleted, one without its text, and one nobody may see',async()=>{
 const x=await answerOf([part({kind:'deleted',text:'@@ -1,2 +0,0 @@\n-p\n-q\n'})]);
 assert.deepEqual(x.menu(x.view.querySelector('.rvName')),['편집기로 열기','상대 경로 복사']);
 assert.deepEqual((await opened(x,lineOf(x.view,'q'))).seen,{run:'run-1'},'the record has what was deleted');
 const other=await answerOf([part({worker:'shared',kind:'deleted',text:'@@ -1,2 +0,0 @@\n-p\n-q\n'})]);
 assert.deepEqual(await opened(other,lineOf(other.view,'q')),{to:target(),seen:{rows:[[1,'p'],[2,'q']]},line:2});
 const bare=await answerOf([part({text:'',blocks:[],why:'expired'})]);
 assert.deepEqual(await opened(bare,bare.view.querySelector('.rvName')),{to:target(),seen:{run:'run-1'}});
 const locked=await answerOf([part({text:'',blocks:[],why:'protected'})]);
 assert.deepEqual(locked.menu(locked.view.querySelector('.rvName')),[])
});

test('a project inside a repository has no paths a record could be opened by',async()=>{
 const x=await answerOf([part({path:'sub/src/a.ts'})],{roots:[{id:'front',name:'front',level:4}]});
 assert.deepEqual(x.menu(x.view.querySelector('.rvName')),['상대 경로 복사']);
 await x.pick('상대 경로 복사');
 assert.deepEqual(x.copied,['sub/src/a.ts'])
});

test('of more lines than the host compares, the ones around the pressed line are sent',async()=>{
 const text='@@ -0,0 +1,2900 @@\n'+Array.from({length:2900},(_,i)=>'+row '+(i+1)+'\n').join('');
 const x=await answerOf([part({worker:'shared',text})]);
 for(const [row,from] of [['row 1',1],['row 1000',250],['row 2900',1401]]){
  const {seen,line}=await opened(x,lineOf(x.view,row));
  assert.equal(line,+row.slice(4));
  assert.deepEqual([seen.rows.length,seen.rows[0][0]],[1500,from]);
  assert.ok(seen.rows.some(([n,text])=>n===line&&text===row))
 }
 assert.equal((await opened(x,x.view.querySelector('.rvName'))).seen.rows.length,1500)
});

test('uncommitted work with boxes sends the same as without them',async()=>{
 const x=await setup();
 x.restore=async a=>a.action==='blocks'?{of:a.of,why:null,workers:[],files:[part({text:HUNK})]}:null;
 const view=await x.review([changed()],undefined,'work');
 assert.equal(view.querySelectorAll('[data-review-pick]').length,1);
 assert.deepEqual(await opened(x,lineOf(view,'new')),{to:target(),seen:{rows:side.now},line:11});
 assert.deepEqual(await opened(x,lineOf(view,'old')),{to:target(),seen:{commit:'1234567'},line:11});
 assert.deepEqual((await opened(x,view.querySelector('.rvName'))).seen,{rows:side.now})
});

// A preview of a restore: from the file of now to what it would become.
const restored=(files,more={})=>({id:'p',version:'v',state:'preview',ready:true,count:1,independent:[],parts:[{n:0,project:'front',name:'front',route:'files',branch:'skiff/s/2',target:'main',why:null,remote:false,files,...more}]});
const shown=(more={})=>({path:'src/a.ts',kind:'modified',text:'@@ -10,4 +10,3 @@\n a\n-new\n-x\n+old\n b\n',why:null,blocks:[{id:'b1',state:'ready',why:null}],...more});
async function preview(view,{room}={}){
 const x=await answerOf([part()]);
 x.preview=view;
 const s=x.state.sessions[0];
 await x.restores.show(room?x.restores.of({peer:room}):x.restores.of(s),{run:'run-1'},['b1']);await x.settle();
 assert.equal(x.ui.modal,'restore');
 return x
}

test('a preview opens the file of now, and no line that only a restore would bring',async()=>{
 let x=await preview(restored([shown()]));
 assert.deepEqual(x.menu(x.dialog.querySelector('.rvName')),[...both,'상대 경로 복사']);
 assert.deepEqual(await opened(x,x.dialog.querySelector('.rvName')),{to:target(),seen:{rows:side.now}});
 assert.deepEqual(await opened(x,lineOf(x.dialog,'new')),{to:target(),seen:{rows:side.now},line:11},'what goes away is there now');
 assert.deepEqual(await opened(x,lineOf(x.dialog,'old')),{to:target(),seen:{rows:side.then},line:11});
 assert.equal(x.ui.modal,'restore','the preview is still open');
 // One that is not there now, which it would bring back.
 x=await preview(restored([shown({kind:'deleted',text:'@@ -0,0 +1,2 @@\n+p\n+q\n'})]));
 assert.deepEqual(x.menu(x.dialog.querySelector('.rvName')),['편집기로 열기','상대 경로 복사']);
 assert.deepEqual(await opened(x,lineOf(x.dialog,'q')),{to:target(),seen:{rows:[[1,'p'],[2,'q']]},line:2});
 // On a branch, it is the registered folder that has it.
 x=await preview(restored([shown()],{route:'commit',branch:'main'}));
 assert.deepEqual((await opened(x,lineOf(x.dialog,'new'))).to,target({place:null}));
 x=await preview(restored([shown({text:'',why:'protected'})]));
 assert.deepEqual(x.menu(x.dialog.querySelector('.rvName')),[])
});

test('each text of a held file has its own side of now',async()=>{
 const held=shown({text:'',blocks:[{id:'b1',state:'held',why:'overlap'}],sides:{undo:HUNK.replace('-old\n+new\n+x','-new\n-x\n+old').replace('-10,3 +10,4','-10,4 +10,3'),since:'@@ -10,4 +10,4 @@\n a\n-new\n+newer\n x\n b\n'}});
 const x=await preview({...restored([held]),ready:false}),[undo,since]=x.dialog.querySelectorAll('.rvCode'),now=[[10,'a'],[11,'newer'],[12,'x'],[13,'b']];
 assert.deepEqual(await opened(x,x.dialog.querySelector('.rvName')),{to:target(),seen:{rows:now}},'the name is the file of now');
 assert.deepEqual(await opened(x,lineOf(since,'newer')),{to:target(),seen:{rows:now},line:11});
 assert.deepEqual(await opened(x,lineOf(since,'new')),{to:target(),seen:{rows:side.now},line:11});
 assert.deepEqual(await opened(x,lineOf(undo,'new')),{to:target(),seen:{rows:side.now},line:11});
 assert.deepEqual(await opened(x,lineOf(undo,'old')),{to:target(),seen:{rows:side.then},line:11})
});

test('of a file that was kept aside only the lines of now are lines of the file',async()=>{
 const x=await answerOf([part()]);
 x.ops=[{id:'o1',kind:'restore',of:{run:'run-1'},state:'partial',count:1,parts:[{n:0,name:'front',project:'front',route:'files',state:'done',kept:true,files:1}]}];
 x.restore=async()=>({files:[{path:'src/a.ts',text:HUNK},{path:'src/same.ts',text:''}]});
 x.restores.rows(x.cur(),['run-1']);await x.settle();
 await x.restores.action('check','o1','main');await x.settle();
 assert.equal(x.ui.modal,'restoreCheck');
 assert.deepEqual(await opened(x,lineOf(x.dialog,'new')),{to:target(),seen:{rows:side.now},line:11});
 assert.deepEqual(await opened(x,lineOf(x.dialog,'old')),{to:target(),seen:{rows:side.then},line:11});
 assert.deepEqual(await opened(x,x.dialog.querySelectorAll('.rvName')[1]),{to:target({path:'src/same.ts'}),seen:null})
});

test('what a hook made of a commit is read in the centre',async()=>{
 const x=await answerOf([part()]),[tree,commit]=['e'.repeat(40),'c'.repeat(40)];
 x.ops=[{id:'o1',kind:'commit',by:'agent',of:{run:'run-1'},after:'run-1',state:'held',why:'review',count:1,parts:[{n:0,name:'front',project:'front',route:'files',state:'held',why:'review',files:1,tree,commit}]}];
 x.restores.rows(x.cur(),['run-1']);await x.settle();
 await x.restores.action('compare','o1','main');
 const r=x.centre.read();
 assert.deepEqual(plain([r.kind,r.type,r.id,r.range,r.title,x.gitView.canRead(r)]),['git','compare','front',{from:tree,to:commit},'훅이 바꾼 내용',true])
});
test('changes of another computer give their path, and open nothing here',async()=>{
 const room={key:'mac/r',peer:'mac',id:'r',start:1,host:'Mac',name:'r'},x=await setup();
 x.room=room;x.g.remoteUI.restoreCall=async()=>restored([shown()]);
 await x.restores.show(x.restores.of({peer:room}),{run:'run-1'},['b1']);await x.settle();
 for(const el of [x.dialog.querySelector('.rvName'),lineOf(x.dialog,'new')])assert.ok(none(x.menu(el))&&x.labels().includes('상대 경로 복사'))
});
