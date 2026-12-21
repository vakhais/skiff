'use strict';
// Disposable, loopback-only password fixture in front of the test Lab.
// No fixture values are read from accounts, environment or disk.
const http=require('node:http'),{randomUUID}=require('node:crypto');
module.exports=async function gate(port){
 const guests=new Map();
 const server=http.createServer((req,res)=>{
  const id=/\bfixture=([a-f0-9-]+)/.exec(req.headers.cookie||'')?.[1];
  const guest=guests.get(id);
  if(guest?.ready){
   const proxy=http.request({host:'127.0.0.1',port,method:req.method,path:req.url,
    headers:{...req.headers,host:'127.0.0.1:'+port,cookie:(req.headers.cookie||'').replace(/fixture=[\w-]+;? ?/,'')}},up=>{
     res.writeHead(up.statusCode,up.headers);up.pipe(res)
   });
   proxy.on('error',()=>{res.statusCode=502;res.end()});
   req.pipe(proxy);return
  }
  const form=(name,message='')=>{
   res.setHeader('Content-Type','text/html;charset=utf-8');res.setHeader('Cache-Control','no-store');
   res.end('<title>Skiff Lab</title><form method="post" action="/gate">'+message+
    '<input type="password" name="value" aria-label="QA password" required autocomplete="off">'+
    '<button type="submit">'+name+'</button></form>')
  };
  if(!guest&&req.url==='/'&&req.method==='GET'){
   const key=randomUUID();guests.set(key,{});
   res.setHeader('set-cookie','fixture='+key+'; HttpOnly; Path=/; SameSite=Strict');
   return form('Register')
  }
  if(!guest||req.method!=='POST'||req.url!=='/gate'){res.writeHead(404);res.end();return}
  let body='';
  req.on('data',b=>{body+=b;if(body.length>2048)req.destroy()});
  req.on('end',()=>{
   const value=new URLSearchParams(body).get('value');
   if(!guest.value&&value?.length>=12){guest.value=value;return form('Verify')}
   if(!guest.value||guest.value!==value){guest.failed=true;return form('Retry','Mismatch')}
   if(!guest.failed){res.writeHead(403);res.end();return}
   delete guest.value;guest.ready=true;
   res.writeHead(303,{location:'/'});res.end()
  })
 });
 await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
 return {port:server.address().port,close(){server.close();server.closeAllConnections();guests.clear()}}
}
