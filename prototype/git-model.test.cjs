const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const context={};vm.runInNewContext(fs.readFileSync(__dirname+'/git-model.js','utf8'),context);
{
 const main={id:'main',peer:'paired',scope:'p:1',target:'infra',gitRead:true,crewId:'new',start:7};
 const child=(id,target,more={})=>({...main,id,target,parent:main.id,repo:'same name',...more});
 const api=child('current-api','api'),db=child('current-db','db',{gitMerged:true});
 const others=[child('failed-api','api',{parent:'previous'}),child('stopped-db','db',{crewId:'old'}),
  child('empty','db',{parent:null,crewId:null}),child('verification','api',{verification:true}),
  child('other-peer','extra',{peer:'foreign'}),child('other-scope','extra',{scope:'p:2'}),
  child('hidden','extra',{gitRead:false}),child('away','extra',{offline:true}),child('same','infra')];
 const all=[...others,db,api,main];
 const repos=(room,rows=all)=>JSON.parse(JSON.stringify(context.gitSharedRepos(room,rows)));
 const list=repos(main);
 assert.deepEqual(list,repos(main,[...all].reverse()));
 assert.deepEqual(list.map(r=>r.id),['main','current-api','current-db']);
 assert.deepEqual(list[2].via,{session:'main',start:7,crewId:'new',target:'db'});
 assert.equal(list[1].via,undefined);
 assert.equal(repos(db)[0].id,db.id);
 assert.equal(repos(db)[0].via,undefined,'a worker never changes to the main’s merged history');
 assert.equal(repos(main,all.filter(x=>x!==db)).some(x=>x.target==='db'),false);
 assert.deepEqual(repos({...main,start:8}),[]);
 assert.deepEqual(repos({...main,offline:true}),[]);
 assert.deepEqual(repos(main,all.map(x=>x===main?{...x,gitRead:false}:x)),[]);
}
const lanes=context.gitLanes([{id:'m',parents:['a','b']},{id:'a',parents:['c']},{id:'b',parents:['c']},{id:'c',parents:[]}]);
assert.equal(lanes[0].edges.length,2);
assert.equal(lanes[2].index,1);
assert.equal(lanes[2].edges.at(-1)[1],0);
assert.equal(lanes[3].width,1);
const delta=context.patchRows('--- a\n+++ b\n@@ -11,2 +11,3 @@\n foo\n-x\n+y\n+z\n@@ -23 +24 @@\n-last\n+final\n',false);
assert.equal(delta.added,3);assert.equal(delta.removed,2);assert.equal(delta.rows.at(-1).b,24);
assert.equal(context.patchRows('@@ +\n---\n',true).added,2);
const v={commits:[],previous:[],starts:[]};
for(let i=0;i<13;i++){
 const page=Array.from({length:80},(_,k)=>({id:i*80+k}));
 context.gitPage(v,{commits:page,next:(i+1)*4000},i*4000,i>0);
 assert.equal(v.commits.at(-1).id,(i+1)*80-1);
 assert.ok(v.commits.length<=320)
}
assert.equal(v.previous.pop(),44000);
const branches=[{name:'feature',id:'f'},{name:'main',id:'m'}];
assert.equal(context.gitEndpoints(branches)[0].name,'main');
assert.equal(context.gitEndpoints(branches)[1].name,'feature');
const ref=context.gitReference('diff','front',null,{path:'src/a @other.js',kind:'compare'},{from:'m',to:'f',text:'private'});
assert.ok(!ref.includes('private')&&!ref.includes('@other'));
assert.deepEqual(JSON.parse(ref.slice(1)),{git:'diff',repo:'front',path:'src/a @other.js',from:'m',to:'f'});
assert.equal(context.gitReference('file','a',null,{path:'test',locked:true}),'');
assert.equal(context.gitReference('commit','a',{id:'m',body:'private'}),'@{"git":"commit","repo":"a","commit":"m"}');
{
 const sha='a'.repeat(40),to='b'.repeat(40),here={id:'app',worker:false,remote:false};
 const pick=(...a)=>{const v=context.gitCite(...a);return v&&JSON.parse(JSON.stringify(v))};
 assert.deepEqual(pick('commit',here,{id:sha}),{kind:'commit',source:{project:'app',commit:sha}});
 assert.deepEqual(pick('file',here,{id:sha},{path:'a.js',kind:'commit'}),{kind:'file',source:{project:'app',path:'a.js',rev:sha}});
 assert.deepEqual(pick('file',here,null,{path:'a.js',kind:'compare'},{from:sha,to}).source.rev,to);
 // A paired host fills in its own project; the window does not name one.
 assert.deepEqual(pick('file',{...here,remote:true},null,{path:'a.js',kind:'work'}),{kind:'file',source:{path:'a.js'}});
 // The version that is shown goes along, also when it is no text.
 for(const seen of ['v1',''])assert.deepEqual(pick('file',{...here,seen},null,{path:'a.js',kind:'work'}),{kind:'file',seen,source:{project:'app',path:'a.js'}});
 // Another version would take the place of these.
 assert.equal(pick('file',here,null,{path:'a.js',kind:'index'}),null);
 assert.equal(pick('file',{...here,worker:true},null,{path:'a.js',kind:'work'}),null);
 assert.equal(pick('file',here,{id:sha},{path:'a.js',kind:'commit',change:'D'}),null);
 assert.equal(pick('file',here,{id:sha},{path:'.env',kind:'commit',locked:true}),null);
 assert.equal(pick('file',here,null,{path:'a.js',kind:'compare'},{from:'main',to:'topic'}),null);
 assert.equal(pick('commit',here,{id:'HEAD'}),null)
}
console.log('Git graph, paging, compare, references and patch checks passed')
