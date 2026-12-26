'use strict';
// Dedicated Lab only. One temporary SELECT-only role, never the Lab owner in Skiff.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {pathToFileURL}=require('node:url'),{randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const {fixture,sleep}=require('./fixture.cjs'),{connect}=require('./host-client.cjs');
const sql="SELECT m.id, count(t.id) AS pending FROM skiff_lab.members m LEFT JOIN skiff_lab.tasks t ON t.owner_id=m.id AND t.state <> 'done' GROUP BY m.id ORDER BY pending DESC,m.id LIMIT 5";
if(process.argv.slice(3).some(v=>v!=='ui'))process.env.SKIFF_REAL_PROVIDERS='1';
async function main(){
 const lab=path.resolve(process.argv[2]),{config,openDatabase,dbStart,dbStop,dbRunning}=await import(pathToFileURL(path.join(lab,'lab.infra/environment.mjs')));
 const c=config(),started=!dbRunning(c),f=fixture(),base=f.base;
 const login='reader_'+randomUUID().replaceAll('-',''),password=randomUUID();
 let admin,client,host,created=false;
 try{
 if(started)await dbStart(c);
 admin=await openDatabase(c);
 await admin.query("CREATE ROLE "+login+" LOGIN PASSWORD '"+password+"'");created=true;
 await admin.query('GRANT USAGE ON SCHEMA skiff_lab TO '+login);
 await admin.query('GRANT SELECT (id,name,team) ON skiff_lab.members TO '+login);
 await admin.query('GRANT SELECT ON skiff_lab.tasks TO '+login);
 const expected=(await admin.query(sql)).rows.map(r=>[String(r.id),String(r.pending)]);
 assert.equal(expected.length,5);
 const repoDir=path.join(base,'lab.front');fs.mkdirSync(repoDir);f.register([repoDir]);
 const registry=path.join(base,'registry.json'),repo=Object.keys(JSON.parse(fs.readFileSync(registry)).projects)[0];
 const pass=path.join(base,'pgpass');
 fs.writeFileSync(pass,'127.0.0.1:'+c.pg+':skiff_lab:'+login+':'+password+'\n',{mode:0o600,flag:'wx'});
 const env={...process.env,PGPASSFILE:pass,SKIFF_DAEMON_TEST:'1',SKIFF_RESTART_TEST:f.id};
 host=cp.spawn(path.join(base,'bin',process.platform==='win32'?'skiffd.exe':'skiffd'),[registry],{env,cwd:base,stdio:'ignore',windowsHide:true});
 client=await connect(base,host.pid);
 const {cmd,owner,events}=client,id=randomUUID();
 const profile={driver:'postgres',address:'127.0.0.1',port:c.pg,login,database:'skiff_lab',environment:'development',name:'Lab PG',repos:[repo],enabled:true,main:true,workers:true,queries:true,overrides:{query:'ask'}};
 await cmd('tools',{op:'save',owner,id,revision:0,profile});
 const query=(text,args={})=>cmd('tools',{op:'postgres',owner,id,revision:1,repo,request:randomUUID(),action:'query',sql:text,confirmed:true,...args});
 const actual=await query(sql);assert.deepEqual(actual.rows,expected);
 assert.ok((await query('',{action:'schema'})).rows.some(r=>r[1]==='tasks'));
 for(const s of ['DELETE FROM skiff_lab.tasks','SELECT 1; SELECT 2','WITH d AS (DELETE FROM skiff_lab.tasks RETURNING id) SELECT * FROM d','SELECT email FROM skiff_lab.members'])await assert.rejects(query(s));
 for(const args of [{confirmed:false},{revision:0},{repo:'missing'}])await assert.rejects(query(sql,args));
 assert.equal((await query('SELECT generate_series(1,201)')).more,true);
 assert.deepEqual((await query("SELECT 1 AS x, NULL AS x, '한글' AS title")).rows,[['1',null,'한글']]);
 const request=randomUUID(),start=Date.now();
 const cancelClient=await connect(base,host.pid);
 try{
 const pending=query('SELECT pg_sleep(6)',{request}).then(()=>false,()=>true);
 await sleep(450);await cancelClient.cmd('tools',{op:'postgres',owner,id,revision:1,repo,request,action:'cancel'});assert.ok(await pending)
 }finally{cancelClient.socket.close()}assert.ok(Date.now()-start<4000,'cancel');
 console.log('SQL, schema, denied mutations/columns, stale grant, limits, NULL, cancel passed',expected);
 for(const provider of process.argv.slice(3).filter(v=>v!=='ui')){
 assert.ok(['codex','claude','antigravity'].includes(provider));
 for(const role of ['main','worker']){
 const session=randomUUID(),run=randomUUID(),seen=new Set();
 const prompt='Only use skiff_connections MCP. Call list_connections, then postgres_schema, then query_postgres exactly once using this exact SQL (ask means invoke and wait for approval): '+sql+'\nReport only the 5 rows as a JSON array of pairs of numbers. No files or shell.';
 const model=provider==='claude'?'haiku':provider==='antigravity'?'gemini-4-neon-high':null;
 await cmd('turn',{run,session,workspace:{session,project:repo,agent:true,toolRole:role,tier:2,plan:false},provider,model,prompt,prior:null});
 let done,consent=0,read=0,schema=0;
 for(let i=0;i<1200&&!done;i++){
 await sleep(120);
 for(const e of events.splice(0)){
 if(e.run!==run)continue;
 const b=e.body,a=b.approval;
 if(a&&!a.status&&!seen.has(a.id)){
 seen.add(a.id);
 const target=a.kind==='tool'&&a.tool==='Skiff · PostgreSQL 조회'&&a.summary.endsWith('\n'+sql)&&consent===0;
 if(target)consent++;
 const allow=target||a.kind==='mcp'&&a.server==='skiff_connections'&&['list_connections','connection_status','postgres_schema','query_postgres'].includes(a.tool);
 console.log(provider,role,a.kind,allow?a.tool:'declined');
 await cmd('answer',{run,id:a.id,decision:allow?'accept':'decline'})
 }
 if(b.toolLookup){assert.equal(b.toolLookup.actor,role);if(b.toolLookup.name==='postgres_schema')schema++;if(b.toolLookup.name==='query_postgres')read++}
 if(b.done)done=b.done
 }
 }
 if(!done){await cmd('cancel',{run});throw Error('timeout')}
 const pairs=done.result?.text?.match(/\d+/g);
 const ok=consent===1&&schema>=1&&read===1&&!done.error&&JSON.stringify(pairs)===JSON.stringify(expected.flat());
 console.log(provider,role,{schema,read,consent,ok,error:!!done.error});if(!ok)process.exitCode=1
 }
 }
 if(process.argv.includes('ui')){
 const checks=process.env.SKIFF_DB_CAPTURES&&process.platform==='win32'?
  await require('./captures.cjs').captureNative(path.resolve(process.env.SKIFF_DB_CAPTURES),'postgres',{fixture:f,pass}):
  await f.phase('postgres',{extra:{PGPASSFILE:pass,SKIFF_TEST_BACKGROUND:'1'},timeout:55000});
 assert.deepEqual(checks.find(e=>e.pairs)?.pairs,expected)
 }
 }finally{
 client?.socket.close();
 if(host?.exitCode===null&&!f.daemonPid())host.kill();
 try{await f.cleanup()}finally{
 try{if(created)await admin.query('DROP OWNED BY '+login+'; DROP ROLE '+login)}finally{
 await admin?.end();if(started)dbStop(c)
 }}
 }
}
main().catch(e=>{console.error(e.stack?.split('\n').slice(0,5).join('\n'));process.exitCode=1})
