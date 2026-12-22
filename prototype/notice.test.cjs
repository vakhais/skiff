'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./notice.js'),'utf8');
const {noticeWatch,noticeTypes}=vm.runInNewContext(source.slice(0,source.indexOf('const notices='))+'\n({noticeWatch,noticeTypes})');
const run=(watch,row)=>[...watch([{key:'a',wait:'',count:0,result:null,...row}])].map(e=>e.type);

test('only what happens after the first look is announced, once',()=>{
 const w=noticeWatch();
 assert.deepEqual(run(w,{wait:'승인 대기',count:1}),[]);
 assert.deepEqual(run(w,{}),[]);
 assert.deepEqual(run(w,{wait:'승인 대기',count:1}),['approval']);
 assert.deepEqual(run(w,{wait:'승인 대기',count:1}),[]);
 assert.deepEqual(run(w,{wait:'승인 대기',count:2}),['approval']);
 assert.deepEqual(run(w,{wait:'승인 대기',count:1}),[]);
 assert.deepEqual(run(w,{wait:'질문 대기',count:1}),['question']);
 assert.deepEqual(run(w,{result:'1/completed'}),['done']);
 assert.deepEqual(run(w,{result:'1/completed'}),[]);
 // Planning a new request shows the previous result again for a moment.
 assert.deepEqual([run(w,{teamBusy:true}),run(w,{result:'1/completed'}),run(w,{}),run(w,{result:'2/completed'})],[[],[],[],['done']])
});
test('results are told apart by how the run ended',()=>{
 const after=(busy,end)=>{const w=noticeWatch();run(w,{});run(w,busy);return run(w,{result:'1/x',...end})};
 assert.deepEqual(after({},{failed:true}),['error']);
 assert.deepEqual(after({},{quiet:true}),[],'stopped by the user');
 assert.deepEqual(after({teamBusy:true},{team:'done'}),['team']);
 assert.deepEqual(after({teamBusy:true},{team:'failed'}),['error']);
 assert.deepEqual(after({teamBusy:true},{team:'interrupted'}),[]);
 assert.deepEqual(after({},{team:'done'}),['done'],'a later turn after a finished team')
});
test('defaults follow the notification document',()=>{
 assert.deepEqual(Object.entries(noticeTypes).filter(([,v])=>v[1]).map(([k])=>k),['approval','question','error','team'])
});
