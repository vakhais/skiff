'use strict';
const assert=require('node:assert/strict'),group=require('./project-groups.js');
const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64);
const local=(...keys)=>[{id:'main',name:'Example',roots:keys.map(repoKey=>({repoKey}))}];
const remote=(...keys)=>keys.map((repoKey,i)=>({id:String(i),name:'Repo',group:'Example',peer:'mac',scope:'p:x',repoKey,repoCount:keys.length}));
{
 const draft={...remote(a)[0],id:'request',start:0,target:'repo',session:true,unmade:true};
 const real={...draft,id:'session',start:1,unmade:false,createKey:draft.id};
 const rows=list=>group([],list).groups.flatMap(g=>g.rooms);
 assert.deepEqual(rows([real,draft]),[draft]);
 assert.deepEqual(rows([draft,real]),[draft]);
 assert.deepEqual(rows([real]),[real]);
 const second={...draft,id:'request-2'},next={...real,id:'session-2',createKey:second.id};
 assert.deepEqual(rows([next,draft,real,second]),[draft,second]);
 assert.deepEqual(rows([real,next,second]),[real,second]);
 for(const patch of [{peer:'other'},{target:'different'},{createKey:null},{createKey:'other'},{parent:'main'}]){
  assert.equal(rows([draft,{...real,...patch}]).length,2)
 }
}
assert.equal(group(local(a),remote(a)).groups.length,1);
assert.equal(group(local(a,b),remote(b,a)).groups.length,1);
assert.equal(group(local(a),remote(b)).groups.length,2);
assert.equal(group(local(null),remote(null)).groups.length,2);
assert.equal(group(local(a,null),remote(a,null)).groups.length,2);
assert.equal(group(local(a),remote(a,b).slice(0,1)).groups.length,2);
assert.equal(group([],remote(a).concat(remote(a).map(r=>({...r,peer:'windows'})))).groups.length,1);
const part=group(local(a,b),remote(b,c));
const p=part.groups[1].members[0];
assert.ok(part.suggested(p));
assert.equal(group(local(a,b),remote(b,c),{[p.key]:'local/main'}).groups.length,1);
assert.equal(group(local(a),remote(a),{[p.key]:'separate'}).groups.length,2);
assert.equal(group(local(a),remote(a),{[p.key]:'local/missing'}).groups.length,2);
assert.equal(group(local(a),[{scope:'b:bot',peer:'mac'}]).groups.length,1);
// Both viewers must agree even with reversed checkout order, different local
// labels, arbitrary target order, and several sessions sharing one target.
const owner={...local(a,b)[0],name:'Owner',registeredAt:100};
const copy={...local(b,a)[0],id:'other',name:'Copy',registeredAt:200};
function advertise(g,peer){
 return g.roots.map((r,i)=>({...r,group:g.name,registeredAt:g.registeredAt,repoOrder:i,
  peer,id:'target'+i,choices:['codex'],repoCount:g.roots.length,scope:'p:'+g.id})).reverse()
}
const threads=(g,peer)=>[0,1,2].map((id,i)=>({...advertise(g,peer)[0],choices:undefined,
 session:true,target:'target1',id:'thread'+id,parent:i===2?'thread0':null}));
const windows=group([owner],threads(copy,'mac'),{},advertise(copy,'mac'));
const mac=group([copy],threads(owner,'win'),{},advertise(owner,'win'));
const viewer=group([],[],{},[...advertise(copy,'mac'),...advertise(owner,'win')]);
const expected=windows.forLocal('main');
for(const model of [windows,mac,viewer]){
 assert.equal(model.groups.length,1);
 const project=model.groups[0];
 assert.equal(project.id,expected.id);
 assert.equal(project.primary.scope,'p:main');
 assert.equal(project.name,'Owner');
 for(const member of project.members.filter(m=>m.peer))assert.equal(member.targets[0].repoOrder,0);
 for(const room of project.rooms)assert.equal(model.forRoom(room),project)
}
assert.equal(group([copy],[]).groups[0].id,expected.id);
assert.equal(mac.forLocal('other').rooms.length,3);
assert.equal(mac.forLocal('other').local,copy);
assert.equal(mac.forLocal('other').primary.peer,'win');
assert.equal(group([owner],[],{},advertise(copy,'mac').slice(0,1)).groups.length,2);
assert.equal(group([owner,copy],[],{},advertise(owner,'third')).groups.length,3);
assert.equal(group(local(a,a),remote(a,a)).groups.length,2);
assert.equal(group([],[],{},[...advertise(copy,'mac'),...advertise(owner,'mac')]).groups.length,2);
assert.equal(group([owner],threads(copy,'mac'),{[mac.groups[0].primary.key]:'separate'},advertise(copy,'mac')).groups.length,1);
const split=group([copy],threads(owner,'win'),{[mac.groups[0].primary.key]:'separate'},advertise(owner,'win'));
assert.equal(split.groups.length,2);
assert.notEqual(split.groups[0].id,split.groups[1].id);
assert.equal(split.forRoom(threads(owner,'win')[1]).primary.peer,'win');
// A missing local checkout cannot turn a partial copy into an exact match.
assert.equal(group([{...owner,ids:['1','2','3']}],[],{},advertise(copy,'mac')).groups.length,2);
const linked=group([copy],[],{[mac.groups[0].primary.key]:'local/other'},advertise(owner,'win'));
assert.equal(linked.groups.length,1);
assert.equal(linked.groups[0].primary.local,copy);
assert.equal(linked.groups[0].name,copy.name);
assert.ok(mac.candidates(mac.groups[0].primary).some(t=>t.local===copy));
const ready=()=>false;
const owners=group.projectOwners(mac.groups,{},ready);
assert.deepEqual(owners,{[expected.id]:'win'});
assert.deepEqual(group.projectOwners(group([copy],[]).groups,owners,p=>p==='win'),owners);
assert.deepEqual(group.projectOwners(group([copy],[]).groups,owners,ready),{});
assert.deepEqual(group.projectOwners(split.groups,owners,ready),{});
assert.deepEqual(group.projectOwners(windows.groups,{},ready),{});
assert.equal(JSON.stringify(owners).includes('Owner'),false);
console.log('Project grouping checks passed');
