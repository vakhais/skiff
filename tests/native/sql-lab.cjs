'use strict';
// Disposable TLS servers for tests/native/sql-matrix.cjs. No existing DB is opened.
// node tests/native/sql-lab.cjs <new directory outside the checkout>
// Optional: set SKIFF_DB_HOST and SKIFF_DB_PEER to this PC's and the Mac's
// Tailscale IPv4 addresses. Only those two source addresses can reach the relay.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const net=require('node:net'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const random=()=>crypto.randomBytes(20).toString('hex');
const dir=path.resolve(process.argv[2]),host=process.env.SKIFF_DB_HOST||'127.0.0.1',peer=process.env.SKIFF_DB_PEER;
const ts=ip=>net.isIPv4(ip)&&ip.startsWith('100.')&&+ip.split('.')[1]>=64&&+ip.split('.')[1]<128;
const containers=[],servers=[],sockets=new Set();
let stop=false,created=false;
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{stop=true});
function run(exe,args,opts={}){
 const r=cp.spawnSync(exe,args,{windowsHide:true,cwd:dir,encoding:'utf8',timeout:60000,...opts});
 if(r.status!==0)throw Error(exe+' '+args[0]+' failed ('+r.status+')');
 return r.stdout.trim()
}
const docker=(...args)=>run('docker',args);
function certs(){
 const ssl=(...args)=>run('openssl',args);
 const save=(name,text)=>fs.writeFileSync(path.join(dir,name),text,{flag:'wx',mode:0o600});
 ssl('req','-x509','-nodes','-newkey','rsa:2048','-keyout','ca.key','-out','ca.pem','-sha256','-days','2','-subj','/CN=Skiff QA CA','-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign');
 ssl('req','-new','-nodes','-newkey','rsa:2048','-keyout','server.key','-out','server.csr','-subj','/CN=localhost');
 save('extensions','basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\nsubjectAltName=DNS:localhost,IP:127.0.0.1,IP:'+host+'\n');
 ssl('x509','-req','-in','server.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-out','server.pem','-days','1','-sha256','-extfile','extensions');
 fs.unlinkSync(path.join(dir,'ca.key'));
 return fs.readFileSync(path.join(dir,'ca.pem'),'utf8')
}
async function relay(port){
 if(host==='127.0.0.1')return port;
 const server=net.createServer(client=>{
  if(![peer,host].includes(client.remoteAddress)){client.destroy();return}
  const backend=net.connect(port,'127.0.0.1');
  for(const s of [client,backend]){
   sockets.add(s);s.setTimeout(30000,()=>s.destroy());
   s.on('error',()=>s.destroy());s.on('close',()=>{sockets.delete(s);(s===client?backend:client).destroy()});
  }
  client.pipe(backend).pipe(client)
 });
 servers.push(server);
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,host,resolve));
 return server.address().port
}
async function start(driver){
 const pg=driver==='postgres',maria=driver==='mariadb',sys=pg?'postgres':'mysql',port=pg?5432:3306;
 const image=pg?'postgres:18-alpine':maria?'mariadb:11.4':'mysql:8.4';
 const name='skiff-db-test-'+driver+'-'+random().slice(0,8);
 const variable=pg?'POSTGRES_PASSWORD':'MYSQL_ROOT_PASSWORD';
 const opts=pg?'postgres -c ssl=on -c ssl_cert_file=/tmp/cert.pem -c ssl_key_file=/tmp/key.pem -c shared_buffers=24MB':
  (maria?'mariadbd':'mysqld')+' --ssl-cert=/tmp/cert.pem --ssl-key=/tmp/key.pem --ssl-ca=/qa/ca.pem --innodb-buffer-pool-size=48M --local-infile=0';
 const id=run('docker',['run','--name',name,'--rm','-d','--memory=640m','--cpus=1.25','--env',variable,
  '-p','127.0.0.1::'+port,'--mount','type=bind,src='+path.join(dir,'tls')+',dst=/qa,readonly','--entrypoint','sh',image,'-ec',
  'cp /qa/server.pem /tmp/cert.pem; cp /qa/server.key /tmp/key.pem; chmod 600 /tmp/key.pem; chown '+sys+' /tmp/key.pem /tmp/cert.pem; exec docker-entrypoint.sh '+opts],
  {env:{...process.env,[variable]:random()}});
 assert.match(id,/^[a-f0-9]{64}$/);containers.push(id);
 const login='reader',database='skiff_test',password=random(),marker=random().slice(0,12);
 const sql=(statement,db=false)=>{
  const cmd=pg?['-u','postgres',id,'psql','-XAt','-v','ON_ERROR_STOP=1','-d',db?database:'postgres']:[id,'sh','-ec',
   'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" '+(maria?'mariadb':'mysql')+' -u root -BN --default-character-set=utf8mb4 --protocol=socket '+(db?database:'')];
  return run('docker',['exec','-i',...cmd],{input:statement})
 };
 let ready=false;
 for(let i=0;i<90&&!stop;i++){
  await sleep(900);
  try{
   // The entrypoint initially starts a private bootstrap server.
   const comm=docker('exec',id,'cat','/proc/1/comm');
   if(!['mysqld','mariadbd','postgres'].includes(comm))continue;
   if(sql('SELECT 1;')==='1'){ready=true;break}
  }catch{}
 }
 if(!ready)throw Error(driver+' did not start');
 sql('CREATE DATABASE '+database+';');
 const data=Array.from({length:215},(_,i)=>'('+(i+1)+",'검증 "+(i+1)+"','"+(i===0?marker:'sample')+"',NULL)").join(',');
 const cols=Array.from({length:211},(_,i)=>'field_'+i+' INT').join(',');
 sql("CREATE TABLE zz_schema_page("+cols+"); CREATE TABLE qa_records(id INT PRIMARY KEY,label VARCHAR(60),marker VARCHAR(16),note VARCHAR(60));"+
  "INSERT INTO qa_records VALUES "+data+";"+
  (pg?"CREATE ROLE reader LOGIN PASSWORD '"+password+"'; GRANT USAGE ON SCHEMA public TO reader; GRANT SELECT ON qa_records,zz_schema_page TO reader;":
      "CREATE USER 'reader'@'%' IDENTIFIED BY '"+password+"' REQUIRE SSL; GRANT SELECT ON skiff_test.* TO 'reader'@'%';"),true);
 const local=Number(docker('port',id,''+port+'/tcp').split(':').at(-1));
 const external=await relay(local);
 console.log(driver+' ready, rows=215, TLS');
 return {driver,login,database,password,marker,port:external,localPort:local,address:host}
}
async function main(){
 assert.ok(host==='127.0.0.1'||(ts(host)&&ts(peer)),'Specify a private Tailscale pair, or use loopback');
 const root=fs.realpathSync(path.join(__dirname,'..','..'));
 assert.ok(!dir.startsWith(root+path.sep)&&!fs.existsSync(dir));
 fs.mkdirSync(dir,{mode:0o700});created=true;
 const caPem=certs(),profiles=[];
 fs.mkdirSync(path.join(dir,'tls'),{mode:0o700});
 for(const name of ['server.pem','server.key','ca.pem'])fs.renameSync(path.join(dir,name),path.join(dir,'tls',name));
 for(const driver of ['postgres','mysql','mariadb'])profiles.push(await start(driver));
 fs.writeFileSync(path.join(dir,'fixture.json'),JSON.stringify({caPem,profiles}),{mode:0o600,flag:'wx'});
 console.log('Ready. Create a STOP file in the fixture directory to clean up.');
 const until=Date.now()+6*3600000;
 while(!stop&&!fs.existsSync(path.join(dir,'STOP'))&&Date.now()<until)await sleep(500)
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>{
 for(const sock of sockets)sock.destroy();
 for(const server of servers)server.close();
 for(const id of containers){
  try{docker('stop','--time','5',id)}catch{console.error('Check test container '+id.slice(0,12));process.exitCode=1}
 }
 if(created){
  for(const name of ['ca.key','ca.pem','ca.srl','server.pem','server.key','server.csr','extensions','fixture.json','STOP'])fs.rmSync(path.join(dir,name),{force:true});
  if(fs.existsSync(path.join(dir,'tls'))){
   for(const name of ['server.pem','server.key','ca.pem'])fs.rmSync(path.join(dir,'tls',name),{force:true});
   fs.rmdirSync(path.join(dir,'tls'));
  }
  fs.rmdirSync(dir);
 }
 console.log('Fixture closed')
})
