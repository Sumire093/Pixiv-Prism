'use strict';
const {app,BrowserWindow,webContents,session,ipcMain}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:pause}=require('node:timers/promises');
const base=path.join(__dirname,'../.build/stability');
fs.mkdirSync(base,{recursive:true});
const root=fs.mkdtempSync(path.join(base,'shell-'));
const files=require('../electron-builder.config.cjs').files;
for(const name of [...files,'assets/pixiv.ico']){
 if(name.startsWith('!'))continue;
 fs.mkdirSync(path.dirname(path.join(root,name)),{recursive:true});
 fs.copyFileSync(path.join(__dirname,'..',name),path.join(root,name));
}
const stats={requests:0,crashes:[],errors:[],unresponsive:0,resources:[]};
let failNext=true;
function finish(code){
 fs.writeFileSync(path.join(base,process.argv.includes('--offline-only')?'offline.json':'shell.json'),JSON.stringify(stats,null,2));
 console.log(JSON.stringify(stats));app.exit(code);
}
process.on('unhandledRejection',e=>stats.errors.push(String(e)));
process.on('uncaughtException',e=>{stats.errors.push(e.stack);finish(1)});
app.on('render-process-gone',(_,wc,reason)=>stats.crashes.push(reason.reason));
app.on('browser-window-created',(_,win)=>win.on('unresponsive',()=>stats.unresponsive++));
app.commandLine.appendSwitch('proxy-server','http://127.0.0.1:1');
app.whenReady().then(()=>{
 session.fromPartition('persist:pixiv-probe').protocol.handle('https',async request=>{
  stats.requests++;
  if(failNext&&request.url.endsWith('/999000'))return Response.error();
  await pause(10);
  return new Response('<!doctype html><main><h1>Isolated stability test for the pixiv desktop shell</h1><p>'+request.url+'</p></main>',{headers:{'Content-Type':'text/html'}});
 });
});
process.argv.push('--smoke');
require(path.join(root,'shell-main.cjs'));
const windows=()=>BrowserWindow.getAllWindows();
async function wait(fn,label){
 const until=Date.now()+12000;
 while(Date.now()<until){const result=await fn();if(result)return result;await pause(25)}
 throw Error(label);
}
async function run(){
 const win=await wait(()=>windows().find(w=>w.isVisible()),'no window');
 const page=win.contentView.children[0].webContents;
 const bar=js=>win.webContents.executeJavaScript(js);
 const action=id=>bar("document.getElementById('"+id+"').click()");
 const normal=()=>wait(()=>windows().length===1&&win.contentView.children.length===1&&webContents.getAllWebContents().length===2,'orphan views');
 await normal();
 function record(phase){
  stats.resources.push({phase,views:webContents.getAllWebContents().length,windows:windows().length,retryListeners:ipcMain.listenerCount('pixiv-startup:retry'),processes:app.getAppMetrics().length,mainRssMB:Math.round(process.memoryUsage().rss/1048576)});
 }
 record('start');
 const start=Date.now();
 if(!process.argv.includes('--offline-only')){
 for(let i=0;i<80;i++){
  const type=i%2?'users':'artworks',id=String(12300000+i);
  await bar('pixivNavigation.openId("'+type+'","'+id+'")');
  assert.ok(page.getURL().endsWith('/'+type+'/'+id));
 }
 stats.serialNav=80;
 for(let i=0;i<20;i++){
  await action('back');
  await wait(()=>page.getURL().endsWith('/12300078')&&!page.isLoading(),'back failed');
  await action('forward');
  await wait(()=>page.getURL().endsWith('/12300079')&&!page.isLoading(),'forward failed');
 }
 stats.historyPairs=20;
 stats.burstErrors=await bar('Promise.allSettled(Array.from({length:100},(_,i)=>pixivNavigation.openId("artworks",String(88888000+i)))).then(a=>a.filter(r=>r.status==="rejected").length)');
 stats.burstLast=page.getURL();
 await action('home');await wait(()=>page.getURL()==='https://www.pixiv.net/'&&!page.isLoading(),'home');
 stats.navMs=Date.now()-start;
 for(let i=0;i<40;i++){
  await action('pin');
  await wait(()=>win.isAlwaysOnTop()===(i%2===0),'pin failed');
 }
 stats.pin=40;
 record('navigated');
 for(let round=0;round<(process.argv.includes('--long')?24:8);round++){
  await bar('Promise.all(Array.from({length:3},()=>pixivNavigation.go("new-window"))).then(()=>true)');
  await wait(()=>windows().length===4&&windows().every(w=>w.isVisible()),'clone failed');
  for(const other of windows().filter(w=>w!==win))other.close();
  await normal();stats.clones=(round+1)*3;
  if(round%2)record('clone '+stats.clones);
 }
 for(let i=0;i<16;i++){
  for(let n=0;n<5;n++)win.close();
  const modal=await wait(()=>win.contentView.children.map(v=>v.webContents).find(c=>c.getURL().includes('close-dialog.html')&&!c.isLoading()),'no close dialog');
  assert.equal(win.contentView.children.length,2);
  await modal.executeJavaScript("setTimeout(()=>document.querySelector('.modal-cancel').click(),20);true");
  await normal();stats.cancelled=i+1;
 }
 }
 await bar('pixivNavigation.openId("artworks","999000")');
 await pause(6000);
 async function recoveryButton(id){
  const overlay=await wait(()=>win.contentView.children[1]?.webContents,'missing recovery');
  await wait(()=>overlay.executeJavaScript("document.querySelector('#loading-screen.failed') && !document.querySelector('#"+id+"').hidden").catch(()=>false),'missing '+id);
  return overlay;
 }
 const overlay=await recoveryButton('retry');
 const capture=await overlay.capturePage({x:Math.floor(win.getContentSize()[0]/2)-100,y:Math.floor(win.getContentSize()[1]/2)-100,width:200,height:200});
 const raw=capture.toBitmap();
 stats.errorPixels={size:capture.getSize(),uniqueColors:new Set(new Uint32Array(raw.buffer,raw.byteOffset,raw.length/4)).size};
 stats.networkFailure={views:win.contentView.children.length,url:page.getURL(),body:await overlay.executeJavaScript('document.body.innerText')};
 assert.ok(stats.errorPixels.uniqueColors>1);
 failNext=false;
 await overlay.executeJavaScript("document.querySelector('#retry').click()");
 await normal();
 assert.ok(page.getURL().endsWith('/999000'));
 assert.ok(await page.executeJavaScript("document.body.innerText.includes('Isolated stability')"));
 await action('home');
 await wait(()=>page.getURL()==='https://www.pixiv.net/'&&!page.isLoading(),'home after retry');
 failNext=true;
 for(const id of ['previous','home','titlebar']){
  await bar('pixivNavigation.openId("artworks","999000")');
  const recovery=await recoveryButton(id==='titlebar'?'home':id);
  if(id==='titlebar')await action('home');
  else await recovery.executeJavaScript("document.querySelector('#"+id+"').click()");
  await normal();
  await wait(()=>page.getURL()==='https://www.pixiv.net/'&&!page.isLoading(),'no recovery via '+id);
 }
 stats.recovered=true;
 await pause(1200);record('end');
 if(process.argv.includes('--long')){
  await pause(15000);record('idle15s');
  await pause(30000);record('idle45s');
 }
 finish(0);
}
setTimeout(()=>{stats.errors.push('watchdog');finish(1)},120000).unref();
app.whenReady().then(run).catch(e=>{stats.errors.push(e.stack);finish(1)});
