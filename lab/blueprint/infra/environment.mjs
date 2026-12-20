import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'

export const here = path.dirname(fileURLToPath(import.meta.url))
export const home = path.dirname(here)
export const runtime = path.join(home, '.skiff-lab')
const win = process.platform === 'win32'
const configPath = path.join(runtime, 'config.json')
const passwordFile = path.join(runtime, 'pg-pass')
const data = path.join(runtime, 'postgres')
export const runtimeFile = path.join(runtime, 'service.json')
export const stopFile = path.join(runtime, 'stop')
export const password = () => fs.readFileSync(passwordFile,'utf8').trim()
export const pause = ms => new Promise(r => setTimeout(r,ms))
export const read = file => JSON.parse(fs.readFileSync(file,'utf8'))
const invoke = (exe,args,opts={}) => spawnSync(exe,args,{cwd:here,encoding:'utf8',windowsHide:true,timeout:120000,...opts})
export function command(exe,args,opts={}) {
  const r = invoke(exe,args,{stdio:'inherit',...opts})
  if (r.error || r.status !== 0) throw r.error || Error(path.basename(exe)+' 종료 코드 '+r.status)
}
function binary(dir,name) { return path.join(dir,name+(win?'.exe':'')) }
function postgresBin() {
  const pf = path.join(process.env.ProgramFiles || 'C:\\Program Files','PostgreSQL')
  const candidates = [
    process.env.LAB_PG_BIN,
    ...(process.env.PATH||'').split(path.delimiter),
    ...(win && fs.existsSync(pf) ? fs.readdirSync(pf).sort().reverse().map(v=>path.join(pf,v,'bin')) : []),
    ...[18,17,16,15,14].flatMap(v=>['/opt/homebrew/opt/postgresql@'+v+'/bin','/usr/local/opt/postgresql@'+v+'/bin','/usr/lib/postgresql/'+v+'/bin'])
  ]
  return candidates.find(dir=>dir && ['pg_ctl','initdb'].every(name=>fs.existsSync(binary(dir,name))))
}
export async function available(port) {
  await new Promise((resolve,reject)=>{
    const socket = createServer()
    socket.once('error',()=>reject(Error('로컬 포트 '+port+'를 이미 사용 중입니다. 기존 서비스를 확인하세요.')))
    socket.listen(port,'127.0.0.1',()=>socket.close(resolve))
  })
}
export function config(setup=false) {
  if (!fs.existsSync(configPath)) {
    if (!setup) throw Error('먼저 npm run lab:setup을 실행하세요.')
    fs.mkdirSync(runtime,{mode:0o700,recursive:true})
    const docker = process.env.LAB_DB === 'docker' || (!process.env.LAB_DB &&
      invoke('docker',['compose','version'],{timeout:4000}).status===0 &&
      invoke('docker',['info','--format','{{.ServerVersion}}'],{timeout:4000}).status===0)
    const pgBin = !docker && postgresBin()
    if (!docker && !pgBin) throw Error('Docker Compose를 시작하거나 LAB_PG_BIN에 PostgreSQL bin 폴더를 지정하세요.')
    const ports = [process.env.LAB_PORT||5179,process.env.LAB_API_PORT||4317,process.env.LAB_PG_PORT||55439].map(Number)
    if (new Set(ports).size!==3 || ports.some(n=>!Number.isInteger(n)||n<1024||n>65535)) throw Error('Lab 포트 3개를 서로 다르게 설정하세요.')
    const [web,api,pg] = ports
    fs.writeFileSync(passwordFile,randomBytes(24).toString('base64url')+'\n',{mode:0o600,flag:'wx'})
    fs.writeFileSync(configPath,JSON.stringify({id:randomUUID(),web,api,pg,pgBin,docker}),{mode:0o600,flag:'wx'})
  }
  return read(configPath)
}
function compose(c,...args) {
  command('docker',['compose','-p','skiff-lab-'+c.id,'-f','compose.yaml',...args],{
    env:{...process.env,LAB_PG_PORT:String(c.pg)},timeout:300000
  })
}
export function dbRunning(c) {
  if (c.docker) {
    const result = invoke('docker',['compose','-p','skiff-lab-'+c.id,'-f','compose.yaml','ps','--status','running','-q','postgres'],{env:{...process.env,LAB_PG_PORT:String(c.pg)}})
    return result.status===0 && !!result.stdout.trim()
  }
  return fs.existsSync(path.join(data,'PG_VERSION')) && invoke(binary(c.pgBin,'pg_ctl'),['-D',data,'status']).status===0
}
export async function dbStart(c) {
  if (dbRunning(c)) return
  await available(c.pg)
  if (c.docker) return compose(c,'up','-d','--wait','postgres')
  if (!fs.existsSync(path.join(data,'PG_VERSION'))) {
    command(binary(c.pgBin,'initdb'),['-D',data,'-E','UTF8','--locale=C','-U','skiff_lab','-A','scram-sha-256','--pwfile='+passwordFile])
  }
  command(binary(c.pgBin,'pg_ctl'),['-D',data,'-l',path.join(runtime,'postgres.log'),'-o','-h 127.0.0.1 -p '+c.pg+' -c shared_buffers=32MB -c max_connections=25','-w','start'])
}
export function dbStop(c) {
  if (c.docker) return compose(c,'stop','postgres')
  if (dbRunning(c)) command(binary(c.pgBin,'pg_ctl'),['-D',data,'-m','fast','-w','stop'])
}
export async function openDatabase(c,create=false) {
  const {connect} = await import('../lab.api/postgres.mjs')
  if (!dbRunning(c)) throw Error('Lab 전용 PostgreSQL을 시작하세요.')
  if (create && !c.docker) {
    const admin=connect(c,password(),'postgres')
    try {
      const result=await admin.query("SELECT 1 FROM pg_database WHERE datname='skiff_lab'")
      if (!result.rowCount) await admin.query('CREATE DATABASE skiff_lab')
    } finally { await admin.end() }
  }
  const db=connect(c,password())
  try {
    if (create) {
      await db.query('CREATE SCHEMA IF NOT EXISTS skiff_lab')
      await db.query('CREATE TABLE IF NOT EXISTS lab_instance (singleton boolean PRIMARY KEY CHECK(singleton), id uuid NOT NULL)')
      await db.query('INSERT INTO lab_instance VALUES (true,$1) ON CONFLICT DO NOTHING',[c.id])
    }
    const identity=await db.query('SELECT id FROM lab_instance')
    if (identity.rows[0]?.id!==c.id) throw Error('다른 Lab 데이터베이스입니다.')
    return db
  } catch (e) { await db.end(); throw e }
}
export async function migrate(c,reset=false,large=false) {
  const {transaction} = await import('../lab.api/postgres.mjs')
  const db = await openDatabase(c,true)
  try {
    const dir=path.join(home,'lab.db')
    await transaction(db,async client=>{
      await client.query('CREATE TABLE IF NOT EXISTS migrations (file text PRIMARY KEY, applied_at timestamptz DEFAULT now())')
      await client.query('LOCK TABLE migrations IN EXCLUSIVE MODE')
      for (const file of fs.readdirSync(dir).filter(s=>/^\d+-.*\.sql$/.test(s)).sort()) {
        if ((await client.query('SELECT 1 FROM migrations WHERE file=$1',[file])).rowCount) continue
        await client.query(fs.readFileSync(path.join(dir,file),'utf8'))
        await client.query('INSERT INTO migrations(file) VALUES ($1)',[file])
      }
      const fresh = await client.query("INSERT INTO migrations(file) VALUES ('seed.sql') ON CONFLICT DO NOTHING RETURNING file")
      if (reset || fresh.rowCount) {
        const seed=fs.readFileSync(path.join(dir,'seed.sql'),'utf8')
        await client.query(seed.replaceAll(':members',large?'10000':'24').replaceAll(':tasks',large?'100000':'96'))
        console.log(large?'회원 10,000명 · 업무 100,000건':'회원 24명 · 업무 96건')
      }
    })
  } finally { await db.end() }
}
