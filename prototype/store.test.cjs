const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx={};
vm.runInNewContext(fs.readFileSync(__dirname+'/store.js','utf8').split('const hostStore=')[0],ctx);
const base={sessions:[{uid:'a',run:{phase:'running'},messages:[],draft:'old'},{uid:'b',draft:''}],layout:'tree'};
const local=structuredClone(base),remote=structuredClone(base);
const merge=()=>JSON.parse(ctx.mergeWorkspace(...[base,local,remote].map(x=>JSON.stringify(x))));
local.sessions[0].draft='edited';
remote.sessions[0].messages.push({text:'done'});
remote.sessions[0].run.phase='completed';
remote.sessions[1].draft='second';
assert.deepEqual(merge().sessions,[{...remote.sessions[0],draft:'edited'},remote.sessions[1]]);
local.sessions[0].run.phase='stopped';
assert.throws(merge,/turn/);
local.sessions[0].run.phase='running';
remote.sessions[0].draft='other';
assert.throws(merge,/conflict/);
remote.sessions[0].draft='edited';
assert.deepEqual(merge(),remote);
console.log('Workspace merge checks passed');

// Simulate a second writer updating the host while the choice dialog is open.
(async()=>{
 class Storage{
  getItem(k){return this[k]??null}
  setItem(k,v){this[k]=v}
  removeItem(k){delete this[k]}
  clear(){for(const k of Object.keys(this))this.removeItem(k)}
 }
 const saved=new Map(),host=new Map(),localStorage=new Storage();
 const db={transaction(){
  const tx={objectStore:()=>({
   get(k){const req={result:saved.get(k)};queueMicrotask(()=>req.onsuccess());return req},
   put(v,k){saved.set(k,v);queueMicrotask(()=>tx.oncomplete())}
  })};return tx
 }};
 const dialog={open:false};
 const env={
  Storage,localStorage,dialog,window:{addEventListener(){}},desktop:{enabled:true},
  liveRuns:new Map(),state:{sessions:[]},document:{},writerId:'test',
  teamBusy:()=>false,sharedSnapshot:()=>null,esc:x=>x,btn:()=>'',toast:assert.fail,
  modal:()=>dialog.open=true,closeModal:()=>dialog.open=false,setTimeout:()=>1,
  indexedDB:{open(){const req={result:db};queueMicrotask(()=>req.onsuccess());return req}},
  localHost:()=>({async command(kind,args){
   if(kind==='docs')return {docs:[...host].map(([key,value])=>({key,value}))};
   for(const {key,value,expected} of args.entries){
    assert.equal(host.get(key)??null,expected);
    if(value===null)host.delete(key);else host.set(key,value)
   }
   return {rev:1}
  }})
 };
 const code=fs.readFileSync(__dirname+'/store.js','utf8');
 const store=vm.runInNewContext(code+'\nhostStore',env);
 const k='skiff-demo-v1.draft.test';
 host.set(k,'original');
 await store.start();
 assert.equal(localStorage.getItem(k),'original');
 localStorage.setItem(k,'local');
 host.set(k,'host');
 await store.refresh();
 assert(dialog.open);
 host.set(k,'changed');
 await store.refresh();
 await store.choose('local');
 assert(dialog.open);
 assert.equal(host.get(k),'changed');
 assert.equal(localStorage.getItem(k),'local');
 await store.choose('host');
 assert.equal(localStorage.getItem(k),'changed');
 host.delete(k);
 await store.refresh();
 assert.equal(localStorage.getItem(k),null);
 console.log('Workspace conflict checks passed')
})().catch(e=>{console.error(e);process.exitCode=1})
