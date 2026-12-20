const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const context={};vm.runInNewContext(fs.readFileSync(__dirname+'/git-model.js','utf8'),context);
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
console.log('Git graph, paging, compare, references and patch checks passed')
