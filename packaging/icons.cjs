'use strict';
// Regeneration only. The application and its bundle have no npm dependency.
// Use @resvg/resvg-js 2.6.2 from an external NODE_PATH.
const fs=require('node:fs'),path=require('node:path');
const {Resvg}=require('@resvg/resvg-js');
const svg=fs.readFileSync(path.resolve(__dirname,'../prototype/marks/skiff.svg'),'utf8');
const write=(name,data)=>fs.writeFileSync(path.resolve(__dirname,'../src-tauri/icons',name),data);
const render=(width,source=svg)=>new Resvg(source,{fitTo:{mode:'width',value:width}}).render().asPng();
write('icon.png',render(1024));
// Keep the visible tile within the macOS Dock grid.
write('mac.png',render(1024,svg.replace('0 0 480 480','-56 -56 592 592')));
const sizes=[16,20,24,32,40,48,64,96,128,256];
const table=Buffer.alloc(6+16*sizes.length);
table.writeUInt16LE(1,2);
table.writeUInt16LE(sizes.length,4);
let offset=table.length;
const images=sizes.map((size,i)=>{
 const png=render(size),at=6+16*i;
 table[at]=table[at+1]=size%256;
 table.writeUInt16LE(1,at+4);
 table.writeUInt16LE(32,at+6);
 table.writeUInt32LE(png.length,at+8);
 table.writeUInt32LE(offset,at+12);
 offset+=png.length;
 return png
});
write('icon.ico',Buffer.concat([table,...images]));
