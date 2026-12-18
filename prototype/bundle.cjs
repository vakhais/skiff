'use strict';
// Build a portable offline HTML from the same source used by index.html.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const read = name => fs.readFileSync(path.join(__dirname, name),'utf8').replace(/\r\n/g,'\n');
const scripts = [];
const html = read('index.html')
  .replace('</body>',process.argv.includes('--smoke')?'<script src="native-smoke.js"></script></body>':'</body>')
  .replace('href="sail.svg"', () => 'href="data:image/svg+xml;base64,' + Buffer.from(read('sail.svg')).toString('base64') + '"')
  .replace('<link rel="stylesheet" href="style.css">', () => '<style>\n' + read('style.css')
    .replace('url("aurora.svg")', () => 'url("data:image/svg+xml;base64,' + Buffer.from(read('aurora.svg')).toString('base64') + '")') + '</style>')
  .replace(/<script src="([^"]+)"><\/script>/g, (_,file) => {
    let code = read(file);
    if(process.argv.includes('--smoke')){
      code=code.replace('skiff-demo-v1','skiff-smoke-v2');
      // Reset only the smoke fixture, once in the parent before data.js loads.
      if(file==='data.js')code=`'use strict';
      if(window.__TAURI__.window.getCurrentWindow().label==='main'){
        for(const k of Object.keys(localStorage)){
          if(k==='skiff-smoke-v2'||k.startsWith('skiff-smoke-v2.'))localStorage.removeItem(k)
        }
      }\n`+code;
      if(file==='native-smoke.js'&&process.env.SKIFF_LIVE_TEST==='1'){
        code=code.replace('const liveTest=false','const liveTest=true');
      }
    }
    scripts.push("'sha256-" + createHash('sha256').update(code).digest('base64') + "'");
    return '<script>' + code + '</script>';
  })
  .replace("script-src 'self'", 'script-src ' + scripts.join(' '))
  .replace('</head>', () => '<!--\n' + read('LICENSE-lucide.txt') + '\n-->\n</head>');
if(!process.argv.includes('--smoke'))fs.writeFileSync(path.join(__dirname,'..','Skiff.html'),html);
const dist=path.join(__dirname,'..','desktop-dist');
fs.mkdirSync(dist,{recursive:true});
fs.writeFileSync(path.join(dist,'index.html'),html.replace("connect-src 'none'","connect-src 'self' ipc: http://ipc.localhost"));
