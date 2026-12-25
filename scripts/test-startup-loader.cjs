'use strict';
const {app,BrowserWindow,WebContentsView,ipcMain}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {StartupLoader}=require('../startup-loader.cjs');
const http=require('node:http');
const root=path.resolve(__dirname,'..');
app.setPath('userData',path.join(root,'.loader-test-profile'));
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(predicate,label){
 const limit=Date.now()+6000;
 while(Date.now()<limit){if(await predicate())return;await pause(15);}
 throw new Error(label);
}
const watchdog=setTimeout(()=>{console.error('Integration test timed out');app.exit(1);},10000);
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:900,height:650,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});
 const phases=[],began=Date.now();
 const loader=new StartupLoader(win,{WebContentsView,ipcMain},{minVisible:1200,pollEvery:80,onPhase:phase=>phases.push({phase,elapsed:Date.now()-began})});
 await loader.ready;
 win.show();
 await pause(100);
 const initial=await loader.view.webContents.executeJavaScript('({opacity:getComputedStyle(document.getElementById("loading-screen")).opacity,animation:getComputedStyle(document.querySelector(".spinner")).animationName,logo:document.querySelector(".logo").naturalWidth})');
 assert.equal(initial.opacity,'1');assert.equal(initial.animation,'spin');assert(initial.logo>0);
 console.log('initial',JSON.stringify(initial));
 loader.start();
 const page='<!doctype html><html><body style="margin:0;background:#edf5fc"><iframe src="/pending" hidden></iframe><main id="fixture" style="width:700px;height:400px"></main><script>setTimeout(()=>{document.getElementById("fixture").innerHTML="<h1>pixiv</h1><p>Visible page content is ready even while a third party subframe remains loading.</p><img src=\\"/icon.png\\" width=\\"160\\" height=\\"160\\">";},350);</script></body></html>';
 let pendingResponse;
 const server=http.createServer((request,response)=>{
  if(request.url==='/pending'){pendingResponse=response;return;}
  if(request.url==='/icon.png'){response.writeHead(200,{'Content-Type':'image/png'});response.end(fs.readFileSync(path.join(root,'assets','pixiv.png')));return;}
  response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
  response.end(page);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 let pageLoadCompleted=false;
 win.loadURL('http://127.0.0.1:'+server.address().port+'/').then(()=>{pageLoadCompleted=true;}).catch(()=>{});
 assert.equal(loader.phase,'loading');
 await until(()=>loader.phase==='fading','Loading layer did not start fading');
 assert.equal(pageLoadCompleted,false,'The deliberately pending iframe unexpectedly finished');
 let midOpacity=null;
 await until(async()=>{
  if(loader.disposed)return false;
  const value=Number(await loader.view.webContents.executeJavaScript('getComputedStyle(document.getElementById("loading-screen")).opacity'));
  if(value>0.02&&value<0.98){midOpacity=value;return true;}
  return false;
 },'CSS fade did not produce an intermediate opacity');
 await until(()=>loader.disposed,'Loading layer was not removed after fading');
 assert.equal(win.contentView.children.length,0);
 const report={at:new Date().toISOString(),execution:'local-electron-integration',initialLoadingVisible:true,spinnerAnimated:true,logoDecoded:true,blankPageStayedCovered:true,fadeIntermediateOpacity:midOpacity,overlayRemoved:true,pendingSubframeDidNotBlock:true,phases};
 fs.writeFileSync(path.join(root,'startup-loading-verification.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report));
 clearTimeout(watchdog);pendingResponse?.end();server.closeAllConnections();server.close();win.destroy();app.quit();
}).catch(error=>{console.error(error.stack);app.exit(1);});