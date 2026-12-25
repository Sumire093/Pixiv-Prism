'use strict';
const path=require('node:path');

function contentReady(){
 if(!document.body||document.readyState==='loading')return false;
 const visible=node=>{
  const box=node.getBoundingClientRect(),style=getComputedStyle(node);
  return box.width>80&&box.height>30&&style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)!==0;
 };
 const candidates=[...document.querySelectorAll('main,article,[role="main"],form')].filter(visible);
 // Some Pixiv routes use styled divs rather than semantic main/article elements.
 const roots=[...candidates.filter(node=>node!==document.body),document.body];
 for(const root of roots){
  const text=(root.innerText||'').replace(/\s/g,'');
  const image=[...root.querySelectorAll('img')].some(node=>node.complete&&node.naturalWidth>=120&&node.naturalHeight>=80&&visible(node));
  if(image&&text.length>=8)return true;
  if(document.readyState==='complete'&&text.length>=30&&visible(root))return true;
  if(root.tagName==='FORM'&&text.length>=12)return true;
 }
 return false;
}
const CONTENT_READY_SOURCE='('+contentReady.toString()+')()';

class StartupLoader{
 constructor(win,{WebContentsView,ipcMain},options={}){
  this.win=win;this.page=options.page||win.webContents;this.ipcMain=ipcMain;this.options=options;
  this.phase='idle';this.serial=0;this.disposed=false;this.checking=false;
  this.view=new WebContentsView({webPreferences:{
   preload:path.join(__dirname,'startup-preload.cjs'),nodeIntegration:false,
   contextIsolation:true,sandbox:true,webSecurity:true,backgroundThrottling:false
  }});
  this.view.setBackgroundColor('#00000000');
  // Keep any open confirmation dialog above the page and its recovery view.
  if(options.page)win.contentView.addChildView(this.view,1);
  else win.contentView.addChildView(this.view);
  this.resize=()=>{
   if(!this.disposed&&!win.isDestroyed()){
    const [width,height]=win.getContentSize();
    this.view.setBounds(options.bounds?options.bounds():{x:0,y:0,width,height});
    if(options.borderRadius&&typeof this.view.setBorderRadius==='function')this.view.setBorderRadius(options.borderRadius);
   }
  };
  this.resize();win.on('resize',this.resize);
  this.onDOM=()=>this.check();
  this.onFail=(_event,code,_description,_url,isMainFrame)=>{if(isMainFrame&&code!==-3)this.fail();};
  this.onGone=()=>this.fail();
  this.page.on('dom-ready',this.onDOM);
  this.page.on('did-finish-load',this.onDOM);
  this.page.on('did-fail-load',this.onFail);
  this.page.on('render-process-gone',this.onGone);
  this.retry=action=>{
   if(this.disposed||!['slow','error'].includes(this.phase))return;
   this.start();
   Promise.resolve().then(()=>options.retry?options.retry(action):this.page.reload()).catch(()=>this.fail());
  };
  this.onRetry=(event,action)=>{if(this.trusted(event))this.retry(action);};
  this.view.webContents.on('before-input-event',(event,input)=>{
   if(input.type==='keyDown'&&(input.key==='F5'||(input.control&&input.key.toLowerCase()==='r'))){
    event.preventDefault();this.retry();
   }
  });
  this.onFaded=event=>{if(this.trusted(event)&&this.phase==='fading')this.dispose();};
  ipcMain.on('pixiv-startup:retry',this.onRetry);
  ipcMain.on('pixiv-startup:faded',this.onFaded);
  this.view.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  this.view.webContents.on('will-navigate',event=>event.preventDefault());
  this.view.webContents.on('render-process-gone',()=>this.dispose());
  this.ready=this.view.webContents.loadFile(path.join(__dirname,'startup-loading.html'));
 }
 trusted(event){return !this.disposed&&event.sender===this.view.webContents&&event.senderFrame===this.view.webContents.mainFrame;}
 setPhase(phase){
  if(this.disposed)return;
  this.phase=phase;
  if(!this.view.webContents.isDestroyed())this.view.webContents.send('pixiv-startup:state',phase,
    !this.page.isDestroyed() && !!this.page.navigationHistory?.canGoBack());
  this.options.onPhase?.(phase);
 }
 clearTimers(){
  clearInterval(this.pollTimer);clearTimeout(this.slowTimer);
  clearTimeout(this.finishTimer);clearTimeout(this.fadeTimer);
 }
 start(){
  if(this.disposed)return;
  this.clearTimers();this.serial++;this.started=Date.now();this.setPhase('loading');
  this.slowTimer=setTimeout(()=>{if(this.phase==='loading')this.setPhase('slow');},this.options.slowAfter??15000);
  this.pollTimer=setInterval(()=>this.check(),this.options.pollEvery??300);
 }
 async check(){
  if(this.disposed||this.checking||!['loading','slow'].includes(this.phase))return;
  if(!/^https?:|^data:|^file:/.test(this.page.getURL()))return;
  const serial=this.serial;this.checking=true;
  try{
   // Check the document frame directly: webContents.executeJavaScript can wait for slow subframes.
   const ready=await this.page.mainFrame.executeJavaScript(CONTENT_READY_SOURCE);
   if(ready&&!this.disposed&&serial===this.serial&&['loading','slow'].includes(this.phase))this.finish();
  }catch{}finally{this.checking=false;}
 }
 finish(){
  if(this.disposed||!['loading','slow'].includes(this.phase))return;
  this.clearTimers();this.setPhase('waiting');
  const remaining=Math.max(0,(this.options.minVisible??500)-(Date.now()-this.started));
  this.finishTimer=setTimeout(()=>{
   if(this.disposed||this.phase!=='waiting')return;
   this.setPhase('fading');
   // A renderer crash or missing transition event must never leave an invisible view intercepting input.
   this.fadeTimer=setTimeout(()=>this.dispose(),this.options.fadeFallback??900);
  },remaining);
 }
 fail(){
  if(this.disposed)return;
  this.clearTimers();this.serial++;this.setPhase('error');
 }
 dispose(){
  if(this.disposed)return;
  this.disposed=true;this.serial++;this.clearTimers();
  this.win.off('resize',this.resize);
  this.page.off('dom-ready',this.onDOM);
  this.page.off('did-finish-load',this.onDOM);
  this.page.off('did-fail-load',this.onFail);
  this.page.off('render-process-gone',this.onGone);
  this.ipcMain.off('pixiv-startup:retry',this.onRetry);
  this.ipcMain.off('pixiv-startup:faded',this.onFaded);
  if(!this.win.isDestroyed()){
   this.win.contentView.removeChildView(this.view);
   // A close confirmation can still be covering the page when startup finishes.
   if(this.win.isFocused?.()&&!this.page.isDestroyed()&&this.win.contentView.children?.at(-1)?.webContents===this.page)this.page.focus();
  }
  if(!this.view.webContents.isDestroyed())this.view.webContents.close();
  this.phase='done';this.options.onPhase?.('done');
 }
}
module.exports={StartupLoader,CONTENT_READY_SOURCE};
