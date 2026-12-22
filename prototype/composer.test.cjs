'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');

const context=vm.createContext({TextEncoder});
for(const file of ['live-queue.js','composer.js'])
 vm.runInContext(fs.readFileSync(path.join(__dirname,file),'utf8'),context);
const payload=context.pairedTurnPayload;
const room={rows:[],browserAccess:true,imageScope:'scope-a',start:5,browserGeneration:103,
 composer:{rev:'rev1',mode:4,model:'host'},root:'untrusted',model:'viewer',prior:'private'};
const image={scope:'scope-a',start:5,items:[
 {connection:'test',revision:2,jpeg:'sample',confirmed:true,raw:'private'}
]};

test('paired text uses a revision, never caller-selected execution settings',()=>{
 const send=payload(room,'  hello  ');
 assert.deepEqual({...send},{op:'turn',prompt:'hello',composerRevision:'rev1'});
 assert.equal(payload(room,'hello',null,{prompt:'hello',id:'retry'}).id,'retry');
 assert.equal(payload(room,'edit',null,{prompt:'hello',id:'retry'}).id,undefined);
 assert.equal(payload({...room,composer:null},'hello').composerRevision,undefined);
 assert.equal(payload(room,'    '),undefined);
 assert.throws(()=>payload(room,'한'.repeat(22000)),/64KB/);
 for(const field of ['run','offline','setting'])assert.equal(payload({...room,[field]:true},'hello'),undefined);
 for(const field of ['limited','blocked','worktree'])assert.throws(()=>payload({...room,[field]:true},'hello'),/실행 컴퓨터/);
});

test('image-only paired turns use the local fallback and preserve the browser grant',()=>{
 const send=payload(room,'',image);
 assert.equal(send.prompt,vm.runInContext("turnText({draft:'',refs:[{}]})",context));
 assert.equal(send.browserGeneration,103);
 assert.deepEqual({...send.screens[0]},{connection:'test',revision:2,jpeg:'sample',confirmed:true});
 assert.equal(payload(room,'',image,{id:'retry',prompt:send.prompt}).id,'retry');
 for(const changed of [{imageScope:'scope-b'},{start:6},{browserAccess:false},{loadingImages:true}])
  assert.throws(()=>payload({...room,...changed},'hello',image),/첨부/);
});
