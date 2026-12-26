// Only bundled in the isolated queue and real-provider checks. An ordinary
// submit cannot have a correction version. The actual daemon rejects that
// envelope before acceptance, without changing the request or its id.
async function refuseSubmission(s,send,until,check){
 const host=localHost(),command=host.command;
 let sent,unseen=false;
 host.command=async(kind,args,...rest)=>{
  if(kind==='queue'&&args.session===s.uid){
   if(args.action==='submit'&&!sent){
    sent=args;
    return command(kind,{...args,version:1},...rest)
   }
   if(args.action==='status'&&sent&&args.requests.includes(sent.id)){
    const reply=await command(kind,args,...rest);
    unseen=reply.requests.some(x=>x.id===sent.id&&x.state==='unseen');
    return reply
   }
  }
  return command(kind,args,...rest)
 };
 try{
  await send();
  await until(()=>s.queue[0]?.failed,'refusal before acceptance');
  const [item]=pendingItems(s);
  check(unseen&&item.requestId===sent.id&&JSON.stringify(item.out.request)===JSON.stringify(sent.request),'original request stored after refusal');
  return item
 }finally{host.command=command}
}

// Exercise the existing button on success. For a changed scope await its
// handler directly so the absence of a submission is not a timing guess.
async function retrySubmission(s,until,check,hold=false){
 const host=localHost(),command=host.command,[before]=pendingItems(s),attempts=[];
 check(before?.failed,'expected a refused request');
 host.command=(kind,args,...rest)=>{
  if(kind==='queue'&&args.session===s.uid&&args.action==='submit')attempts.push(args);
  return command(kind,args,...rest)
 };
 try{
  const button=$('#pendingQueue [data-go="next"]');
  check(button&&!button.disabled,'retry action');
  if(hold){
   await hostQueue.act(s,'next');
   check(!attempts.length&&JSON.stringify(pendingItems(s)[0])===JSON.stringify(before),'changed settings held');
  }else{
   button.click();
   await until(()=>!s.queue.some(x=>x.requestId===before.requestId),'retry acknowledged');
   const [again]=attempts;
   check(attempts.length===1&&again.id===before.requestId&&JSON.stringify(again.request)===JSON.stringify(before.out.request),'one unchanged retry')
  }
 }finally{host.command=command}
}
