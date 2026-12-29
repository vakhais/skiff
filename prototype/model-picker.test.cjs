'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const plain=x=>JSON.parse(JSON.stringify(x));
function ui(){
 const ctx=vm.createContext({dockModelLabel:String,agentModels:{},state:{},providerNames:{},esc:String});
 for(const file of ['model-picker','team'])vm.runInContext(fs.readFileSync(require.resolve('./'+file+'.js'),'utf8'),ctx);
 return ctx
}
test('unknown AGY suffixes are not presented or remembered as reasoning levels',()=>{
 const {shortModel,selectModel}=ui(),s={provider:'antigravity'};
 for(const id of ['gemini-4-carbon-xhigh','claude-sonnet-5-5-xhigh','claude-opus-5-5-xhigh','gemini-pro-high']){
  selectModel(s,id,null);
  assert.equal(s.efforts,undefined);
  assert.equal(shortModel(id,s.provider),id)
 }
 assert.equal(shortModel('gemini-4-neon-xhigh',s.provider),'Neon · 매우 높음')
});
test('default is a separate stop, levels are per model and a provider without capabilities gets no slider',()=>{
 const {modelOptions,selectModel}=ui();
 const list=[{id:'a',name:'Model',efforts:['low','medium','high','high','unknown'],defaultEffort:'medium'},
  {id:'b',efforts:['high','max']},{id:'c'}];
 const s={provider:'codex',agentModel:'a',uid:'main'};
 const select=(id,value)=>selectModel(s,id,value);
 const rows=enabled=>plain(modelOptions(list,s.provider,s.agentModel,s.efforts,s.effort,enabled));
 assert.deepEqual(rows().map(r=>r.levels),[[null,'low','medium','high'],[null,'high','max'],[]]);
 assert.equal(rows()[0].level,null);
 select('a','medium');select('b','high');
 assert.deepEqual(rows().map(r=>r.level),['medium','high',null]);
 assert.deepEqual(rows(false).map(r=>r.levels),[[],[],[]]);
 assert.equal(rows(false)[1].missing,true);
 assert.equal(s.effort,'high');
 select('b',null);
 assert.equal('effort' in s,false);
 assert.deepEqual(plain(s.efforts),{a:'medium'});
 select('a',null);assert.equal('efforts' in s,false)
});
test('AGY uses only the exact ACP ids, remembers a family and never sends effort separately',()=>{
 const {modelOptions,selectModel}=ui(),provider='antigravity',s={provider};
 const list=['high','xhigh','low'].map(level=>({id:'gemini-4-neon-'+level,name:'Neon ('+level+')',variant:{family:'gemini-4-neon',level},default:level==='high'}));
 list.push({id:'custom-high'},{id:'custom-low'});
 selectModel(s,'gemini-4-neon-xhigh',null);
 assert.equal(s.effort,undefined);
 selectModel(s,'custom-high',null);
 const rows=modelOptions(list,provider,s.agentModel,s.efforts);
 assert.equal(rows.length,3);
 assert.equal(rows[0].id,'gemini-4-neon-xhigh');
 assert.deepEqual(plain(rows[0].levels),['low','high','xhigh']);
 assert.equal(rows[0].variants.get('low'),'gemini-4-neon-low');
 assert.equal(rows[1].levels.length,0);
 assert.equal(modelOptions(list,provider,s.agentModel,s.efforts,null,false).length,5)
});
test('explicit instructions, a worker profile and a main selection cannot leak into one another',async()=>{
 const u=ui();
 u.agentModels.claude=[{id:'opus',name:'Opus',efforts:['high','max']},{id:'haiku'}];
 u.agentModels.antigravity=['high','low'].map(level=>({id:'gemini-4-neon-'+level,name:'Neon ('+level+')',variant:{family:'gemini-4-neon',level}}));
 const defaults={provider:'claude',model:'opus',effort:'high'};
 for(const phrase of ['extra high','EXTRA_HIGH','x-high','엑스하이','매우 높음','엑스트라 하이']){
  assert.ok(u.namedEffort(phrase,'xhigh'),phrase);
  assert.equal(u.namedEffort(phrase,'high'),false,phrase)
 }
 assert.equal(u.namedEffort('하이쿠','high'),false);
 assert.deepEqual(plain(await u.resolveWorker({},'코드 확인',defaults)),defaults);
 assert.deepEqual(plain(await u.resolveWorker({},'코드 확인',defaults,{provider:'claude',model:'haiku'})),{provider:'claude',model:'haiku'});
 assert.deepEqual(plain(await u.resolveWorker({effort:'max'},'Opus 최대',defaults)),{...defaults,effort:'max'});
 assert.deepEqual(plain(await u.resolveWorker({provider:'antigravity',model:'neon',effort:'high'},'AGY Neon 높음',defaults)),{provider:'antigravity',model:'gemini-4-neon-high'});
 await assert.rejects(u.resolveWorker({effort:'high'},'Opus 매우 높음',defaults),/요청에 없는/);
 await assert.rejects(u.resolveWorker({effort:'max'},'검토해 줘',defaults),/요청에 없는/);
 await assert.rejects(u.resolveWorker({effort:'xhigh'},'Opus 매우 높음',defaults),/지원하지/);
 assert.equal(defaults.effort,'high')
});
