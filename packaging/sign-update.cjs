// Keep the release key outside Git and build jobs. Sign only tested packages.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const [keyFile,...files]=process.argv.slice(2);
if(!keyFile)throw Error('Provide the private key path outside the checkout');
const pub=path.join(__dirname,'../src-tauri/update.pub');
if(files[0]==='--init'){
 if(fs.existsSync(pub)||fs.existsSync(keyFile))throw Error('Key already exists');
 const pair=crypto.generateKeyPairSync('ed25519');
 fs.writeFileSync(keyFile,pair.privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
 fs.writeFileSync(pub,pair.publicKey.export({format:'jwk'}).x+'\n',{flag:'wx'});
}else{
 const key=crypto.createPrivateKey(fs.readFileSync(keyFile));
 if(!files.length||crypto.createPublicKey(key).export({format:'jwk'}).x!==fs.readFileSync(pub,'utf8').trim())throw Error('Check key and artifacts');
 for(const file of files){
  const name=path.basename(file);
  if(!/^Skiff-\d+\.\d+\.\d+-(windows-x64|macos-arm64)\.zip$/.test(name))throw Error('Unexpected archive name');
  const digest=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const body=Buffer.from('Skiff Update v1\n'+name+'\n'+digest);
  fs.writeFileSync(file+'.sig',crypto.sign(null,body,key).toString('base64')+'\n');
 }
}
