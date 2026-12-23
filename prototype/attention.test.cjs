'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./attention.js'),'utf8');
const {readMarks,localResult,remoteResult,remoteTeams,nextChat,asksUser}=vm.runInNewContext(
 source.slice(0,source.indexOf('const readKey='))+'\n({readMarks,localResult,remoteResult,remoteTeams,nextChat,asksUser})');
const plain=v=>JSON.parse(JSON.stringify(v));

test('existing conversations start as read and only a run finished elsewhere is unread',()=>{
 const marks=readMarks();
 const row=(result,visible=false)=>[{key:'a',result,visible}];
 assert.equal(marks.observe(row('1/completed')),true);
 assert.equal(marks.unread('a'),false);
 assert.equal(marks.observe(row('1/completed')),false,'unchanged marks are not written again');
 marks.observe(row(null));assert.equal(marks.unread('a'),false);
 marks.observe(row('2/completed'));assert.equal(marks.unread('a'),true);
 marks.observe(row('2/completed',true));assert.equal(marks.unread('a'),false);
 marks.observe(row('2/completed'));assert.equal(marks.unread('a'),false)
});
test('a run watched to the end stays read, one left midway does not',()=>{
 const marks=readMarks();
 marks.observe([{key:'a',result:null,visible:true}]);
 marks.observe([{key:'a',result:'1/completed',visible:true}]);
 assert.equal(marks.unread('a'),false);
 marks.observe([{key:'a',result:null,visible:true}]);
 marks.observe([{key:'a',result:'1/completed',visible:false}]);
 assert.equal(marks.unread('a'),true)
});
test('saved marks find results that arrived while the window was closed',()=>{
 const before=readMarks();
 before.observe([{key:'a',result:null},{key:'b',result:'1/completed'}]);
 const after=readMarks(plain(before.saved()));
 after.observe([{key:'a',result:'1/failed'},{key:'b',result:'1/completed'}]);
 assert.equal(after.unread('a'),true);assert.equal(after.unread('b'),false);
 after.prune(key=>key!=='a');
 assert.equal(after.unread('a'),false);assert.deepEqual(plain(after.saved()),{b:'1/completed'})
});
test('stopping a run is quiet, an interrupted host is not',()=>{
 assert.equal(localResult({run:{id:'1',phase:'running'}}).result,null);
 assert.equal(localResult({run:{id:'1',phase:'completed'}},true).result,null,'team still working');
 assert.equal(localResult({run:{id:'1',phase:'completed'}}).quiet,false);
 assert.equal(localResult({run:{id:'1',phase:'failed'}}).quiet,false);
 assert.equal(localResult({run:{id:'1',phase:'stopped'}}).quiet,true);
 assert.equal(localResult({run:{id:'1',phase:'stopped',interrupted:true}}).quiet,false);
 assert.equal(localResult({}).quiet,true)
});
test('a team that ends unseen is unread, in a new conversation too',()=>{
 const end=team=>{
  const marks=readMarks(),s={run:{id:'1',phase:'idle'}},look=busy=>marks.observe([{key:'a',visible:false,...localResult(s,busy)}]);
  look();s.team={phase:'working'};look(true);s.team=team;look();
  return marks.unread('a')
 };
 assert.equal(end({phase:'done'}),true);
 assert.equal(end({phase:'failed',error:'x'}),true);
 assert.equal(end({phase:'interrupted',error:'병합 보류'}),true);
 assert.equal(end({phase:'interrupted',cancelled:true}),false);
 assert.equal(end(undefined),false)
});
test('a running worker marks its remote conversation as a team',()=>{
 const teams=remoteTeams([{peer:'p',id:'a'},{peer:'p',id:'w',parent:'a',status:'순서 대기'},{peer:'p',id:'v',parent:'b',status:'완료'}]);
 assert.deepEqual([...teams],['p/a'])
});
test('remote catalog status decides between open, finished and quiet',()=>{
 for(const status of ['실행 중','승인 대기','질문 대기','연결 재시도 1/3','순서 대기'])assert.equal(remoteResult({status}).result,null);
 assert.deepEqual(plain(remoteResult({status:'완료',time:'11:24'})),{result:'완료/11:24',quiet:false});
 assert.equal(remoteResult({status:'중단'}).quiet,true);
 assert.equal(remoteResult({}).quiet,true)
});
test('next conversation goes around the list and never reopens the same one',()=>{
 const rows=['a','b','c'].map(key=>({key}));
 assert.equal(nextChat(rows,null).key,'a');
 assert.equal(nextChat(rows,'a').key,'b');
 assert.equal(nextChat(rows,'c').key,'a');
 assert.equal(nextChat([{key:'a'}],'a'),null);
 assert.equal(nextChat([],'a'),null)
});
test('an open worker counts as its main conversation, here and on another computer',()=>{
 const part=source.slice(source.indexOf('function openMain('),source.indexOf('// One row per conversation.'));
 const sessions=[{uid:'main',parent:null},{uid:'worker',parent:0}],rooms=[{peer:'p',id:'r',key:'p/r/0'},{peer:'p',id:'w',parent:'r',key:'p/w/0'}];
 const at=(s,room,open=true)=>vm.runInNewContext(part+'\nopenMain()',{state:{sessions},cur:()=>s,openChat:()=>open?room?.key??s.uid:null,
  remoteUI:{current:()=>room,rooms:()=>rooms,keyOf:r=>r.key}});
 assert.deepEqual([at(sessions[0]),at(sessions[1]),at(sessions[0],rooms[0]),at(sessions[0],rooms[1])],['main','main','p/r/0','p/r/0']);
 assert.equal(at(sessions[0],null,false),null)
});
test('only states that need the user are highlighted',()=>{
 for(const s of ['승인 대기','질문 대기','판단 대기','병합 대기'])assert.equal(asksUser(s),true);
 for(const s of ['대기','순서 대기','선행 작업 대기','실행 중','실패',undefined])assert.equal(asksUser(s),false)
});
