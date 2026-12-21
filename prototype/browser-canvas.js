'use strict';
// Mark a still image of the page. Coordinates are relative to the snapshot,
// not the panel, so resizing or moving a divider never shifts the marks.
const browserCanvas=(()=>{
 const limit=2048;
 async function frame(png,positions,viewport,mime='image/png'){
  const image=new Image();
  image.src='data:'+mime+';base64,'+png;
  await image.decode();
  const scale=Math.min(1,limit/Math.max(image.naturalWidth,image.naturalHeight));
  const base=document.createElement('canvas');
  base.width=Math.max(1,Math.round(image.naturalWidth*scale));
  base.height=Math.max(1,Math.round(image.naturalHeight*scale));
  const c=base.getContext('2d',{alpha:false});
  c.fillStyle='white';c.fillRect(0,0,base.width,base.height);
  c.drawImage(image,0,0,base.width,base.height);
  const [width,height,boxes=[]]=positions||viewport;
  const sized=width>0&&height>0&&Math.abs(base.width*height/(base.height*width)-1)<.02;
  const targets=sized?boxes.filter(([x,y,X,Y,k])=>k<=2&&x<X&&y<Y&&X<=width&&Y<=height)
   .sort((a,b)=>a[4]-b[4]||(a[2]-a[0])*(a[3]-a[1])-(b[2]-b[0])*(b[3]-b[1]))
   .map(([x,y,X,Y])=>[{x:x/width,y:y/height},{x:X/width,y:Y/height}]):[];
  return {base,bitmap:{data:png,mime},viewport:sized?[width,height]:viewport,targets,pen:'pen',ink:ui.ink,strokes:[],history:[],redo:[]}
 }
 function stroke(c,s,hit){
  const [start]=s.points,end=s.points.at(-1);
  const w=c.canvas.width,h=c.canvas.height,x=start.x*w,y=start.y*h,X=end.x*w,Y=end.y*h;
  c.strokeStyle=c.fillStyle=s.color;
  c.lineCap=c.lineJoin='round';
  c.lineWidth=s.width;
  c.beginPath();
  if(s.points.length===1){
   if(hit)return Math.hypot(hit.x*w-x,hit.y*h-y)<=s.width*2.5;
   c.arc(x,y,s.width/2,0,2*Math.PI);c.fill();return
  }
  if(s.tool==='box'||s.tool==='element')c.rect(x,y,X-x,Y-y);
  else if(s.tool==='arrow'){
   const a=Math.atan2(Y-y,X-x),r=Math.min(s.width*5,Math.hypot(Y-y,X-x)*.45);
   c.moveTo(x,y);c.lineTo(X,Y);
   for(const angle of [a+.52,a-.52]){
    c.moveTo(X,Y);c.lineTo(X-r*Math.cos(angle),Y-r*Math.sin(angle))
   }
  }else{
   c.moveTo(x,y);
   for(const p of s.points)c.lineTo(p.x*w,p.y*h)
  }
  if(hit){c.lineWidth=s.width*5;return c.isPointInStroke(hit.x*w,hit.y*h)}
  c.stroke()
 }
 function replace(m,next){
  m.history.push(m.strokes);
  if(m.history.length>80)m.history.shift();
  m.redo=[];m.strokes=next;m.changed?.()
 }
 const target=(m,p)=>m.targets.find(([a,b])=>p.x>=a.x&&p.x<=b.x&&p.y>=a.y&&p.y<=b.y);
 function paint(canvas,m,extra){
  const c=canvas.getContext('2d',{alpha:false});
  c.drawImage(m.base,0,0);
  for(const s of m.strokes)stroke(c,s);
  if(extra)stroke(c,extra)
 }
 function mount(canvas,m,refresh){
  if(!canvas||canvas.width===m.base.width&&canvas.onpointerdown)return;
  canvas.width=m.base.width;canvas.height=m.base.height;
  paint(canvas,m);
  let active;
  const point=e=>{
   const r=canvas.getBoundingClientRect();
   return {x:clamp((e.clientX-r.x)/r.width,0,1),y:clamp((e.clientY-r.y)/r.height,0,1)}
  };
  const line=()=>clamp(3*canvas.width/canvas.getBoundingClientRect().width,2,14);
  canvas.onpointerdown=e=>{
   if(active||e.button!==0||!e.isPrimary||m.saving)return;
   e.preventDefault();canvas.focus({preventScroll:true});
   const p=point(e);
   if(m.pen==='erase'){
    const ctx=canvas.getContext('2d');
    const i=m.strokes.findLastIndex(s=>stroke(ctx,s,p));
    if(i>=0)replace(m,m.strokes.filter((_,j)=>j!==i));
    paint(canvas,m);refresh();return
   }
   if(m.pen==='element'){
    const points=target(m,p);
    if(!points)return toast('선택할 요소가 없어요. 사각형으로 영역을 표시할 수 있어요.');
    replace(m,[...m.strokes,{points,tool:m.pen,color:m.ink,width:line()}]);
    paint(canvas,m);refresh();return
   }
   if(e.isTrusted)canvas.setPointerCapture(e.pointerId);
   active={pointer:e.pointerId,tool:m.pen,color:m.ink,points:[point(e)],
    width:line()};
   paint(canvas,m,active)
  };
  const move=e=>{
   if(!active||e.pointerId!==active.pointer)return;
   const p=point(e),last=active.points.at(-1);
   if(last.x===p.x&&last.y===p.y)return;
   if(active.tool==='pen')active.points.push(p);else active.points[1]=p;
   paint(canvas,m,active)
  };
  canvas.onpointermove=e=>{
   if(m.pen!=='element'||active)return move(e);
   const points=target(m,point(e));
   paint(canvas,m,points&&{points,tool:'element',color:m.ink,width:line()})
  };
  canvas.onpointerleave=()=>{if(m.pen==='element')paint(canvas,m)};
  canvas.onpointerup=e=>{
   if(!active||active.pointer!==e.pointerId)return;
   move(e);replace(m,[...m.strokes,active]);active=null;refresh()
  };
  canvas.onlostpointercapture=canvas.onpointercancel=e=>{
   if(active?.pointer===e.pointerId){active=null;paint(canvas,m)}
  }
 }
 function change(m,action,value){
  if(m.saving)return;
  if(action==='pen')m.pen=value;
  else if(action==='undo'&&m.history.length){m.redo.push(m.strokes);m.strokes=m.history.pop()}
  else if(action==='redo'&&m.redo.length){m.history.push(m.strokes);m.strokes=m.redo.pop()}
  else if(action==='clear'&&m.strokes.length)return replace(m,[]);
  m.changed?.()
 }
 function jpeg(m,limitBytes=1398100){
  // Bound transfer and storage even for a noisy high-DPI page.
  const full=document.createElement('canvas');
  full.width=m.base.width;full.height=m.base.height;
  paint(full,m);
  const small=document.createElement('canvas');
  for(const [scale,q] of [[1,.93],[1,.82],[.8,.8],[.55,.76],[.4,.72]]){
   let canvas=full;
   if(scale<1){
    small.width=Math.max(1,Math.round(full.width*scale));small.height=Math.max(1,Math.round(full.height*scale));
    small.getContext('2d').drawImage(full,0,0,small.width,small.height);canvas=small
   }
   const data=canvas.toDataURL('image/jpeg',q);
   if(data.startsWith('data:image/jpeg;base64,')&&data.length-23<=limitBytes)return data.slice(23)
  }
  throw Error('화면 크기를 줄인 뒤 다시 시도하세요.')
 }
 return {frame,mount,change,jpeg,paint}
})();
