'use strict';
const {WebContentsView,dialog,webContents}=require('electron');
const path=require('node:path');

// The website is a native child view above the title bar document.
// A separate local view covers both without modifying the remote page.
async function showDialog(win,directoryOptions){
 const previous=webContents.getFocusedWebContents();
 const overlay=new WebContentsView({webPreferences:{
  preload:path.join(__dirname,'close-dialog-preload.cjs'),
  contextIsolation:true,sandbox:true,nodeIntegration:false
 }});
 const contents=overlay.webContents;
 const resize=()=>{
  const [width,height]=win.getContentSize();
  overlay.setBounds({x:0,y:0,width,height});
 };
 const refocus=()=>{if(!contents.isDestroyed())contents.focus();};
 let onClosed;
 try{
  overlay.setBackgroundColor('#00000000');
  contents.setWindowOpenHandler(()=>({action:'deny'}));
  contents.on('will-navigate',event=>event.preventDefault());
  win.contentView.addChildView(overlay);
  resize();
  win.on('resize',resize);
  win.on('focus',refocus);
  return await new Promise((resolve,reject)=>{
   onClosed=()=>resolve(false);
   win.once('closed',onClosed);
   contents.once('render-process-gone',reject);
   contents.once('destroyed',onClosed);
   contents.ipc.on('pixiv-dialog:answer',(event,answer)=>{
    if(event.senderFrame===contents.mainFrame)resolve(answer===true);
   });
   if(directoryOptions?.cache){
    contents.ipc.handle('pixiv-dialog:cache',(event,action,value)=>{
     if(event.senderFrame!==contents.mainFrame||!['read','limit','clear'].includes(action))throw new Error('Invalid cache request');
     return directoryOptions.cache(action,value);
    });
   }else if(directoryOptions){
    contents.ipc.handle('pixiv-dialog:directory',async(event,action,value)=>{
     if(event.senderFrame!==contents.mainFrame)throw new Error('Invalid dialog source');
     if(action===true||action==='choose')await directoryOptions.choose();
     else if(action==='organize'&&directoryOptions.setOrganize)await directoryOptions.setOrganize(value);
     return {
      directory:directoryOptions.current(),
      organize:directoryOptions.getOrganize?directoryOptions.getOrganize():'flat'
     };
    });
   }
   contents.loadFile(path.join(__dirname,'close-dialog.html'),directoryOptions?{hash:directoryOptions.cache?'cache':'directory'}:{}).then(refocus,reject);
  });
 }finally{
  win.off('resize',resize);
  win.off('focus',refocus);
  if(onClosed)win.off('closed',onClosed);
  if(!win.isDestroyed())win.contentView.removeChildView(overlay);
  if(!contents.isDestroyed())contents.close();
  if(!win.isDestroyed()&&win.isFocused()&&previous&&!previous.isDestroyed())previous.focus();
 }
}

async function askToExit(win){
 try{return await showDialog(win);}
 catch{
  if(win.isDestroyed())return false;
  const {response}=await dialog.showMessageBox(win,{
   type:'warning',title:'确认关闭',message:'确定要退出了？',
   buttons:['取消','是'],cancelId:0,defaultId:1
  });
  return response===1;
 }
}
function showDirectory(win,options){
 return showDialog(win,options);
}
module.exports={askToExit,showDirectory};
