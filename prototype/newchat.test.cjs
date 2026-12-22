'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./newchat.js'),'utf8');
const {startMembers,pickStart}=vm.runInNewContext(
 source.slice(0,source.indexOf('const newChat='))+'\n({startMembers,pickStart})');
const plain=v=>JSON.parse(JSON.stringify(v));

const pc={key:'local/a',local:{},roots:[{id:'front'},{id:'api'}]};
const mac={key:'mac/b',peer:'mac',host:'Mac',targets:[{id:'t1'},{id:'t2'}]};
const none={member:null,repo:null};

test('the first registered computer and its first repository are the default',()=>{
 const members=startMembers({members:[mac,pc]});
 const {member,root}=pickStart(members,none);
 assert.equal(member.id,'mac/b');assert.equal(root.id,'t1')
});
test('a computer filter only changes the default',()=>{
 const members=startMembers({members:[mac,pc]},'local');
 assert.deepEqual(plain(members.map(m=>m.id)),['mac/b','local/a']);
 assert.equal(pickStart(members,none,'local').member.id,'local/a');
 assert.equal(pickStart(members,{member:'mac/b',repo:'t2'},'local').root.id,'t2')
});
test('computers without a usable repository are not offered',()=>{
 const members=startMembers({members:[{key:'x',peer:'x',targets:[]},{key:'local/e',local:{},roots:[]},pc]});
 assert.deepEqual(plain(members.map(m=>m.id)),['local/a']);
 assert.equal(pickStart([],none).member,null)
});
test('the default computer is waited for, and becomes the choice when it answers',()=>{
 const before=startMembers({members:[pc]},null,'mac',true);
 const first=pickStart(before,none);
 assert.equal(first.member.pending,true);assert.equal(first.root,null);
 const after=startMembers({members:[pc,mac]},null,'mac',false);
 assert.equal(pickStart(after,{member:first.member.id,repo:null}).member.id,'mac/b')
});
test('a chosen computer or repository that disappears is never replaced',()=>{
 const members=startMembers({members:[pc]});
 assert.deepEqual(plain(pickStart(members,{member:'mac/b',repo:'t1'})),{member:null,root:null});
 assert.deepEqual(plain(pickStart(members,{member:'pending/mac',repo:null})),{member:null,root:null});
 const lost=pickStart(members,{member:'local/a',repo:'gone'});
 assert.equal(lost.member.id,'local/a');assert.equal(lost.root,null)
});
