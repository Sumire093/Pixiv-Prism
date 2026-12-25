'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn,execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {createServer}=require('node:net');
const {promisify}=require('node:util');
const {setTimeout:pause}=require('node:timers/promises');
const exec=promisify(execFile);

async function hasVisibleWindow(pid){
 const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const {stdout}=await exec(powershell,['-NoProfile','-NonInteractive','-Command',
  '(Get-Process -Id '+pid+' -ErrorAction SilentlyContinue).MainWindowHandle.ToInt64()'
 ],{windowsHide:true});
 return Number(stdout.trim())>0;
}

async function until(check,label,timeout=12000){
 const deadline=Date.now()+timeout;
 while(Date.now()<deadline){
  const result=await check();
  if(result)return result;
  await pause(75);
 }
 throw new Error(label);
}

async function connect(url){
 const socket=new WebSocket(url);
 await new Promise((resolve,reject)=>{
  socket.addEventListener('open',resolve,{once:true});
  socket.addEventListener('error',reject,{once:true});
 });
 const pending=new Map();
 let serial=0;
 socket.addEventListener('message',event=>{
  const response=JSON.parse(event.data);
  const job=pending.get(response.id);
  if(job){pending.delete(response.id);job(response);}
 });
 return {
  evaluate:expression=>new Promise((resolve,reject)=>{
   const id=++serial;
   const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Renderer evaluation timed out'));},process.argv.includes('--preview')?60000:10000);
   pending.set(id,({result,error})=>{
    clearTimeout(timer);
    if(error||result.exceptionDetails){reject(new Error(error?.message||result.exceptionDetails.exception?.description||result.exceptionDetails.text));return;}
    resolve(result.result.value);
   });
   socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));
  }),
  scroll:distance=>new Promise((resolve,reject)=>{
   const id=++serial;
   const timeout=setTimeout(()=>{pending.delete(id);reject(new Error('Scroll timed out'))},10000);
   pending.set(id,({error})=>{clearTimeout(timeout);if(error)reject(new Error(error.message));else resolve()});
   socket.send(JSON.stringify({id,method:'Input.synthesizeScrollGesture',params:{
    x:350,y:320,yDistance:distance,speed:1100,gestureSourceType:'mouse'
   }}));
  }),
  close:()=>socket.close()
 };
}

async function verify(){
 const build=await fs.realpath(path.join(__dirname,'..','.build'));
 const temp=await fs.mkdtemp(path.join(build,'prism-gallery-test-'));
 const executable=path.resolve(process.argv[2]||path.join(build,'win-unpacked','Prism.exe'));
 const profile=path.join(temp,'profile');
 const legacyTheme=process.argv.includes('--legacy-theme');
 const folder=path.join(temp,'下载图 & 对照');
 const next=path.join(temp,'第二个目录');
 const exported=path.join(temp,'导出');
 const lifetimePipe='\\\\.\\pipe\\pixiv-gallery-test-'+randomUUID();
 let parentConnection,sourceMessage='';
 const parent=createServer(socket=>{parentConnection=socket;socket.on('data',chunk=>{sourceMessage+=chunk.toString();});});
 let child,renderer,logs='';
 const launch=(directory,debug=false)=>spawn(executable,[
  '--pixiv-gallery','--pixiv-lifetime-pipe='+lifetimePipe,'--user-data-dir='+profile,'--pixiv-folder='+directory,
  ...(debug?['--remote-debugging-port=0','--enable-logging=stderr']:[])
 ],{cwd:path.dirname(executable),stdio:['ignore','pipe','pipe'],env:{...process.env,LOCALAPPDATA:path.join(temp,'empty-local-appdata')}});
 try{
  await Promise.all([folder,next,exported,path.join(temp,'empty-local-appdata')].map(dir=>fs.mkdir(dir)));
  await new Promise((resolve,reject)=>{parent.once('error',reject);parent.listen(lifetimePipe,resolve);});
  if(legacyTheme){
   await fs.mkdir(profile);
   await fs.writeFile(path.join(profile,'config.json'),JSON.stringify({themeColor:'#faf5ef',locale:'zh',welcomeSeen:1}));
  }
  const image=path.join(folder,'900000001_p0.png'),other=path.join(next,'第二张.png');
  const subfolder=path.join(folder,'子文件夹');
  await fs.mkdir(subfolder);
  const ignored=['MP4','mov','avi','mkv','flv','f4v','WebM'].map(ext=>path.join(subfolder,'ignored.'+ext));
  for(const file of ignored)await fs.writeFile(file,'unchanged fixture');
  if(legacyTheme){
   const db=new (require('node:sqlite').DatabaseSync)(path.join(profile,'picrand.db'));
   db.exec(`CREATE TABLE folders(id INTEGER PRIMARY KEY,path TEXT UNIQUE,display_name TEXT DEFAULT '',added_at DATETIME DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE images(id INTEGER PRIMARY KEY,folder_id INTEGER,file_path TEXT UNIQUE,file_name TEXT,file_size INTEGER,modify_time INTEGER,width INTEGER,height INTEGER,thumbnail_path TEXT,is_favorite INTEGER DEFAULT 0,rating INTEGER DEFAULT 0,description TEXT DEFAULT '');`);
   db.prepare('INSERT INTO folders(id,path) VALUES(1,?)').run(folder);
   db.prepare("INSERT INTO images(folder_id,file_path,file_name,file_size,is_favorite,rating,description) VALUES(1,?,?,17,1,5,'old note')").run(ignored[0],path.basename(ignored[0]));
   db.close();
   await fs.writeFile(path.join(profile,'pinboards.json'),JSON.stringify({currentId:'legacy',boards:[{id:'legacy',name:'legacy',images:[{path:ignored[0]}]}]}));
  }
  const previewTest=process.argv.includes('--preview');
  const source=process.env.PIXIV_TEST_IMAGES_DIR?path.resolve(process.env.PIXIV_TEST_IMAGES_DIR):null;
  const dimensions={};
  if(previewTest){
   assert.ok(source,'Set PIXIV_TEST_IMAGES_DIR to run --preview');
   const sharp=require('../prism-gallery/node_modules/sharp');
   const names=(await fs.readdir(source)).filter(n=>/\.(png|jpe?g|webp)$/i.test(n));
   assert.ok(names.length>0,'No gallery fixtures');
   for(const name of names){
    const copy=path.join(folder,name);
    await fs.copyFile(path.join(source,name),copy);
    const {width,height}=await sharp(copy).metadata();
    dimensions[copy]=[width,height];
   }
  }else{
   const fixture=await galleryFixture();
   await Promise.all([image,other,path.join(subfolder,'相似图.png')].map(file=>fs.copyFile(fixture,file)));
  }
  const started=performance.now();
  async function startGallery(){
   await fs.rm(path.join(profile,'DevToolsActivePort'),{force:true});
   const logOffset=logs.length;
   child=launch(folder,true);
   child.on('error',error=>{logs+=error.message;});
   for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{logs=(logs+chunk).slice(-10000);});
   const port=await until(async()=>{
    const fromLog=logs.slice(logOffset).match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1];
    if(fromLog)return fromLog;
    try{return (await fs.readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];}
    catch{return null;}
   },'PicRand debugging endpoint did not start');
   // Attaching DevTools during a warm navigation can interrupt preload initialization.
   await until(()=>hasVisibleWindow(child.pid),'Gallery window did not become visible');
   const endpoint=await until(async()=>{
    try{
     const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
     return pages.find(page=>page.url.endsWith('/dist/index.html'))?.webSocketDebuggerUrl;
    }catch{return null;}
   },'PicRand application page did not load');
   renderer=await connect(endpoint);
   const evaluate=renderer.evaluate;
   await until(()=>evaluate('!!document.querySelector(".top-bar")'),'The gallery toolbar did not render');
  }
  await startGallery();
  const evaluate=expression=>renderer.evaluate(expression);
  assert.equal(await evaluate('document.title'),'Prism 图库');
  assert.equal(await evaluate('document.querySelector(".top-bar .app-name").title'),'Prism 图库');
  const toolbarMs=Math.round(performance.now()-started);
  await until(()=>evaluate('document.querySelector(".gallery-img")?.naturalWidth>0'),'The download-folder image did not render');
  const firstImageMs=Math.round(performance.now()-started);
  await until(()=>evaluate('!document.getElementById("splash")'),'Startup overlay did not disappear');
  if(previewTest){
   await until(()=>evaluate('document.querySelectorAll(".gallery-item").length>4'),'Images not indexed');
   if(process.argv.includes('--panel')){
    await pause(2000);
    const retention=await evaluate('('+panelRetention.toString()+')()');
    console.log(JSON.stringify(retention));
    assert.ok(retention.originals>0 && retention.thumbs>0 && retention.promoted>0);
    assert.equal(retention.downgraded+retention.early+retention.resized,0);
    const motion=await evaluate('('+panelCheck.toString()+')()');
    console.log(motion.map(m=>[m.expected,m.first,m.midGap,m.maxGap,m.steps]));
    for(const run of motion){
     assert.ok(run.first>0 && run.first<100,'Panel took too long to start: '+run.first+' ms');
     assert.ok(run.steps>2 && run.drift<2 && run.boundary<1.1 && run.aspect<.012);
     assert.equal(run.final,run.expected);
    }
   }
   if(process.argv.includes('--transition')){
    const original=Object.keys(dimensions).find(p=>dimensions[p][0]>600);
    const oldThumb=path.join(temp,'old-cache.jpg');
    await require('../prism-gallery/node_modules/sharp')(original).resize({width:400}).jpeg().toFile(oldThumb);
    const url='picrand://get-image?orig='+encodeURIComponent(original)+'&thumb='+encodeURIComponent(oldThumb);
    const transition=await evaluate('('+checkTransition.toString()+')('+JSON.stringify(dimensions)+','+JSON.stringify(url)+')');
    console.log(JSON.stringify(transition));
    assert.equal(transition.replaced,600);
    assert.ok(transition.checked>0 && !transition.sizeErrors);
    assert.ok(transition.delay>=295 && transition.delay<550);
    assert.equal(transition.early,0);
    assert.ok(transition.reduced || transition.fades>0);
   }
   if(process.argv.includes('--fps')){
    const frames=await evaluate('('+scrollFrames.toString()+')()');
    console.log(JSON.stringify(frames));
    await pause(1200);
    await evaluate('('+recordGesture.toString()+')()');
    for(const dy of [-780,780,-780,780])await renderer.scroll(dy);
    const gesture=await evaluate('window.finishGesture()');
    console.log(JSON.stringify(gesture));
    assert.ok(gesture.travel>200);

   }
   const stats=await evaluate('('+asyncScrollCheck.toString()+')('+JSON.stringify(dimensions)+')');
   console.log(stats);
   parentConnection.end();
   await until(()=>child.exitCode===0,'Gallery did not exit');
   assert.ok(stats.checked>0 && stats.distance>0);
   assert.equal(stats.blank,0);
   assert.equal(stats.wrongResolution,0);
   return;
  }
  assert.equal(await evaluate('window.picrand.getPixivFolder()'),folder);
  assert.equal((await evaluate('window.picrand.getPaths()')).dataDir,profile);
  assert.equal(await evaluate('document.documentElement.dataset.theme'),'light');
  const background=selector=>evaluate('getComputedStyle(document.querySelector('+JSON.stringify(selector)+')).backgroundColor');
  assert.equal(await background('.app-root'),'rgb(250, 250, 250)');
  assert.equal(await background('.gallery-content-frame'),'rgb(255, 255, 255)');
  assert.equal(await background('.context-panel'),'rgb(255, 255, 255)');
  assert.equal(await background('.pinboard-panel'),'rgb(255, 255, 255)');
  assert.equal(await background('.top-bar'),'rgb(250, 250, 250)');
  const frame=await evaluate(`(() => {
   const el=document.querySelector('.gallery-content-frame');
   const r=el.getBoundingClientRect(),s=getComputedStyle(el);
   return {left:r.left,top:r.top,rightGap:innerWidth-r.right,bottomGap:innerHeight-r.bottom,radius:s.borderRadius,borderW:parseFloat(s.borderTopWidth),borderColor:s.borderTopColor};
  })()`);
  assert.equal(frame.left,8);
  assert.equal(frame.top,48);
  assert.ok(Math.abs(frame.rightGap-8)<=1,JSON.stringify(frame));
  assert.ok(Math.abs(frame.bottomGap-8)<=1,JSON.stringify(frame));
  assert.equal(frame.radius,'10px');
  assert.ok(frame.borderW>0&&frame.borderW<=1.1,JSON.stringify(frame));
  assert.equal(frame.borderColor,'rgb(220, 220, 220)');
  const winControls=await evaluate(`(() => {
   const buttons=[...document.querySelectorAll('.top-right .win-btn')];
   return {rightGap:innerWidth-buttons.at(-1).getBoundingClientRect().right,items:buttons.map(btn=>{
    const r=btn.getBoundingClientRect(),s=getComputedStyle(btn);
    return {x:r.x,width:r.width,height:r.height,radius:s.borderRadius};
   })};
  })()`);
  assert.equal(winControls.items.length,5);
  assert.ok(Math.abs(winControls.rightGap-12)<=1,JSON.stringify(winControls));
  for(const [index,btn] of winControls.items.entries()){
   assert.equal(btn.width,28);
   assert.equal(btn.height,28);
   assert.equal(btn.radius,'8px');
   assert.ok(Math.abs(btn.x-(winControls.items[0].x+32*index))<=0.5,JSON.stringify(winControls));
  }
  for(const expected of [true,false]){
   await evaluate('document.querySelector(".pin-btn").click()');
   await until(()=>evaluate(`document.querySelector('.pin-btn').getAttribute('aria-pressed')==='${expected}' &&
    document.querySelector('.pin-btn').classList.contains('active')===${expected}`),'Gallery pin button did not update');
   assert.equal(await evaluate('window.picrand.windowIsAlwaysOnTop()'),expected);
  }
  const titlebar=await fs.readFile(path.join(__dirname,'..','titlebar.html'),'utf8');
  const gear=titlebar.match(/id="settings".*?<path d="([^"]+)"/)[1];
  assert.equal(await evaluate('document.querySelector(".top-left > .tb-btn svg path").getAttribute("d")'),gear);
  await evaluate('document.querySelector(".pinboard-panel .toggle-btn").click()');
  await until(()=>evaluate('!!document.querySelector(".pb-settings-btn svg")'),'Missing pinboard gear');
  assert.equal(await evaluate('document.querySelector(".pb-settings-btn svg path").getAttribute("d")'),gear);
  await evaluate('document.querySelector(".pb-settings-btn").click()');
  await until(()=>evaluate('!!document.querySelector(".pset-new-btn")'),'Missing create button');
  assert.equal(await background('.pset-new-btn'),'rgb(0, 120, 212)');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".pset-box")).borderRadius'),'12px');
  await evaluate('document.querySelector(".pset-close").click()');
  await evaluate('document.querySelector(".pinboard-panel .toggle-btn").click()');
  const toolbarStyle=selector=>evaluate(`(() => {
   const style=getComputedStyle(document.querySelector(${JSON.stringify(selector)}));
   return [style.height,style.border,style.borderRadius,style.backgroundColor,style.color];
  })()`);
  assert.deepEqual(await toolbarStyle('.shuffle-btn'),await toolbarStyle('.top-left > .tb-btn'));
  assert.equal(await evaluate('document.querySelector(".shuffle-btn").offsetWidth === document.querySelector(".shuffle-btn").offsetHeight'),true);
  const pillRadius=(await toolbarStyle('.sort-pill'))[2];
  assert.equal(pillRadius,'15px');
  for(const selector of ['.shuffle-btn','.folder-dropdown .tb-btn','.top-left > .tb-btn']){
   assert.equal((await toolbarStyle(selector))[2],pillRadius);
  }
  const sortMenuAnim=action=>evaluate(`new Promise(resolve=>{
   const seen={menu:new Set(),list:new Set()};
   const done=()=>{document.removeEventListener('transitionstart',onStart,true);resolve({menu:[...seen.menu].sort(),list:[...seen.list].sort()});};
   const timer=setTimeout(done,600);
   function onStart(event){
    if(event.target?.classList?.contains('sort-menu'))seen.menu.add(event.propertyName);
    if(event.target?.classList?.contains('sort-menu-list'))seen.list.add(event.propertyName);
    if(seen.menu.has('height')&&seen.menu.has('opacity')&&seen.list.has('transform')){clearTimeout(timer);done();}
   }
   document.addEventListener('transitionstart',onStart,true);
   document.querySelector('.sort-pill').click();
  })`);
  const sortOpenAnim=await sortMenuAnim('open');
  assert.ok(sortOpenAnim.menu.includes('height')&&sortOpenAnim.menu.includes('opacity')&&sortOpenAnim.list.includes('transform'),JSON.stringify(sortOpenAnim));
  await until(()=>evaluate('document.querySelector(".sort-menu")?.getBoundingClientRect().height>150 && !document.querySelector(".sort-menu.sort-scroll-enter-active")'),'Sort menu did not finish unrolling');
  assert.equal(await evaluate('document.querySelector(".sort-pill").getAttribute("aria-expanded")'),'true');
  const sortCloseAnim=await sortMenuAnim('close');
  assert.ok(sortCloseAnim.menu.includes('height')&&sortCloseAnim.list.includes('transform'),JSON.stringify(sortCloseAnim));
  await until(()=>evaluate('!document.querySelector(".sort-menu")'),'Sort menu did not finish rolling up');
  assert.equal(await evaluate('document.querySelector(".sort-pill").getAttribute("aria-expanded")'),'false');
  const folderId=(await evaluate('window.picrand.getAllFolders()')).find(entry=>entry.path===folder).id;
  assert.equal(await evaluate('window.picrand.getImagesCount('+folderId+')'),2);
  assert.equal(await evaluate('window.picrand.getFavoritesCount()'),0);
  if(legacyTheme)assert.equal((await evaluate('window.picrand.getPinboards()')).boards[0].images.length,0);
  assert.equal((await evaluate('window.picrand.importImagesToFolder('+JSON.stringify(ignored)+','+JSON.stringify(next)+')')).copied,0);
  const readSeed=()=>evaluate('window.picrand.getRandomSeed('+folderId+')');
  const originalSeed=await readSeed();
  assert.equal(await evaluate(`new Promise(resolve=>{
   const icon=document.querySelector('.shuffle-icon');
   icon.addEventListener('transitionstart',event=>resolve(event.propertyName),{once:true});
   icon.closest('button').click();
  })`),'transform');
  await until(()=>evaluate('getComputedStyle(document.querySelector(".shuffle-icon")).transform==="none" && !document.querySelector(".shuffle-icon.spinning")'),'Refresh icon did not return to rest');
  assert.notEqual(await readSeed(),originalSeed,'Refresh did not reshuffle the gallery');
  const verifyRadius=async(selector,radius)=>{
   await until(()=>evaluate('!!document.querySelector('+JSON.stringify(selector)+')'),selector+' did not open');
   assert.equal(await evaluate('getComputedStyle(document.querySelector('+JSON.stringify(selector)+')).borderRadius'),radius);
  };
  await evaluate('document.querySelector(".folder-dropdown .tb-btn").click()');
  await verifyRadius('.modal-box:has(.fs-header)','12px');
  await evaluate('document.querySelector(".modal-box .btn-cancel").click()');
  const settingsOpenAnim=await evaluate(`new Promise(resolve=>{
   const seen=new Set();
   const done=()=>{document.removeEventListener('transitionstart',onStart,true);resolve([...seen].sort());};
   const timer=setTimeout(done,600);
   function onStart(event){
    if(event.target?.classList?.contains('settings-panel')){
     seen.add(event.propertyName);
     if(seen.has('opacity')&&seen.has('transform')){clearTimeout(timer);done();}
    }
   }
   document.addEventListener('transitionstart',onStart,true);
   document.querySelector('.top-left > .tb-btn').click();
  })`);
  assert.deepEqual(settingsOpenAnim,['opacity','transform']);
  await verifyRadius('.settings-panel','12px');
  const rangePosition=()=>evaluate('document.querySelector(".settings-panel .range-input").style.getPropertyValue("--range-position")');
  assert.equal(Number(await rangePosition()),1/3);
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".settings-panel .range-input")).getPropertyValue("--range-thumb-size").trim()'),'14px');
  await evaluate(`(() => {
   const range=document.querySelector('.settings-panel .range-input');
   range.value=range.max;
   range.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  assert.equal(Number(await rangePosition()),1);
  await evaluate(`(() => {
   const range=document.querySelector('.settings-panel .range-input');
   range.value=4;
   range.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  assert.ok(await evaluate('(() => { const panel=document.querySelector(".settings-panel"); panel.scrollTop=panel.scrollHeight; return panel.scrollTop>0; })()'));
  assert.equal(await background('.settings-panel .close-btn'),'rgb(0, 120, 212)');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".settings-panel .close-btn")).color'),'rgb(255, 255, 255)');
  await evaluate('document.querySelectorAll(".settings-tab")[1].click()');
  for(const [lang,title,heading] of [['en','pixiv-Prism','License & Acknowledgments'],['zh-Hant','pixiv-Prism','開源授權與致謝'],['zh','pixiv-Prism','开源许可与致谢']]){
   await evaluate(`(() => {
    const select=document.querySelector('option[value="zh-Hant"]').parentElement;
    select.value="${lang}";
    select.dispatchEvent(new Event('change',{bubbles:true}));
   })()`);
   await until(()=>evaluate('document.documentElement.lang==="'+lang+'"'),'Locale did not change');
   await evaluate('document.querySelector(".about-link").click()');
   await until(()=>evaluate('!!document.querySelector(".about-title")'),'About did not open');
   assert.equal(await evaluate('document.querySelector(".about-title").textContent'),title);
   const content=await evaluate('document.querySelector(".about-window").innerText');
   assert.ok(content.includes(heading)&&content.includes(require('../package.json').version),content);
   assert.ok(content.includes('Sumire093')&&content.includes('https://github.com/Sumire093/Pixiv-Prism')&&content.includes('GPL-3.0-or-later'),content);
   assert.doesNotMatch(content,/onnxruntime|better-sqlite3|xenova|ffmpeg|codec patents|canvas|视频|視訊/i);
   await evaluate('document.querySelector(".about-close").click()');
  }
  const {readSource}=require('../pixiv-xmp.cjs');
  await evaluate('document.querySelectorAll(".settings-tab")[2].click()');
  await evaluate('document.querySelector(".source-scan").click()');
  await until(()=>evaluate('!!document.querySelector(".source-write")'),'Backfill scan failed');
  assert.equal(await evaluate('document.querySelectorAll(".source-backfill .files label").length'),1);
  assert.equal(await readSource(image),null);
  await evaluate('document.querySelector(".source-write").click()');
  await until(()=>evaluate('document.querySelector(".source-result")?.textContent.includes("已写入 1")'),'Backfill did not complete');
  assert.deepEqual(await readSource(image),{id:'900000001',index:0});
  assert.equal(await readSource(path.join(subfolder,'相似图.png')),null);
  const settingsCloseAnim=await evaluate(`new Promise(resolve=>{
   const seen=new Set();
   const done=()=>{document.removeEventListener('transitionstart',onStart,true);resolve([...seen].sort());};
   const timer=setTimeout(done,600);
   function onStart(event){
    if(event.target?.classList?.contains('settings-panel')){
     seen.add(event.propertyName);
     if(seen.has('opacity')&&seen.has('transform')){clearTimeout(timer);done();}
    }
   }
   document.addEventListener('transitionstart',onStart,true);
   document.querySelector('.settings-panel .close-btn').click();
  })`);
  assert.deepEqual(settingsCloseAnim,['opacity','transform']);
  await until(()=>evaluate('!document.querySelector(".settings-panel")'),'The Done button did not close settings');
  await evaluate('document.querySelector(".win-close").click()');
  await verifyRadius('.modal-box:has(.modal-confirm)','12px');
  await verifyRadius('.modal-box .modal-confirm','6px');
  await evaluate('document.querySelector(".modal-box .modal-cancel").click()');
  assert.equal(await evaluate('typeof window.picrand.searchByText'), 'undefined');
  assert.equal(await evaluate('typeof window.picrand.buildClipIndex'), 'undefined');
  assert.equal(await evaluate('!!document.querySelector(".steam-btn")'),false);
  for(const api of ['getSteamStatus','openSteamStore','yandexSearch','saucenaoSearch','googlelensSearch','tineyeSearch','tracemoeSearch']){
   assert.equal(await evaluate('typeof window.picrand.'+api),'undefined',api);
  }
  await until(()=>evaluate('document.querySelectorAll(".gallery-item").length===2'),'Nested images were not indexed');
  await evaluate('document.querySelector(\'.gallery-item[data-fp$="900000001_p0.png"]\').click()');
  await until(()=>evaluate('document.querySelector(".action-grid")?.textContent.includes("查看源作品")'),'Pixiv source button missing');
  await evaluate('Array.from(document.querySelectorAll(".action-grid button")).find(b=>b.textContent.includes("查看源作品")).click()');
  await until(()=>sourceMessage.includes('"id":"900000001"'),'Source artwork was not sent to parent');
  assert.deepEqual(JSON.parse(sourceMessage.trim()),{type:'open-artwork',id:'900000001'});
  await evaluate('document.querySelector(\'.gallery-item[data-fp$="相似图.png"]\').click()');
  await until(()=>evaluate('document.querySelector(".metadata-list")?.textContent.includes("相似图.png")'),'Non-Pixiv image not selected');
  const infoLayout=()=>evaluate(`(() => {
   const width=selector=>document.querySelector(selector).getBoundingClientRect().width;
   const toggle=document.querySelector('.info-toggle');
   return {panel:width('#gallery-info'),canvas:width('.gallery-canvas'),board:width('.pinboard-panel'),
    item:width('.gallery-item'),expanded:toggle.getAttribute('aria-expanded'),title:toggle.title};
  })()`);
  const toggleInfo=()=>evaluate('document.querySelector(".info-toggle").click()');
  const initial=await infoLayout();
  assert.equal(initial.panel,320);
  assert.equal(initial.expanded,'true');
  assert.equal(initial.title,'隐藏信息栏');
  await evaluate(`(() => {
   const input=document.querySelector('.context-panel .search-input');
   input.value='draft';
   input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await toggleInfo();
  const hidden=await until(async()=>{
   const layout=await infoLayout();
   return layout.panel===0 && layout.item>initial.item && layout;
  },'Gallery did not reflow after hiding the info panel');
  assert.equal(hidden.expanded,'false');
  assert.equal(hidden.title,'显示信息栏');
  assert.equal(hidden.canvas,initial.canvas+initial.panel);
  assert.equal(hidden.board,initial.board+initial.panel);
  await toggleInfo();
  await until(async()=>(await infoLayout()).item===initial.item,'Gallery did not reflow after showing the info panel');
  assert.deepEqual(await infoLayout(),initial);
  assert.equal(await evaluate('document.querySelector(".context-panel .search-input").value'),'draft');
  assert.ok(await evaluate('document.querySelector(".metadata-list").textContent.includes("相似图.png")'));
  assert.equal(await evaluate('document.querySelector(".action-grid").textContent.includes("查看源作品")'),false);
  await evaluate('document.querySelector(".gallery-item").click()');
  await until(()=>evaluate('!!document.querySelector(".action-grid .act-btn")'),'The image details did not render');
  assert.equal(await evaluate('document.querySelector(".action-grid").textContent.includes("以图搜图")'),false);
  await evaluate('document.querySelector(".gallery-item").dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))');
  await until(()=>evaluate('document.querySelector(".viewer-container:not(.viewer-hide) .viewer-canvas img")?.naturalWidth>0'),'Original-image viewer did not open');
  await evaluate('document.querySelector(".viewer-container:not(.viewer-hide) .viewer-close").click()');
  await until(()=>evaluate('!document.querySelector(".viewer-container:not(.viewer-hide)")'),'Image preview did not close');
  const imageArg=JSON.stringify(image);
  await evaluate('window.picrand.setImageRating('+imageArg+',4)');
  await evaluate('window.picrand.setImageDescription('+imageArg+',"fixture description")');
  assert.equal(await evaluate('window.picrand.searchByRatingCount('+folderId+',[4])'),1);
  assert.equal(await evaluate('window.picrand.searchByDescriptionCount('+folderId+',"fixture")'),1);
  await evaluate('window.picrand.favoriteImage('+imageArg+')');
  assert.equal(await evaluate('window.picrand.getFavoritesCount()'),1);
  const board=(await evaluate('window.picrand.createPinboard("测试图钉板")')).boards[0];
  await evaluate('window.picrand.addImageToPinboard('+JSON.stringify(board.id)+','+imageArg+')');
  await evaluate('window.picrand.exportPinboardToFolder('+JSON.stringify(board.id)+','+JSON.stringify(exported)+')');
  assert.deepEqual(await fs.readFile(path.join(exported,path.basename(image))),await fs.readFile(image));
  assert.ok((await evaluate('(async()=>(await window.picrand.readFileBuffer('+imageArg+'))?.byteLength||0)()'))>0,'readFileBuffer failed on valid image');
  assert.equal(await evaluate('window.picrand.readFileBuffer('+JSON.stringify(path.join(profile,'picrand.db'))+')'),null,'readFileBuffer must reject non-image paths');
  for(const debugLog of ['memory-probe.log','perf-probe.log','scan-timing.log','refboard-tray.log']){
   assert.equal(await fs.stat(path.join(profile,debugLog)).then(()=>true,()=>false),false,'Unexpected production debug log: '+debugLog);
  }
  const {DatabaseSync}=require('node:sqlite');
  const schemaDb=new DatabaseSync(path.join(profile,'picrand.db'),{readOnly:true});
  try{assert.equal(Number(schemaDb.prepare('PRAGMA user_version').get().user_version),1);}finally{schemaDb.close();}
  assert.ok((await evaluate('window.picrand.computeFeaturesBatch(['+imageArg+'])'))[0].features.length>=128);
  assert.ok(await evaluate('window.picrand.computeColorAnalysis('+imageArg+')'));
  await evaluate('document.querySelector(".gallery-item").dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,button:2,clientX:150,clientY:140}))');
  await until(()=>evaluate('!!document.querySelector(".image-context-menu")'),'Image menu did not open');
  assert.equal(await evaluate('[...document.querySelectorAll(".image-context-item")].some(item=>item.textContent.includes("以图搜图"))'),false);
  await evaluate('[...document.querySelectorAll(".image-context-item")].find(item=>item.textContent.includes("进入风格漫游")).click()');
  await until(()=>evaluate('document.querySelector(".sort-label")?.textContent.includes("风格漫游")'),'Non-AI style exploration did not start');
  const ref=await evaluate('window.picrand.openRefBoard('+imageArg+')');
  assert.equal(ref.ok,true,ref.error);
  assert.ok(parentConnection,'PicRand did not connect to the parent pipe');
  parentConnection.write('hide\nshow\n');
  await until(()=>logs.includes('action=hide')&&logs.includes('action=show'),'PicRand did not handle reference board commands from the pixiv tray');
  await evaluate('window.picrand.stopWatcher()');
  const scan=async()=>evaluate('window.picrand.scanFolder('+JSON.stringify(folder)+',"name-asc",false)');
  await scan();
  await evaluate('window.picrand.stopWatcher()');
  await fs.copyFile(image,path.join(folder,'increment.png'));
  const check=await scan();
  assert.ok(!check.error,check.message);
  assert.equal(check.total,3);
  assert.equal(await evaluate('window.picrand.getImagesCount('+folderId+')'),3);
  const second=launch(next);
  second.stdout.resume();second.stderr.resume();
  await until(()=>evaluate('document.querySelector(".gallery-item")?.dataset.fp?.includes("第二张.png")'),'A second launch did not open the new download folder');
  await until(async()=>{
   const start=logs.lastIndexOf('[watcher] start: '+next.slice(-60));
   return start>=0&&logs.slice(start).includes('[watcher] ready:');
  },'Embedded folder watcher did not start');
  await fs.writeFile(path.join(next,'incoming.MP4'),'ignored');
  await fs.copyFile(image,path.join(next,'incoming.tmp'));
  await fs.rename(path.join(next,'incoming.tmp'),path.join(next,'新下载.png'));
  await until(()=>evaluate('document.querySelectorAll(".gallery-item").length===2'),'Embedded folder watcher did not add the new file');
  const nextFolderId=(await evaluate('window.picrand.getAllFolders()')).find(entry=>entry.path===next).id;
  await evaluate('window.picrand.stopWatcher()');
  await evaluate('document.querySelector(".top-bar .app-name").click()');
  await until(()=>evaluate('document.querySelectorAll(".dash-item .dash-val")[1]?.textContent?.trim()==="5"'),'Dashboard did not show total image count across all folders');
  await evaluate('document.querySelectorAll(".dash-item")[1].click()');
  await until(()=>evaluate('document.querySelectorAll(".gallery-item").length===5'),'Clicking dashboard Images did not aggregate all folders');
  assert.equal(await evaluate('document.querySelector(".folder-dropdown .tb-btn").textContent.trim()'),'📁 全部图片');
  const moved=path.join(temp,'temporarily-unavailable');
  assert.equal(path.dirname(await fs.realpath(next)),temp);
  assert.equal(path.dirname(moved),temp);
  await fs.rename(next,moved);
  const unavailable=await evaluate('window.picrand.scanFolder('+JSON.stringify(next)+',"random")');
  assert.equal(unavailable.error,true);
  assert.equal(await evaluate('window.picrand.getImagesCount('+nextFolderId+')'),2);
  await toggleInfo();
  await until(async()=>(await infoLayout()).panel===0,"Panel did not finish closing");
  parentConnection.end();
  await until(()=>child.exitCode!==null||child.signalCode!==null,'PicRand stayed open after its parent pipe closed',5000);
  assert.equal(child.exitCode,0);
  renderer.close();
  const boundsFile=path.join(profile,'window-bounds.json');
  const firstBounds=JSON.parse(await fs.readFile(boundsFile,'utf8'));
  assert.ok(firstBounds.width>=720&&firstBounds.height>=520,JSON.stringify(firstBounds));
  await fs.writeFile(boundsFile,JSON.stringify({x:100,y:80,width:1120,height:760,maximized:false}));
  await startGallery();
  await until(()=>evaluate('!!document.querySelector(".gallery-item")'),'Gallery failed to reopen with the info panel hidden');
  const restoredWin=await evaluate('({w:window.innerWidth,h:window.innerHeight})');
  assert.ok(Math.abs(restoredWin.w-1120)<=2&&Math.abs(restoredWin.h-760)<=2,JSON.stringify(restoredWin));
  assert.equal((await infoLayout()).panel,0);
  await toggleInfo();
  await until(async()=>(await infoLayout()).panel===320,'Could not restore info panel after restart');
  parentConnection.end();
  await until(()=>child.exitCode===0,'Gallery did not exit cleanly after restart',5000);
  const secondBounds=JSON.parse(await fs.readFile(boundsFile,'utf8'));
  assert.ok(Math.abs(secondBounds.width-1120)<=2&&Math.abs(secondBounds.height-760)<=2,JSON.stringify(secondBounds));
  for(const file of ignored)assert.equal(await fs.readFile(file,'utf8'),'unchanged fixture');
  if(legacyTheme){
   const db=new (require('node:sqlite').DatabaseSync)(path.join(profile,'picrand.db'),{readOnly:true});
   const row=db.prepare('SELECT * FROM archived_media_v1 WHERE file_path=?').get(ignored[0]);
   assert.deepEqual([row.is_favorite,row.rating,row.description],[1,5,'old note']);
   db.close();
   assert.ok((await fs.readFile(path.join(profile,'pinboards.json'),'utf8')).includes('ignored.MP4'));
  }
  console.log(JSON.stringify({executable,toolbarMs,firstImageMs,infoPanelToggle:true,infoPanelRestart:true,firstLaunchWindowVisible:true,embeddedGallery:true,independentLocalAppData:true,folderLaunch:true,isolatedProfile:true,nestedImages:true,preview:true,ratingsAndDescription:true,favorites:true,pinboardExport:true,colorAndTextureFeatures:true,styleExploration:true,colorAnalysis:true,nativeRefBoard:true,reopenFolder:true,folderWatcher:true,aiDisabled:true}));
 }catch(error){
  console.error(logs);
  const probe=await fs.readFile(path.join(profile,'perf-probe.log'),'utf8').catch(()=>'');
  console.error(probe.split('\n').filter(line=>line.startsWith('[watcher]')).slice(-12).join('\n'));
  throw error;
 }finally{
  renderer?.close();
  parentConnection?.destroy();
  parent.close();
  if(child&&child.exitCode===null){child.kill();await pause(350);}
  for(const match of logs.matchAll(/\[refboard-tray\] createRefWin: spawned pid=(\d+)/g)){
   try{process.kill(Number(match[1]));}catch(error){if(error.code!=='ESRCH')throw error;}
  }
  const resolved=await fs.realpath(temp);
  if(path.dirname(resolved)===build&&path.basename(resolved).startsWith('prism-gallery-test-'))await fs.rm(resolved,{recursive:true,force:true}).catch(()=>{});
 }
}
async function galleryFixture(){
 if(process.env.PIXIV_TEST_IMAGES_DIR){
  const source=path.resolve(process.env.PIXIV_TEST_IMAGES_DIR);
  const names=(await fs.readdir(source).catch(()=>[])).filter(n=>/\.png$/i.test(n));
  const fixtures=await Promise.all(names.map(async name=>{
   const file=path.join(source,name);
   return {file,size:(await fs.stat(file)).size};
  }));
  if(fixtures.length)return fixtures.sort((a,b)=>a.size-b.size)[0].file;
 }
 return path.join(__dirname,'../assets/pixiv.png');
}
module.exports={connect,until,galleryFixture};
if(require.main===module)verify().catch(error=>{console.error(error.stack);process.exitCode=1;});

async function asyncScrollCheck(dimensions){
 const canvas=document.querySelector('.gallery-canvas');
 const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const stats={checked:0,blank:0,wrongResolution:0,swaps:0,distance:0};
 const seen=new Set();
 function sample(settled){
  const bounds=canvas.getBoundingClientRect();
  for(const tile of canvas.querySelectorAll('.gallery-item')){
   const rect=tile.getBoundingClientRect();
   if(rect.bottom<=bounds.top+8||rect.top>=bounds.bottom-8)continue;
   const file=tile.dataset.fp;
   const ready=[...tile.querySelectorAll('img')].filter(img=>img.naturalWidth && getComputedStyle(img).opacity>0);
   if(seen.has(file)){
    stats.checked++;
    if(!ready.length)stats.blank++;
   }
   if(ready.length)seen.add(file);
   if(settled&&!ready.some(img=>img.currentSrc.includes('?path=') && img.naturalWidth===dimensions[file][0] && img.naturalHeight===dimensions[file][1]))stats.wrongResolution++;
  }
 }
 await sleep(2000);
 const obs=new MutationObserver(records=>{for(const r of records)if(r.target.matches('.gallery-img'))stats.swaps++});
 obs.observe(canvas,{attributes:true,attributeFilter:['src'],subtree:true});
 for(let pass=0;pass<2;pass++){
  if(pass)document.querySelector('.info-toggle').click();
  await sleep(800);
  const distance=canvas.scrollHeight-canvas.clientHeight;
  stats.distance=Math.max(stats.distance,distance);
  for(let i=0;i<=80;i++){
   canvas.scrollTop=distance*(1-Math.abs((i%40)-20)/20);
   await new Promise(requestAnimationFrame);
   sample(false);
   if(i%20===0){await sleep(850);sample(true)}
  }
 }
 obs.disconnect();
 return stats;
}

async function scrollFrames(){
 const el=document.querySelector('.gallery-canvas');
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const results=[];
 await wait(2200);
 for(const hidden of [false,true]){
  if(hidden){document.querySelector('.info-toggle').click();await wait(1400)}
  const distance=el.scrollHeight-el.clientHeight;
  const gaps=[];
  let first=await new Promise(requestAnimationFrame),last=first;
  do{
   const t=await new Promise(requestAnimationFrame);
   gaps.push(t-last);
   last=t;
   el.scrollTop=distance*(1-Math.abs((t-first)%1800-900)/900);
  }while(last-first<5400);
  el.scrollTop=0;
  gaps.sort((a,b)=>a-b);
  results.push({hidden,distance,frames:gaps.length,fps:+(1000*gaps.length/(last-first)).toFixed(1),
   p95:+gaps[Math.floor(gaps.length*.95)].toFixed(1),max:+gaps.at(-1).toFixed(1),over17:gaps.filter(g=>g>17).length});
  await wait(700);
 }
 document.querySelector('.info-toggle').click();
 return results;
}

function recordGesture(){
 const canvas=document.querySelector('.gallery-canvas');
 const samples=[];
 let last,frame,travel=0;
 function tick(t){
  if(last)samples.push(t-last);
  travel=Math.max(travel,canvas.scrollTop);
  last=t;
  frame=requestAnimationFrame(tick);
 }
 frame=requestAnimationFrame(tick);
 window.finishGesture=()=>{
  cancelAnimationFrame(frame);
  samples.sort((a,b)=>a-b);
  return {travel,fps:+(1000*samples.length/samples.reduce((a,b)=>a+b,0)).toFixed(1),
   max:+samples.at(-1).toFixed(1),p95:+samples[Math.floor(samples.length*.95)].toFixed(1),over17:samples.filter(g=>g>17).length};
 };
}

async function checkTransition(dimensions,url){
 const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const canvas=document.querySelector('.gallery-canvas');
 const result={checked:0,sizeErrors:0,early:0,delay:0,fades:0,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches};
 await wait(2400);
 const probe=new Image();
 probe.src=url;
 await probe.decode();
 result.replaced=probe.naturalWidth;
 for(const img of canvas.querySelectorAll('.gallery-thumb')){
  if(!img.src)continue;
  result.checked++;
  if(img.naturalWidth!==Math.min(dimensions[img.dataset.fp][0],600))result.sizeErrors++;
 }
 let last=performance.now(),scrollCount=0;
 function moved(){last=performance.now();scrollCount++}
 function end(event){
  if(event.target.matches('.gallery-thumb') && event.propertyName==='opacity' && Math.abs(event.elapsedTime-.18)<.01)result.fades++;
 }
 const observer=new MutationObserver(records=>{
  for(const r of records)for(const node of r.addedNodes){
   if(!node.matches?.('.gallery-img'))continue;
   const ms=Math.round(performance.now()-last);
   if(scrollCount<2 || ms<295)result.early++;
   if(!result.delay)result.delay=ms;
  }
 });
 canvas.addEventListener('scroll',moved);
 canvas.addEventListener('transitionend',end);
 observer.observe(canvas,{childList:true,subtree:true});
 canvas.scrollTop=(canvas.scrollHeight-canvas.clientHeight)*.65;
 await wait(200);
 canvas.scrollTop=canvas.scrollHeight;
 await wait(1800);
 observer.disconnect();
 canvas.removeEventListener('scroll',moved);
 canvas.removeEventListener('transitionend',end);
 canvas.scrollTop=0;
 await wait(1000);
 return result;
}

async function panelCheck(){
 const find=s=>document.querySelector(s);
 const box=s=>find(s).getBoundingClientRect();
 const sample=()=>{
  const img=box('.gallery-item'),panel=box('#gallery-info');
  const boundary=Math.max(Math.abs(panel.left-box('.gallery-canvas').right),Math.abs(panel.left-box('.pinboard-panel').right),Math.abs(panel.left-box('.context-panel').left));
  return {w:img.width,ratio:img.width/img.height,p:panel.width,boundary};
 };
 const frame=()=>new Promise(requestAnimationFrame);
 const toggle=()=>find('.info-toggle').click();
 const results=[];
 for(const expected of [0,320,0,320,0,320]){
  await new Promise(r=>setTimeout(r,600));
  const start=sample(),list=[];
  const clicked=performance.now();let first=0;
  toggle();
  const t0=await frame();
  let time=t0,maxGap=0,midGap=0;
  do{
   list.push(sample());
   if(!first && Math.abs(list.at(-1).p-start.p)>0.5)first=performance.now()-clicked;
   const now=await frame();maxGap=Math.max(maxGap,now-time);if(list.at(-1).p>1&&list.at(-1).p<319)midGap=Math.max(midGap,now-time);time=now;
  }while(time-t0<950 && (time-t0<300 || find('#gallery-info').style.width || find('#gallery-info').getAnimations().length));
  const end=sample();
  const middle=list.filter(v=>v.p>1&&v.p<319);
  const errors=middle.map(v=>Math.abs(v.w-start.w-(end.w-start.w)*(v.p-start.p)/(expected-start.p)));
  results.push({expected,first:Math.round(first),midGap:Math.round(midGap),maxGap:Math.round(maxGap),duration:Math.round(time-t0),final:end.p,steps:middle.length,drift:Math.max(...errors),boundary:Math.max(...list.map(v=>v.boundary)),aspect:Math.max(...list.map(v=>Math.abs(v.ratio/start.ratio-1)))});
 }
 toggle();await new Promise(r=>setTimeout(r,100));toggle();
 await new Promise(r=>setTimeout(r,450));
 if(sample().p!==320 || sample().boundary>1)throw Error('Interrupted transition');
 const canvas=find('.gallery-canvas');
 for(const fraction of [.5,1]){
  const position=canvas.scrollTop=(canvas.scrollHeight-canvas.clientHeight)*fraction;
  await new Promise(r=>setTimeout(r,600));
  for(const expected of [0,320]){
   toggle();
   await new Promise(r=>setTimeout(r,650));
   if(sample().p!==expected || sample().boundary>1)throw Error('Misaligned edge during scroll');
   if(fraction===1 && Math.abs(canvas.scrollTop+canvas.clientHeight-canvas.scrollHeight)>2)throw Error('Bottom no longer anchored');
  }
  if(Math.abs(canvas.scrollTop-position)>2)throw Error('Changed scroll position after round trip: '+position+' -> '+canvas.scrollTop);
 }
 canvas.scrollTop=0;
 return results;
}

async function panelRetention(){
 const canvas=document.querySelector('.gallery-canvas');
 const toggle=()=>document.querySelector('.info-toggle').click();
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const frame=()=>new Promise(requestAnimationFrame);
 const stats={originals:0,thumbs:0,downgraded:0,early:0,promoted:0,resized:0,endGap:0};
 const rect=canvas.getBoundingClientRect();
 function visible(tile){
  const r=tile.getBoundingClientRect();
  return r.bottom>rect.top+5 && r.top<rect.bottom-5;
 }
 function inspect(){
  const images=[...canvas.querySelectorAll('.gallery-img.loaded')];
  return images.filter(i=>visible(i.closest('.gallery-item'))).map(i=>({i,w:i.offsetWidth,h:i.offsetHeight,src:i.currentSrc}));
 }
 async function check(images,thumbs){
  let t=performance.now();
  toggle();
  let previous=t;
  for(;;){
   await frame();
   const now=performance.now();
   if(now-t>=275){
    const key=(thumbs.length?'thumb':'original')+(now-t>360?'After':'Finish');
    stats[key]=Math.max(stats[key]||0,Math.round(now-previous));
    stats.endGap=Math.max(stats.endGap,Math.round(now-previous));
   }
   previous=now;
   for(const {i,w,h,src} of images){
    if(i.isConnected && !visible(i.closest('.gallery-item')))continue;
    if(!i.isConnected || !i.classList.contains('loaded') || i.currentSrc!==src || +getComputedStyle(i.nextElementSibling).opacity>.01)stats.downgraded++;
    if(i.offsetWidth!==w||i.offsetHeight!==h)stats.resized++;
   }
   if(now-t<290)for(const tile of thumbs)if(tile.querySelector('.gallery-img.loaded')){stats.early++;stats.earlyTime??=Math.round(now-t);stats.edge??=document.querySelector('#gallery-info').offsetWidth}
   if(now-t>550)break;
  }
 }
 const images=inspect();
 stats.originals=images.length;
 await check(images,[]);
 await wait(650);
 canvas.scrollTop=canvas.scrollHeight;
 await wait(160);
 const thumbs=[...canvas.querySelectorAll('.gallery-item')].filter(tile=>visible(tile)&&!tile.querySelector('.gallery-img.loaded')&&tile.querySelector('.gallery-thumb.loaded'));
 stats.thumbs=thumbs.length;
 await check(inspect(),thumbs);
 await wait(850);
 stats.promoted=thumbs.filter(tile=>tile.querySelector('.gallery-img.loaded')).length;
 canvas.scrollTop=0;
 await wait(1100);
 return stats;
}
