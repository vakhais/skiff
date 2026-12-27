'use strict';
// Exercise the real local daemon without credentials or any model turns.
const {fixture}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {once}=require('node:events'),assert=require('node:assert/strict');
const win=process.platform==='win32';

async function run(){
 const x=fixture({daemonOnlyFrom:path.resolve(process.env.CARGO_TARGET_DIR||'src-tauri/target','debug')});
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^SKIFF_/i.test(k)));
 const home=path.join(x.base,'home'),repo=path.join(x.base,'repo'),other=path.join(x.base,'other');
 const marker=path.join(x.base,'unexpected'),registry=path.join(x.base,'registry.json');
 const link=path.join(repo,'.agents','skills','redirected');
 const put=(dir,name,data)=>{
  const file=path.join(dir,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,data);
 };
 const secret='private-fixture-value';
 const stdio={command:process.execPath,args:['-e','require("node:fs").writeFileSync(process.argv[1],"started")',marker],env:{TOKEN:secret}};
 let child,channel,linked=false;
 try{
  Object.assign(env,{USERPROFILE:home,HOME:home,CODEX_HOME:path.join(home,'.codex'),CLAUDE_CONFIG_DIR:path.join(home,'.claude')});
  put(home,'.codex/config.toml','[mcp_servers.same]\ncommand="example"\nenabled=false\n');
  put(home,'.claude/.claude.json',JSON.stringify({projects:{
   [repo.replaceAll('\\','/')]:{mcpServers:{same:stdio}},
   [other]:{mcpServers:{[secret]:stdio}}
  }}));
  put(home,'.gemini/config/mcp_config.json',JSON.stringify({mcpServers:{same:{serverUrl:'https://example.invalid/'+secret}}}));
  put(repo,'.mcp.json',JSON.stringify({mcpServers:{same:stdio}}));
  put(repo,'.agents/skills/review/SKILL.md',secret);
  put(other,'SKILL.md',secret);
  fs.symlinkSync(other,link,win?'junction':'dir');linked=true;
  x.register([repo]);
  const [project]=Object.keys(JSON.parse(fs.readFileSync(registry,'utf8')).projects);
  child=spawn(path.join(x.base,'bin',win?'skiffd.exe':'skiffd'),[registry],{env,cwd:x.base,stdio:'ignore',windowsHide:true});
  await once(child,'spawn');
  channel=await connect(x.base,child.pid,{daemon:child});
  const read=args=>channel.cmd('agentInventory',args);
  const user=await read({});
  assert.equal(user.mcp.length,2);
  assert.equal(user.skills.length,0);
  assert.equal(user.mcp.filter(i=>i.disabled).length,1);
  await assert.rejects(read({project:other}),/local command failed/);
  const data=await read({project});
  assert.equal(data.mcp.length,4);
  assert.ok(data.mcp.every(i=>i.name==='same'));
  assert.equal(new Set(data.mcp.map(i=>i.source)).size,4);
  assert.equal(data.skills.length,1);
  assert.equal(data.skills[0].name,'review');
  assert.ok(data.warnings.some(([scope,,kind])=>scope==='project'&&kind==='link'));
  for(const value of [user,data,channel.events]){
   const json=JSON.stringify(value);
   assert.ok(!json.includes(secret)&&!json.includes(path.basename(x.base))&&!json.includes('example.invalid'));
  }
  // A rescan must reflect edits, not reuse a cached result from the previous scope.
  put(repo,'.mcp.json','{');
  const bad=await read({project});
  assert.equal(bad.mcp.length,3);
  assert.ok(bad.warnings.some(([scope,,kind])=>scope==='project'&&kind==='parse'));
  assert.deepEqual(await read({}),user);
  assert.equal(fs.existsSync(marker),false);
  assert.equal(fs.readFileSync(path.join(repo,'.mcp.json'),'utf8'),'{');
  assert.equal(fs.readFileSync(path.join(repo,'.agents/skills/review/SKILL.md'),'utf8'),secret);
  console.log('Local MCP and skill inventory passed (scope, links, redaction, refresh, no launch)');
 }finally{
  channel?.socket.close();
  if(child?.pid&&child.exitCode===null&&child.signalCode===null){
   const exited=once(child,'exit');child.kill();await exited
  }
  if(linked)fs.unlinkSync(link);
  await x.cleanup()
 }
}
run().catch(err=>{console.error(err.message,err.stack?.split('\n').find(s=>s.includes('inventory.cjs')));process.exitCode=1});
