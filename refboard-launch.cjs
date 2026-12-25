'use strict';
const fs=require('node:fs');
const fsp=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {app,screen,nativeImage}=require('electron');

const ownedPids=new Set();
let cascadeIndex=0;

function resolveRefBoardHost(){
 if(process.platform!=='win32')return null;
 const candidate=app.isPackaged
  ?path.join(process.resourcesPath,'prism-gallery','refboard','RefBoardHost.exe')
  :path.join(__dirname,'.build','embedded-gallery','refboard','RefBoardHost.exe');
 return fs.existsSync(candidate)?candidate:null;
}

function nextCascadePosition(){
 try{
  const wa=screen.getPrimaryDisplay().workArea;
  const step=32,tileW=300,tileH=220;
  const centerX=wa.x+Math.round((wa.width-tileW)/2);
  const centerY=wa.y+Math.round((wa.height-tileH)/2);
  const x=centerX+cascadeIndex*step;
  const y=centerY+cascadeIndex*step;
  if(x+tileW>wa.x+wa.width||y+tileH>wa.y+wa.height){
   cascadeIndex=1;
   return [centerX,centerY];
  }
  cascadeIndex++;
  return [x,y];
 }catch{
  return [-1,-1];
 }
}

async function prepareCompatibleImage(filePath){
 const ext=path.extname(filePath).toLowerCase();
 if(!['.webp','.avif'].includes(ext))return filePath;
 // RefBoardHost decodes via WIC; convert WebP/AVIF into a temporary PNG using the same cleanup-matched stem.
 const img=nativeImage.createFromPath(filePath);
 if(img.isEmpty())return filePath;
 const dir=path.dirname(filePath);
 const pngPath=path.join(dir,path.basename(filePath,ext)+'.png');
 if(!fs.existsSync(pngPath)){
  const tmp=path.join(dir,crypto.randomUUID()+'.tmp');
  try{
   await fsp.writeFile(tmp,img.toPNG());
   await fsp.rename(tmp,pngPath);
  }catch(error){
   await fsp.rm(tmp,{force:true}).catch(()=>{});
   throw error;
  }
 }
 return pngPath;
}

async function openImageInRefBoard(filePath,{locale='zh'}={}){
 if(process.platform!=='win32')throw new Error('参考板功能仅支持 Windows。');
 const hostPath=resolveRefBoardHost();
 if(!hostPath)throw new Error('未找到参考板组件，请先重新构建或安装 Prism 图库。');
 if(typeof filePath!=='string'||!path.isAbsolute(filePath)||!fs.existsSync(filePath)){
  throw new Error('无法读取参考板图片文件。');
 }
 const refPath=await prepareCompatibleImage(filePath);
 const [x,y]=nextCascadePosition();
 const args=['--image',refPath,'--locale',locale];
 if(x>=0&&y>=0)args.push('--x',String(x),'--y',String(y));
 await new Promise((resolve,reject)=>{
  const child=spawn(hostPath,args,{detached:true,stdio:'ignore',windowsHide:true});
  child.once('error',reject);
  child.once('spawn',()=>{
   if(child.pid){
    ownedPids.add(child.pid);
    child.once('exit',()=>ownedPids.delete(child.pid));
   }
   child.unref();
   resolve();
  });
 });
}

function hasOwnedRefBoards(){
 return ownedPids.size>0;
}

function closeOwnedRefBoards(){
 for(const pid of [...ownedPids]){
  try{process.kill(pid);}catch{}
  ownedPids.delete(pid);
 }
}

module.exports={resolveRefBoardHost,openImageInRefBoard,hasOwnedRefBoards,closeOwnedRefBoards};
