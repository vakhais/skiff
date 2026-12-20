import Fastify from 'fastify'
import {randomUUID} from 'node:crypto'
import {transaction} from './postgres.mjs'

const demo = {name:'한지우',email:'demo@example.invalid',team:'프로덕트'}
const states=['todo','doing','done']
function invalid(message,statusCode=400){throw Object.assign(Error(message),{statusCode})}
const field=(input,max,label)=>{
  const v=typeof input==='string'?input.trim():''
  if(!v||v.length>max)invalid(label+' 항목에 1~'+max+'자를 입력하세요.')
  return v
}
const idOf=req=>{
  const id=Number(req.params.id)
  if(!Number.isSafeInteger(id)||id<1||id>2147483647)invalid('올바른 번호가 필요합니다.')
  return id
}
const pageOf=req=>Math.max(1,Math.min(100000,Number.parseInt(req.query.page,10)||1))
const queryOf=req=>'%'+String(req.query.q||'').trim().slice(0,100).replace(/[\\_%]/g,'\\$&')+'%'

export function validate(resource,data={}){
  if(resource==='members'){
    const name=field(data.name,60,'이름'),email=field(data.email,120,'이메일').toLowerCase()
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))invalid('이메일 주소를 확인하세요.')
    return [name,email,field(data.team,40,'팀')]
  }
  if(resource==='posts')return [field(data.title,100,'제목'),field(data.body,4000,'내용')]
  if(!states.includes(data.state))invalid('업무 상태를 확인하세요.')
  return [field(data.title,100,'업무명'),data.state]
}

export function api(pool,identity){
  const app=Fastify({bodyLimit:32768,requestTimeout:10000})
  const rows=async (sql,args)=> (await pool.query(sql,args)).rows
  const sessions=new Map()
  const cookie='skiff_lab_'+identity.instance.slice(0,8)
  const session=req=>req.headers.cookie?.split(/;\s*/).find(part=>part.startsWith(cookie+'='))?.slice(cookie.length+1)
  app.setErrorHandler((e,req,res)=>{
    if(e.code==='23505')return res.code(409).send({message:'이미 등록된 이메일입니다.'})
    const status=e.statusCode||500
    res.code(status).send({message:status>=500?'요청을 처리하지 못했어요. Lab 서비스 로그를 확인하세요.':e.message})
    if(status>=500)console.error(new Date().toISOString(),req.routeOptions.url,e.message)
  })
  app.addHook('onRequest',async(req,res)=>{
    const route=req.routeOptions.url
    res.header('cache-control','no-store')
    if(['POST','PATCH','PUT'].includes(req.method)&&!req.headers['content-type']?.startsWith('application/json'))invalid('JSON 형식으로 보내세요.',415)
    if(route==='/api/login'||route==='/api/health')return
    const expires=sessions.get(session(req))
    if(!expires||expires<Date.now())return res.code(401).send({message:'테스트 계정으로 로그인하세요.'})
  })
  app.addHook('onResponse',async(req,res)=>{
    const route=req.routeOptions.url
    if(!route||route==='/api/logs'||route==='/api/health')return
    await rows('INSERT INTO requests(method,route,status,elapsed) VALUES ($1,$2,$3,$4)',[req.method,route,res.statusCode,res.elapsedTime])
  })
  app.get('/api/health',async()=>{
    await rows('SELECT 1 FROM lab_instance')
    return {ok:true,...identity}
  })
  app.post('/api/login',async(req,res)=>{
    if(req.body?.email!==demo.email)invalid('테스트 계정의 이메일을 확인하세요.',401)
    const key=randomUUID()
    for(const [k,expires] of sessions)if(expires<Date.now())sessions.delete(k)
    if(sessions.size>=64)sessions.delete(sessions.keys().next().value)
    sessions.set(key,Date.now()+86400000)
    res.header('set-cookie',cookie+'='+key+'; HttpOnly; SameSite=Strict; Path=/api')
    return demo
  })
  app.post('/api/logout',async(req,res)=>{
    sessions.delete(session(req))
    res.header('set-cookie',cookie+'=; HttpOnly; SameSite=Strict; Max-Age=0; Path=/api')
    return {ok:true}
  })
  app.get('/api/me',async()=>demo)
  app.get('/api/dashboard',async()=>{
    const [[stats],week,activity,upcoming]=await Promise.all([
      rows(`SELECT (SELECT COUNT(*)::int FROM members) members, COUNT(*)::int tasks,
                 (COUNT(*) FILTER (WHERE state='done'))::int done,
                 (COUNT(*) FILTER (WHERE state='doing'))::int doing,
                 (COUNT(*) FILTER (WHERE state='todo'))::int todo FROM tasks`),
      rows(`WITH dates AS (SELECT current_date - i AS day FROM generate_series(0,6) i),
            counts AS (SELECT updated_at::date AS day, count(*)::int n FROM tasks
                       WHERE state='done' AND updated_at>=current_date-6 GROUP BY 1)
            SELECT to_char(day,'MM.DD') AS day,coalesce(n,0) AS count FROM dates LEFT JOIN counts USING(day) ORDER BY day`),
      rows('SELECT * FROM activity ORDER BY created_at DESC,id DESC LIMIT 6'),
      rows(`SELECT t.id,t.title,t.state,to_char(t.due,'MM.DD') due,m.name FROM tasks t LEFT JOIN members m ON m.id=t.owner_id
            WHERE t.state<>'done' ORDER BY t.due,t.id LIMIT 6`)
    ])
    return {...stats,week,activity,upcoming}
  })
  const models={
    members:{columns:['name','email','team'],label:'회원',filter:'name ILIKE $1 OR email ILIKE $1 OR team ILIKE $1',order:'id DESC'},
    posts:{columns:['title','body'],label:'게시글',filter:'title ILIKE $1 OR body ILIKE $1',order:'updated_at DESC,id DESC'},
    tasks:{columns:['title','state'],label:'업무'},
    logs:{table:'requests',filter:'method ILIKE $1 OR route ILIKE $1 OR status::text ILIKE $1',order:'id DESC'}
  }
  for(const [key,model] of Object.entries(models)){
    // All SQL identifiers are owned by the application. Inputs are positional values.
    const table=model.table||key,path='/api/'+key
    if(model.filter)app.get(path,async req=>{
      const page=pageOf(req),query=queryOf(req),size=10
      const where=' FROM '+table+' WHERE '+model.filter
      const [items,[{total}]]=await Promise.all([
        rows('SELECT *'+where+' ORDER BY '+model.order+' LIMIT $2 OFFSET $3',[query,size,(page-1)*size]),
        rows('SELECT COUNT(*)::int total'+where,[query])
      ])
      return {items,page,total,size}
    })
    if(key==='logs')continue
    const {columns,label}=model
    const mutate=(sql,values,verb)=>transaction(pool,async db=>{
      const result=await db.query(sql+' RETURNING *',values)
      if(!result.rowCount)invalid('이미 삭제된 항목입니다. 목록을 갱신하세요.',404)
      const row=result.rows[0]
      await db.query('INSERT INTO activity(message) VALUES ($1)',[label+' '+verb+' · '+(row.name||row.title)])
      return row
    })
    app.post(path,async (req,res)=>{
      const data=validate(key,req.body||{})
      const added=await mutate(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map((_,i)=>'$'+(i+1)).join(',')})`,data,'등록')
      res.code(201)
      return added
    })
    app.delete(path+'/:id',async req=>mutate('DELETE FROM '+table+' WHERE id=$1',[idOf(req)],'삭제'))
    if(key==='tasks'){
      app.get(path,async req=>{
        const items=await Promise.all(states.map(async state=>{
          const page=pageOf(req),size=12
          const query=[state,queryOf(req)]
          const where=' FROM tasks t WHERE t.state=$1 AND t.title ILIKE $2'
          const [{total}]=await rows('SELECT COUNT(*)::int total'+where,query)
          const list=await rows(`SELECT t.id,t.title,t.state,to_char(t.due,'MM.DD') due,
            (SELECT name FROM members WHERE id=t.owner_id) name ${where} ORDER BY t.updated_at DESC,t.id DESC LIMIT $3 OFFSET $4`,
            [...query,size,(page-1)*size])
          return {state,total,items:list}
        }))
        return {lanes:items,size:12,page:pageOf(req),total:Math.max(...items.map(r=>r.total))}
      })
      app.patch(path+'/:id',async req=>{
        const state=req.body?.state
        if(!states.includes(state))invalid('업무 상태를 확인하세요.')
        return mutate('UPDATE tasks SET state=$1,updated_at=now() WHERE id=$2',[state,idOf(req)],'상태 변경')
      })
    }else{
      app.put(path+'/:id',async req=>{
        const data=validate(key,req.body||{})
        const sets=columns.map((name,i)=>name+'=$'+(i+1))
        if(key==='posts')sets.push('updated_at=now()')
        return mutate(`UPDATE ${table} SET ${sets.join(',')} WHERE id=$${data.length+1}`,[...data,idOf(req)],'수정')
      })
    }
  }
  return app
}
