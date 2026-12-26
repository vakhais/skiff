'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
const wait=()=>new Promise(r=>setImmediate(r));

function setup(){
 const a={uid:'a',provider:'codex',localId:'r',parent:null},b={uid:'b',provider:'codex',localId:'r',parent:null};
 const w={uid:'w',provider:'codex',localId:'r',parent:0},far={uid:'f',provider:'codex',localId:'other',parent:0};
 const host={},sent=[],notes=[],menus=[],button={outerHTML:''};
 let busy=false;
 const env=vm.createContext({state:{sessions:[a,b,w,far]},desktop:{enabled:true},planSessions:new Set(),
  cur:()=>a,agentOn:()=>true,running:()=>busy,localRoot:()=>({branch:'main'}),remoteUI:{current:()=>null},
  document:{querySelector:q=>q==='[data-go="place"]'?button:null},toast:v=>notes.push(v),perform:v=>notes.push(v),
  esc:x=>String(x).replace(/</g,'&lt;'),ic:n=>'['+n+']',btn:(go,label,cls,tip)=>'<'+go+'|'+label+'|'+tip+'>',
  skiffMenus:{list:(anchor,items,options)=>menus.push({items,options})},
  localHost:()=>({command:async(kind,args)=>{
   sent.push({kind,...args});
   if(args.action==='set')host[args.session]={location:args.location,kind:'folder',git:true,path:'/repo'};
   return host[args.session]||{location:'auto',kind:'folder',git:true,path:'/repo'}
  }})});
 const places=vm.runInContext(read('links.js')+read('places.js')+';places',env);
 return {a,b,w,far,env,host,sent,notes,menus,button,places,busy:v=>busy=v}
}
const own={location:'auto',kind:'own',git:true,branch:'skiff/session/a/1',target:'main',path:'/own',excluded:true};

test('conversations wait for each other only in the same folder',async()=>{
 const t=setup(),{places}=t;
 // Nothing is known yet: as careful as before.
 assert.equal(places.folder(t.a),places.folder(t.b));
 await places.load(t.a);await places.load(t.b);
 assert.notEqual(places.folder(t.a),places.folder(t.b));
 t.env.planSessions.add('a');assert.equal(places.folder(t.a),'r','a plan reads the registered folder');
 t.env.planSessions.clear();
 await places.choose(t.a,'current');await places.choose(t.b,'current');
 assert.equal(places.folder(t.a),places.folder(t.b))
});
test('a worker follows its main, but not into another repository',async()=>{
 const t=setup();t.host.a=own;await t.places.load(t.w);
 assert.equal(t.places.folder(t.w),t.places.folder(t.a));
 assert.equal(t.places.tree(t.w),'a');
 assert.equal(t.places.main(t.far),null);
 assert.deepEqual([t.a,t.w,t.far].map(s=>t.places.owner(s).uid),['a','a','f']);
 assert.equal(t.places.tree({uid:'x',worktree:true}),'x')
});
test('workers that go on from each other are in one folder, with or without a worktree',async()=>{
 const t=setup(),{places,far}=t,next={uid:'n',provider:'codex',localId:'other',parent:0,lead:'f'};
 t.env.state.sessions.push(next);
 await places.load(far);
 assert.equal(places.owner(next),far);assert.equal(places.folder(next),places.folder(far));
 const tree=(uid,first)=>({uid,worktree:true,localId:'r',parent:0,branch:'skiff/'+first});
 assert.equal(places.folder(tree('x','x')),places.folder(tree('y','x')));
 assert.notEqual(places.folder(tree('x','x')),places.folder(tree('z','z')))
});
test('the status bar names the real place and asks only when it may have changed',async()=>{
 const t=setup();t.host.a=own;
 await t.places.load(t.a);await t.places.load(t.a);
 assert.equal(t.sent.length,1);
 assert.match(t.button.outerHTML,/독립 작업 · main/);
 assert.match(t.button.outerHTML,/skiff\/session\/a\/1\n\/own\n.*미커밋/);
 t.host.a={...own,problem:'폴더가 없습니다.'};
 t.places.refresh();await wait();
 assert.equal(t.sent.length,2);
 assert.match(t.button.outerHTML,/작업 위치 확인 필요/)
});
test('the menu shows the choice in effect and starts over only after a loss',()=>{
 const t=setup(),chosen=[];
 t.places.menu({},own,{select:v=>chosen.push(v)});
 let {items,options}=t.menus.at(-1);
 assert.deepEqual([...items].map(i=>i.label),['자동','현재 폴더','독립 작업']);
 assert.equal(options.selected,0);assert.match(items[1].description,/바로 적용/);
 items[1].run();
 t.places.menu({},{...own,problem:'x'},{select:v=>chosen.push(v)});
 ({items}=t.menus.at(-1));assert.equal(items.length,4);items[3].run();
 assert.deepEqual(chosen,['current','renew']);
 t.places.menu({},own,{select(){},locked:true});
 assert.ok([...t.menus.at(-1).items].every(i=>i.disabled))
});
test('nothing changes while a turn runs',async()=>{
 const t=setup();t.busy(true);
 await t.places.choose(t.a,'current');
 assert.equal(t.sent.length,0);assert.equal(t.notes.length,1)
});
