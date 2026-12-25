'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {Transform}=require('node:stream'),{pipeline}=require('node:stream/promises');
const {downloadTarget,resolveOriginal,requestOriginal}=require('./image-downloads.cjs');
const PREPARE='pixiv-image:prepare',DRAG='pixiv-image:drag',STATE='pixiv-image:state';
const MAX_FILE=64*1024*1024,MAX_CACHE=128*1024*1024;
class ImageTransferCache{
 constructor({app,net,nativeImage,iconPath}){
  this.root=path.join(app.getPath('userData'),'Cache','ImageTransfer');
  this.net=net;this.nativeImage=nativeImage;this.iconPath=iconPath;
  this.pending=new Map();this.entries=new Map();
  this.ready=this.initialize();
 }
 async initialize(){
  await fs.mkdir(this.root,{recursive:true});
  // Only our own flat cache files are eligible for cleanup; never traverse links.
  for(const entry of await fs.readdir(this.root,{withFileTypes:true})){
   if(!entry.isFile()||!/^([a-f0-9]{24}_[1-9]\d*(?:-[a-f0-9]{32})?_p\d+\.(png|jpe?g|gif|webp|avif)|[a-f0-9-]{36}\.tmp)$/i.test(entry.name))continue;
   await fs.rm(path.join(this.root,entry.name),{force:true});
  }
 }
 get(url){return this.entries.get(url);}
 async prepare(session,target){
  await this.ready;
  if(this.entries.has(target.url))return this.entries.get(target.url);
  if(this.pending.has(target.url))return this.pending.get(target.url);
  if(this.pending.size>=2)throw new Error('图片正在准备，请稍后重试。');
  const task=this.fetch(session,target).finally(()=>this.pending.delete(target.url));
  this.pending.set(target.url,task);return task;
 }
 async fetch(session,target){
  const signal=AbortSignal.timeout(45000);
  const original=await resolveOriginal(session,target,signal);
  const response=await requestOriginal(this.net,session,original.url,'https://www.pixiv.net/',signal);
  const total=Number(response.headers['content-length'])||0;
  if(response.status!==200||!String(response.headers['content-type']||'').startsWith('image/')||total>MAX_FILE){
   response.body.resume();response.cancel();throw new Error('这张图片暂时无法拖动，可使用右键下载原图。');
  }
  const temporary=path.join(this.root,crypto.randomUUID()+'.tmp');
  const filename=crypto.createHash('sha256').update(target.url).digest('hex').slice(0,24)+'_'+original.filename;
  const destination=path.join(this.root,filename);
  let bytes=0;
  try{
   const handle=await fs.open(temporary,'wx');
   const meter=new Transform({transform(chunk,_encoding,callback){
    bytes+=chunk.length;
    callback(bytes>MAX_FILE?new Error('图片较大，请使用右键下载原图。'):null,chunk);
   }});
   try{await pipeline(response.body,meter,handle.createWriteStream(),{signal});}
   finally{await handle.close().catch(()=>{});}
   if(!bytes||total&&bytes!==total)throw new Error('图片准备未完成，请重试。');
   // Keep the cache bounded. A dropped image remains available until eviction or restart.
   let used=[...this.entries.values()].reduce((sum,item)=>sum+item.bytes,0);
   while(used+bytes>MAX_CACHE&&this.entries.size){
    const [key,old]=this.entries.entries().next().value;
    this.entries.delete(key);used-=old.bytes;await fs.rm(old.file,{force:true});
   }
   await fs.rename(temporary,destination);
   let icon=this.nativeImage.createFromPath(destination);
   if(icon.isEmpty())icon=this.nativeImage.createFromPath(this.iconPath);
   const size=icon.getSize(),scale=Math.min(1,96/size.width,96/size.height);
   icon=icon.resize({width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale))});
   const item={file:destination,icon,bytes};this.entries.set(target.url,item);return item;
  }finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
 }
}
class ImageTransferController{
 constructor(contents,ipcMain,cache){
  this.contents=contents;this.ipcMain=ipcMain;this.cache=cache;this.disposed=false;
  this.target=(event,url)=>{
   if(this.disposed||event.sender!==contents||event.senderFrame!==contents.mainFrame||typeof url!=='string'||url.length>2048)return null;
   return downloadTarget(contents.getURL(),{mediaType:'image',srcURL:url});
  };
  this.send=(url,state)=>{if(!this.disposed&&!contents.isDestroyed())contents.send(STATE,{url,state});};
  this.onPrepare=(event,url)=>{
   const target=this.target(event,url);if(!target)return;
   void cache.prepare(contents.session,target).then(()=>this.send(url,'ready'),()=>this.send(url,'failed'));
  };
  this.onDrag=(event,url)=>{
   const target=this.target(event,url);if(!target)return;
   const item=cache.get(url);if(!item){this.send(url,'waiting');this.onPrepare(event,url);return;}
   // Called synchronously from the trusted isolated-world dragstart handler.
   try{contents.startDrag({file:item.file,icon:item.icon});}catch{this.send(url,'failed');}
  };
  ipcMain.on(PREPARE,this.onPrepare);ipcMain.on(DRAG,this.onDrag);
  contents.once('destroyed',()=>this.dispose());
 }
 dispose(){if(this.disposed)return;this.disposed=true;this.ipcMain.removeListener(PREPARE,this.onPrepare);this.ipcMain.removeListener(DRAG,this.onDrag);}
}
module.exports={ImageTransferCache,ImageTransferController,PREPARE,DRAG,STATE};
