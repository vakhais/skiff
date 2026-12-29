'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const code=require('node:fs').readFileSync(require('node:path').join(__dirname,'update.js'),'utf8');

test('a held installation shows the reason the daemon gave',async()=>{
 const status={},nodes={'#updateInfo':{},'#updateAction':{dataset:{},setAttribute(){}},'#updateHint':{},'#updateStatus':status,'#updateVersion':{},span:{}};
 const ui=vm.runInNewContext(code+'\nappUpdate',{
  desktop:{enabled:true},$:key=>nodes[key],$$:()=>[],volatile:false,rememberProject(){},save(){},
  hostStore:{flush(){}},remoteUI:{flushPending(){}},
  // Tauri rejects with the plain text of a Rust error.
  async sourceApi(_,{action}){if(action==='check')return '1.2.3';if(action==='install')throw '실행 중인 터미널이 있습니다. 터미널을 종료하세요.'}
 });
 await ui.action('check');await ui.action('apply');
 assert.equal(status.textContent,'설치 보류 · 실행 중인 터미널이 있습니다. 터미널을 종료하세요. 원인을 해결한 뒤 다시 설치하세요.')
});
test('update keeps its action node, rejects duplicate requests and retries safely',async()=>{
 const calls=[],button={dataset:{},setAttribute(k,v){this[k]=v}};
 const nodes={'#updateInfo':Object.freeze({}),'#updateAction':button,'#updateHint':{},
  '#updateStatus':{},'#updateVersion':{},span:{}};
 const ui=vm.runInNewContext(code+'\nappUpdate',{
  desktop:{enabled:true},$:key=>nodes[key],$$:()=>[],volatile:false,rememberProject(){},save(){},
  hostStore:{flush(){}},remoteUI:{flushPending(){}},
  async sourceApi(_,p){
   calls.push(p.action);
   if(p.action==='check')return '1.2.3';
   assert.equal(p.target,'1.2.3');
   if(p.action==='prepare'&&calls.length===2)throw Error('signature');
   if(p.action==='install')throw Error('busy')
  }
 });
 await ui.action('check');
 assert.equal(button.dataset.go,'upgrade:apply');
 const first=ui.action('apply');
 assert.equal(button['aria-disabled'],'true');
 await Promise.all([first,ui.action('apply')]);
 assert.deepEqual(calls,['check','prepare']);
 assert.match(nodes['#updateStatus'].textContent,/signature.*다시 확인/);
 assert.equal(button.dataset.go,'upgrade:check');
 await ui.action('check');
 assert.equal(button.dataset.go,'upgrade:apply');
 assert.equal(button['aria-disabled'],'false');
 await ui.action('apply');
 assert.match(nodes['#updateStatus'].textContent,/설치 보류/);
 await ui.action('apply');
 assert.deepEqual(calls.slice(3),['prepare','save','sync','install','save','sync','install']);
});
