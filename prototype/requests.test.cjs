'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const pick=(file,name)=>{
 const src=read(file),at=src.search(new RegExp('(?:async )?function '+name+'\\('));
 assert(at>=0,name);
 // Parameters may hold braces of their own, so the body starts after them.
 let i=src.indexOf('(',at);
 for(let n=0;;i++){if(src[i]==='(')n++;else if(src[i]===')'&&!--n)break}
 let depth=0;
 for(i=src.indexOf('{',i);i<src.length;i++){if(src[i]==='{')depth++;else if(src[i]==='}'&&!--depth)break}
 return src.slice(at,i+1)
};
const plain=v=>JSON.parse(JSON.stringify(v));

// Elements only as far as the requests use them.
function element(data={}){
 return {dataset:data,hidden:false,children:[],attributes:new Set(),scrollIntoView(){},
  hasAttribute(k){return this.attributes.has(k)},set tabIndex(v){this.attributes.add('tabindex')},
  closest(q){return q==='.askStack'?this.stack||null:null},
  querySelector(q){return q==='.askHead'?this.head||null:null},
  focus(){this.page.activeElement=this}}
}
function setup({reply=async()=>({})}={}){
 const sent=[],toasts=[],opened=[];
 const page={body:{},activeElement:null,stacks:[],items:[],listeners:{},addEventListener(k,f){this.listeners[k]=f}};
 page.activeElement=page.body;
 const history=element();history.page=page;
 const ctx={document:page,console,setTimeout,clearTimeout,Date,CSS:{escape:x=>x},
  dialog:{open:false},ui:{},desktop:{enabled:true},crypto:require('node:crypto'),
  approvalIds:new Set(),questionDrafts:new Map(),liveRuns:new Map(),state:{sessions:[],current:0},
  providerNames:{codex:'Codex',claude:'Claude Code'},providerOf:()=>({name:'Codex'}),
  fileKinds:{},projectHome:()=>ctx.home||false,toast:m=>toasts.push(m),
  remoteUI:{current:()=>null,machine:()=>'Windows',repaintTree(){ctx.repainted=(ctx.repainted||0)+1}},
  localHost:()=>({command:async(kind,args)=>{sent.push([kind,plain(args)]);return reply(kind,args)}}),
  render(){ctx.renders=(ctx.renders||0)+1},save(){},refreshRequests(){},refreshInspector(){},refreshWorkerStrip(){},showActivity(){},
  openSession:i=>{opened.push(i);ctx.state.current=i},perform:go=>opened.push(go),
  modal:(name,title,body)=>{ctx.ui.modal=name;ctx.dialog.open=true;ctx.shown=body},patchLiveContent(){},
  besideCurrent:s=>[ctx.cur().uid,ctx.cur().parentUid].includes(s.parentUid),
  $:q=>q==='#history'?history:null,$$:q=>q==='.askStack'?page.stacks:q==='[data-ask]'?page.items:[]};
 const data=read('data.js');
 const line=name=>data.split('\n').find(l=>l.startsWith('const '+name+' '))||assert.fail(name);
 vm.createContext(ctx);
 vm.runInContext('const glyphs={};'+['esc','each','ic','btn','ib'].map(line).join('\n')+
  '\nfunction cur(){return state.sessions[state.current]}\nfunction tag(i){return state.sessions[i].parent===null?"":"W"+i}\n'+
  read('requests.js')+
  ['approvalFlags','approvalCard','workerRequestLabel','questionForm','agentEvent','endApprovals'].map(n=>pick('projects.js',n)).join('\n')+
  '\n'+pick('dialogs.js','localSessionRequests'),ctx);
 ctx.cur=()=>ctx.state.sessions[ctx.state.current];
 const get=code=>vm.runInContext(code,ctx);
 const asks=get('asks');
 // A main conversation with workers, each in a run of its own.
 const add=(uid,parent=null)=>{
  const s={uid,parent,parentUid:parent===null?undefined:ctx.state.sessions[parent].uid,name:uid,branch:uid,provider:'codex',
   run:{id:'run-'+uid},messages:[{runId:'run-'+uid,streaming:true,activity:[]}]};
  ctx.state.sessions.push(s);ctx.liveRuns.set(uid,{id:'run-'+uid});return s
 };
 const main=add('main'),one=add('one',0),two=add('two',0);
 const ask=(s,id,more={})=>{
  const a={id,kind:'command',command:'node '+id+'.cjs',...more};
  s.messages[0].activity.push(a);ctx.approvalIds.add(id);return a
 };
 return {ctx,asks,get,sent,toasts,opened,page,history,main,one,two,ask}
}
const visible=html=>[...html.matchAll(/data-ask="([^"]+)" tabindex="-1"([^>]*)>/g)].filter(m=>!m[2].includes('hidden')).map(m=>m[1]);

// The transcript of a run draws its steps and its open requests in one go.
test('the work log of a run is drawn with and without an open request',()=>{
 const t=setup(),src=read('projects.js'),words=src.slice(src.indexOf('const workDone='));
 t.ctx.state.folds={'act-run-main':true,'act-c1':true};
 vm.runInContext([pick('workspace.js','group'),pick('projects.js','agentActivity'),words.slice(0,words.indexOf('};')+2),
  src.split('\n').find(l=>l.startsWith('const commandStatus='))].join('\n'),t.ctx);
 const m=t.ctx.m=t.main.messages[0],draw=()=>t.get('agentActivity(m)');
 assert.equal(draw(),'');
 // A run that broke off after one command, with nothing asked.
 m.streaming=false;m.activity.push({id:'c1',command:'npm test',status:'completed',exitCode:0});
 assert.match(draw(),/명령 1개 실행/);assert.match(draw(),/npm test/);assert.doesNotMatch(draw(),/askStack/);
 // An answered request belongs to the step it allowed, not to a row of its own.
 m.activity.push({id:'r1',item:'c1',kind:'command',command:'npm test',status:'승인함'});
 assert.match(draw(),/명령 1개 실행/);assert.match(draw(),/<div class="good">승인함/);
 t.ask(t.main,'own',{item:'c2'});
 const html=draw();
 assert.match(html,/data-owner="run-run-main"/);assert.deepEqual(visible(html),['own']);assert.match(html,/localAccept:own/)
});
test('a main conversation shows the requests of its workers one at a time',()=>{
 const t=setup();
 assert.equal(t.asks.dock(t.main),'<div id="askDock"></div>','nothing waits, nothing shows');
 t.ask(t.one,'a');t.ask(t.two,'b');t.ask(t.two,'c');t.ask(t.main,'own');
 const html=t.asks.dock(t.main);
 assert.match(html,/결정 필요 3건/);assert.match(html,/1\/3/);
 assert.deepEqual(visible(html),['a']);
 assert.match(html,/W1 · one/);assert.match(html,/W2 · two/);
 assert.match(html,/localAccept:b/);assert.doesNotMatch(html,/localAccept:own/,'its own request stays in the transcript');
 // The one on screen keeps its place while others come and go.
 t.asks.show('main-main','b');
 assert.deepEqual(visible(t.asks.dock(t.main)),['b']);
 t.ctx.approvalIds.delete('a');
 assert.deepEqual(visible(t.asks.dock(t.main)),['b']);
 t.ctx.approvalIds.delete('b');
 assert.deepEqual(visible(t.asks.dock(t.main)),['c']);
 assert.doesNotMatch(t.asks.dock(t.main),/결정 필요/,'a single request needs no counter');
 // A worker's own page has it in its transcript, not twice.
 assert.equal(t.asks.dock(t.two),'<div id="askDock"></div>')
});
test('a request that arrives does not take the place of the one on screen',()=>{
 const t=setup(),first=t.ask(t.two,'b');
 assert.deepEqual(visible(t.asks.dock(t.main)),['b']);
 // Listed before it, because its worker is.
 t.ask(t.one,'a');
 assert.deepEqual(visible(t.asks.dock(t.main)),['b']);
 t.ctx.approvalIds.delete(first.id);
 assert.deepEqual(visible(t.asks.dock(t.main)),['a'])
});

// The part of the DOM that patchLiveContent works on. Unlike a browser it
// parses only what the views write: quoted attributes and closed elements.
function miniDom(page){
 const kebab=k=>'data-'+k.replace(/[A-Z]/g,c=>'-'+c.toLowerCase());
 class Node{
  constructor(type,name){this.nodeType=type;this.nodeName=this.tagName=name;this.childNodes=[];this.attrs=new Map();this.parentNode=null;this.value=''}
  get attributes(){return [...this.attrs].map(([name,value])=>({name,value}))}
  hasAttribute(k){return this.attrs.has(k)}
  getAttribute(k){return this.attrs.get(k)??null}
  setAttribute(k,v){this.attrs.set(k,v)}
  removeAttribute(k){this.attrs.delete(k)}
  get dataset(){return new Proxy({},{get:(_,k)=>this.attrs.get(kebab(k))})}
  get id(){return this.attrs.get('id')||''}
  get hidden(){return this.attrs.has('hidden')}
  get children(){return this.childNodes.filter(n=>n.nodeType===1)}
  get firstChild(){return this.childNodes[0]||null}
  get firstElementChild(){return this.children[0]||null}
  get nextSibling(){const all=this.parentNode?.childNodes;return all?.[all.indexOf(this)+1]||null}
  get isConnected(){return this===page.root||!!this.parentNode?.isConnected}
  matches(q){return q==='section.section'?this.nodeName==='SECTION'&&this.classes.includes('section'):q[0]==='.'?this.classes.includes(q.slice(1)):q[0]==='#'?this.id===q.slice(1):this.nodeName===q.toUpperCase()}
  get classes(){return (this.attrs.get('class')||'').split(' ')}
  closest(q){return this.nodeType===1&&this.matches(q)?this:this.parentNode?.closest(q)||null}
  all(q){return this.children.flatMap(n=>[...(n.matches(q)?[n]:[]),...n.all(q)])}
  remove(){
   // As in a browser, the focus does not survive this.
   for(let n=page.activeElement;n;n=n.parentNode)if(n===this)page.activeElement=page.body;
   const all=this.parentNode?.childNodes;if(all)all.splice(all.indexOf(this),1);this.parentNode=null
  }
  insertBefore(n,at){n.remove();this.childNodes.splice(at?this.childNodes.indexOf(at):this.childNodes.length,0,n);n.parentNode=this}
  isEqualNode(o){
   return this.nodeName===o.nodeName&&this.data===o.data&&this.attrs.size===o.attrs.size&&[...this.attrs].every(([k,v])=>o.attrs.get(k)===v)&&
    this.childNodes.length===o.childNodes.length&&this.childNodes.every((n,i)=>n.isEqualNode(o.childNodes[i]))
  }
  focus(){page.activeElement=this}
  scrollIntoView(){}
  set innerHTML(html){
   this.content=new Node(11,'#fragment');
   let at=this.content;
   for(const [,close,open,attrs,text] of html.matchAll(/<\/([\w-]+)>|<([\w-]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)){
    if(close){assert.equal(at.nodeName,close.toUpperCase());at=at.parentNode;continue}
    const n=new Node(open?1:3,open?open.toUpperCase():'#text');
    if(open)for(const [,k,v=''] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g))n.setAttribute(k,v);else n.data=text;
    at.insertBefore(n,null);
    if(open&&open!=='input')at=n
   }
   assert.equal(at,this.content,'every element is closed')
  }
 }
 page.createElement=name=>new Node(1,name.toUpperCase());
 page.root=new Node(1,'MAIN');
 return page.root
}
test('a field keeps its text and the focus while the reply around it changes',()=>{
 const t=setup(),root=miniDom(t.page);
 t.ctx.$$=q=>root.all(q);
 const patch=t.get(pick('projects.js','patchLiveContent')+';patchLiveContent');
 const field='<input id="q" data-question="way">',reply=(before,items)=>patch(root,'<article data-key="reply-b"><div class="col"><div class="row sender">W1</div>'+before+t.asks.stack('peer-b',items)+'</div></article>',true);
 const question={id:'two',html:field},one={id:'one',html:'<button data-go="accept">승인</button>'},next={id:'next',html:'<button data-go="accept:next">승인</button>'};
 const idle='<span hidden data-stream></span>',text=s=>'<div class="markdown" data-stream><p>'+s+'</p></div>';
 reply(idle,[question]);
 const input=root.all('#q')[0];
 input.value='unsent';input.focus();
 // The answer starts, goes on, and requests come and go beside the field.
 for(const [before,items] of [[text('stream'),[question]],[text('stream-more'),[question]],[text('stream-more'),[one,question]],
  ['<p class="gold">확인</p>'+text('x'),[question,next]],[idle,[question,next]]]){
  const held=t.asks.held();
  reply(before,items);
  if(t.page.activeElement===t.page.body)t.asks.settle(held);
  assert.equal(root.all('#q')[0],input);assert(input.isConnected);
  assert.equal(input.value,'unsent');assert.equal(t.page.activeElement,input);
  assert.equal(input.closest('.askItem').hidden,false,'still the one on screen')
 }
 // Answered: the next request gets the focus, its button does not.
 const held=t.asks.held();
 reply(text('done'),[next]);
 assert.equal(t.page.activeElement,t.page.body);
 t.asks.settle(held);
 assert.equal(t.page.activeElement.dataset.ask,'next');assert.equal(t.page.activeElement.hidden,false);
 assert.notEqual(t.page.activeElement.nodeName,'BUTTON')
});
test('an answer given in the main conversation goes to the run that asked',async()=>{
 const t=setup();
 t.ask(t.one,'a');
 t.ask(t.two,'b',{delegatedFor:{owner:'run-two',child:'child-7',label:'W2',provider:'claude'}});
 await t.asks.answer('a','accept');await t.asks.answer('b','decline');
 assert.deepEqual(t.sent,[
  ['answer',{run:'run-one',id:'a',decision:'accept'}],
  ['answer',{run:'child-7',id:'b',decision:'decline'}]]);
 assert.equal(t.one.messages[0].activity[0].status,'응답 전달 중');
 assert.equal(await t.asks.answer('a','decline'),null,'settled');
 // A request of an attempt that is over is not answered any more.
 t.ask(t.one,'old');t.one.run={id:'next'};
 assert.equal(await t.asks.answer('old','accept'),null);
 // Neither is one of a conversation that is not on screen.
 t.ctx.state.current=1;t.ask(t.two,'other');
 assert.equal(await t.asks.answer('other','accept'),null);
 assert.equal(t.sent.length,2)
});
test('pressing twice sends one answer',async()=>{
 let finish;
 const t=setup({reply:()=>new Promise(ok=>{finish=ok})});
 t.ask(t.main,'a');
 const first=t.asks.answer('a','accept');
 assert.equal(await t.asks.answer('a','decline'),null);
 finish({});await first;
 assert.equal(t.sent.length,1);
 // The second half of a double click does not reach the next request.
 const click=(detail,inside)=>{
  let stopped=false;
  t.page.listeners.click({detail,target:{closest:()=>inside},preventDefault(){},stopPropagation(){stopped=true}});
  return stopped
 };
 assert.equal(click(2,true),true);assert.equal(click(1,true),false);
 assert.equal(click(0,true),false,'keyboard');assert.equal(click(2,null),false)
});
test('a late answer settles the request, a failed one leaves it open',async()=>{
 let error='이미 처리된 요청입니다.';
 const t=setup({reply:async()=>{throw error}});
 const a=t.ask(t.main,'a'),b=t.ask(t.main,'b'),c=t.ask(t.main,'c'),q=t.ask(t.main,'q',{kind:undefined,questions:[]});
 assert.equal((await t.asks.answer('a','accept')).late,'settled');
 assert.equal(a.status,'다른 곳에서 처리됨');assert(!t.ctx.approvalIds.has('a'));
 await t.asks.answer('q','decline');
 assert.equal(q.status,'settled');
 error=Error('만료된 승인 요청입니다.');
 await t.asks.answer('b','accept');
 assert.equal(b.status,'응답 없음 · 만료');
 error='결정을 저장하지 못했습니다.';
 await assert.rejects(()=>t.asks.answer('c','accept'),e=>e===error);
 assert.equal(c.status,undefined);assert(t.ctx.approvalIds.has('c'));
 error='이미 처리된 요청입니다.';
 assert((await t.asks.answer('c','accept')).late,'and it can be tried again');
 // What the host then says replaces the guess.
 t.ctx.agentEvent(t.main,t.main.messages[0],{resolved:{id:'a',decision:'decline'}});
 assert.equal(a.status,'거절함');
 t.ctx.agentEvent(t.main,t.main.messages[0],{resolved:{id:'b',decision:'accept'}});
 assert.equal(b.status,'응답 없음 · 만료')
});
test('an approval whose delivery nobody saw is not called done',()=>{
 const t=setup(),f=t.get('decisionStatus');
 assert.equal(f({decision:'accept'}),'승인함');
 assert.equal(f({decision:'accept',delivery:'unknown'}),'승인함 · 전달 여부 미확인');
 assert.equal(f({decision:'decline',delivery:'unknown'}),'거절함');
 assert.equal(f({decision:'expired'}),'응답 없음 · 만료');
 assert.equal(f({decision:{answers:{}},delivery:'unknown'},true),'unsure');
 assert.equal(f({decision:'skipped'},true),'skipped')
});
test('requests are announced once and only where they cannot be seen',()=>{
 const t=setup(),event=(s,id,replay)=>t.ctx.agentEvent(s,s.messages[0],{approval:{id,kind:'command',command:'x'}},replay);
 event(t.main,'a');event(t.one,'b');
 assert.deepEqual(t.toasts,[],'both are on screen in the main conversation');
 t.ctx.state.current=1;
 event(t.two,'c');
 assert.deepEqual(t.toasts,['two · 승인 요청']);
 event(t.two,'d',true);
 assert.equal(t.toasts.length,1,'a reconnect repeats nothing');
 assert(t.ctx.approvalIds.has('d'),'but it still waits');
 t.ctx.home=true;event(t.one,'e');
 assert.equal(t.toasts.length,2)
});
test('a request that ended below a dialog is drawn once the dialog closes',()=>{
 const t=setup();
 t.ask(t.main,'a');t.ctx.dialog.open=true;
 t.ctx.agentEvent(t.main,t.main.messages[0],{resolved:{id:'a',decision:'expired'}});
 assert.equal(t.ctx.renders,undefined);
 t.asks.closed();assert.equal(t.ctx.renders,undefined,'another dialog took its place');
 t.ctx.dialog.open=false;t.asks.closed();t.asks.closed();
 assert.equal(t.ctx.renders,1)
});
test('focus moves to the next request and never to an answer',()=>{
 const t=setup(),box=element({owner:'main-main'});
 const items=['a','b'].map(id=>{const el=element({ask:id});el.page=t.page;el.stack=box;return el});
 box.children=[element(),...items];items[1].hidden=true;
 t.page.stacks=[box];
 t.asks.show('main-main','b');
 assert.equal(items[0].hidden,true);assert.equal(items[1].hidden,false);
 assert.equal(t.page.activeElement,items[1]);
 assert.equal(t.asks.held(),'main-main');
 // The focused one is gone with its button.
 t.page.activeElement=t.page.body;items[0].hidden=false;items[1].hidden=true;
 t.asks.settle('main-main');
 assert.equal(t.page.activeElement,items[0]);
 t.page.activeElement=t.page.body;t.page.stacks=[];
 t.asks.settle('main-main');
 assert.equal(t.page.activeElement,t.history,'not the draft, where Enter would send');
 t.page.activeElement=t.page.body;
 t.asks.settle(undefined);
 assert.equal(t.page.activeElement,t.page.body,'nothing was focused there, nothing moves')
});
test('a redraw keeps half an answer in its own field',()=>{
 const t=setup();
 const field=(ask,value='')=>({dataset:{question:'way'},value,isConnected:true,selectionStart:2,selectionEnd:2,
  closest:()=>({dataset:{ask}}),focus(){t.page.activeElement=this},setSelectionRange(...r){this.range=r}});
 const old=[field('a','반쯤'),field('b')];
 let fields=old;
 t.ctx.$$=()=>fields;t.page.activeElement=old[0];
 const restore=t.asks.remember();
 restore();assert.equal(old[0].range,undefined,'still there, nothing to do');
 for(const el of old)el.isConnected=false;
 fields=[field('b'),field('a')];t.page.activeElement=t.page.body;
 restore();
 assert.deepEqual(fields.map(el=>el.value),['','반쯤']);
 assert.equal(t.page.activeElement,fields[1]);assert.deepEqual(fields[1].range,[2,2])
});
test('a link opens a worker request where it is answered',async()=>{
 const t=setup();
 t.ask(t.two,'b');t.ask(t.main,'a');
 t.ctx.state.current=1;
 await t.asks.action('ask','b');
 assert.deepEqual(t.opened,[0]);
 t.opened.length=0;t.ctx.state.current=2;
 await t.asks.action('ask','b');
 assert.deepEqual(t.opened,['jump:2:0'],'its own page is open already');
 t.opened.length=0;
 await t.asks.action('ask','a');await t.asks.action('ask','gone');
 assert.deepEqual(t.opened,['jump:0:0'])
});
test('a tool request says why, where and until when',()=>{
 const t=setup(),card=(a,...rest)=>t.ctx.approvalCard(a,...rest);
 const tool=(id,more)=>({kind:'tool',tool:'Skiff · 조회',summary:'Lab · 운영',connection:'c-1',cause:'environment',...more,id});
 const a=t.ask(t.main,'a',tool('a',{expires:Date.now()+45000}));
 assert.match(card(a),/환경 기본값에 따라 확인 · .*까지/);
 assert.doesNotMatch(card(a),/hostTools:/,'the first time needs no settings');
 const b=t.ask(t.one,'b',tool('b'));
 assert.equal(card(b).match(/hostTools:settings:c-1/g).length,1);
 assert.doesNotMatch(card(t.ask(t.main,'c',tool('c',{connection:'c-2'}))),/hostTools:/);
 assert.doesNotMatch(card(t.ask(t.main,'d',tool('d',{cause:'connection'}))),/hostTools:/,'another reason');
 // A paired viewer cannot open this computer's settings.
 const remote=card({...b,computer:'Mac'},'peer:answer:3',{host:'Windows PC'});
 assert.match(remote,/Windows PC → Mac/);assert.match(remote,/peer:answer:3:accept/);
 assert.doesNotMatch(remote,/hostTools:|localAccept/);
 assert.match(card({...a,computer:'<Mac>'}),/Windows → &lt;Mac&gt;/)
});
test('a push shows every commit that would go up',()=>{
 const t=setup(),ask=more=>t.ctx.approvalCard(t.ask(t.main,'a',{id:'a',kind:'tool',tool:'Skiff · Git 푸시',summary:'origin · main · 커밋 2개',...more}));
 const html=ask({commits:[['0123456789','둘째 <b>'],['fedcba9876','첫째']]});
 assert.match(html,/0123456<\/span> 둘째 &lt;b&gt;<\/div>.*fedcba9<\/span> 첫째<\/div>/);assert.doesNotMatch(html,/01234567|외 /);
 assert.match(ask({commits:[['0123456789','하나']],more:4}),/외 4개/);
 // What the card cannot name is counted, for a push and for a file change.
 assert.match(ask({commits:[['0123456789','하나']],protected:2}),/보호 경로 2개 포함/);
 assert.match(ask({protected:true}),/보호 경로 포함/);assert.doesNotMatch(ask({protected:0}),/보호 경로/);
 // A paired computer without access to Git gets the number only.
 assert.doesNotMatch(ask({}),/undefined|0123456/)
});
test('a commit and a pull request show all that becomes public, and a hook of the work',()=>{
 const t=setup(),ask=more=>t.ctx.approvalCard(t.ask(t.main,'a',{id:'a',kind:'tool',tool:'Skiff · Git 커밋',summary:'main · 파일 2개\n제목',...more}));
 const html=ask({text:'본문 <b>\n끝',files:['src/<a>.js','.githooks/pre-commit'],more:3,hooks:['.githooks/pre-commit']});
 assert.match(html,/본문 &lt;b&gt;\n끝/);assert.match(html,/<div>src\/&lt;a&gt;\.js<\/div><div>\.githooks\/pre-commit<\/div>.*외 3개/);
 assert.match(html,/바뀐 훅 파일 · \.githooks\/pre-commit/);
 // The answer lets them run, and what is new in them can be read first.
 const at={project:'app',from:'1'.repeat(40),to:'2'.repeat(40)};
 assert.match(html,/바뀐 훅 실행 허용/);assert.doesNotMatch(html,/변경 보기/);
 assert.match(ask({hooks:['.githooks/pre-commit'],change:at}),/localHooks:a.*변경 보기.*거절.*바뀐 훅 실행 허용/);
 const far=t.ctx.approvalCard({id:'p',kind:'tool',tool:'Skiff · Git 커밋',hooks:['.githooks/pre-commit'],change:at},'peer:answer:0',{host:'맥'});
 assert.doesNotMatch(far,/변경 보기/);assert.match(far,/바뀐 훅 실행 허용/);
 // On a paired computer that may not read the names.
 assert.match(ask({hooks:2}),/바뀐 훅 파일 2개.*이번 호출 허용/s);
 assert.doesNotMatch(ask({}),/훅|외 |undefined/)
});
test('without the Git grant a request says what it is about and not what is in it',()=>{
 const t=setup(),card=(a,git)=>t.ctx.approvalCard({id:'a',...a},'peer:answer:1',{git}),note=/내용은 Git 조회 권한 필요/g;
 const edit={kind:'fileChange',changes:[{path:'src/a.js',kind:'update',diff:'+geheim'},{path:'src/b.js',kind:'add',diff:'+geheim'}]};
 assert.match(card(edit,true),/\+geheim/);assert.doesNotMatch(card(edit,true),note);
 // From a host that sends it all the same, and from one that leaves it out.
 for(const a of [edit,{...edit,unread:true,changes:edit.changes.map(c=>({...c,diff:''}))}]){
  const html=card(a,false);
  assert.match(html,/src\/a\.js.*src\/b\.js/s);assert.match(html,/파일 2개를 변경할까요/);
  assert.equal(html.match(note).length,1);assert.doesNotMatch(html,/geheim|sourceDiff/)
 }
 const call={kind:'mcp',server:'s',tool:'write',params:[{name:'text',value:'geheim'}]};
 assert.match(card(call,true),/geheim/);assert.doesNotMatch(card(call,false),/geheim/);
 for(const a of [call,{kind:'mcp',server:'s',tool:'write',unread:true},{kind:'tool',tool:'Look',unread:true}])assert.equal(card(a,false).match(note).length,1);
 // Nothing is missing from these.
 for(const a of [{kind:'command',command:'npm test'},{kind:'mcp',server:'s',tool:'list',params:[]},{kind:'tool',tool:'Look',summary:'제목'}])assert.doesNotMatch(card(a,false),note);
 const root=grantRoot=>card({kind:'fileChange',changes:[],escalate:true,grantRoot},false);
 assert.match(root('src/deep'),/폴더 쓰기 권한 요청 · src\/deep · 이번/);assert.match(root(true),/폴더 쓰기 권한 요청 · 이번/)
});
test('runs without a known outcome wait for the user',async()=>{
 const run=(id,session,more)=>({id,session,kind:'command',label:'Lab shell',state:'unknown',why:'interrupted',at:1,remote:false,target:false,...more});
 let effects=[run('e1','one',{remote:true}),run('e2','main',{why:'timeout'}),run('e3','one',{target:true}),run('e4','gone')],check='unknown';
 const t=setup({reply:async(kind,args)=>{
  if(args.op==='list')return {effects};
  if(args.op==='check')return {state:check};
  effects=effects.filter(e=>e.id!==args.id);return {state:args.outcome}
 }});
 await t.asks.load();
 const html=t.asks.dock(t.main);
 assert.match(html,/결정 필요 2건/);assert.match(html,/effect:check:e1/);
 assert.doesNotMatch(html,/effect:check:e2/,'nobody else to ask');
 assert.match(html,/W1 · one/);assert.doesNotMatch(html,/e3|e4/);
 assert.doesNotMatch(html,/class="primary/,'neither answer is suggested');
 const open=t.asks.waiting();
 assert.deepEqual(plain(open.rows.map(r=>[r.i,r.main])),[[1,0],[0,0]]);assert.equal(open.rest,2);
 await t.asks.action('effect','list');
 assert.match(t.ctx.shown,/다른 컴퓨터의 요청/);assert.match(t.ctx.shown,/삭제된 대화의 요청/);
 await t.asks.action('effect','check','e1');
 assert.deepEqual(t.toasts,['아직 결과를 확인할 수 없습니다. 실행한 컴퓨터에서 확인하세요.']);
 await t.asks.action('effect','absent','e1');
 assert.deepEqual(t.sent.filter(([,a])=>a.op!=='list').at(-1),['effects',{op:'settle',id:'e1',outcome:'absent'}]);
 assert.doesNotMatch(t.asks.dock(t.main),/e1/);
 // Ordinary runs do not make the window read the list again.
 const reads=t.sent.length;
 t.asks.effect({id:'x',state:'done'});
 await new Promise(ok=>setTimeout(ok,150));
 assert.equal(t.sent.length,reads);
 effects=effects.filter(e=>e.id!=='e2');t.asks.effect({id:'e2',state:'done'});
 await new Promise(ok=>setTimeout(ok,150));
 assert.equal(t.asks.dock(t.main),'<div id="askDock"></div>')
});
test('a run elsewhere that cannot be looked up names where to look, and stays open',async()=>{
 let error;
 const run=(id,remote)=>({id,session:'main',kind:remote?'command':'push',label:'x',state:'unknown',why:'interrupted',at:1,remote,target:false});
 const t=setup({reply:async(kind,args)=>{if(args.op==='list')return {effects:[run('far',true),run('own',false)]};throw error}});
 await t.asks.load();
 const look=async(id,e)=>{error=e;t.toasts.length=0;await t.asks.action('effect','check',id);return plain(t.toasts)};
 assert.deepEqual(await look('far','remote_offline:맥'),['연결이 끊겨 결과를 조회하지 못했습니다. 실행한 컴퓨터에서 확인하세요.']);
 assert.deepEqual(await look('far',Error('권한이 없습니다.')),['권한이 없습니다. 실행한 컴퓨터에서 확인하세요.']);
 // Settled meanwhile, and one that ran here: nobody else to ask.
 assert.deepEqual(await look('far','이미 확인했거나 상태가 바뀐 실행입니다.'),['이미 확인했거나 상태가 바뀐 실행입니다.']);
 assert.deepEqual(await look('own','조회 실패'),['조회 실패']);
 assert.ok(t.sent.every(([,a])=>['list','check'].includes(a.op)),'nothing is settled or run');
 assert.match(t.asks.dock(t.main),/effect:check:far/)
});
test('a daemon that does not know the list, or fails to read it, hides nothing known',async()=>{
 let fail=false;
 const t=setup({reply:async()=>{if(fail)throw '알 수 없는 명령';return {effects:[{id:'e',session:'main',kind:'submit',state:'unknown',why:'stopped'}]}}});
 await t.asks.load();fail=true;await t.asks.load();
 assert.match(t.asks.dock(t.main),/effect:ran:e/)
});
test('a worker question can be answered from the main conversation',async()=>{
 const t=setup();
 t.ask(t.one,'q',{kind:undefined,command:undefined,questions:[{id:'way',header:'방식',question:'어느 쪽?',options:[{label:'A',description:''}]}]});
 const html=t.asks.dock(t.main);
 assert.match(html,/W1 · one의 질문/);assert.match(html,/localAnswer:q:0\.0/);assert.match(html,/localReply:q/);
 await t.asks.answer('q',{answers:{way:['A']}});
 assert.deepEqual(t.sent,[['answer',{run:'run-one',id:'q',decision:{answers:{way:['A']}}}]])
});
test('a push or a pull request without a known outcome can be looked up again',async()=>{
 const run=(id,kind)=>({id,session:'main',kind,label:'origin · topic',state:'unknown',why:'interrupted',at:1,remote:false,target:false});
 const t=setup({reply:async(kind,args)=>args.op==='list'?{effects:[run('p','push'),run('q','pr'),run('c','command')]}:{state:'unknown'}});
 await t.asks.load();
 const cards=t.asks.dock(t.main).split('aria-label="실행 결과 확인"').slice(1);
 assert.equal(cards.length,3);
 for(const [i,name] of ['푸시','PR 만들기'].entries()){
  assert.ok(cards[i].includes('<h3>'+name+' 실행 여부를 확인하세요</h3>'));
  assert.match(cards[i],/다시 조회/);assert.match(cards[i],/확인할 때까지 같은 작업 보류/)
 }
 assert.doesNotMatch(cards[2],/다시 조회/);assert.match(cards[2],/이 연결의 작업 보류/);
 await t.asks.action('effect','check','p');
 assert.deepEqual(t.sent.filter(([,a])=>a.op!=='list'),[['effects',{op:'check',id:'p'}]])
});
test('the activity of a run on screen below a dialog is drawn once the dialog closes',async()=>{
 const code=read('projects.js').match(/^const toolFrames[\s\S]*?^}$/m)[0],a={uid:'a'},b={uid:'b'},c={uid:'c'};
 const seen=async(s,open)=>{
  const done=[];
  const show=new Function('setTimeout','save','ui','remoteUI','dialog','cur','besideCurrent','asks','refreshWorkerStrip','refreshInspector','$',code+'\nreturn showActivity')(
   f=>f(),()=>{},{},{current:()=>null},{open},()=>a,s=>s===b,{missed:()=>done.push('later')},()=>done.push('strip'),()=>{},()=>null);
  show(s,{streaming:true});return done.join()
 };
 assert.deepEqual([await seen(a,true),await seen(b,true),await seen(c,true),await seen(b,false),await seen(c,false)],['later','later','','strip',''])
});
