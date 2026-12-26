'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const asar=require('@electron/asar');
const ia32=process.env.PRISM_TARGET_ARCH==='ia32';
const directory=path.resolve(ia32?'.build/installer-ia32/win-ia32-unpacked':'.build/installer/win-unpacked');
assert.ok(fs.existsSync(path.join(directory,'Prism.exe')));
assert.equal(require('../package.json').productName,'Prism');
const archive=path.join(directory,'resources/app.asar');
const entries=asar.listPackage(archive).map(value=>value.replaceAll('\\','/'));
assert.ok(entries.includes('/entry.cjs'));
assert.ok(entries.includes('/web-cache.cjs'));
for(const file of ['close-dialog.cjs','close-dialog-preload.cjs','close-dialog.html','close-dialog.css','settings-menu.cjs','settings-menu-preload.cjs','settings-menu.html','settings-menu.css','settings-menu.js']){
 assert.ok(entries.includes('/'+file),file);
}
assert.ok(entries.includes('/gallery-launch.cjs'));
assert.ok(entries.includes('/pixiv-taskbar.cjs'));
assert.ok(entries.includes('/window-pin.cjs'));
assert.ok(entries.includes('/window-bounds.cjs'));
assert.ok(entries.includes('/refboard-launch.cjs'));
assert.deepEqual(fs.readFileSync(path.join(directory,'resources/pixiv-rounded.ico')),fs.readFileSync('assets/pixiv.ico'));
for(const file of ['/picrand.cjs','/picrand-preload.cjs','/picrand.html','/picrand.css','/picrand.js']){
 assert.ok(!entries.includes(file),file);
}
assert.deepEqual(fs.readFileSync(path.join(directory,'resources/prism-fold-v3.ico')),fs.readFileSync('assets/pixiv.ico'));
const logo=fs.readFileSync('assets/pixiv.png');
assert.deepEqual(asar.extractFile(archive,'assets/pixiv.png'),logo);
assert.deepEqual(fs.readFileSync(path.join(directory,'resources/prism-gallery/icon.png')),logo);
const titlebarHtml=asar.extractFile(archive,'titlebar.html').toString();
assert.match(titlebarHtml,/<title>Prism<\/title>/);
assert.doesNotMatch(titlebarHtml,/class="app-name"|assets\/pixiv\.png/);
const icon=fs.readFileSync('assets/pixiv.ico');
assert.equal(icon.readUInt16LE(4),9);
assert.deepEqual(Array.from({length:9},(_,i)=>icon[6+i*16]||256),[16,20,24,32,40,48,64,128,256]);
const gallery=path.join(directory,'resources','prism-gallery');
for(const file of ['dist/index.html','out/main/index.js','out/main/scan-worker.cjs','out/preload/index.js','node_modules/sharp/package.json','node_modules/koffi/package.json','node_modules/ag-psd/package.json','refboard/RefBoardHost.exe','LICENSE','licenses/sax.txt','licenses/THIRD_PARTY.txt']){
 assert.ok(fs.statSync(path.join(gallery,file)).isFile(),file);
}
assert.ok(!fs.existsSync(path.join(gallery,'node_modules','canvas')));
for(const name of require('./gallery-exclusions.json'))assert.ok(!fs.existsSync(path.join(gallery,'node_modules',name)),name);
for(const file of ['ag-psd/.v8-cache','gifuct-js/demo','ag-psd/src','ag-psd/dist-es']){
 assert.ok(!fs.existsSync(path.join(gallery,'node_modules',file)),file);
}
const assets=fs.readdirSync(path.join(gallery,'dist/assets')).filter(f=>/^index-.*\.(js|css)$/.test(f));
const html=fs.readFileSync(path.join(gallery,'dist/index.html'),'utf8');
for(const file of assets)assert.ok(html.includes(file),'Stale asset: '+file);
const js=fs.readFileSync(path.join(gallery,'dist/assets',assets.find(f=>f.endsWith('.js'))),'utf8');
assert.ok(js.includes(require('../package.json').version));
assert.doesNotMatch(js,/getClipFeaturesByPaths|buildClipIndex|clipIndexStatus|aiSearchEnabled/);
assert.ok(!fs.existsSync(path.join(gallery,'PicRand.exe')));
assert.ok(!fs.existsSync(path.join(gallery,'node_modules','@ffmpeg-installer')));
assert.ok(fs.statSync(path.join(directory,'ffmpeg.dll')).isFile());
assert.ok(fs.statSync(path.join(gallery,'out/main/image-formats.json')).isFile());
assert.ok(!fs.existsSync(path.join(gallery,'node_modules','onnxruntime-node')));
assert.ok(!fs.existsSync(path.join(gallery,'out/main/steam-check.cjs')));
assert.ok(!fs.existsSync(path.join(gallery,'node_modules/steamworks.js')));
assert.ok(entries.includes('/image-downloads.cjs'));
assert.ok(entries.includes('/image-safety.cjs'));
assert.ok(entries.includes('/image-transfer.cjs'));assert.ok(entries.includes('/image-transfer-preload.cjs'));
assert.ok(entries.includes('/pixiv-xmp.cjs')&&entries.includes('/node_modules/sax/lib/sax.js'));
assert.ok(!entries.some(value=>/profile|verification|journal|node_modules\/(?!sax(?:\/|$))|test\//i.test(value)));
const source=asar.extractFile(archive,'shell-main.cjs').toString();
function profile(installed,packaged){
 let result;
 const app={isPackaged:packaged,setName(){},setAppUserModelId(){},commandLine:{appendSwitch(){}},
 getPath:()=>'C:\\Users\\Receiver\\AppData\\Roaming',setPath:(key,value)=>{if(key==='userData')result=value;},
 requestSingleInstanceLock:()=>false,quit(){},on(){}};
 vm.runInNewContext(source,{require:name=>{
  if(name==='electron')return{app};
  if(name==='./pixiv-taskbar.cjs')return{initializeTaskbarIdentity(){}};
  if(name.startsWith('./'))return{};
  if(name==='node:fs')return{existsSync:()=>installed,mkdirSync(){}};
  return require(name);
 },process:{platform:'win32',execPath:'C:\\Program Files\\pixiv\\Prism.exe',resourcesPath:path.join(directory,'resources'),argv:[],env:{}},__dirname:directory});
 return result;
}
assert.equal(profile(true,true),'C:\\Users\\Receiver\\AppData\\Roaming\\pixiv');
assert.equal(profile(false,true),'C:\\Program Files\\pixiv\\data');
assert.equal(profile(false,false),path.join(directory,'.local-profile'));
assert.ok(fs.existsSync(path.join(directory,'resources/installed-mode.json')));
const report={version:require('../package.json').version,archiveEntries:entries,privateDataExcluded:true,installedProfilePerWindowsUser:true,portableProfilePreserved:true,originalImageDownloadIncluded:true,picrandEmbedded:true};
if(ia32){
 for(const file of fs.readdirSync(directory,{recursive:true}).filter(f=>/\.(dll|exe|node)$/i.test(f))){
  const fd=fs.openSync(path.join(directory,file),'r');
  const header=Buffer.alloc(64);
  try{
   fs.readSync(fd,header,0,64,0);
   fs.readSync(fd,header,0,6,header.readUInt32LE(60));
   assert.equal(header.readUInt32LE(0),0x4550,file);
   assert.equal(header.readUInt16LE(4),0x14c,'Expected x86: '+file);
  }finally{fs.closeSync(fd)}
 }
}
fs.writeFileSync(path.join(directory,'../verification.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify(report));
