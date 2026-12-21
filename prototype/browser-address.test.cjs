'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./browser.js'),'utf8');
const parse=vm.runInNewContext(source.slice(0,source.indexOf('function focusWebAddress'))+'\nwebLocation',{URL});

test('address separates the saved origin from the navigation path',()=>{
 const local=parse(' localhost:5179/tasks?tab=1#result ');
 assert.equal(local.url.origin,'http://localhost:5179');
 assert.equal(local.path,'/tasks?tab=1#result');
 assert.equal(parse('example.org:443').url.origin,'https://example.org');
 assert.equal(parse('[::1]:8080').url.origin,'http://[::1]:8080');
 assert.equal(parse('../home','https://example.org/tasks/1').path,'/home');
});

test('reject credentials, unsupported schemes, invalid ports and ambiguous paths',()=>{
 for(const input of ['','https://user:pass@example.org','javascript:alert(1)','file:///tmp/test',
  'localhost:0','https://example.org//other','//example.org','https://example.org/\\other']){
  assert.throws(()=>parse(input));
 }
});
