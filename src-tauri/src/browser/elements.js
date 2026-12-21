// Fixed geometry probe, only at snapshot time. No text, selector values,
// field contents, CSS, URL or frame contents leave the page.
(()=>{
 const width=window.innerWidth,height=window.innerHeight;
 const result=[];
 const selectors=[
  'button, a[href], input, select, textarea, [role=button], [role=tab], summary',
  'h1, h2, h3, h4, label, th, td, strong, p, img, video, canvas, svg, [role=img]',
  'article, section, li, nav, fieldset, [role=listitem], [role=row], [role=group]'
 ];
 for(let kind=0;kind<selectors.length;kind++){
  const nodes=document.querySelectorAll(selectors[kind]);
  for(let i=0;i<Math.min(nodes.length,1600)&&result.length<360;i++){
   const node=nodes[i],r=node.getBoundingClientRect();
   if(r.right<=0||r.left>=width||r.top>=height||r.bottom<=0)continue;
   const x=Math.max(0,r.left),y=Math.max(0,r.top),X=Math.min(width,r.right),Y=Math.min(height,r.bottom);
   if(X-x<8||Y-y<8||(X-x)*(Y-y)>.8*width*height)continue;
   if(!node.contains(document.elementFromPoint((X+x)/2,(Y+y)/2)))continue;
   result.push([Math.round(x),Math.round(y),Math.round(X),Math.round(Y),kind])
  }
 }
 return [width,height,result]
})()
