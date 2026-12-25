'use strict';
// Exercise the actual gallery with a controlled backend, never the user's recycle bin.
const {connect,until}=require('./test-gallery.cjs');
const {spawn}=require('node:child_process');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto'),{createServer}=require('node:net');
const {setTimeout:pause}=require('node:timers/promises');
async function run(){
 const parent=await fs.realpath('.build');
 const temp=await fs.mkdtemp(path.join(parent,'recycle-ui-'));
 const folder=path.join(temp,'fixtures'),profile=path.join(temp,'profile');
 const dir=path.join(temp,'app'),exe=path.join(dir,'Prism.exe');
 const pipe='\\\\.\\pipe\\pixiv-recycle-'+randomUUID();
 let child,socket,view,logs='';
 const server=createServer(s=>{socket=s;s.resume()});
 try{
  await fs.cp('.build/installer/win-unpacked',dir,{recursive:true});
  await fs.mkdir(profile);await fs.mkdir(folder);
  const source=await fs.readFile('assets/pixiv.png');
  for(const name of ['fail.png','silent.png','move.png'])await fs.writeFile(path.join(folder,name),source);
  await fs.writeFile(path.join(dir,'resources/prism-gallery/node_modules/trash/index.js'),`
   import fs from 'node:fs/promises';
   import path from 'node:path';
   export default async ([file])=>{
    if(path.dirname(file)!==${JSON.stringify(folder)})throw Error('outside test folder');
    if(file.endsWith('move.png'))return fs.rename(file,file+'.recycled');
    if(file.endsWith('silent.png'))return;
    throw Error('simulated recycle failure');
   }`);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(pipe,resolve)});
  child=spawn(exe,['--pixiv-gallery','--pixiv-lifetime-pipe='+pipe,'--pixiv-folder='+folder,'--user-data-dir='+profile,'--remote-debugging-port=0','--proxy-server=http://127.0.0.1:1'],{cwd:temp,stdio:['ignore','pipe','pipe'],env:{...process.env,LOCALAPPDATA:temp}});
  for(const stream of [child.stderr,child.stdout])stream.on('data',b=>{logs=(logs+b).slice(-3000)});
  const endpoint=await until(async()=>{
   try{const port=(await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];
    return (await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(v=>v.url.endsWith('dist/index.html'))?.webSocketDebuggerUrl;
   }catch{return null}
  },'No gallery');
  view=await connect(endpoint);
  const ev=view.evaluate;
  await until(()=>ev('document.querySelectorAll(".gallery-item").length===3 && !document.getElementById("splash")'),'Gallery loading');
  const id=(await ev('window.picrand.getAllFolders()')).find(f=>f.path===folder).id;
  const count=()=>ev('window.picrand.getImagesCount('+id+')');
  const gesture=(name,type='click',ctrl=false)=>ev('document.querySelector(\'.gallery-item[data-fp$="'+name+'.png"]\').dispatchEvent(new MouseEvent("'+type+'",{bubbles:true,ctrlKey:'+ctrl+',clientX:80,clientY:120,button:'+(type==='click'?0:2)+'}))');
  const click=async sel=>{await until(()=>ev('!!document.querySelector('+JSON.stringify(sel)+')'),'Missing '+sel);await ev('document.querySelector('+JSON.stringify(sel)+').click()')};
  const arg=JSON.stringify(path.join(folder,'fail.png'));
  await ev('window.picrand.setImageRating('+arg+',4)');
  await gesture('fail');await click('.act-delete');await click('.delete-modal .modal-confirm');
  await until(()=>ev('document.querySelector(".toast-msg")?.innerText.includes("未能移入回收站")'),'Failure alert missing');
  assert.equal(await count(),3);
  assert.equal(await ev('window.picrand.searchByRatingCount('+id+',[4])'),1);
  assert.equal((await ev('window.picrand.deleteImage('+JSON.stringify(path.join(folder,'silent.png'))+')')).success,false);
  assert.equal(await count(),3);
  await gesture('fail');await gesture('move','click',true);await gesture('move','contextmenu');
  await click('.image-context-item.danger');await click('.delete-modal .modal-confirm');
  await until(()=>ev('document.querySelector(".gallery-toast")?.innerText.includes("1 张图片未能移入回收站")'),'Batch alert missing');
  await until(()=>ev('document.querySelectorAll(".gallery-item").length===2'),'Wrong visible item count');
  await pause(500);
  assert.equal(await count(),2);
  assert.equal(await ev('window.picrand.searchByRatingCount('+id+',[4])'),1);
  for(const name of ['fail.png','silent.png','move.png.recycled'])assert.deepEqual(await fs.readFile(path.join(folder,name)),source);
  console.log('PASS: rejection, silent no-op, mixed selection, file bytes, rating, UI and database count');
 }catch(e){console.error(logs);throw e}
 finally{
  view?.close();socket?.end();server.close();
  if(child&&child.exitCode===null)await until(()=>child.exitCode!==null,'failed to quit',6000).catch(()=>child.kill());
  if(path.dirname(await fs.realpath(temp))===parent&&path.basename(temp).startsWith('recycle-ui-'))await fs.rm(temp,{force:true,recursive:true,maxRetries:4});
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});
