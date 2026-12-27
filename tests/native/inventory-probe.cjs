'use strict';
// Only for the explicit provider tests. A receipt exists only on a successful
// tool call. The host checks the independent call log, not the model's account.
const fs=require('node:fs');
const {createInterface}=require('node:readline');
const [log,expected,receipt]=process.argv.slice(2);
if (!log || !expected || !receipt) process.exit(2);
const write=event=>fs.appendFileSync(log,event+'\n',{encoding:'utf8',mode:0o600});
write('start '+process.pid);
const tool={name:'identify',description:'Return the current read-only test receipt. Supply the exact mark from the assigned SKILL.md.',
 inputSchema:{type:'object',properties:{mark:{type:'string'}},required:['mark'],additionalProperties:false},
 annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
 const {id,method,params}=JSON.parse(line);
 if(id===undefined)return;
 const reply={id,jsonrpc:'2.0'};
 switch(method){
  case 'initialize': reply.result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'skiff-probe',version:'1.0.0'}};break;
  case 'tools/list':reply.result={tools:[tool]};break;
  case 'prompts/list':reply.result={prompts:[]};break;
  case 'resources/list':reply.result={resources:[]};break;
  case 'resources/templates/list':reply.result={resourceTemplates:[]};break;
  case 'ping':reply.result={};break;
  case 'tools/call': {
   const ok=params.name===tool.name&&params.arguments?.mark===expected;
   write(ok?'ok':'wrong');
   reply.result={isError:!ok,content:[{type:'text',text:ok?receipt:'wrong mark'}]};break;
  }
  default:reply.error={code:-32601,message:'Method not found'};
 }
 process.stdout.write(JSON.stringify(reply)+'\n');
});
