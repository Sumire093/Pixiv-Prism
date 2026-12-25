'use strict';
const {WebContentsView,webContents}=require('electron');
const path=require('node:path');

const activeMenus=new WeakMap();

function closeSettingsMenu(win,{immediate=false}={}){
 const active=activeMenus.get(win);
 if(!active)return false;
 if(immediate)active.dispose();
 else active.requestClose();
 return true;
}

function openSettingsMenu(win,{x,y,items,onSelect,onState}){
 if(!win||win.isDestroyed())return false;
 if(activeMenus.has(win)){
  activeMenus.get(win).requestClose();
  return false;
 }
 const previous=webContents.getFocusedWebContents();
 const overlay=new WebContentsView({webPreferences:{
  preload:path.join(__dirname,'settings-menu-preload.cjs'),
  contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true
 }});
 const contents=overlay.webContents;
 let disposed=false,closingTimer=null;
 const resize=()=>{
  if(disposed||win.isDestroyed())return;
  const [width,height]=win.getContentSize();
  overlay.setBounds({x:0,y:0,width,height});
  if(!contents.isDestroyed()&&!contents.isLoading())contents.send('pixiv-settings-menu:position',{x,y});
 };
 const dispose=(restoreFocus=true)=>{
  if(disposed)return;
  disposed=true;
  clearTimeout(closingTimer);
  if(activeMenus.get(win)===controller)activeMenus.delete(win);
  win.off('resize',resize);
  win.off('blur',requestClose);
  win.off('minimize',requestClose);
  win.off('closed',onClosed);
  if(!win.isDestroyed()){
   try{win.contentView.removeChildView(overlay);}catch{}
   onState?.(false);
  }
  if(!contents.isDestroyed())contents.close();
  if(restoreFocus&&!win.isDestroyed()&&win.isFocused()&&previous&&!previous.isDestroyed())previous.focus();
 };
 const onClosed=()=>dispose(false);
 const requestClose=()=>{
  if(disposed)return;
  if(!contents.isDestroyed()&&!contents.isLoading()){
   contents.send('pixiv-settings-menu:close');
   clearTimeout(closingTimer);
   closingTimer=setTimeout(()=>dispose(false),320);
  }else{
   dispose(false);
  }
 };
 const controller={overlay,requestClose,dispose:()=>dispose(false)};
 activeMenus.set(win,controller);

 overlay.setBackgroundColor('#00000000');
 contents.setWindowOpenHandler(()=>({action:'deny'}));
 contents.on('will-navigate',event=>event.preventDefault());
 contents.once('render-process-gone',()=>dispose(false));
 contents.once('destroyed',()=>dispose(false));
 contents.ipc.handle('pixiv-settings-menu:init',event=>{
  if(event.senderFrame!==contents.mainFrame)throw new Error('Invalid settings menu source');
  return {x,y,items};
 });
 contents.ipc.on('pixiv-settings-menu:choose',(event,id)=>{
  if(event.senderFrame!==contents.mainFrame)return;
  dispose(false);
  if(typeof id==='string')onSelect?.(id);
 });
 contents.ipc.on('pixiv-settings-menu:dismiss',event=>{
  if(event.senderFrame!==contents.mainFrame)return;
  dispose(true);
 });

 win.contentView.addChildView(overlay);
 resize();
 win.on('resize',resize);
 win.on('blur',requestClose);
 win.on('minimize',requestClose);
 win.once('closed',onClosed);
 onState?.(true);

 contents.loadFile(path.join(__dirname,'settings-menu.html')).then(()=>{
  if(!disposed&&!contents.isDestroyed()&&!win.isDestroyed()&&win.isFocused())contents.focus();
 }).catch(()=>dispose(false));
 return true;
}

module.exports={openSettingsMenu,closeSettingsMenu};
