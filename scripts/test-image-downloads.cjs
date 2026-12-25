'use strict';
const {app,BrowserWindow,session,net}=require('electron');
const bundle=process.argv.find(value=>value.startsWith('--archive='))?.slice(10);
const {OriginalImageDownloads,isAllowedBrowserDownload}=require(bundle?require('node:path').resolve(bundle,'image-downloads.cjs'):'../image-downloads.cjs');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
app.setPath('userData',path.join(root,'.download-test-profile'));
const watchdog=setTimeout(()=>{console.error('Image download integration timed out');app.exit(1);},20000);
function trackToast(){
 window.downloadToastResult=new Promise(resolve=>{
  let toast,start,style;
  const observer=new MutationObserver(()=>{
   if(!toast){
    toast=document.querySelector('[role="status"]');
    if(!toast)return;
    start=performance.now();
    const rect=toast.getBoundingClientRect();
    const computed=getComputedStyle(toast),animation=toast.getAnimations()[0]?.effect;
    style={text:toast.textContent,center:rect.left+rect.width/2-innerWidth/2,bottom:parseFloat(computed.bottom),
     pointerEvents:computed.pointerEvents,background:computed.backgroundColor,color:computed.color,
     animationDuration:animation?.getTiming().duration,opacity:animation?.getKeyframes().map(frame=>Number(frame.opacity))};
   }else if(!toast.isConnected){
    observer.disconnect();resolve({...style,duration:performance.now()-start});
   }
  });
  observer.observe(document.documentElement,{childList:true});
 });
}
app.whenReady().then(async()=>{
 const directory=await fs.mkdtemp(path.join(root,'.build','download-integration-'));
 const fixture=await fs.readFile(path.join(root,'assets','pixiv.png'));
 const page='https://www.pixiv.net/artworks/900000002';
 const filename='900000002-0123456789abcdef0123456789abcdef_p1.png';
 const original='https://i.pximg.net/img-original/img/2026/10/30/00/00/00/'+filename;
 const calls=[];
 const ses=session.fromPartition('download-integration');
 await ses.cookies.set({url:'https://www.pixiv.net',name:'fixture-session',value:'local-only',secure:true});
 ses.protocol.handle('https',request=>{
  const url=new URL(request.url);
  calls.push({host:url.hostname,path:url.pathname,referer:request.headers.get('referer')});
  if(url.hostname==='www.pixiv.net'&&url.pathname.includes('/ajax/')){
   return new Response(JSON.stringify({error:false,body:[{urls:{original:original.replace('_p1.','_p0.')}},{urls:{original}}]}),{headers:{'content-type':'application/json'}});
  }
  if(request.url===original)return new Response(fixture,{headers:{'content-type':'image/png','content-length':String(fixture.length)}});
  if(url.hostname==='external.test'&&url.pathname==='/payload.zip'){
   return new Response('external-zip',{headers:{'content-type':'application/zip','content-disposition':'attachment; filename="payload.zip"'}});
  }
  if(url.hostname==='www.pixiv.net'&&url.pathname==='/export.txt'){
   return new Response('pixiv-export',{headers:{'content-type':'text/plain','content-disposition':'attachment; filename="export.txt"'}});
  }
  return new Response('<!doctype html><main>Local fixture, no remote Pixiv requests.</main>',{headers:{'content-type':'text/html'}});
 });
 const win=new BrowserWindow({show:false,webPreferences:{session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true,
  preload:path.join(root,'image-transfer-preload.cjs'),backgroundThrottling:false}});
 await win.loadURL(page);
 const chosen=path.join(directory,'保存的原图.png');let saveOptions,menu,downloadDirectory=null;
 const controller=new OriginalImageDownloads(win,win.webContents,{
  Menu:{buildFromTemplate:template=>({popup(){menu=template;}})},
  dialog:{showSaveDialog:async(_window,options)=>{saveOptions=options;return{canceled:false,filePath:chosen};},showMessageBox:async()=>({response:0})},
  app,net,getDirectory:()=>downloadDirectory
 });
 async function downloadAndCheckToast(srcURL,destination){
  await win.webContents.executeJavaScript(`(${trackToast})()`);
  menu=null;
  win.webContents.emit('context-menu',{}, {mediaType:'image',srcURL,frame:win.webContents.mainFrame});
  assert.equal(menu?.[0]?.label,'下载原图');
  menu[0].click();
  const toast=await win.webContents.executeJavaScript('window.downloadToastResult');
  assert.equal(toast.text,'下载完成');
  assert.ok(Math.abs(toast.center)<1&&Math.abs(toast.bottom-28)<1);
  assert.equal(toast.pointerEvents,'none');
  assert.equal(toast.background,'rgb(255, 255, 255)');
  assert.equal(toast.color,'rgb(0, 0, 0)');
  assert.equal(toast.animationDuration,2000);
  assert.deepEqual(toast.opacity,[0,1,1,0]);
  assert.ok(toast.duration>=1900&&toast.duration<=2300,`Unexpected toast duration ${toast.duration} ms`);
  assert.deepEqual(await require('../pixiv-xmp.cjs').readSource(destination),{id:'900000002',index:1});
  return Math.round(toast.duration);
 }
 const preview=original.replace('/img-original/','/c/1200x1200/img-master/').replace('.png','_master1200.jpg');
 const manualToastMs=await downloadAndCheckToast(preview,chosen);
 assert.equal(path.basename(saveOptions.defaultPath),filename);
 assert.ok(calls.filter(call=>call.path.includes('/ajax/')||call.host==='i.pximg.net').every(call=>call.referer===(call.host==='i.pximg.net'?'https://www.pixiv.net/':page)));
 downloadDirectory=directory;saveOptions=null;
 await win.loadURL(original);
 const automaticToastMs=await downloadAndCheckToast(original,path.join(directory,filename));
 assert.equal(saveOptions,null);
 const blockedDownloads=[];
 const pixivDownloadPath=path.join(directory,'pixiv-export.txt');
 let pixivDownloadDone;
 const pixivDownloadReady=new Promise(resolve=>{pixivDownloadDone=resolve;});
 ses.on('will-download',(event,item,webContents)=>{
  const pageURL=webContents&&!webContents.isDestroyed()?webContents.getURL():'';
  const chain=typeof item.getURLChain==='function'?item.getURLChain():[];
  if(isAllowedBrowserDownload(pageURL,[...chain,item.getURL()])){
   item.setSavePath(pixivDownloadPath);
   item.once('done',(_e,state)=>pixivDownloadDone(state));
   return;
  }
  blockedDownloads.push({pageURL,url:item.getURL()});
  event.preventDefault();
  try{item.cancel();}catch{}
  if(webContents&&!webContents.isDestroyed()){
   try{webContents.send('pixiv-download:toast','暂不支持下载非 Pixiv 站点的文件');}catch{}
  }
 });
 await win.loadURL('https://external.test/page');
 await win.webContents.executeJavaScript(`new Promise(r=>{const a=document.createElement('a');a.href='https://external.test/payload.zip';a.download='payload.zip';document.body.append(a);a.click();r();})`);
 const blockedToast=await win.webContents.executeJavaScript(`new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(new Error('No blocked toast')),3000);const check=()=>{const el=document.querySelector('[role="status"]');if(el){clearTimeout(t);resolve(el.textContent);}else setTimeout(check,20);};check();})`);
 assert.equal(blockedToast,'暂不支持下载非 Pixiv 站点的文件');
 assert.equal(blockedDownloads.length,1);
 assert.equal(blockedDownloads[0].url,'https://external.test/payload.zip');
 await win.loadURL(page);
 await win.webContents.executeJavaScript(`new Promise(r=>{const a=document.createElement('a');a.href='https://www.pixiv.net/export.txt';a.download='export.txt';document.body.append(a);a.click();r();})`);
 assert.equal(await pixivDownloadReady,'completed');
 assert.equal(await fs.readFile(pixivDownloadPath,'utf8'),'pixiv-export');
 const report={at:new Date().toISOString(),execution:'electron-session-protocol-fixture',originalBytes:fixture.length,
  sha256:crypto.createHash('sha256').update(fixture).digest('hex'),selectedPage:1,originalExtension:'png',
  chosenSavePathUsed:true,xmpVerified:true,pixivRefererPreserved:true,externalDownloadBlocked:true,remoteRequests:false,manualToastMs,automaticToastMs};
 await fs.writeFile(path.join(root,'download-verification.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
 controller.dispose();win.destroy();ses.protocol.unhandle('https');
 await fs.rm(directory,{recursive:true,force:true});clearTimeout(watchdog);app.quit();
}).catch(error=>{console.error(error.stack);app.exit(1);});
