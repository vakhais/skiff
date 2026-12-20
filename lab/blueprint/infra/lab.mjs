import fs from 'node:fs'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {home,here,runtime,config,runtimeFile,stopFile,read,pause,command,available,dbRunning,dbStart,dbStop,openDatabase,migrate} from './environment.mjs'

const action=process.argv[2]
const large=process.argv.includes('--large')
const npm=(repo,...args)=>{
  if (!process.env.npm_execpath) throw Error('npm run lab:'+action+' 명령으로 실행하세요.')
  command(process.execPath,[process.env.npm_execpath,...args],{cwd:path.join(home,'lab.'+repo)})
}
async function service(c){
  if(!fs.existsSync(runtimeFile))return false
  try{
    const entry=read(runtimeFile)
    const r=await fetch('http://127.0.0.1:'+c.web+'/api/health',{signal:AbortSignal.timeout(1800)})
    const data=await r.json()
    return r.ok&&data.instance===c.id&&data.run===entry.run
  }catch{return false}
}
async function stop(){
  if (!fs.existsSync(runtimeFile)) return
  const {run,pid}=read(runtimeFile)
  try{process.kill(pid,0)}catch(e){
    if(e.code!=='ESRCH')throw e
    fs.unlinkSync(runtimeFile)
    return
  }
  // Ask this instance to exit. Never signal an arbitrary PID from a stale file.
  fs.writeFileSync(stopFile,run)
  for(let i=0;i<100;i++){
    if(!fs.existsSync(runtimeFile))return
    await pause(100)
  }
  throw Error('서비스가 응답하지 않습니다. .skiff-lab/service.log를 확인하세요.')
}
async function start(c){
  if(await service(c))return
  if(fs.existsSync(runtimeFile))await stop()
  await available(c.api);await available(c.web)
  const run=randomUUID()
  const log=fs.openSync(path.join(runtime,'service.log'),'a',0o600)
  const task=spawn(process.execPath,[path.join(here,'serve.mjs'),run],{
    cwd:here,detached:true,windowsHide:true,stdio:['ignore',log,log]
  })
  fs.closeSync(log)
  task.unref()
  let error
  task.once('error',e=>{error=e})
  for(let i=0;i<160;i++){
    if(error)throw error
    if(task.exitCode!=null)break
    if(await service(c))return
    await pause(125)
  }
  if(task.exitCode==null)task.kill()
  throw Error('웹 서비스 시작 실패. .skiff-lab/service.log를 확인하세요.')
}
async function main(){
  if(action==='build'){
    npm('front','run','build')
    npm('api','test')
    return
  }
  const c=config(action==='setup')
  const dbWasRunning=dbRunning(c)
  if(action==='status'){
    console.log('PostgreSQL',dbWasRunning?'실행 중':'중지','· 웹/API',await service(c)?'실행 중':'중지')
    console.log('http://127.0.0.1:'+c.web,'· API',c.api,'· PostgreSQL',c.pg,c.docker?'(Docker)':'(전용 클러스터)')
    return
  }
  if(action==='stop'){
    await stop()
    dbStop(c)
    console.log('Skiff Lab 중지 완료')
    return
  }
  if(action==='check'){
    if(!await service(c))throw Error('먼저 npm run lab:start를 실행하세요.')
    const {check}=await import('./check.mjs')
    return check(c)
  }
  if(action==='sql'){
    const db=await openDatabase(c)
    try{
      const text=process.argv.slice(3).join(' ')||fs.readFileSync(path.join(home,'lab.db','workload.sql'),'utf8')
      const conn=await db.connect()
      try{
        await conn.query('BEGIN READ ONLY')
        const result=await conn.query({text,queryMode:'extended'})
        console.table(result.rows.slice(0,100))
        console.log(result.rowCount,'행 · 최대 100행 표시')
      }finally{await conn.query('ROLLBACK');conn.release()}
    }finally{await db.end()}
    return
  }
  if(!['setup','seed','start','reset'].includes(action))throw Error('알 수 없는 명령입니다.')
  if(action==='setup'){
    if(await service(c))throw Error('서비스를 종료한 후 다시 실행하세요.')
    for(const repo of ['api','front'])npm(repo,'ci','--no-fund','--no-audit')
  }
  if(action==='seed'&&large)throw Error('기존 데이터를 교체하려면 npm run lab:reset -- --large를 사용하세요.')
  try{
    await dbStart(c)
    await migrate(c,action==='reset',large)
    if(action==='start'){
      await start(c)
      console.log('Skiff Lab  http://127.0.0.1:'+c.web)
    }
  }finally{
    if(!dbWasRunning&&(action!=='start'||!await service(c)))dbStop(c)
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
