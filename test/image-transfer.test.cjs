'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {ImageTransferController,ImageTransferCache,PREPARE,DRAG}=require('../image-transfer.cjs');
const url='https://i.pximg.net/img-original/img/2026/10/30/00/00/00/900000002_p1.png';
test('only the bound artwork main frame can prepare or drag a cached file; renderer paths are never accepted',async()=>{
 const ipc=new EventEmitter(),contents=new EventEmitter(),sent=[],drags=[],prepared=[];
 contents.mainFrame={};contents.session={};contents.getURL=()=> 'https://www.pixiv.net/artworks/900000002';
 contents.isDestroyed=()=>false;contents.send=(_channel,value)=>sent.push(value);contents.startDrag=item=>drags.push(item);
 const cached={file:path.join(os.tmpdir(),'app-owned-image.png'),icon:{}};
 let ready=false;
 const cache={prepare:async(_session,target)=>{prepared.push(target);ready=true;},get:()=>ready?cached:null};
 const controller=new ImageTransferController(contents,ipc,cache),event={sender:contents,senderFrame:contents.mainFrame};
 for(const bad of [{sender:{},senderFrame:contents.mainFrame},{sender:contents,senderFrame:{}}]){ipc.emit(PREPARE,bad,url);ipc.emit(DRAG,bad,url);}
 ipc.emit(PREPARE,event,'C:\\private\\file.png');ipc.emit(DRAG,event,url.replace('i.pximg.net','evil.test'));
 assert.equal(prepared.length,0);assert.equal(drags.length,0);
 ipc.emit(PREPARE,event,url);await new Promise(resolve=>setImmediate(resolve));assert.equal(sent.at(-1).state,'ready');
 ipc.emit(DRAG,event,url);assert.deepEqual(drags,[cached]);
 contents.getURL=()=> 'https://www.pixiv.net/artworks/999';ipc.emit(DRAG,event,url);assert.equal(drags.length,1);
 controller.dispose();assert.equal(ipc.listenerCount(PREPARE),0);assert.equal(ipc.listenerCount(DRAG),0);
});
test('cache startup only removes its generated files and deduplicates concurrent preparations',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-transfer-test-'));
 try{
  const root=path.join(directory,'Cache','ImageTransfer');await fs.mkdir(root,{recursive:true});
  const old='a'.repeat(24)+'_900000002_p0.png';await fs.writeFile(path.join(root,old),'old cache');
  const tokenized='b'.repeat(24)+'_900000005-0123456789abcdef0123456789abcdef_p0.jpg';
  await fs.writeFile(path.join(root,tokenized),'old cache with token');
  await fs.writeFile(path.join(root,'keep.txt'),'unrelated');
  const cache=new ImageTransferCache({app:{getPath:()=>directory}});await cache.ready;
  assert.deepEqual(await fs.readdir(root),['keep.txt']);
  let count=0,release;const gate=new Promise(resolve=>{release=resolve;});
  cache.fetch=async()=>{count++;await gate;return{file:'prepared.png'};};
  const target={url};const first=cache.prepare({},target),second=cache.prepare({},target);release();
  assert.deepEqual(await first,await second);assert.equal(count,1);
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
