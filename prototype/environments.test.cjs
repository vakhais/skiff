'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const plain=v=>JSON.parse(JSON.stringify(v));

// A host with two repositories, and elements only as far as the group uses them.
function setup(){
 const sent=[],toasts=[],places={},control={},resumes=new Set();
 const host={remove:false,
  a:{prepare:'npm ci',resources:['db:test'],keep:false,approved:false},b:{prepare:'',resources:[],keep:false,approved:true}};
 const computer={innerHTML:''};
 const place=id=>places[id]||=(()=>{
  const parts={};
  return {dataset:{environment:id,name:id},innerHTML:'',querySelector:q=>parts[q]||={hidden:true,disabled:true}}
 })();
 const box={open:true,dataset:{},querySelectorAll:()=>[place('a'),place('b')]};
 const c=vm.createContext({desktop:{enabled:true},needLinks:{local:()=>''},toast:t=>toasts.push(t),CSS:{escape:x=>x},
  hostQueue:{reserves:()=>!control.older,resumes:id=>resumes.has(id),setResume:async(id,on)=>{
   sent.push({resume:id,on});
   if(control.fail)throw control.fail;
   resumes[on?'add':'delete'](id)
  }},
  ic:()=>'',esc:s=>String(s).replaceAll('"','&quot;'),each:(l,f)=>l.map(f).join(''),
  btn:(go,html,cls='',title='',attrs='')=>'<button data-go="'+go+'" '+attrs+'>'+html+'</button>',
  document:{querySelector:q=>q==='[data-env-computer]'?computer:place(/"(.+)"/.exec(q)[1])},
  localHost:()=>({command:async(_,args)=>{
   sent.push(plain(args));
   if(control.wait)await control.wait;
   if(control.fail)throw control.fail;
   const {project,action,remove,...more}=args,r=host[project];
   if(action==='set'){
    if(remove!==undefined)host.remove=remove;
    if('prepare' in more)r.approved=true;
    Object.assign(r,more)
   }
   return plain({...r,remove:host.remove,folders:[]})
  }})});
 vm.runInContext(read('environments.js')+';this.env=projectEnvironments',c);
 const settle=()=>new Promise(r=>setImmediate(r));
 const edit={ids:['a','b']},roots=[{id:'a',name:'a'},{id:'b',name:'b'}];
 const open=async()=>{const html=c.env.group(roots,edit);box.dataset={};c.env.mount({querySelector:()=>box});await settle();return html};
 const type=(id,name,v)=>box.oninput({target:{dataset:{env:name},closest:()=>place(id),
  ...(typeof v==='boolean'?{type:'checkbox',checked:v}:{type:'text',value:v})}});
 return {env:c.env,sent,toasts,place,computer,host,control,edit,open,type,settle}
}

test('only its own button sends the command, whatever else is saved',async()=>{
 const x=setup();
 await x.open();
 x.type('a','keep',true);
 x.type('a','prepare','npm run other');
 x.sent.length=0;
 await x.env.act('save','a');
 assert.deepEqual(x.sent,[{project:'a',action:'set',keep:true}]);
 assert.equal(x.host.a.approved,false);
 // Still there, still marked, and the project cannot be saved over it.
 assert.match(x.place('a').innerHTML,/value="npm run other"/);
 assert.match(x.place('a').innerHTML,/data-env-pending>/);
 assert.equal(x.env.pending(x.edit),true);
 x.sent.length=0;
 await x.env.act('command','a');
 assert.deepEqual(x.sent,[{project:'a',action:'set',prepare:'npm run other'}]);
 assert.equal(x.env.pending(x.edit),false);
 assert.match(x.place('a').innerHTML,/data-env-pending hidden/)
});

test('worker scope belongs to the explicit command grant only and survives redraw',async()=>{
 const x=setup();
 x.host.a.workers=false;
 x.host.b.workers=true;
 await x.open();
 assert.match(x.place('a').innerHTML,/data-env="workers">/);
 assert.match(x.place('b').innerHTML,/data-env-worker-scope hidden/);
 x.type('b','prepare','node setup.cjs');
 assert.equal(x.place('b').querySelector('[data-env-worker-scope]').hidden,false);
 x.type('b','workers',false);
 x.type('b','prepare','');
 assert.equal(x.env.pending(x.edit),false);
 assert.equal(x.place('b').querySelector('[data-env="workers"]').checked,true);
 x.type('b','prepare','node setup.cjs');
 x.type('a','workers',true);
 x.type('a','keep',true);
 await x.env.act('save','a');
 assert.deepEqual(x.sent.at(-1),{project:'a',action:'set',keep:true});
 assert.equal(x.host.a.workers,false);
 assert.match(x.place('a').innerHTML,/data-env="workers" checked/);
 await x.env.act('command','a');
 assert.deepEqual(x.sent.at(-1),{project:'a',action:'set',prepare:'npm ci',workers:true});
 await x.env.act('command','b');
 assert.deepEqual(x.sent.at(-1),{project:'b',action:'set',prepare:'node setup.cjs',workers:true});
 assert.equal(x.env.pending(x.edit),false);
 x.type('a','workers',false);
 assert.equal(x.place('a').querySelector('[data-go^="environment:command:"]').disabled,false);
 await x.env.act('command','a');
 assert.equal(x.host.a.workers,false)
});

test('a changed script is allowed again without touching the command',async()=>{
 const x=setup();
 await x.open();
 assert.match(x.place('a').innerHTML,/environment:command:a" >/);
 assert.match(x.place('b').innerHTML,/environment:command:b" disabled/);
 await x.env.act('command','a');
 assert.equal(x.sent.at(-1).prepare,'npm ci');
 assert.match(x.place('a').innerHTML,/environment:command:a" disabled/)
});

test('cleaning up and a redrawn dialog keep what was typed',async()=>{
 const x=setup();
 await x.open();
 x.type('a','resources','port:1, port:2');
 await x.env.act('tidy','a');
 assert.match(x.place('a').innerHTML,/value="port:1, port:2"/);
 // Another repository was added: the whole dialog is drawn again.
 const html=await x.open();
 assert.match(html,/data-environments open/);
 assert.match(html,/value="port:1, port:2"/);
 assert.match(x.place('a').innerHTML,/value="port:1, port:2"/);
 // Typed back to what is stored: nothing is open any more.
 x.type('a','resources','db:test');
 assert.equal(x.env.pending(x.edit),false)
});

test('what is typed while it is saved, or could not be saved, stays',async()=>{
 const x=setup();
 await x.open();
 let go;
 x.control.wait=new Promise(r=>go=r);
 x.type('a','resources','one');
 const saving=x.env.act('save','a');
 x.type('a','resources','one, two');
 go();
 await saving;
 assert.match(x.place('a').innerHTML,/value="one, two"/);
 x.control.fail='거절';
 await x.env.act('save','a');
 assert.equal(x.env.pending(x.edit),true);
 assert.equal(x.toasts.at(-1),'거절')
});

test('one field saved alone, exactly as the host stores it, ends clean',async()=>{
 for(const [name,v,stored] of [['resources','test:blue, test:green',['test:blue','test:green']],['resources','test:blue,test:green',['test:blue','test:green']],['keep',true,true]]){
  const x=setup();
  await x.open();
  x.type('a',name,v);
  x.sent.length=0;
  await x.env.act('save','a');
  assert.deepEqual(x.sent,[{project:'a',action:'set',[name]:stored}]);
  assert.equal(x.env.pending(x.edit),false);
  assert.match(x.place('a').innerHTML,/environment:save:a" disabled/);
  assert.deepEqual(x.toasts,['개발 환경을 저장했어요.'])
 }
});

test('typed back to the old value while the new one is saved is a change',async()=>{
 const x=setup();
 await x.open();
 let go;
 x.control.wait=new Promise(r=>go=r);
 x.type('a','keep',true);
 x.type('a','resources','one');
 const saving=x.env.act('save','a');
 x.type('a','keep',false);
 x.type('a','resources','db:test');
 go();
 await saving;
 assert.equal(x.host.a.keep,true);
 assert.match(x.place('a').innerHTML,/value="db:test"/);
 assert.doesNotMatch(x.place('a').innerHTML,/data-env="keep" checked/);
 x.sent.length=0;
 await x.env.act('save','a');
 assert.deepEqual(x.sent,[{project:'a',action:'set',keep:false,resources:['db:test']}]);
 assert.equal(x.env.pending(x.edit),false);
 // Refused: the old value is still the stored one, so nothing is open.
 x.control.fail='거절';
 x.type('a','keep',true);
 const refused=x.env.act('save','a');
 x.type('a','keep',false);
 await refused;
 assert.equal(x.env.pending(x.edit),false);
 assert.equal(x.toasts.at(-1),'거절')
});

test('two saves at once each end only their own fields',async()=>{
 const x=setup();
 await x.open();
 let go;
 x.control.wait=new Promise(r=>go=r);
 x.type('a','resources','one, two');
 x.type('a','prepare','make');
 const both=[x.env.act('save','a'),x.env.act('command','a')];
 x.type('a','keep',true);
 go();
 await Promise.all(both);
 assert.deepEqual(plain(x.edit.environment.edits),{a:{keep:true}});
 assert.deepEqual(x.toasts,['개발 환경을 저장했어요.','준비 명령의 실행을 허용했어요.'])
});

test('a save that ends after the dialog was opened anew leaves its edits alone',async()=>{
 const x=setup();
 await x.open();
 let go;
 x.control.wait=new Promise(r=>go=r);
 x.type('a','resources','one, two');
 const saving=x.env.act('save','a');
 // Closed and opened again: nothing typed there belongs to the first one.
 const first={...x.edit};
 delete x.edit.environment;
 await x.open();
 go();
 await saving;
 await x.settle();
 assert.equal(x.env.pending(first),false);
 assert.match(x.place('a').innerHTML,/value="one, two"/);
 x.type('a','resources','three');
 assert.deepEqual(plain(x.edit.environment.edits),{a:{resources:'three'}});
 await x.env.act('save','a');
 assert.deepEqual(plain(x.host.a.resources),['three']);
 assert.equal(x.env.pending(x.edit),false)
});

test('going on after a limit is kept at once, by itself',async()=>{
 const x=setup();
 await x.open();
 const box=x.place('b').querySelector('[data-env="resume"]');
 assert.match(x.place('b').innerHTML,/data-env="resume"> 한도가 풀리면 자동으로 이어서 진행/);
 x.type('b','resources','one');
 x.sent.length=0;
 x.type('b','resume',true);
 await x.settle();
 assert.deepEqual(x.sent,[{resume:'b',on:true}]);
 assert.equal(box.checked,true);
 // What was typed is neither sent nor lost, and nothing new waits to be saved.
 assert.deepEqual(plain(x.edit.environment.edits),{b:{resources:'one'}});
 assert.equal(x.host.b.resources.length,0);
 await x.open();
 assert.match(x.place('b').innerHTML,/data-env="resume" checked/);assert.doesNotMatch(x.place('a').innerHTML,/data-env="resume" checked/);
 // Refused: it shows what the host has.
 x.control.fail='거절';box.checked=false;
 x.type('b','resume',false);
 await x.settle();
 assert.equal(box.checked,true);assert.deepEqual(x.toasts,['거절'])
});

test('an older host offers no automatic reservation',async()=>{
 const x=setup();
 x.control.older=true;
 await x.open();
 assert.doesNotMatch(x.place('a').innerHTML+x.place('b').innerHTML,/data-env="resume"/)
});

test('the switch of the computer exists once and sends only itself',async()=>{
 const x=setup();
 await x.open();
 assert.doesNotMatch(x.place('a').innerHTML+x.place('b').innerHTML,/data-env="remove"/);
 x.type('b','prepare','make');
 x.sent.length=0;
 x.type('','remove',true);
 await x.settle();
 assert.deepEqual(x.sent,[{project:'a',action:'set',remove:true}]);
 assert.match(x.computer.innerHTML,/data-env="remove" checked/);
 x.type('b','keep',true);
 await x.env.act('save','b');
 assert.equal(x.host.remove,true);
 // Refused: it shows what is true.
 x.control.fail='거절';
 x.type('','remove',false);
 await x.settle();
 assert.match(x.computer.innerHTML,/data-env="remove" checked/)
});
