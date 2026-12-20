// Opt-in bootstrap for a trusted local Skiff Lab. Never replace a role or a pgpass file.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {randomBytes} from 'node:crypto'
import {pathToFileURL} from 'node:url'
async function install(){
 if(!process.argv[2])throw Error('Lab 폴더를 지정하세요.')
 const dir=fs.realpathSync(process.argv[2])
 const {config,openDatabase}=await import(pathToFileURL(path.join(dir,'lab.infra/environment.mjs')))
 const c=config()
 if(!Number.isInteger(c.pg)||c.pg<1024||c.pg>65535)throw Error('Lab 포트를 확인하세요.')
 const target=process.env.PGPASSFILE||(process.platform==='win32'?path.join(process.env.APPDATA,'postgresql/pgpass.conf'):path.join(os.homedir(),'.pgpass'))
 if(!path.isAbsolute(target)||fs.existsSync(target))throw Error('기존 pgpass는 변경하지 않습니다. 별도 PGPASSFILE 경로를 지정하세요.')
 const pool=await openDatabase(c)
 try{
  const client=await pool.connect()
  let saved=false
  try{
   const password=randomBytes(24).toString('hex')
   await client.query('BEGIN')
   await client.query("CREATE ROLE skiff_lab_reader LOGIN PASSWORD '"+password+"'")
   await client.query('GRANT USAGE ON SCHEMA skiff_lab TO skiff_lab_reader')
   await client.query('GRANT SELECT (id,name,team,created_at) ON skiff_lab.members TO skiff_lab_reader')
   await client.query('GRANT SELECT ON skiff_lab.tasks,skiff_lab.posts TO skiff_lab_reader')
   await client.query('ALTER ROLE skiff_lab_reader SET search_path=pg_catalog,skiff_lab')
   fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700})
   const fd=fs.openSync(target,'wx',0o600)
   saved=true
   try{fs.writeFileSync(fd,'127.0.0.1:'+c.pg+':skiff_lab:skiff_lab_reader:'+password+'\n')}finally{fs.closeSync(fd)}
   await client.query('COMMIT')
   console.log('127.0.0.1 · '+c.pg+' · skiff_lab · skiff_lab_reader')
  }catch(e){
   await client.query('ROLLBACK').catch(()=>{})
   if(saved)fs.unlinkSync(target)
   throw Error('조회 계정과 pgpass 생성 실패. Lab 실행 상태와 기존 역할을 확인하세요.')
  }finally{client.release()}
 }finally{await pool.end()}
}
install().catch(e=>{console.error(e.message);process.exitCode=1})
