'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');
const state={sessions:[{p:0,localId:'api'},{p:0,localId:'web'},{p:0,localId:'docs'},{p:0}],
 repoGroups:[{id:'app',ids:['api','web']}],current:0};
const env=vm.createContext({state,crypto:require('node:crypto'),document:{addEventListener(){}},
 connections:[{DB:['sample'],'서버':['demo'],tables:[0]}],projects:['Example'],tables:['test'],ui:{},cur:()=>state.sessions[state.current]});
const run=s=>vm.runInContext(s,env);
for(const name of ['connections','terminal','database'])run(fs.readFileSync(path.join(__dirname,name+'.js'),'utf8'));
const key=run('toolProject()'),owner=state.toolOwner;
assert.equal(run('resources().DB.length'),0);
state.profiles.push({kind:'DB',id:'test',projects:[key],owner,source:0},
 {kind:'서버',id:'dev',projects:[key],owner},
 {kind:'서버',id:'not-local',projects:[key],owner:'peer'});
assert.equal(run("resources()['서버'].join()"),'dev');
assert.ok(!run("isLinked('서버','not-local')"));
const shell=run('terminalState()'),query=run("dbView('test')");
state.current=1;
assert.equal(run('terminalState()'),shell);
assert.equal(run("dbView('test')"),query);
state.current=2;
assert.notEqual(run('terminalState()'),shell);
assert.equal(run('resources().DB.length'),0);
assert.notEqual(run("dbView('test')"),query);
state.current=3;
assert.equal(run('resources().DB.join()'),'sample');
state.current=0;
assert.equal(run('terminalState()'),shell);
assert.equal(run("dbView('test')"),query);
// A shell of a worker is in its folder: neither its main nor another worker has
// it among its tabs. A connection that goes away does so everywhere.
state.sessions[0].uid='main';
state.sessions.push(...['w1','w2'].map(uid=>({p:0,localId:'api',uid,parentUid:'main'})));
const tabs=[4,5].map(i=>{state.current=i;assert.equal(run('toolProject()'),key);return run('terminalState()')});
assert.equal(new Set([shell,...tabs]).size,3);
state.current=4;
assert.equal(run('terminalState()'),tabs[0]);
assert.equal(tabs[0].tabs[0].root.server,'dev');
run('pruneTerminals(toolProject(),"dev")');
assert.deepEqual([shell,...tabs].map(t=>t.tabs[0].root.server),['local','local','local']);
console.log('Tool scope checks passed');
