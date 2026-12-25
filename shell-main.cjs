'use strict';
const {app,BrowserWindow,WebContentsView,ipcMain,session,Menu,Tray,dialog,net,nativeImage,screen}=require('electron');
const {StartupLoader}=require('./startup-loader.cjs');
const {createWebCache}=require('./web-cache.cjs');
let webCache;
const {askToExit,showDirectory}=require('./close-dialog.cjs');
const {openSettingsMenu,closeSettingsMenu}=require('./settings-menu.cjs');
const {toggleWindowPin,bringWindowToFront}=require('./window-pin.cjs');
const {loadWindowBounds,trackWindowBounds}=require('./window-bounds.cjs');
const {NavigationControls}=require('./navigation-controls.cjs');
const {OriginalImageDownloads,ORGANIZE_MODES,isAllowedBrowserDownload}=require('./image-downloads.cjs');
const {ImageTransferCache,ImageTransferController}=require('./image-transfer.cjs');
const {launchGallery,isGalleryConnected,sendGalleryTrayAction}=require('./gallery-launch.cjs');
const {resolveRefBoardHost,openImageInRefBoard,hasOwnedRefBoards,closeOwnedRefBoards}=require('./refboard-launch.cjs');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {iconPath,initializeTaskbarIdentity,setWindowTaskbarIdentity}=require('./pixiv-taskbar.cjs');

const TITLEBAR_HEIGHT=48;
const CONTENT_INSET=8;
const CONTENT_BORDER=1;
const CONTENT_INNER_RADIUS=9;
app.setName('Prism');
// Bound reusable HTTP cache without touching cookies, local storage, or browsing history.
app.commandLine.appendSwitch('disk-cache-size',String(64*1024*1024));
initializeTaskbarIdentity();
const installed=app.isPackaged&&fs.existsSync(path.join(process.resourcesPath,'installed-mode.json'));
// Installed files may be read-only; each Windows user gets a separate writable profile.
const profileRoot=installed?app.getPath('appData'):(app.isPackaged?path.dirname(process.execPath):__dirname);
const profileName=process.argv.includes('--smoke')?'.shell-smoke-profile':(installed?'pixiv':(app.isPackaged?'data':'.local-profile'));
const profilePath=path.join(profileRoot,profileName);
fs.mkdirSync(profilePath,{recursive:true});
app.setPath('userData',profilePath);

const HOME_URL='https://www.pixiv.net/';
const GALLERY_NAME='Prism 图库';
const downloadSettingsPath=path.join(profilePath,'download-directory.json');
const downloadOrganizePath=path.join(profilePath,'download-organize.json');
const windowBoundsPath=path.join(profilePath,'window-bounds.json');
const persistWindowBounds=!process.argv.includes('--smoke')||process.env.PIXIV_PERSIST_BOUNDS==='1';
let ses,transferCache,tray,closing=false,downloadDirectory=null,downloadOrganize='flat';
const mainWindows=new Set();
const pageLoaders=new WeakMap();
const suppressPinEvents=new WeakSet();
let exitHost=null;
async function requestExit(win){
 if(closing)return;
 if(exitHost&&!exitHost.isDestroyed()){
  showPixivWindow(exitHost);
  return;
 }
 if(!win){app.quit();return;}
 exitHost=win;
 try{
  closeSettingsMenu(win,{immediate:true});
  showPixivWindow(win);
  if(await askToExit(win))app.quit();
 }catch(error){console.error(error);}
 finally{exitHost=null;}
}
function readDownloadDirectory(){
 try{
  const directory=JSON.parse(fs.readFileSync(downloadSettingsPath,'utf8'));
  return typeof directory==='string'&&path.isAbsolute(directory)?directory:null;
 }catch{return null;}
}
function setDownloadDirectory(directory){
 const temporary=downloadSettingsPath+'.'+randomUUID()+'.tmp';
 try{
  fs.writeFileSync(temporary,JSON.stringify(directory),{flag:'wx'});
  fs.renameSync(temporary,downloadSettingsPath);
 }catch(error){
  if(error.code!=='EEXIST')fs.rmSync(temporary,{force:true});
  throw error;
 }
 downloadDirectory=directory;
}
function readDownloadOrganize(){
 try{
  const mode=JSON.parse(fs.readFileSync(downloadOrganizePath,'utf8'));
  return ORGANIZE_MODES.includes(mode)?mode:'flat';
 }catch{return 'flat';}
}
function setDownloadOrganize(mode){
 if(!ORGANIZE_MODES.includes(mode))throw new Error('Invalid download organize mode');
 const temporary=downloadOrganizePath+'.'+randomUUID()+'.tmp';
 try{
  fs.writeFileSync(temporary,JSON.stringify(mode),{flag:'wx'});
  fs.renameSync(temporary,downloadOrganizePath);
 }catch(error){
  if(error.code!=='EEXIST')fs.rmSync(temporary,{force:true});
  throw error;
 }
 downloadOrganize=mode;
}
function openGallery(win){
 if(!downloadDirectory){
  void dialog.showMessageBox(win,{type:'info',title:GALLERY_NAME,message:'请先在设置中选择下载文件夹。',buttons:['确定']}).catch(()=>{});
  return;
 }
 void launchGallery(downloadDirectory,async id=>{
  if(!/^[1-9]\d{0,19}$/.test(id))return;
  const target=!win.isDestroyed()?win:findPixivWindow();
  const url='https://www.pixiv.net/artworks/'+id;
  if(!target){await createWindow(url);return;}
  showPixivWindow(target);
  await pageLoaders.get(target)?.(url);
 }).catch(error=>{
  if(!win.isDestroyed())void dialog.showMessageBox(win,{type:'error',title:GALLERY_NAME,message:error.message,buttons:['确定']}).catch(()=>{});
 });
}
function findPixivWindow(){
 return BrowserWindow.getFocusedWindow()||BrowserWindow.getAllWindows()[0];
}
function showPixivWindow(win){
 suppressPinEvents.add(win);
 try{bringWindowToFront(win);}
 finally{suppressPinEvents.delete(win);}
}
function createTray(){
 tray=new Tray(iconPath);
 tray.setToolTip('Prism');
 const showGallery=()=>{
  const win=findPixivWindow();
  if(win)openGallery(win);
 };
 tray.on('double-click',showGallery);
 tray.on('right-click',()=>{
  const galleryOpen=isGalleryConnected();
  const hasRefBoards=galleryOpen||hasOwnedRefBoards();
  tray.popUpContextMenu(Menu.buildFromTemplate([
   {label:'显示 Prism',click:()=>{
    const win=findPixivWindow();
    if(win)showPixivWindow(win);
   }},
   {label:'显示 '+GALLERY_NAME,click:showGallery},
   {type:'separator'},
   {label:'新建参考板',enabled:galleryOpen,click:()=>sendGalleryTrayAction('new')},
   {label:'隐藏所有参考板',enabled:galleryOpen,click:()=>sendGalleryTrayAction('hide')},
   {label:'显示所有参考板',enabled:galleryOpen,click:()=>sendGalleryTrayAction('show')},
   {label:'关闭所有参考板',enabled:hasRefBoards,click:()=>{sendGalleryTrayAction('close');closeOwnedRefBoards();}},
   {type:'separator'},
   {label:'退出 Prism',click:()=>void requestExit([...mainWindows].find(w=>w.isFocused())||mainWindows.values().next().value)}
  ]));
 });
}
function showDownloadSettings(win,x){
 const changeDirectory=async(choose)=>{
  try{
   if(!choose){setDownloadDirectory(null);return;}
   const choice=await dialog.showOpenDialog(win,{
    title:'选择图片下载文件夹',buttonLabel:'选择文件夹',
    defaultPath:downloadDirectory||app.getPath('downloads'),properties:['openDirectory']
   });
   if(!win.isDestroyed()&&!choice.canceled&&choice.filePaths[0])setDownloadDirectory(choice.filePaths[0]);
  }catch{
   if(!win.isDestroyed())await dialog.showMessageBox(win,{type:'error',title:'设置',message:'无法更新下载目录，请检查程序数据目录的写入权限后重试。',buttons:['确定']}).catch(()=>{});
  }
 };
 // Keep the path in the details dialog rather than widening the dropdown menu.
 const items=[
  downloadDirectory===null
   ?{id:'directory',label:'下载目录：每次询问',enabled:false}
   :{id:'directory',label:'查看当前下载目录…',enabled:true},
  {id:'choose',label:'选择下载文件夹…',enabled:true},
  {id:'reset',label:'恢复每次询问保存位置',enabled:downloadDirectory!==null},
  {type:'separator'},
  {id:'cache',label:'缓存管理…',enabled:true},
  {type:'separator'},
  {id:'gallery',label:GALLERY_NAME,enabled:true}
 ];
 openSettingsMenu(win,{
  x,y:TITLEBAR_HEIGHT,items,
  onState:open=>{if(!win.isDestroyed())win.webContents.send('pixiv-settings:state',open);},
  onSelect:id=>{
   switch(id){
    case 'directory':
     if(downloadDirectory!==null)void showDirectory(win,{
      current:()=>downloadDirectory,
      choose:()=>changeDirectory(true),
      getOrganize:()=>downloadOrganize,
      setOrganize:mode=>setDownloadOrganize(mode)
     }).catch(console.error);
     break;
    case 'choose':
     void changeDirectory(true);
     break;
    case 'reset':
     if(downloadDirectory!==null)void changeDirectory(false);
     break;
    case 'cache':
     void showDirectory(win,{cache:webCache}).catch(console.error);
     break;
    case 'gallery':
     openGallery(win);
     break;
   }
  }
 });
}
function validURL(value){
 try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password;}
 catch{return false;}
}
function isPixivArtwork(url){
 const {origin,pathname}=new URL(url);
 return ['https://www.pixiv.net','https://pixiv.net'].includes(origin)&&
  /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?artworks\/[1-9]\d*\/?$/i.test(pathname);
}
function protect(window,contents=window.webContents){
 window.setMenu(null);window.setIcon(iconPath);
 const openRefBoard=resolveRefBoardHost()
  ?async(target,notify)=>{
    if(!transferCache.get(target.url))notify?.('正在打开参考板…');
    const item=await transferCache.prepare(contents.session,target);
    await openImageInRefBoard(item.file);
   }
  :null;
 const downloads=new OriginalImageDownloads(window,contents,{
  Menu,dialog,app,net,
  getDirectory:()=>downloadDirectory,
  getOrganizeMode:()=>downloadOrganize,
  openRefBoard
 });
 const transfer=new ImageTransferController(contents,contents.ipc,transferCache);
 window.once('closed',()=>{downloads.dispose();transfer.dispose();});
 setWindowTaskbarIdentity(window);
 contents.on('will-navigate',(event,url)=>{if(!validURL(url))event.preventDefault();});
 contents.setWindowOpenHandler(({url,postBody,referrer})=>{
  if(!validURL(url))return{action:'deny'};
  if(!postBody&&isPixivArtwork(url)){
   void createWindow(url,{opener:window,referrer}).catch(console.error);
   return{action:'deny'};
  }
  return{
   action:'allow',overrideBrowserWindowOptions:{
    autoHideMenuBar:true,icon:iconPath,
    webPreferences:{session:ses,preload:path.join(__dirname,'image-transfer-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}
   }
  };
 });
 contents.on('did-create-window',child=>protect(child));
 const onKey=(event,input)=>{
  if(input.type!=='keyDown')return;
  const history=contents.navigationHistory;
  if(input.alt&&input.key==='ArrowLeft'&&history.canGoBack()){event.preventDefault();history.goBack();}
  else if(input.alt&&input.key==='ArrowRight'&&history.canGoForward()){event.preventDefault();history.goForward();}
  else if((input.control&&input.key.toLowerCase()==='r')||input.key==='F5'){event.preventDefault();contents.reload();}
 };
 contents.on('before-input-event',onKey);
 if(contents!==window.webContents)window.webContents.on('before-input-event',onKey);
}
async function setup(){
 downloadDirectory=readDownloadDirectory();
 downloadOrganize=readDownloadOrganize();
 ses=session.fromPartition('persist:pixiv-probe');
 transferCache=new ImageTransferCache({app,net,nativeImage,iconPath});
 void transferCache.ready.catch(()=>{});
 ses.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
 ses.on('will-download',(event,item,webContents)=>{
  const pageURL=webContents&&!webContents.isDestroyed()?webContents.getURL():'';
  const chain=typeof item.getURLChain==='function'?item.getURLChain():[];
  if(isAllowedBrowserDownload(pageURL,[...chain,item.getURL()]))return;
  event.preventDefault();
  try{item.cancel();}catch{}
  if(webContents&&!webContents.isDestroyed()){
   try{webContents.send('pixiv-download:toast','暂不支持下载非 Pixiv 站点的文件');}catch{}
  }
 });
 const inherited=process.env.HTTPS_PROXY||process.env.HTTP_PROXY;
 if(inherited){
  try{
   const proxy=new URL(inherited);
   if(['http:','https:'].includes(proxy.protocol)&&['127.0.0.1','localhost','[::1]'].includes(proxy.hostname)&&!proxy.username&&!proxy.password)
    await ses.setProxy({proxyRules:proxy.origin});
  }catch{}
 }
 if(process.platform==='win32')createTray();
 webCache=createWebCache(ses,profilePath);
 void webCache('startup').catch(error=>console.warn('Web cache:',error.message));
 await createWindow();
}
async function createWindow(initialURL=HOME_URL,{opener,referrer}={}){
 if(!validURL(initialURL))return;
 const savedBounds=!opener&&persistWindowBounds
  ?loadWindowBounds(windowBoundsPath,screen,{width:1440,height:960,minWidth:800,minHeight:600})
  :null;
 const bounds=opener?.getNormalBounds()??(savedBounds?{
  width:savedBounds.width,height:savedBounds.height,
  ...(savedBounds.x!==undefined&&savedBounds.y!==undefined?{x:savedBounds.x,y:savedBounds.y}:{})
 }:{width:1440,height:960});
 const maximized=opener?opener.isMaximized():Boolean(savedBounds?.maximized);
 const initialLoadOptions=referrer?.url?{httpReferrer:referrer}:undefined;
 const win=new BrowserWindow({
  ...bounds,show:false,title:'Prism',icon:iconPath,minWidth:800,minHeight:600,
  frame:false,
  backgroundColor:'#fafafa',autoHideMenuBar:true,
  webPreferences:{preload:path.join(__dirname,'titlebar-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}
 });
 // Apply outer bounds after Electron creates the frameless window to avoid Windows border creep on restart.
 if(opener||(savedBounds&&savedBounds.x!==undefined&&savedBounds.y!==undefined))win.setBounds(bounds);
 if(persistWindowBounds)trackWindowBounds(win,windowBoundsPath);
 mainWindows.add(win);
 win.once('closed',()=>mainWindows.delete(win));
 win.on('close',event=>{
  if(closing||(!exitHost&&mainWindows.size>1))return;
  event.preventDefault();
  void requestExit(win);
 });
 const page=new WebContentsView({webPreferences:{session:ses,preload:path.join(__dirname,'image-transfer-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
 page.setBackgroundColor('#ffffff');
 win.contentView.addChildView(page);
 const pageBounds=()=>{
  const [width,height]=win.getContentSize();
  const edge=CONTENT_INSET+CONTENT_BORDER;
  return{x:edge,y:TITLEBAR_HEIGHT,width:Math.max(0,width-edge*2),height:Math.max(0,height-TITLEBAR_HEIGHT-edge)};
 };
 const resizePage=()=>{
  if(win&&!win.isDestroyed()){
   page.setBounds(pageBounds());
   page.setBorderRadius(CONTENT_INNER_RADIUS);
  }
 };
 resizePage();win.on('resize',resizePage);
 protect(win,page.webContents);
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 win.webContents.on('will-navigate',event=>event.preventDefault());
 win.webContents.ipc.handle('pixiv-settings:open',(event,x)=>{
  if(event.senderFrame!==win.webContents.mainFrame)throw new Error('Invalid settings source');
  if(Number.isInteger(x)&&x>=0&&x<win.getContentSize()[0])showDownloadSettings(win,x);
 });
 const windowState=()=>({pinned:win.isAlwaysOnTop(),maximized:win.isMaximized()});
 const sendWindowState=()=>win.webContents.send('pixiv-window:state-changed',windowState());
 let changingPin=false;
 win.on('always-on-top-changed',()=>{if(!changingPin&&!suppressPinEvents.has(win))sendWindowState();});
 win.on('maximize',()=>{resizePage();sendWindowState();});
 win.on('unmaximize',()=>{resizePage();sendWindowState();});
 win.webContents.ipc.handle('pixiv-window:state',event=>{
  if(event.senderFrame!==win.webContents.mainFrame)throw new Error('Invalid window control source');
  return windowState();
 });
 win.webContents.ipc.handle('pixiv-window:action',(event,action)=>{
  if(event.senderFrame!==win.webContents.mainFrame)throw new Error('Invalid window control source');
  switch(action){
   case 'pin':
    changingPin=true;
    try{toggleWindowPin(win);}
    finally{changingPin=false;sendWindowState();}
    break;
   case 'minimize':
    win.minimize();
    break;
   case 'maximize':
    if(win.isMaximized())win.unmaximize();
    else win.maximize();
    break;
   case 'close':
    win.close();
    break;
  }
 });
 win.on('page-title-updated',event=>event.preventDefault());
 let loader;
 const recovery=()=>new StartupLoader(win,{WebContentsView,ipcMain},{
  page:page.webContents,bounds:pageBounds,borderRadius:CONTENT_INNER_RADIUS,
  retry:action=>{
   const history=page.webContents.navigationHistory;
   if(action==='home')return loadPage(HOME_URL);
   if(action==='back'&&history.canGoBack())return history.goBack();
   if(!page.webContents.getURL())return loadInitialPage();
   page.webContents.reload();
  }
 });
 const showFailure=()=>{
  if(win.isDestroyed()||page.webContents.isDestroyed())return;
  if(!loader||loader.disposed||loader.phase==='fading'){
   loader?.dispose();
   const view=loader=recovery();
   view.ready.then(()=>{if(view.phase==='idle')view.fail();}).catch(()=>view.dispose());
  }else if(loader.phase!=='idle')loader.fail();
 };
 page.webContents.on('did-fail-load',(_event,code,_message,_url,main)=>{
  if(main&&code!==-3)showFailure();
 });
 page.webContents.on('render-process-gone',showFailure);
 page.webContents.on('did-start-navigation',details=>{
  if(details.isMainFrame&&!details.isInPlace&&loader&&!loader.disposed&&['error','idle'].includes(loader.phase))loader.start();
 });
 const loadPage=(url,options)=>page.webContents.loadURL(url,options).catch(error=>{
  if(win.isDestroyed()||error.code==='ERR_ABORTED')return;
  fs.writeFileSync(path.join(app.getPath('userData'),'shell-load-error.txt'),String(error.code||'PAGE_LOAD_FAILED'));
  showFailure();
 });
 pageLoaders.set(win,loadPage);
 const navigation=new NavigationControls(
  win.webContents,page.webContents,win.webContents.ipc,
  ()=>loadPage(HOME_URL),
  ()=>createWindow(page.webContents.getURL()),
  loadPage
 );
 win.once('closed',()=>{
  loader?.dispose();
  navigation.dispose();
  if(!page.webContents.isDestroyed())page.webContents.close();
 });
 const loadInitialPage=()=>loadPage(initialURL,initialLoadOptions);
 try{
  await win.loadFile(path.join(__dirname,'titlebar.html'));
  if(win.isDestroyed())return;
  loader=recovery();
  await loader.ready;
  if(win.isDestroyed())return;
  if(maximized)win.maximize();
  showPixivWindow(win);
  loader.start();
  await loadInitialPage();
 }catch(error){
  if(win.isDestroyed())return;
  win.destroy();
  throw error;
 }
}
app.on('window-all-closed',()=>app.quit());
if(!app.requestSingleInstanceLock())app.quit();
else{
 app.on('second-instance',()=>{
  const existing=findPixivWindow();
  if(!existing){
   if(ses)void createWindow().catch(()=>{});
   return;
  }
  showPixivWindow(existing);
 });
 app.whenReady().then(setup).catch(error=>{
  fs.writeFileSync(path.join(app.getPath('userData'),'shell-startup-error.txt'),String(error.stack));app.quit();
 });
}
app.on('will-quit',()=>{
 closeOwnedRefBoards();
 tray?.destroy();
});
app.on('before-quit',event=>{
 if(!ses||closing)return;event.preventDefault();closing=true;
 ses.cookies.flushStore().finally(()=>app.quit());
});
