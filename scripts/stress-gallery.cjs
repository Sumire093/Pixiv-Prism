'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),{createServer}=require('node:net'),{randomUUID}=require('node:crypto');
const {setTimeout:pause}=require('node:timers/promises');
const {connect,until,galleryFixture}=require('./test-gallery.cjs');
const {readSource}=require('../pixiv-xmp.cjs');
const {DatabaseSync}=require('node:sqlite');
const build=path.resolve(__dirname,'../.build/stability');
const interrupt=process.argv.includes('--interrupt');
const executable=path.resolve(process.argv.slice(2).find(arg=>!arg.startsWith('--'))||'.build/installer/win-unpacked/Prism.exe');
async function run(){
 await fs.mkdir(build,{recursive:true});
 const temp=await fs.mkdtemp(path.join(build,'gallery-'));
 const profile=path.join(temp,'profile'),folder=path.join(temp,'图库 & 例图');
 const pipe='\\\\.\\pipe\\pixiv-gallery-test-'+randomUUID();
 const png=await fs.readFile(await galleryFixture());
 let connection,child,renderer,db,logs='';
 const server=createServer(s=>{connection=s;s.on('error',()=>{});s.resume()});
 const stats={};
 try{
  await new Promise((resolve,reject)=>{server.on('error',reject);server.listen(pipe,resolve)});
  await fs.mkdir(folder);await fs.mkdir(profile);
  await fs.writeFile(path.join(profile,'config.json'),JSON.stringify({locale:'zh',welcomeSeen:1}));
  const files=Array.from({length:300},(_,i)=>path.join(folder,i<225?(150000001+i)+'_p1.png':'普通图'+i+'.png'));
  await Promise.all(files.map(f=>fs.writeFile(f,png)));
  const start=Date.now();
  child=spawn(executable,['--pixiv-gallery','--pixiv-lifetime-pipe='+pipe,'--user-data-dir='+profile,'--pixiv-folder='+folder,'--remote-debugging-port=0','--enable-logging=stderr','--proxy-server=http://127.0.0.1:1'],{cwd:temp,stdio:['ignore','pipe','pipe'],env:{...process.env,LOCALAPPDATA:temp}});
  for(const s of [child.stdout,child.stderr])s.on('data',chunk=>{logs=(logs+chunk).slice(-25000)});
  const port=await until(()=>logs.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1],'port');
  const url=await until(async()=>{try{return (await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(p=>p.url.endsWith('/dist/index.html'))?.webSocketDebuggerUrl}catch{}},'page');
  renderer=await connect(url);
  const ev=renderer.evaluate;
  const click=sel=>ev('document.querySelector('+JSON.stringify(sel)+').click()');
  await until(()=>ev('!!document.querySelector(".gallery-img")?.naturalWidth'),'first render',30000);
  stats.firstMs=Date.now()-start;
  assert.equal((await ev('window.picrand.getPaths()')).dataDir,profile);
  assert.equal(await ev('window.picrand.getPixivFolder()'),folder);
  db=new DatabaseSync(path.join(profile,'picrand.db'),{readOnly:true,timeout:3000});
  function count(){return db.prepare('SELECT COUNT(*) AS n FROM images').get().n}
  await until(()=>count()===300,'index incomplete',30000);
  await until(async()=> (await fs.readFile(path.join(profile,'perf-probe.log'),'utf8').catch(()=>'')).includes('ready:'),'watcher failed');
  stats.indexMs=Date.now()-start;
  await ev('window.__errors=[];addEventListener("error",e=>__errors.push(e.message));addEventListener("unhandledrejection",e=>__errors.push(String(e.reason)));true');
  if(!interrupt)stats.selection=await ev('('+ (async()=>{
   const items=[...document.querySelectorAll('.gallery-item')];
   let mismatches=0;
   for(let k=0;k<20;k++){
    for(let i=0;i<20;i++){
     items[(k*20+i)%items.length].click();
     await Promise.resolve();
    }
    await new Promise(r=>setTimeout(r,350));
    const item=items[(k*20+19)%items.length];
    const expect=item.dataset.fp.includes('_p1.png');
    if(Boolean(document.querySelector('.action-grid')?.textContent.includes('查看源作品'))!==expect)mismatches++;
   }
   return {clicks:400,checks:20,mismatches};
  }).toString()+')()');
  const rated=files.slice(0,40);
  await ev('Promise.all('+JSON.stringify(rated)+'.flatMap(f=>[picrand.setImageRating(f,4),picrand.setImageDescription(f,"fixture"),picrand.favoriteImage(f)])).then(()=>true)');
  const annotated=()=>db.prepare('SELECT count(*) AS n FROM images WHERE rating=4 AND description=? AND is_favorite=1').get('fixture').n;
  stats.before=annotated();
  async function settings(){
   await click('.top-left > .tb-btn');
   await until(()=>ev('!!document.querySelector(".settings-panel")'),'settings not available');
   await ev('document.querySelectorAll(".settings-tab")[2].click()');
  }
  for(let i=0;i<15;i++){
   await settings();await click('.settings-panel .close-btn');
  }
  await settings();
  await click('.source-scan');
  await until(()=>ev('!!document.querySelector(".source-write")'),'scan error');
  stats.preview=await ev('document.querySelector(".source-result").textContent');
  await click('.source-write');
  if(interrupt){
   await until(async()=>await fs.stat(files[10]).then(s=>s.size>png.length,()=>false),'no progress');
   connection.end();
   await until(()=>child.exitCode!==null,'parent exit did not close gallery',8000);
   stats.exitCode=child.exitCode;
   stats.integrity=db.prepare('PRAGMA integrity_check').get().integrity_check;
   stats.after=annotated();
   stats.written=0;stats.unchanged=0;stats.corrupt=0;
   for(const f of files){
    const bytes=await fs.readFile(f);
    if(bytes.equals(png)){stats.unchanged++;continue}
    const pos=bytes.indexOf('iTXtXML:com.adobe.xmp')-4;
    if(pos>0&&Buffer.concat([bytes.subarray(0,pos),bytes.subarray(pos+12+bytes.readUInt32BE(pos))]).equals(png)&&(await readSource(f))?.id===path.basename(f).split('_')[0])stats.written++;
    else stats.corrupt++;
   }
   stats.tmp=(await fs.readdir(folder)).filter(f=>/\.(tmp|bak)$/.test(f)).length;
   assert.equal(stats.exitCode,0);
   assert.equal(stats.integrity,'ok');
   assert.equal(stats.corrupt+stats.tmp,0);
   assert.equal(stats.after,40);
   return;
  }
  await until(()=>ev('!!document.querySelector(".source-result")'),'write error',30000);
  stats.summary=await ev('document.querySelector(".source-result").textContent');
  await click('.settings-panel .close-btn');
  await pause(4000);
  stats.after=annotated();
  const all=db.prepare('SELECT file_path,file_size FROM images').all();
  stats.staleSizes=0;stats.verified=0;
  for(const row of all){
   if((await fs.stat(row.file_path)).size!==row.file_size)stats.staleSizes++;
   if(await readSource(row.file_path))stats.verified++;
  }
  const additions=Array.from({length:60},(_,i)=>path.join(folder,'新增'+i+'.png'));
  await Promise.all(additions.map(file=>fs.writeFile(file,png)));
  await until(()=>count()===360,'new files not indexed',20000);
  const renamed=rated.map((f,i)=>path.join(folder,'改名'+i+'.png'));
  await fs.rename(rated[0],renamed[0]);
  await pause(2200);
  stats.singleRename=db.prepare('SELECT rating, description, is_favorite FROM images WHERE file_path=?').get(renamed[0]);
  await Promise.all(renamed.slice(1).map((file,i)=>fs.rename(rated[i+1],file)));
  await pause(3500);
  stats.afterRename=annotated();
  const detail=()=>db.prepare("SELECT count(*) AS files,sum(rating=4) AS rated,sum(description='fixture') AS described,sum(is_favorite=1) AS favorites FROM images WHERE file_name LIKE '改名%'").get();
  stats.renamedDetails=detail();
  stats.renameCount=count();
  stats.resolved=await ev('Promise.all('+JSON.stringify(renamed)+'.map(f=>picrand.getPixivSourceId(f)))');
  stats.resolved=stats.resolved.filter((id,i)=>id===String(150000001+i)).length;
  await Promise.all(additions.map(async f=>{let prev=f;for(let i=0;i<4;i++){const next=f.slice(0,-4)+'_'+i+'.png';await fs.rename(prev,next);prev=next}}));
  await pause(4500);
  const final=db.prepare('SELECT file_path FROM images').all().map(r=>path.basename(r.file_path));
  const disk=await fs.readdir(folder);
  stats.final={indexed:final.length,disk:disk.length,missing:disk.filter(x=>!final.includes(x)).length,ghosts:final.filter(x=>!disk.includes(x)).length};
  stats.rendererErrors=await ev('window.__errors.slice(0,5)');
  stats.thumbnailErrors=await ev('window.__errors.filter(e=>e.includes("generate-thumbnail")).length');
  await ev('picrand.scanFolder('+JSON.stringify(folder)+',"random").then(()=>true)');
  await pause(1200);
  const refreshed=db.prepare('SELECT file_path,file_size FROM images').all();
  stats.afterRescan={indexed:count(),...detail(),staleSizes:0};
  for(const row of refreshed){
   if((await fs.stat(row.file_path)).size!==row.file_size)stats.afterRescan.staleSizes++;
  }
  assert.equal(stats.staleSizes+stats.afterRescan.staleSizes,0);
  assert.equal(stats.afterRename,40);
  assert.equal(stats.resolved,40);
  assert.equal(stats.singleRename.rating,4);
  assert.equal(stats.final.ghosts+stats.final.missing+stats.thumbnailErrors,0);
  assert.equal(stats.verified,225);
  assert.equal(stats.afterRescan.favorites,40);
  stats.totalSizeCorrect=db.prepare('SELECT total_size=(SELECT SUM(file_size) FROM images) AS ok FROM folders WHERE path=?').get(folder).ok===1;
  assert.ok(stats.totalSizeCorrect);
  db.close();db=null;
  connection.end();
  await until(()=>child.exitCode!==null,'exit failure',8000);
  stats.exitCode=child.exitCode;
  stats.watchErrors=(logs.match(/watcher add error/g)||[]).length;
  stats.crashLog=await fs.stat(path.join(profile,'crash-guard.log')).then(s=>s.size,()=>0);
  assert.equal(stats.exitCode,0);
  renderer.close();renderer=null;
  const moved=path.join(folder,'图库关闭后重命名.png');
  await fs.rename(renamed[0],moved);
  const copy=path.join(folder,'同作品的独立副本.png');
  await fs.copyFile(moved,copy);
  const second=spawn(executable,['--pixiv-gallery','--pixiv-lifetime-pipe='+pipe,'--user-data-dir='+profile,'--pixiv-folder='+folder,'--proxy-server=http://127.0.0.1:1'],{cwd:temp,stdio:'ignore',env:{...process.env,LOCALAPPDATA:temp}});
  child=second;
  db=new DatabaseSync(path.join(profile,'picrand.db'),{readOnly:true,timeout:3000});
  await until(()=>count()===361,'offline rename not indexed',25000);
  stats.offlineRename=db.prepare('SELECT rating,description,is_favorite FROM images WHERE file_path=?').get(moved);
  stats.copy=db.prepare('SELECT rating,description,is_favorite FROM images WHERE file_path=?').get(copy);
  assert.equal(stats.offlineRename.rating,4);
  assert.equal(stats.offlineRename.is_favorite,1);
  assert.equal(stats.offlineRename.description,'fixture');
  assert.equal(stats.copy.is_favorite,0);
  assert.equal(stats.copy.rating,0);
  connection.end();
  await until(()=>second.exitCode!==null,'second exit failed',8000);
 }catch(e){stats.error=e.stack;console.error(logs.slice(-900));process.exitCode=1}
 finally{
  db?.close();renderer?.close();connection?.destroy();server.close();
  if(child&&child.exitCode===null){child.kill();await pause(750)}
  console.log(stats);
  await fs.writeFile(path.join(build,interrupt?'interruption.json':'gallery.json'),JSON.stringify(stats,null,2));
  if(await fs.realpath(temp)===temp&&path.dirname(temp)===build&&path.basename(temp).startsWith('gallery-'))await fs.rm(temp,{recursive:true,force:true,maxRetries:5});
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});
