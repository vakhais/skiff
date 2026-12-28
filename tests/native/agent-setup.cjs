'use strict';
// Opt-in TOOLS smoke. Real pinned packages, a disposable CLI home, no login or turn.
// Run with SKIFF_TEST_PROVIDER_SETUP=1 and captures.cjs <fresh directory> agent-setup.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
function environment(base){
 assert.equal(process.platform,'win32');
 assert.equal(process.env.SKIFF_TEST_PROVIDER_SETUP,'1');
 const home=path.join(base,'user'),local=path.join(home,'AppData','Local'),roam=path.join(home,'AppData','Roaming');
 for(const d of [local,roam,path.join(home,'.codex'),path.join(home,'.claude')])fs.mkdirSync(d,{recursive:true});
 const dir=exe=>path.dirname(execFileSync('where.exe',[exe],{encoding:'utf8',windowsHide:true}).split(/\r?\n/)[0]);
 const system=path.join(process.env.SystemRoot,'System32');
 const search=[dir('git.exe'),system,path.join(system,'WindowsPowerShell','v1.0'),process.env.SystemRoot];
 const clear=Object.fromEntries(Object.keys(process.env).filter(k=>/^(CLAUDE|ANTHROPIC|OPENAI|CODEX|AGY|NODE_OPTIONS|NODE_PATH)/i.test(k)).map(k=>[k,undefined]));
 // Replace the actual spelling of Path so Node never passes a duplicate key.
 for(const k of Object.keys(process.env))if(/^path$/i.test(k))clear[k]=search.join(path.delimiter);
 return {...clear,COMPUTERNAME:'Test PC',SKIFF_REAL_PROVIDERS:'1',LOCALAPPDATA:local,APPDATA:roam,USERPROFILE:home,HOME:home,
  CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude')}
}

async function exercise({page,resize,capture,widths}){
 page.setDefaultTimeout(4500);
 const errors=[];
 page.on('pageerror',err=>errors.push(err.message));
 const btn=go=>page.locator('.settingsPage [data-go="'+go+'"]');
 const rows=()=>page.locator('.settingsPage .agentLine');
 const draft=await page.evaluate(()=>cur().draft);
 await resize(1366,820);
 await page.evaluate(async()=>{await loadProviders('settings');newChat.open(newChat.suggested())});
 const text='이어서 작성할 메시지';
 await page.locator('#newChatText').fill(text);
 await page.locator('[data-go="newChat:agents"]').click();
 await page.locator('.skiffMenu button').filter({hasText:'Codex'}).filter({hasText:'설정 열기'}).click();
 await btn('agentSetup:codex').waitFor();
 await btn('agentSetup:claude').waitFor();
 assert.equal(await btn('agentSetup:codex').textContent(),'CLI 설치');
 assert.equal(await btn('agentSetup:claude').textContent(),'CLI 설치');
 await btn('agentMore:codex').click();
 await page.locator('.skiffMenu [data-go="agentAuth:codex"]').click();
 await page.evaluate(()=>providerScan);
 assert.equal(await rows().count(),3);
 for(const [w,h] of [...widths,[390,844]]){
  await resize(w,h);
  const fit=await rows().evaluateAll(nodes=>nodes.every(row=>row.scrollWidth<=row.clientWidth+1&&
   [...row.querySelectorAll('button')].every(b=>b.getBoundingClientRect().right<=innerWidth+1)));
  assert.ok(fit,'row clipped at '+w);
  await capture('setup-'+w)
 }
 await resize(1366,820);
 for(const id of ['codex','claude']){
  await btn('agentSetup:'+id).focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(id=>!setupState.get(id)?.busy,id,{timeout:100000});
  const ready=await page.evaluate(id=>providerOf({provider:id}).ready,id);
  if(!ready)throw Error(id+' setup failed: '+await page.locator('.agentLine[data-provider="'+id+'"] small').first().textContent());
  await btn('agentLogin:'+id).waitFor();
  assert.equal(await btn('agentSetup:'+id).count(),0);
  assert.equal(await page.evaluate(()=>document.activeElement.closest('.agentLine')?.dataset.provider),id);
  assert.ok(await page.evaluate(id=>agentChoices().includes('agentNew:'+id)&&!agentChoices().split('agentNew:'+id)[1].split('>')[0].includes('disabled'),id));
 }
 await capture('setup-ready');
 await page.evaluate(()=>leaveSettings());
 assert.equal(await page.locator('#newChatText').inputValue(),text);
 await page.locator('[data-go="newChat:agents"]').click();
 const choice=page.locator('.skiffMenu button').filter({hasText:'Claude Code'});
 assert.doesNotMatch(await choice.textContent(),/설정 열기/);
 await choice.click();
 assert.equal(await page.evaluate(()=>newChat.view().provider),'claude');
 assert.equal(await page.locator('#newChatText').inputValue(),text);
 await page.evaluate(()=>newChat.leave());
 assert.equal(await page.evaluate(()=>cur().draft),draft);
 assert.deepEqual(errors,[]);
 console.log('agent setup, empty CLI homes, install, login actions, provider choices, keyboard and draft passed')
}
module.exports={environment,exercise};
