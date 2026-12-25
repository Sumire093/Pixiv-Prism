'use strict';
const {app,BrowserWindow,session,Menu,Tray,dialog}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const base='https://www.pixiv.net';
const rankingURL=base+'/ranking.php?mode=daily';
const rankedArtworkURL=base+'/artworks/900000004?from=ranking#page-2';
let launchedPicrandFolder,appTray,trayTooltip,trayMenu;
const setToolTip=Tray.prototype.setToolTip;
Tray.prototype.setToolTip=function(label){
 appTray=this;
 trayTooltip=label;
 return setToolTip.call(this,label);
};
require('../gallery-launch.cjs').launchGallery=async directory=>{launchedPicrandFolder=directory;};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const watchdog=setTimeout(()=>{console.error('Navigation integration test timed out');app.exit(1);},22000);
async function until(predicate,label){
 const deadline=Date.now()+6000;
 while(Date.now()<deadline){if(await predicate())return;await pause(15);}
 throw new Error(label);
}
async function verifyPicrandMenu(shellWindow){
 const build=fs.realpathSync(path.join(root,'.build'));
 const directory=fs.mkdtempSync(path.join(build,'picrand-integration-'));
 const settings=path.join(app.getPath('userData'),'download-directory.json');
 const previousSettings=fs.existsSync(settings)?fs.readFileSync(settings):null;
 const showOpenDialog=dialog.showOpenDialog;
 const menuOverlay=()=>shellWindow.contentView.children.find(view=>view.webContents.getURL().endsWith('/settings-menu.html'));
 let menuView,settingsItems,settingsY;
 async function reopenSettings(){
  if(menuOverlay()){
   await menuOverlay().webContents.executeJavaScript('document.getElementById("backdrop").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
   await until(()=>!menuOverlay(),'Previous settings menu did not close');
  }
  await shellWindow.webContents.executeJavaScript('document.getElementById("settings").click()');
  await until(async()=>{
   const view=menuOverlay();
   if(!view||view.webContents.isLoading())return false;
   return view.webContents.executeJavaScript(`(() => {
    const s=document.getElementById('scroll');
    const target=parseFloat(s?.style.getPropertyValue('--scroll-height'))||0;
    return s?.dataset.state==='open' && target>100 && s.getBoundingClientRect().height>=target-1 && document.querySelectorAll('.menu-item').length>0;
   })()`).catch(()=>false);
  },'Settings menu did not finish unrolling');
  menuView=menuOverlay().webContents;
  const info=await menuView.executeJavaScript(`(() => {
   const scroll=document.getElementById('scroll');
   const rect=scroll.getBoundingClientRect();
   const items=[...document.querySelectorAll('.menu-item')].map(btn=>({id:btn.dataset.id,label:btn.textContent,enabled:!btn.disabled}));
   return {y:Math.round(rect.top),height:rect.height,state:scroll.dataset.state,items};
  })()`);
  settingsY=info.y;
  settingsItems=info.items;
  assert.ok(info.height>100,'Settings menu did not expand vertically: '+info.height);
  assert.equal(await shellWindow.webContents.executeJavaScript('document.getElementById("settings").getAttribute("aria-expanded")'),'true');
 }
 async function clickMenuItem(label){
  const target=settingsItems.find(item=>item.label===label);
  assert.ok(target,'Missing settings menu item: '+label);
  await menuView.executeJavaScript(`document.querySelector('.menu-item[data-id=${JSON.stringify(target.id)}]').click()`);
  await until(()=>!menuOverlay(),'Settings menu did not close after choosing '+label);
  assert.equal(await shellWindow.webContents.executeJavaScript('document.getElementById("settings").getAttribute("aria-expanded")'),'false');
 }
 try{
  await reopenSettings();
  assert.equal(settingsY,shellWindow.contentView.children[0].getBounds().y);
  assert.equal(settingsItems.filter(item=>item.label==='Prism 图库').length,1);
  assert.ok(!settingsItems.some(item=>/^picrand$/i.test(item.label)));
  assert.ok(!settingsItems.some(item=>item.label==='下载图片整理'));
  // Verify Escape triggers roll-up dismissal and keyboard navigation moves focus.
  menuView.sendInputEvent({type:'keyDown',keyCode:'Down'});
  menuView.sendInputEvent({type:'keyUp',keyCode:'Down'});
  await until(()=>menuView.executeJavaScript('document.activeElement?.classList.contains("menu-item")'),'ArrowDown did not focus a settings menu item');
  menuView.sendInputEvent({type:'keyDown',keyCode:'Escape'});
  menuView.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await until(()=>!menuOverlay(),'Escape did not roll up and close settings menu');
  assert.equal(await shellWindow.webContents.executeJavaScript('document.getElementById("settings").getAttribute("aria-expanded")'),'false');
  await reopenSettings();
  let labels;
  for(const selected of [path.parse(directory).root,path.join(directory,'绘画 & 收藏','长目录'.repeat(43),'图片'),directory]){
   dialog.showOpenDialog=async()=>({canceled:false,filePaths:[selected]});
   await clickMenuItem('选择下载文件夹…');
   await until(()=>fs.existsSync(settings)&&JSON.parse(fs.readFileSync(settings,'utf8'))===selected,'Fixture download directory was not selected');
   await reopenSettings();
   const current=settingsItems.map(item=>item.label);
   if(labels)assert.deepEqual(current,labels);
   labels=current;
   assert.equal(current[0],'查看当前下载目录…');
   await clickMenuItem(current[0]);
   const overlay=()=>shellWindow.contentView.children.find(view=>view.webContents.getURL().endsWith('/close-dialog.html#directory'));
   await until(()=>overlay()&&!overlay().webContents.isLoading(),'Missing directory dialog');
   const view=overlay().webContents;
   const readPath=()=>view.executeJavaScript('document.querySelector(".modal-desc").textContent');
   await until(async()=>await readPath()===selected,'Full download path did not render');
   assert.deepEqual(await view.executeJavaScript(`[
    document.querySelector('.modal-title').textContent,
    ...[...document.querySelectorAll('.modal-actions button')].map(b=>b.textContent),
    getComputedStyle(document.querySelector('.modal-box')).borderRadius,
    getComputedStyle(document.querySelector('.modal-confirm')).backgroundColor,
    document.querySelector('.modal-desc').scrollWidth<=document.querySelector('.modal-desc').clientWidth
   ]`),['当前下载目录','更改','确认','12px','rgb(0, 120, 212)',true]);
   if(selected===directory){
    const change=()=>view.executeJavaScript('document.querySelector(".modal-cancel").click()');
    let picker;
    dialog.showOpenDialog=async(_win,options)=>{picker=options;return {canceled:true,filePaths:[]};};
    await change();
    await until(()=>picker&&view.executeJavaScript('!document.querySelector(".modal-cancel").disabled'),'Cancel did not return to dialog');
    assert.equal(picker.defaultPath,directory);
    assert.equal(await readPath(),directory);
    assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')),directory);
    const changed=path.join(directory,'绘画 & 收藏');
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[changed]});
    await change();
    await until(async()=>await readPath()===changed,'New directory was not shown');
    assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')),changed);
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});
    await change();
    await until(async()=>await readPath()===directory,'Could not restore test folder');
    const organizePath=path.join(app.getPath('userData'),'download-organize.json');
    await view.executeJavaScript(`(() => {
     const sel=document.getElementById('organize');
     sel.value='artist';
     sel.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await until(()=>fs.existsSync(organizePath)&&JSON.parse(fs.readFileSync(organizePath,'utf8'))==='artist','Download organize mode did not persist');
    await view.executeJavaScript(`(() => {
     const sel=document.getElementById('organize');
     sel.value='flat';
     sel.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await until(()=>JSON.parse(fs.readFileSync(organizePath,'utf8'))==='flat','Download organize mode did not reset to flat');
    fs.rmSync(organizePath,{force:true});
   }
   if(process.env.PIXIV_DIALOG_SCREENSHOT&&selected===directory){
    const bounds=await view.executeJavaScript('document.querySelector(".modal-box").getBoundingClientRect().toJSON()');
    const image=await view.capturePage({x:Math.floor(bounds.x)-30,y:Math.floor(bounds.y)-30,width:Math.ceil(bounds.width)+60,height:Math.ceil(bounds.height)+60});
    fs.writeFileSync(path.join(build,'directory-dialog.png'),image.toPNG());
   }
   await view.executeJavaScript('document.querySelector(".modal-confirm").click()');
   await until(()=>!overlay(),'Directory dialog stayed open');
   assert.equal(JSON.parse(fs.readFileSync(settings,'utf8')),selected);
   await reopenSettings();
  }
  console.log('Settings menu labels unchanged across short and long paths; full paths preserved.');
  await clickMenuItem('Prism 图库');
  assert.equal(launchedPicrandFolder,directory);
  if(process.platform==='win32'){
   launchedPicrandFolder=undefined;
   const popUpContextMenu=appTray.popUpContextMenu;
   try{
    appTray.popUpContextMenu=menu=>{trayMenu=menu;};
    appTray.emit('right-click');
    trayMenu.items.find(item=>item.label==='显示 Prism 图库').click();
    assert.equal(launchedPicrandFolder,directory);
   }finally{
    appTray.popUpContextMenu=popUpContextMenu;
   }
  }
  assert.equal(await shellWindow.contentView.children[0].webContents.executeJavaScript('typeof window.picrand'),'undefined');
  await reopenSettings();
  await clickMenuItem('恢复每次询问保存位置');
  await reopenSettings();
  assert.equal(settingsItems[0].label,'下载目录：每次询问');
  assert.equal(settingsItems[0].enabled,false);
  await menuView.executeJavaScript('document.getElementById("backdrop").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}))');
  await until(()=>!menuOverlay(),'Backdrop click did not roll up and close settings menu');
 }finally{
  dialog.showOpenDialog=showOpenDialog;
  if(previousSettings)fs.writeFileSync(settings,previousSettings);
  else fs.rmSync(settings,{force:true});
  const resolved=fs.realpathSync(directory);
  if(path.dirname(resolved)===build&&path.basename(resolved).startsWith('picrand-integration-'))fs.rmSync(resolved,{recursive:true,force:true});
 }
}
const fixtureReady=app.whenReady().then(()=>{
 const fixtureSession=session.fromPartition('persist:pixiv-probe');
 fixtureSession.protocol.handle('https',request=>new Response(
  '<!doctype html><main style="height:400px"><h1>Artwork fixture</h1><p>Local artwork content for testing the complete Pixiv window and independent navigation.</p>'+
  (request.url===rankingURL?`<a id="ranked-artwork" target="_blank" href="${rankedArtworkURL}">Ranked artwork</a>`:'')+'</main>',
  {headers:{'Content-Type':'text/html; charset=utf-8'}}
 ));
});
process.argv.push('--smoke');
require('../shell-main.cjs');

fixtureReady.then(async()=>{
 await until(()=>BrowserWindow.getAllWindows().length===1,'The first window did not open');
 const win=BrowserWindow.getAllWindows()[0];
 const page=win.contentView.children[0];
 await until(
  ()=>page.webContents.getURL()===base+'/'&&win.contentView.children.length===1,
  'Startup layer did not leave the homepage view'
 );
 if(process.platform==='win32'){
  assert.equal(trayTooltip,'Prism');
  assert.equal(appTray.isDestroyed(),false);
  app.once('will-quit',()=>assert.equal(appTray.isDestroyed(),true));
 }
 assert.equal(await win.webContents.executeJavaScript("document.title"),"Prism");
 assert.equal(await win.webContents.executeJavaScript("document.querySelector('.titlebar > img, .app-name')"),null);
 const bar=await win.webContents.executeJavaScript('({height:document.querySelector(".titlebar").getBoundingClientRect().height,bg:getComputedStyle(document.querySelector(".titlebar")).backgroundColor,bodyBg:getComputedStyle(document.body).backgroundColor,backX:document.getElementById("back").getBoundingClientRect().left,forwardX:document.getElementById("forward").getBoundingClientRect().left})');
 const pageBox=page.getBounds();
 const websiteY=pageBox.y;
 const [contentWidth,contentHeight]=win.getContentSize();
 assert.equal(bar.height,48);assert.equal(websiteY,bar.height);
 assert.equal(bar.bg,'rgb(250, 250, 250)');
 assert.equal(bar.bodyBg,'rgb(250, 250, 250)');
 assert.deepEqual(pageBox,{x:9,y:48,width:contentWidth-18,height:contentHeight-57});
 const frame=await win.webContents.executeJavaScript(`(() => {
  const el=document.querySelector('.content-frame');
  const r=el.getBoundingClientRect(),s=getComputedStyle(el);
  return {left:r.left,top:r.top,rightGap:innerWidth-r.right,bottomGap:innerHeight-r.bottom,radius:s.borderRadius,borderW:parseFloat(s.borderTopWidth),borderColor:s.borderTopColor};
 })()`);
 assert.equal(frame.left,8);
 assert.equal(frame.top,47);
 assert.ok(Math.abs(frame.rightGap-8)<=1,JSON.stringify(frame));
 assert.ok(Math.abs(frame.bottomGap-8)<=1,JSON.stringify(frame));
 assert.equal(frame.radius,'10px');
 assert.ok(frame.borderW>0&&frame.borderW<=1.1,JSON.stringify(frame));
 assert.equal(frame.borderColor,'rgb(220, 220, 220)');
 const leftControls=await win.webContents.executeJavaScript(`[...document.querySelectorAll('.history-buttons > button, #id-search')].map(el=>{
  const btn=el.tagName==='BUTTON'?el:el.querySelector('#search-submit');
  const {x,width,height}=btn.getBoundingClientRect();
  const svg=btn.querySelector('svg').getBoundingClientRect();
  return {id:el.id,x,width,height,radius:getComputedStyle(btn).borderRadius,svgW:svg.width,svgH:svg.height};
 })`);
 assert.deepEqual(leftControls.map(item=>item.id),['back','forward','home','new-window','settings','id-search']);
 assert.equal(leftControls[0].x,12);
 for(const [index,item] of leftControls.entries()){
  assert.equal(item.width,28);
  assert.equal(item.height,28);
  assert.equal(item.radius,'50%');
  assert.equal(item.x,leftControls[0].x+32*index);
  assert.equal(item.svgW,16);
  assert.equal(item.svgH,16);
 }
 async function buttons(){return win.webContents.executeJavaScript('({back:document.getElementById("back").disabled,forward:document.getElementById("forward").disabled})');}
 async function click(id,window=win){await window.webContents.executeJavaScript('document.getElementById('+JSON.stringify(id)+').click()');}
 const controls=await win.webContents.executeJavaScript(`[...document.querySelectorAll('.window-buttons button')].map(button=>{
  const {x,width,height}=button.getBoundingClientRect();
  return {id:button.id,x,width,height,radius:getComputedStyle(button).borderRadius};
 })`);
 assert.deepEqual(controls.map(button=>button.id),['pin','minimize','maximize','close']);
 for(const [index,button] of controls.entries()){
  assert.equal(button.width,28);
  assert.equal(button.height,28);
  assert.equal(button.radius,'8px');
  assert.equal(button.x,controls[0].x+32*index);
 }
 const pinned=()=>win.webContents.executeJavaScript('document.getElementById("pin").getAttribute("aria-pressed")');
 await click('pin');
 try {
  await until(async()=>win.isAlwaysOnTop()&&await pinned()==='true','Pin did not enable always-on-top');
 } catch(error) {
  console.error('Pin state',win.isAlwaysOnTop(),await pinned(),await win.webContents.executeJavaScript('window.pixivWindow.state()'));
  throw error;
 }
 await click('pin');
 await until(async()=>!win.isAlwaysOnTop()&&await pinned()==='false','Pin did not clear always-on-top');
 const maximized=()=>win.webContents.executeJavaScript('document.getElementById("maximize").dataset.maximized');
 await click('maximize');
 await until(async()=>win.isMaximized()&&await maximized()==='true','Maximize did not update the restore button');
 await click('maximize');
 await until(async()=>!win.isMaximized()&&await maximized()==='false','Restore did not return to the regular window');
 await click('minimize');
 await until(()=>win.isMinimized(),'Minimize did not hide the window');
 win.restore();
 assert.equal(await page.webContents.mainFrame.executeJavaScript('typeof window.pixivWindow'),'undefined');
 await until(async()=>{const state=await buttons();return state.back&&state.forward;},'Initial history buttons must both be disabled');
 const evalBar=expression=>win.webContents.executeJavaScript(expression);
 const searchLayout=()=>evalBar(`(() => {
  const rect=id=>document.getElementById(id).getBoundingClientRect();
  const box=rect('id-search'),icon=rect('search-submit');
  return {left:box.left,width:box.width,icon:icon.x,rightGap:box.right-icon.right,
   afterSettings:box.left-rect('settings').right,drag:rect('pin').left-box.right,
   round:icon.width===icon.height&&getComputedStyle(document.getElementById('search-submit')).borderRadius==='50%',
   active:document.activeElement.id,placeholder:document.getElementById('search-id').placeholder,
   label:document.getElementById('search-id').getAttribute('aria-label')};
 })()`);
 const pressKey=keyCode=>{
  win.webContents.sendInputEvent({type:'keyDown',keyCode});
  if(keyCode==='Enter')win.webContents.sendInputEvent({type:'char',keyCode:'\r'});
  win.webContents.sendInputEvent({type:'keyUp',keyCode});
 };
 const original=win.getSize();
 win.setSize(800,original[1]);
 win.focus();win.webContents.focus();
 await pause(120);
 const small=await searchLayout();
 assert.equal(small.width,28);assert.equal(small.afterSettings,4);
 assert.ok(small.round);
 await click('search-submit');
 await pause(360);
 const expanded=await searchLayout();
 assert.equal(expanded.left,small.left);
 assert.ok(expanded.icon>small.icon+150&&expanded.rightGap<6&&expanded.drag>70,JSON.stringify(expanded));
 assert.equal(expanded.active,'search-id');
 assert.ok(expanded.round);
 assert.equal(expanded.placeholder,'');
 assert.equal(expanded.label,'作品 ID');
 await evalBar('document.getElementById("search-id").value="12a"');
 await click('search-submit');
 assert.equal(await evalBar('document.getElementById("search-id").ariaInvalid'),'true');
 assert.equal(page.webContents.getURL(),base+'/');
 await win.webContents.insertText('900000006');
 assert.equal(await evalBar('document.getElementById("search-id").value'),'900000006');
 pressKey('Enter');
 await until(()=>page.webContents.getURL()===base+'/artworks/900000006','Artwork ID via Enter did not navigate');
 await pause(320);
 assert.equal((await searchLayout()).width,28);
 await click('search-submit');
 await pause(330);
 await click('search-kind');
 await pause(300);
 assert.equal((await searchLayout()).placeholder,'');
 assert.equal((await searchLayout()).label,'画师 ID');
 assert.equal(await evalBar('document.querySelector(".kind-labels span:last-child").getBoundingClientRect().top===document.querySelector(".kind-mask").getBoundingClientRect().top'),true);
 await win.webContents.insertText(' １２３４５ ');
 await click('search-submit');
 await until(()=>page.webContents.getURL()===base+'/users/12345','Artist ID via magnifier did not navigate');
 await click('back');
 await until(()=>page.webContents.getURL()===base+'/artworks/900000006','ID history back failed');
 await click('back');
 await until(()=>page.webContents.getURL()===base+'/','ID history home failed');
 await click('search-submit');
 await click('search-kind');
 pressKey('Escape');
 await until(()=>evalBar('document.getElementById("search-fields").inert'),'Escape did not collapse search');
 win.setSize(...original);
 console.log('ID search verified',expanded);
 await page.webContents.loadURL(base+'/b');
 await until(async()=>!(await buttons()).back,'Back must enable after visiting a second artwork');
 await click('back');
 await until(async()=>page.webContents.getURL()===base+'/'&&!(await buttons()).forward,'Back button did not restore the previous artwork');
 await click('forward');
 await until(async()=>page.webContents.getURL()===base+'/b'&&(await buttons()).forward,'Forward button did not return to the artwork');
 await until(()=>!page.webContents.isLoadingMainFrame(),'Second artwork did not finish navigating');
 await page.webContents.mainFrame.executeJavaScript('history.pushState({},"","/c")',true);
 await until(()=>page.webContents.getURL()===base+'/c','SPA history did not commit');
 await click('back');
 await until(async()=>page.webContents.getURL()===base+'/b'&&!(await buttons()).forward,'SPA history must be navigable with the same controls');
 const artworkURL=base+'/d?view=large#page-2';
 await page.webContents.loadURL(artworkURL);
 await until(async()=>(await buttons()).forward,'A new page must clear forward history');
 const homeX=await win.webContents.executeJavaScript('document.getElementById("home").getBoundingClientRect().left');
 assert.ok(homeX>bar.forwardX,'Home should sit beside Forward');
 await click('home');
 await until(()=>page.webContents.getURL()===base+'/','Home button did not open the homepage');
 await click('back');
 await until(()=>page.webContents.getURL()===artworkURL,'Back did not return from the homepage');
 assert.equal(await page.webContents.mainFrame.executeJavaScript('typeof window.pixivNavigation'),'undefined');
 const newWindowX=await win.webContents.executeJavaScript('document.getElementById("new-window").getBoundingClientRect().left');
 assert.ok(newWindowX>homeX,'New Window should sit beside Home');
 const settingsX=await win.webContents.executeJavaScript('document.getElementById("settings").getBoundingClientRect().left');
 assert.ok(settingsX>newWindowX,'Settings should sit beside New Window');
 assert.equal(await page.webContents.mainFrame.executeJavaScript('typeof window.pixivSettings'),'undefined');
 await page.webContents.mainFrame.executeJavaScript('document.body.dataset.comparison="source"');
 const sourceHistory=page.webContents.navigationHistory.getAllEntries().map(entry=>entry.url);

 await click('new-window');
 await until(()=>BrowserWindow.getAllWindows().length===2,'The + button did not open an independent window');
 const comparison=BrowserWindow.getAllWindows().find(window=>window!==win);
 const comparisonPage=comparison.contentView.children[0].webContents;
 await until(()=>comparisonPage.getURL()===artworkURL,'The duplicate lost the current URL');
 assert.equal(comparisonPage.session,page.webContents.session);
 assert.equal(comparisonPage.navigationHistory.canGoBack(),false);
 assert.equal(comparison.getParentWindow(),null);
 await click('home',comparison);
 await until(()=>comparisonPage.getURL()===base+'/','The new window could not navigate independently');
 assert.equal(page.webContents.getURL(),artworkURL);
 assert.deepEqual(page.webContents.navigationHistory.getAllEntries().map(entry=>entry.url),sourceHistory);
 assert.equal(await page.webContents.mainFrame.executeJavaScript('document.body.dataset.comparison'),'source');

 await click('close',comparison);
 await until(()=>comparison.isDestroyed(),'Close did not exit the duplicate window');
 await click('new-window');
 await until(()=>BrowserWindow.getAllWindows().length===2,'Closing the duplicate disabled the original window');
 const remaining=BrowserWindow.getAllWindows().find(window=>window!==win);
 const remainingPage=remaining.contentView.children[0].webContents;
 await until(()=>remainingPage.getURL()===artworkURL,'The second duplicate did not load');
 win.destroy();
 await click('home',remaining);
 await until(()=>remainingPage.getURL()===base+'/','Closing the original disabled the duplicate');
 if(process.platform==='win32')assert.equal(appTray.isDestroyed(),false);
 await verifyPicrandMenu(remaining);
 await remainingPage.loadURL(rankingURL);
 async function openRankedArtwork(){
  await remainingPage.executeJavaScript('document.getElementById("ranked-artwork").click()');
  await until(()=>BrowserWindow.getAllWindows().length===2,'Ranked artwork did not open in a separate window');
  const window=BrowserWindow.getAllWindows().find(candidate=>candidate!==remaining);
  const content=window.contentView.children[0]?.webContents;
  assert.ok(content,'Ranked artwork opened without the Pixiv window frame');
  await until(()=>content.getURL()===rankedArtworkURL,'Ranked artwork lost its destination');
  assert.equal(content.session,remainingPage.session);
  assert.equal(remainingPage.getURL(),rankingURL);
  return{window,content};
 }
 remaining.setSize(1100,750);
 const normalSize=remaining.getSize();
 const artwork=await openRankedArtwork();
 // Windows can round frame dimensions when converting between logical and physical pixels.
 assert.ok(artwork.window.getSize().every((size,index)=>Math.abs(size-normalSize[index])<=2),
  'Ranked artwork did not match the ranking window size');
 assert.equal(artwork.content.navigationHistory.canGoBack(),false);
 await click('home',artwork.window);
 await until(()=>artwork.content.getURL()===base+'/','Artwork Home button did not navigate');
 await click('back',artwork.window);
 await until(()=>artwork.content.getURL()===rankedArtworkURL,'Artwork Back button did not navigate');
 await click('forward',artwork.window);
 await until(()=>artwork.content.getURL()===base+'/','Artwork Forward button did not navigate');
 await click('close',artwork.window);
 await until(()=>artwork.window.isDestroyed(),'Closing the artwork window failed');
 remaining.maximize();
 await until(()=>remaining.isMaximized(),'Ranking fixture window did not maximize');
 const maximizedArtwork=await openRankedArtwork();
 await until(()=>maximizedArtwork.window.isMaximized(),'Ranked artwork did not inherit the maximized state');
 await click('close',maximizedArtwork.window);
 await until(()=>maximizedArtwork.window.isDestroyed(),'Closing the maximized artwork window failed');
 assert.equal(remainingPage.getURL(),rankingURL);
 async function exitView(){
  await until(()=>remaining.contentView.children.some(v=>v.webContents.getURL().endsWith('/close-dialog.html')),'Missing close prompt');
  const overlay=remaining.contentView.children.at(-1);
  await until(()=>!overlay.webContents.isLoading(),'Close prompt did not load');
  assert.deepEqual(overlay.getBounds(),{x:0,y:0,width:remaining.getContentSize()[0],height:remaining.getContentSize()[1]});
  return overlay.webContents;
 }
 async function checkCancelled(){
  await until(()=>remaining.contentView.children.length===1,'Close prompt stayed open');
  assert.equal(remainingPage.getURL(),rankingURL);
  assert.equal(remaining.contentView.children[0].webContents,remainingPage);
  if(appTray)assert.equal(appTray.isDestroyed(),false);
 }
 await click('close',remaining);
 const prompt=await exitView();
 await until(()=>prompt.executeJavaScript('document.body.classList.contains("open") && getComputedStyle(document.querySelector(".modal-box")).opacity==="1" && getComputedStyle(document.querySelector(".modal-box")).transform==="none"'),'Close prompt open animation did not complete');
 remaining.close();
 await pause(80);
 assert.equal(remaining.contentView.children.length,2);
 assert.deepEqual(await prompt.executeJavaScript(`[
   document.querySelector('.modal-title').textContent,document.querySelector('.modal-desc').textContent,
   getComputedStyle(document.querySelector('.modal-box')).borderRadius,
   getComputedStyle(document.querySelector('.modal-confirm')).backgroundColor
 ]`),['确认关闭','确定要退出了？','12px','rgb(0, 120, 212)']);
 const closeAnim=await prompt.executeJavaScript(`new Promise(resolve=>{
   const box=document.querySelector('.modal-box'),seen=new Set();
   const done=()=>{box.removeEventListener('transitionstart',onStart);resolve({closing:document.body.classList.contains('closing'),props:[...seen].sort()});};
   const timer=setTimeout(done,220);
   function onStart(event){
     if(event.target===box){
       seen.add(event.propertyName);
       if(seen.has('opacity')&&seen.has('transform')){clearTimeout(timer);done();}
     }
   }
   box.addEventListener('transitionstart',onStart);
   document.querySelector('.modal-cancel').click();
 })`);
 assert.deepEqual(closeAnim,{closing:true,props:['opacity','transform']});
 await checkCancelled();
 remaining.close();
 const keyboard=await exitView();
 keyboard.sendInputEvent({type:'keyDown',keyCode:'Escape'});
 keyboard.sendInputEvent({type:'keyUp',keyCode:'Escape'});
 await checkCancelled();
 if(appTray){
  trayMenu.items.find(item=>item.label==='退出 Prism').click();
  await (await exitView()).executeJavaScript('document.querySelector(".modal-overlay").click()');
  await checkCancelled();
 }
 await click('close',remaining);
 const finalPrompt=await exitView();
 const report={at:new Date().toISOString(),execution:'local-electron-integration',titlebar:bar,websiteY,
  newWindowIndependent:true,exactURLPreserved:true,sharedSession:true,closeEitherWindow:true,homeAndBack:true,normalBackForward:true,spaBackForward:true,newBranchClearsForward:true,remoteBridgeIsolated:true,startupOverlayRemoved:true,picrandMenuLaunchesSelectedDirectory:true,rankingPopupNavigation:true,rankingPopupInheritsSize:true};
 remaining.once('closed',()=>{
  clearTimeout(watchdog);
  report.exitConfirmation=true;
  fs.writeFileSync(path.join(root,'navigation-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 });
 await finalPrompt.executeJavaScript('document.querySelector(".modal-confirm").click()');
}).catch(error=>{console.error(error.stack);app.exit(1);});
