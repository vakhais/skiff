'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mentionAt,mentionAnchor,mentionCurrent,mentionDraft}=require('./mention.js');
const at=s=>mentionAt(s,s.length);
test('triggers follow the caret, not the last @ in the message',()=>{
 for(const q of ['','app.js','할일','소스/파일.rs','../my-api/search-v2','😀'])assert.deepEqual(at('(@'+q),{from:1,to:q.length+2,query:q});
 const text='😀 @기록 이후 @다른';
 assert.deepEqual(mentionAt(text,6),{from:3,to:6,query:'기록'});
 assert.equal(mentionAt(text,6,7),null);
 for(const s of ['first@example.net','ssh://name@host','\\@문자','@이후 ','@@','@닫힘)','@이후,','@이후\n','@'+'x'.repeat(257)])assert.equal(at(s),null,s)
});
test('inline, escaped, indented, quoted and fenced code do not trigger a picker',()=>{
 for(const s of ['    @foo','\t@foo','\x60 @one','\x60\x60 x \x60 @y','\x60\x60\x60js\n@foo','~~~ts\n@foo','~~~\n~~~ @foo',
  '> \x60\x60\x60\x60\n> \x60\x60\x60\n> @foo','    x @foo'])assert.equal(at(s),null,s);
 for(const s of ['\\\x60 @예','~~~sh\n@code\n~~~\n@예','> \x60x\x60 @예','\x60\x60\x60\n코드\n\x60\x60\x60\x60\n@예'])assert.equal(at(s)?.query,'예',s)
});
test('stale catalog results never modify a different recipient, field, caret or draft',()=>{
 const box={value:'요청 @과거 이후',selectionStart:6,selectionEnd:6},a=mentionAnchor(box,'w1');
 assert.equal(mentionDraft(a,box,'w1'),'요청  이후');
 assert.equal(mentionDraft(a,box,'w2'),null);
 assert.equal(mentionDraft(a,{...box},'w1'),null);
 for(const [key,v] of Object.entries({isConnected:false,selectionStart:1,selectionEnd:2,value:'수정',readOnly:true,disabled:true})){
  const original=box[key];box[key]=v;
  assert.equal(mentionCurrent(a,box,'w1'),false);
  box[key]=original
 }
 box.selectionStart=0;box.selectionEnd=box.value.length;
 assert.equal(mentionAnchor(box,'w1'),null);
 assert.equal(mentionDraft(mentionAnchor(box,'w1',true),box,'w1'),box.value)
});
