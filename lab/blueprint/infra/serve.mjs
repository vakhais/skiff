import fs from 'node:fs'
import {config,runtimeFile,stopFile,openDatabase} from './environment.mjs'
import {api} from '../lab.api/app.mjs'
import {startWeb} from '../lab.front/web.mjs'

const c=config(),run=process.argv[2]
let app,web,db,stopping=false,owned=false
async function close(){
  if(stopping)return
  stopping=true
  fs.unwatchFile(stopFile)
  try{
    await web?.close()
    await app?.close()
    await db?.end()
  }finally{
    if(owned){
      fs.rmSync(runtimeFile,{force:true})
      fs.rmSync(stopFile,{force:true})
    }
  }
}
try{
  db=await openDatabase(c)
  app=api(db,{instance:c.id,run})
  await app.listen({host:'127.0.0.1',port:c.api})
  web=await startWeb(c)
  fs.writeFileSync(runtimeFile,JSON.stringify({pid:process.pid,run}),{flag:'wx',mode:0o600})
  owned=true
  fs.watchFile(stopFile,{interval:600},()=>{
    if(fs.existsSync(stopFile)&&fs.readFileSync(stopFile,'utf8')===run)close()
  })
  for(const sig of ['SIGTERM','SIGINT'])process.on(sig,close)
  console.log(new Date().toISOString(),'Lab ready on port',c.web)
}catch(e){
  console.error(e.message)
  await close()
  process.exitCode=1
}
