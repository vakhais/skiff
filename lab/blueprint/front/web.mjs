import {createServer} from 'vite'
import {fileURLToPath} from 'node:url'

export async function startWeb({web,api}){
  const server=await createServer({
    root:fileURLToPath(new URL('.',import.meta.url)),
    configFile:false,logLevel:'warn',
    server:{host:'127.0.0.1',port:web,strictPort:true,cors:false,
      fs:{strict:true,allow:[fileURLToPath(new URL('.',import.meta.url))]},
      proxy:{'/api':{target:'http://127.0.0.1:'+api,changeOrigin:true}}}
  })
  return server.listen()
}
