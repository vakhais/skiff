'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const read=f=>fs.readFileSync(require.resolve(f),'utf8');
const source=read('./review.js');
const {reviewPlace,reviewMessage,reviewPairs,patchRows}=vm.runInNewContext(read('./git-model.js')+'\n'+
 source.slice(0,source.indexOf('const reviewView='))+'\n({reviewPlace,reviewMessage,reviewPairs,patchRows})');
const plain=v=>JSON.parse(JSON.stringify(v));
const rows=text=>patchRows(text,false).rows;
const patch='@@ -10,3 +10,4 @@\n a\n-old\n+new\n+x\n b\n';

test('a comment follows its line when lines above it move',()=>{
 const note={side:'b',line:11,code:'new'};
 assert.equal(reviewPlace(note,rows(patch)),3);
 const moved=rows('@@ -1,2 +1,3 @@\n+top\n p\n q\n'+patch.replace('+10,4','+11,4'));
 assert.equal(moved[reviewPlace(note,moved)].b,12)
});
test('the nearest of several equal lines is used, and a lost line is reported',()=>{
 const same=rows('@@ -1,5 +1,5 @@\n }\n x\n }\n y\n }\n');
 assert.equal(same[reviewPlace({side:'b',line:4,code:'}'},same)].b,3);
 assert.equal(same[reviewPlace({side:'b',line:9,code:'}'},same)].b,5);
 assert.equal(reviewPlace({side:'b',line:2,code:'gone'},same),-1)
});
test('a comment on a removed line never moves to the same text that was added',()=>{
 const r=rows('@@ -1,2 +1,2 @@\n-v\n k\n+v\n');
 assert.equal(reviewPlace({side:'a',line:1,code:'v'},r),1);
 assert.equal(reviewPlace({side:'b',line:2,code:'v'},r),3)
});
test('the message names each place and keeps the draft first',()=>{
 const note={repoName:'lab.front',path:'src/a.ts',side:'b',line:13,code:'  const a = 1',text:' 대소문자 구분 없이.\n둘째 줄 '};
 assert.equal(reviewMessage('확인해 줘',[note]),'확인해 줘\n\n변경 검토 의견\n\n- lab.front · src/a.ts 13행\n  > const a = 1\n  대소문자 구분 없이.\n  둘째 줄');
 assert.match(reviewMessage('',[{...note,side:'a',worker:'skiff/w'}]),/^변경 검토 의견\n\n- lab\.front · skiff\/w · src\/a\.ts 이전 13행/)
});
test('code cannot address a repository in team routing',()=>{
 const text=reviewMessage('',[{repoName:'r',path:'a.css',side:'b',line:1,code:'@media (x)',text:'t'},{repoName:'r',path:'b.ts',side:'b',line:1,code:'mail("a@b.c")',text:'t'}]);
 assert.doesNotMatch(text,/@media/);assert.match(text,/a@b\.c/)
});
test('side by side pairs a replaced block and pads the shorter side',()=>{
 assert.deepEqual(plain(reviewPairs(rows(patch))),[[0,0],[1,1],[2,3],[-1,4],[5,5]])
});
