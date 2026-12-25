'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const {EventEmitter}=require('node:events'),{Readable}=require('node:stream');
const {performance}=require('node:perf_hooks');
const {SourceBackfill}=require('../pixiv-backfill.cjs');
const {readSource,resolveSource,writeSource}=require('../pixiv-xmp.cjs');
const {OriginalImageDownloads,imageIdentity}=require('../image-downloads.cjs');
const assert=require('node:assert/strict');
const build=path.resolve(__dirname,'../.build/stability');
const stats={version:require('../package.json').version};
async function run(){
 await fs.mkdir(build,{recursive:true});
 const root=await fs.mkdtemp(path.join(build,'files-'));
 const folder=path.join(root,'历史图片'),downloads=path.join(root,'downloads');
 await fs.mkdir(folder);await fs.mkdir(downloads);
 const png=await fs.readFile(path.resolve(__dirname,'../assets/pixiv.png'));
 try{
  const files=[];
  for(let d=0;d<10;d++){
   const dir=path.join(folder,'目录 & '+d);
   await fs.mkdir(dir);
   const list=Array.from({length:100},(_,i)=>path.join(dir,(123456789+d*100+i)+'_p'+i+' (1).png'));
   await Promise.all(list.map(file=>fs.writeFile(file,png)));
   files.push(...list);
   await fs.writeFile(path.join(dir,'ordinary.png'),png);
   await fs.writeFile(path.join(dir,'987654321_p0.png'),png.subarray(0,60));
  }
  const batch=new SourceBackfill();
  let start=performance.now();
  const preview=await batch.scan(folder);
  stats.preview={eligible:preview.rows.length,skipped:preview.skipped,failed:preview.failed,ms:Math.round(performance.now()-start)};
  assert.equal(preview.rows.length,1000);
  const original=path.join(folder,preview.rows[0].name);
  await fs.writeFile(original,'saved edit');
  start=performance.now();
  const pending=batch.apply(preview.token,preview.rows.map((_,i)=>i));
  await assert.rejects(batch.scan(folder),/Busy/);
  const result=await pending;
  stats.apply={...result,ms:Math.round(performance.now()-start)};
  assert.equal(await fs.readFile(original,'utf8'),'saved edit');
  assert.equal(result.written,999);
  const rescan=await batch.scan(folder);
  stats.rescanEligible=rescan.rows.length;
  let verified=0;
  for(const file of files){
   if(file===original)continue;
   const bytes=await fs.readFile(file);
   const at=bytes.indexOf('iTXtXML:com.adobe.xmp')-4;
   assert.ok(at>0);
   assert.ok(Buffer.concat([bytes.subarray(0,at),bytes.subarray(at+12+bytes.readUInt32BE(at))]).equals(png));
   const expected=path.basename(file).split(' ')[0].split('_p');
   assert.deepEqual(await readSource(file),{id:expected[0],index:Number(expected[1])});
   verified++;
  }
  stats.preserved=verified;
  const target=imageIdentity('https://i.pximg.net/img-original/img/2026/10/30/00/00/00/900000002_p1.png');
  function download(kind,chosen){
   const contents=new EventEmitter();
   const net={request(){
    const req=new EventEmitter();
    req.abort=()=>{};
    req.setHeader=()=>{};
    req.end=()=>setImmediate(()=>{
     const data=kind==='bad-body'?Buffer.from('not an image'):kind==='short'?png.subarray(0,128):png;
     const body=Readable.from([data]);
     body.statusCode=kind==='503'?503:200;
     body.headers={'content-type':'image/png','content-length':kind==='short'?png.length:data.length};
     if(kind==='abort')controller.dispose();
     else req.emit('response',body);
    });
    return req;
   }};
   const controller=new OriginalImageDownloads({isDestroyed:()=>false,setProgressBar(){}},contents,{
    net,getDirectory:()=>chosen?null:downloads,app:{getPath:()=>downloads},
    dialog:{showSaveDialog:async()=>({canceled:false,filePath:chosen})}
   });
   return controller;
  }
  await fs.writeFile(path.join(downloads,target.filename),'existing');
  const jobs=Array.from({length:32},()=>download('ok'));
  start=performance.now();
  const all=await Promise.all(jobs.flatMap(c=>Array.from({length:10},()=>c.save(target))));
  const saved=all.filter(item=>item.status==='saved');
  stats.race={saved:saved.length,busy:all.filter(item=>item.status==='busy').length,ms:Math.round(performance.now()-start)};
  assert.equal(new Set(saved.map(x=>x.filePath)).size,32);
  for(const {filePath} of saved)assert.deepEqual(await readSource(filePath),{id:target.id,index:1});
  assert.equal(await fs.readFile(path.join(downloads,target.filename),'utf8'),'existing');
  for(const c of jobs)c.dispose();
  for(const kind of ['abort','short','503','bad-body']){
   const responses=await Promise.allSettled(Array.from({length:12},()=>download(kind).save(target)));
   stats[kind]={rejected:responses.filter(r=>r.status==='rejected').length,saved:responses.filter(r=>r.value?.status==='saved').length,warning:responses.filter(r=>r.value?.xmpFailed).length};
  }
  const chosen=path.join(downloads,'existing-manual.png');
  await fs.writeFile(chosen,png);
  const bad=await download('bad-body',chosen).save(target).catch(()=>({status:'rejected'}));
  stats.manualOverwrite={status:bad.status,warning:bad.xmpFailed,original:png.length,after:(await fs.stat(chosen)).size,kept:(await fs.readFile(chosen)).equals(png)};
  stats.leftoverTmp=(await fs.readdir(downloads)).filter(name=>name.endsWith('.tmp')).length;
  const sample=path.join(root,'900000002_p1.png');
  await fs.writeFile(sample,png);
  const date=new Date('2020-01-01T00:00:00Z');
  const extra=sample+':test-source';
  const ads=await fs.writeFile(extra,'sample').then(()=>true,()=>false);
  await fs.utimes(sample,date,date);
  const before=await fs.stat(sample);
  await writeSource(sample,{id:'900000002',index:1});
  stats.systemMetadata={adsSupported:ads,adsKept:ads?await fs.readFile(extra,'utf8').then(v=>v==='sample',()=>false):null,mtimeKept:before.mtimeMs===(await fs.stat(sample)).mtimeMs};
  const broken=path.join(root,'12121212_p1.png');
  await fs.writeFile(broken,png.subarray(0,18));
  stats.brokenSource=await resolveSource(broken);
  const changed=Buffer.from(png);
  const pos=changed.indexOf('IDAT')+4;
  changed[pos]^=255;
  await fs.writeFile(broken,changed);
  stats.corruptIDAT=await writeSource(broken,{id:'12121212',index:1}).catch(()=>'rejected');
  assert.equal(stats.systemMetadata.mtimeKept,true);
  if(ads)assert.equal(stats.systemMetadata.adsKept,true);
  assert.equal(stats.manualOverwrite.kept,true);
  assert.equal(stats.corruptIDAT,'rejected');
  assert.equal(stats.leftoverTmp,0);
  for(const kind of ['abort','short','503','bad-body'])assert.equal(stats[kind].rejected,12);
  console.log(stats);
  await fs.writeFile(path.join(build,'files.json'),JSON.stringify(stats,null,2));
 }finally{
  if(await fs.realpath(root)===root&&path.dirname(root)===build&&path.basename(root).startsWith('files-'))await fs.rm(root,{recursive:true,force:true,maxRetries:3});
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});
