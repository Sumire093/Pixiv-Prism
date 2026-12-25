'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {createServer}=require('node:net');
const {createInterface}=require('node:readline');
const {tmpdir}=require('node:os');
const {app}=require('electron');

let lifetimePipe;
let galleryConnection;
let openArtwork;
function getLifetimePipe(){
 if(!lifetimePipe){
  const name='pixiv-gallery-'+randomUUID();
  const endpoint=process.platform==='win32'?'\\\\.\\pipe\\'+name:path.join(tmpdir(),name+'.sock');
  lifetimePipe=new Promise((resolve,reject)=>{
   const server=createServer(socket=>{
    galleryConnection=socket;
    socket.on('error',()=>socket.destroy());
    socket.once('close',()=>{
     if(galleryConnection===socket)galleryConnection=undefined;
    });
    socket.unref();
    const lines=createInterface({input:socket});
    lines.on('line',line=>{
     try{
      const message=JSON.parse(line);
      if(message.type==='open-artwork'&&typeof message.id==='string'&&/^[1-9]\d{0,19}$/.test(message.id)){
       void Promise.resolve(openArtwork?.(message.id)).catch(console.error);
      }
     }catch{}
    });
   });
   server.once('error',reject);
   server.listen(endpoint,()=>{
    // Electron can exit normally with the pipe open. The OS then closes the gallery's connection.
    server.unref();
    resolve(endpoint);
   });
  }).catch(error=>{lifetimePipe=undefined;throw error;});
 }
 return lifetimePipe;
}

async function launchGallery(directory,onOpenArtwork){
 if(typeof directory!=='string'||!path.isAbsolute(directory))throw new Error('下载文件夹路径无效，请重新选择。');
 const executable=process.execPath;
 // Keep the legacy userData subfolder name so existing gallery databases and pinboards stay intact.
 const profile=path.join(app.getPath('userData'),'picrand');
 const gallery=app.isPackaged?path.join(process.resourcesPath,'prism-gallery'):path.join(__dirname,'.build','embedded-gallery');
 const program=await fs.stat(path.join(gallery,'out','main','index.js')).catch(()=>null);
 if(!program?.isFile())throw new Error('Prism 图库文件不完整，请重新安装 Prism。');
 const endpoint=await getLifetimePipe();
 openArtwork=onOpenArtwork;
 const args=['--pixiv-gallery','--pixiv-lifetime-pipe='+endpoint,'--pixiv-parent-pid='+process.pid,'--user-data-dir='+profile,'--pixiv-folder='+directory];
 if(!app.isPackaged)args.unshift(__dirname);
 await new Promise((resolve,reject)=>{
  // Windows can apply the launcher's show state to the first GUI window.
  const child=spawn(executable,args,{cwd:path.dirname(executable),detached:true,stdio:'ignore'});
  child.once('error',reject);
  child.once('spawn',()=>{child.unref();resolve();});
 });
}

function isGalleryConnected(){
 return galleryConnection?.writable===true;
}
function sendGalleryTrayAction(action){
 if(isGalleryConnected())galleryConnection.write(action+'\n');
}

module.exports={launchGallery,isGalleryConnected,sendGalleryTrayAction};
