'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const vm=require('node:vm');
const {StartupLoader,CONTENT_READY_SOURCE}=require('../startup-loader.cjs');

function fixture(t,options={}){
 t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:0});
 const ipcMain=new EventEmitter();
 class Contents extends EventEmitter{
  constructor(){super();this.mainFrame={executeJavaScript:code=>this.executeJavaScript(code)};this.destroyed=false;this.messages=[];}
  loadFile(){return Promise.resolve();}
  getURL(){return 'https://www.pixiv.net/';}
  executeJavaScript(){return Promise.resolve(this.readyContent||false);}
  setWindowOpenHandler(){}
  send(channel,state){this.messages.push({channel,state});}
  isDestroyed(){return this.destroyed;}
  close(){this.destroyed=true;}
 }
 class View{
  constructor(){this.webContents=new Contents();}
  setBounds(bounds){this.bounds=bounds;}
  setBackgroundColor(color){this.color=color;}
 }
 const win=new EventEmitter();
 win.webContents=new Contents();win.getContentSize=()=>[1100,700];win.isDestroyed=()=>false;
 const children=[];
 win.contentView={addChildView:view=>children.push(view),removeChildView:view=>children.splice(children.indexOf(view),1)};
 const loader=new StartupLoader(win,{WebContentsView:View,ipcMain},{pollEvery:1000000,...options});
 t.after(()=>loader.dispose());
 return {loader,win,ipcMain,children,trusted:{sender:loader.view.webContents,senderFrame:loader.view.webContents.mainFrame}};
}
test('blank page stays covered; content fades after minimum display and releases the overlay',async t=>{
 const {loader,win,ipcMain,children,trusted}=fixture(t);
 await loader.ready;loader.start();
 await loader.check();assert.equal(loader.phase,'loading');assert.equal(children.length,1);
 t.mock.timers.tick(300);win.webContents.readyContent=true;
 await loader.check();assert.equal(loader.phase,'waiting');
 t.mock.timers.tick(199);assert.equal(loader.phase,'waiting');
 t.mock.timers.tick(1);assert.equal(loader.phase,'fading');
 ipcMain.emit('pixiv-startup:faded',{sender:win.webContents,senderFrame:win.webContents.mainFrame});
 assert.equal(children.length,1);
 ipcMain.emit('pixiv-startup:faded',trusted);
 assert.equal(loader.phase,'done');assert.equal(children.length,0);
 assert.equal(win.webContents.listenerCount('dom-ready'),0);
 assert.equal(ipcMain.listenerCount('pixiv-startup:retry'),0);
});
test('subframe failures are ignored; main failure retries only through the trusted loading frame',async t=>{
 let retries=0;
 const {loader,win,ipcMain,trusted}=fixture(t,{retry:()=>{retries++;}});
 await loader.ready;loader.start();
 win.webContents.emit('did-fail-load',{},-105,'network','https://ad.example/',false);
 win.webContents.emit('did-fail-load',{},-3,'aborted','https://www.pixiv.net/',true);
 assert.equal(loader.phase,'loading');
 win.webContents.emit('did-fail-load',{},-105,'network','https://www.pixiv.net/',true);
 assert.equal(loader.phase,'error');
 ipcMain.emit('pixiv-startup:retry',{sender:win.webContents,senderFrame:win.webContents.mainFrame});
 assert.equal(retries,0);
 ipcMain.emit('pixiv-startup:retry',trusted);await Promise.resolve();
 assert.equal(retries,1);assert.equal(loader.phase,'loading');
});
test('a stale ready response cannot hide a newer failure; slow loads recover without automatic reload',async t=>{
 const {loader,win,children}=fixture(t);
 await loader.ready;loader.start();
 let resolve;
 win.webContents.executeJavaScript=()=>new Promise(r=>{resolve=r;});
 const pending=loader.check();loader.fail();resolve(true);await pending;
 assert.equal(loader.phase,'error');assert.equal(children.length,1);
 loader.start();t.mock.timers.tick(15000);assert.equal(loader.phase,'slow');
 win.webContents.executeJavaScript=async()=>true;
 await loader.check();t.mock.timers.tick(0);assert.equal(loader.phase,'fading');
 t.mock.timers.tick(900);assert.equal(loader.phase,'done');assert.equal(children.length,0);
});
test('content readiness rejects a blank or hidden document and accepts rendered content or a login form',()=>{
 const box={width:500,height:300};
 const makeRoot=(text,images=[],tagName='MAIN')=>({innerText:text,tagName,getBoundingClientRect:()=>box,querySelectorAll:()=>images});
 const run=(root,state='complete',style={display:'block',visibility:'visible',opacity:'1'})=>vm.runInNewContext(CONTENT_READY_SOURCE,{
  document:{readyState:state,body:root,querySelectorAll:()=>[root]},getComputedStyle:()=>style
 });
 assert.equal(run(makeRoot('')),false);
 assert.equal(run(makeRoot('A meaningful page title and content rendered here.'),'loading'),false);
 assert.equal(run(makeRoot('A meaningful page title and content rendered here.'),'complete',{display:'none',visibility:'visible',opacity:'1'}),false);
 const image={complete:true,naturalWidth:600,naturalHeight:400,getBoundingClientRect:()=>box};
 assert.equal(run(makeRoot('实际作品标题和作者名称',[image]),'interactive'),true);
 assert.equal(run(makeRoot('登录 pixiv 账号，开始发现喜欢的作品',[],'FORM'),'interactive'),true);
});
test('a header search form cannot hide already rendered div-based page content',()=>{
 const box={width:800,height:500};
 const searchForm={tagName:'FORM',innerText:'插画漫画',getBoundingClientRect:()=>({width:500,height:40}),querySelectorAll:()=>[]};
 const body={tagName:'BODY',innerText:'Visible Pixiv navigation, featured artwork titles and recommended artwork content.',getBoundingClientRect:()=>box,querySelectorAll:()=>[]};
 assert.equal(vm.runInNewContext(CONTENT_READY_SOURCE,{
  document:{readyState:'complete',body,querySelectorAll:()=>[searchForm]},
  getComputedStyle:()=>({display:'block',visibility:'visible',opacity:'1'})
 }),true);
});
test('a loading subframe cannot delay checking already rendered main-frame content',async t=>{
 const {loader,win}=fixture(t);
 await loader.ready;loader.start();
 let wrapperCalls=0,frameCalls=0;
 win.webContents.executeJavaScript=()=>{wrapperCalls++;return new Promise(()=>{});};
 win.webContents.mainFrame.executeJavaScript=async()=>{frameCalls++;return true;};
 await loader.check();
 assert.equal(loader.phase,'waiting');
 assert.equal(wrapperCalls,0);assert.equal(frameCalls,1);
});