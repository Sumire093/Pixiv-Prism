'use strict';
class NavigationControls{
 constructor(host,page,ipcMain,openHome,openWindow,loadPage){
  this.host=host;this.page=page;this.ipcMain=ipcMain;this.disposed=false;
  this.update=()=>{if(!this.disposed&&!host.isDestroyed())host.send('pixiv-navigation:state',this.state());};
  this.stateHandler=event=>{this.requireHost(event);return this.state();};
  this.goHandler=(event,direction)=>{
   this.requireHost(event);
   if(direction==='home')return openHome();
   if(direction==='new-window')return openWindow();
   const history=page.navigationHistory;
   if(direction==='back'&&history.canGoBack())history.goBack();
   else if(direction==='forward'&&history.canGoForward())history.goForward();
   this.update();
  };
  ipcMain.handle('pixiv-navigation:state',this.stateHandler);
  ipcMain.handle('pixiv-navigation:go',this.goHandler);
  ipcMain.handle('pixiv-navigation:open-id',(event,kind,id)=>{
   this.requireHost(event);
   if((kind!=='artworks'&&kind!=='users')||typeof id!=='string'||!/^[1-9]\d{0,11}$/.test(id)){
    throw new Error('Invalid Pixiv ID or category');
   }
   return loadPage('https://www.pixiv.net/'+kind+'/'+id);
  });
  this.events=['did-navigate','did-navigate-in-page','did-finish-load','did-stop-loading'];
  for(const name of this.events)page.on(name,this.update);
  host.on('did-finish-load',this.update);
 }
 requireHost(event){
  if(this.disposed||event.sender!==this.host||event.senderFrame!==this.host.mainFrame)throw new Error('Invalid navigation control source');
 }
 state(){
  if(this.page.isDestroyed())return{canGoBack:false,canGoForward:false};
  const history=this.page.navigationHistory;
  return{canGoBack:history.canGoBack(),canGoForward:history.canGoForward()};
 }
 dispose(){
  if(this.disposed)return;this.disposed=true;
  for(const name of this.events)this.page.off(name,this.update);
  this.host.off('did-finish-load',this.update);
  this.ipcMain.removeHandler('pixiv-navigation:state');
  this.ipcMain.removeHandler('pixiv-navigation:go');
  this.ipcMain.removeHandler('pixiv-navigation:open-id');
 }
}
module.exports={NavigationControls};
