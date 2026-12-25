'use strict';
const {app,BrowserWindow,session}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:pause}=require('node:timers/promises');
const root=path.resolve(__dirname,'..');
const temp=fs.mkdtempSync(path.join(root,'.build','source-integration-'));
const folder=path.join(temp,'images');
fs.mkdirSync(folder);
for(const name of ['重命名作品.png','ordinary.png'])
 fs.copyFileSync(path.join(root,'assets','pixiv.png'),path.join(folder,name));
let galleryChild;
const childProcess=require('node:child_process');
const spawn=childProcess.spawn;
childProcess.spawn=function(command,args,...rest){
 if(args?.includes('--pixiv-gallery')){
  galleryChild=spawn.call(this,command,[...args,'--remote-debugging-port=0'],...rest);
  return galleryChild;
 }
 return spawn.call(this,command,args,...rest);
};
const read=fs.readFileSync;
const settings=path.join(root,'.shell-smoke-profile','download-directory.json');
fs.readFileSync=function(file,...args){
 if(typeof file==='string'&&path.resolve(file)===settings)return JSON.stringify(folder);
 return read.call(this,file,...args);
};
process.argv.push('--smoke');
const ready=app.whenReady().then(()=>{
 session.fromPartition('persist:pixiv-probe').protocol.handle('https',()=>new Response(
  '<!doctype html><h1>Local Pixiv fixture</h1>',{headers:{'Content-Type':'text/html'}}
 ));
});
require('../shell-main.cjs');
app.setPath('userData',temp);
async function until(check,label,timeout=20000){
 const end=Date.now()+timeout;
 while(Date.now()<end){try{const value=await check();if(value)return value;}catch{} await pause(100);}
 throw new Error(label);
}
async function connect(url){
 const socket=new WebSocket(url);
 await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
 let serial=0;const pending=new Map();
 socket.onmessage=event=>{const msg=JSON.parse(event.data);if(pending.has(msg.id)){pending.get(msg.id)(msg);pending.delete(msg.id);}};
 return {close:()=>socket.close(),evaluate:expression=>new Promise((resolve,reject)=>{
  const id=++serial;
  pending.set(id,msg=>msg.error||msg.result?.exceptionDetails?reject(new Error(JSON.stringify(msg))):resolve(msg.result.result.value));
  socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
 })};
}
let failed=false,renderer;
ready.then(async()=>{
 await require('../pixiv-xmp.cjs').writeSource(path.join(folder,'重命名作品.png'),{id:'900000006',index:0});
 const win=await until(()=>BrowserWindow.getAllWindows()[0],'Main window missing');
 await until(()=>win.contentView.children[0]?.webContents.getURL().startsWith('https://www.pixiv.net/'),'Home missing');
 await win.webContents.executeJavaScript('document.getElementById("settings").click()');
 const menuOverlay=await until(()=>win.contentView.children.find(view=>view.webContents.getURL().endsWith('/settings-menu.html')&&!view.webContents.isLoading()),'Settings menu overlay missing');
 await until(()=>menuOverlay.webContents.executeJavaScript('document.getElementById("scroll")?.dataset.state==="open" && !!document.querySelector(\'.menu-item[data-id="gallery"]\')'),'Gallery menu missing');
 await menuOverlay.webContents.executeJavaScript('document.querySelector(\'.menu-item[data-id="gallery"]\').click()');
 const port=await until(()=>read(path.join(temp,'picrand','DevToolsActivePort'),'utf8').split('\n')[0],'Gallery debug port missing');
 const page=await until(async()=>{
  const list=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  return list.find(p=>p.type==='page'&&p.url.includes('index.html'));
 },'Gallery page missing');
 renderer=await connect(page.webSocketDebuggerUrl);
 const evaluate=renderer.evaluate;
 await until(()=>evaluate('document.querySelector(\'.gallery-item[data-fp$="重命名作品.png"]\')?.click() || !!document.querySelector(".action-grid")'),'Fixture not indexed');
 await evaluate('document.querySelector(\'.gallery-item[data-fp$="重命名作品.png"]\').click()');
 await until(()=>evaluate('document.querySelector(".action-grid")?.textContent.includes("查看源作品")'),'Source button missing in linked gallery');
 await evaluate('Array.from(document.querySelectorAll(".action-grid button")).find(b=>b.textContent.includes("查看源作品")).click()');
 await until(()=>win.contentView.children[0].webContents.getURL()==='https://www.pixiv.net/artworks/900000006','Main window did not navigate');
 await until(()=>win.isFocused(),'Main window did not rise to the foreground above gallery');
 await evaluate('document.querySelector(\'.gallery-item[data-fp$="ordinary.png"]\').click()');
 await until(()=>evaluate('document.querySelector(".metadata-list")?.textContent.includes("ordinary.png")'),'Ordinary image missing');
 assert.equal(await evaluate('document.querySelector(".action-grid").textContent.includes("查看源作品")'),false);
 console.log('Real main-to-gallery source navigation and non-Pixiv visibility passed.');
}).catch(error=>{failed=true;console.error(error);}).finally(async()=>{
 renderer?.close();
 fs.readFileSync=read;
 app.quit();
});
app.on('will-quit',()=>{process.exitCode=failed?1:0;});
