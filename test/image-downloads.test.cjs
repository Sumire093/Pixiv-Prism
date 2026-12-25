'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {downloadTarget,resolveOriginal,OriginalImageDownloads,sanitizeFolderSegment,resolveDownloadSubdirectory,isPixivURL,isAllowedBrowserDownload}=require('../image-downloads.cjs');
const page='https://www.pixiv.net/artworks/900000002';
const master='https://i.pximg.net/c/1200x1200/img-master/img/2026/10/30/00/00/00/900000002_p1_master1200.jpg';
const original='https://i.pximg.net/img-original/img/2026/10/30/00/00/00/900000002_p1.png';
const target=()=>downloadTarget(page,{mediaType:'image',srcURL:master});
function fakeNet(fetch){
 return{request:options=>{
  assert.equal(options.useSessionCookies,true);assert.equal(options.redirect,'manual');
  const request=new EventEmitter(),headers={};
  request.setHeader=(name,value)=>{headers[name]=value;};
  request.abort=()=>{};
  request.end=()=>{
   Promise.resolve().then(()=>fetch(options.url,{headers,credentials:'include'})).then(response=>{
    const body=require('node:stream').Readable.fromWeb(response.body);
    body.statusCode=response.status;body.headers=Object.fromEntries(response.headers);
    request.emit('response',body);
   }).catch(error=>request.emit('error',error));
  };
  return request;
 }};
}
function fixture(fetch,showSaveDialog=async()=>({canceled:true}),getDirectory,extra={}){
 const contents=new EventEmitter(),progress=[],menus=[];
 contents.mainFrame={};contents.getURL=()=>page;contents.session={fetch};
 const window={isDestroyed:()=>false,setProgressBar:value=>progress.push(value)};
 const controller=new OriginalImageDownloads(window,contents,{net:fakeNet(fetch),
  Menu:{buildFromTemplate:template=>{menus.push(template);return{popup:()=>{}};}},
  dialog:{showSaveDialog,showMessageBox:async()=>({response:0})},
  app:{getPath:()=>os.tmpdir()},getDirectory,...extra
 });
 return{controller,contents,progress,menus};
}
function apiResponse(url=original){return new Response(JSON.stringify({error:false,body:[{urls:{original:original.replace('_p1.','_p0.')}},{urls:{original:url}}]}),{headers:{'content-type':'application/json'}});}
test('only the current artwork image can offer original download, including a direct full-size image',()=>{
 assert.equal(target().index,1);
 assert.equal(downloadTarget(original,{mediaType:'image',srcURL:original}).id,'900000002');
 for(const [url,source,type] of [
  ['https://www.pixiv.net/',master,'image'],
  ['https://evil.test/artworks/900000002',master,'image'],
  [page,master.replace('i.pximg.net','i.pximg.net.evil.test'),'image'],
  [page,master.replace('https:','http:'),'image'],
  [page,master.replace('i.pximg.net','user:pass@i.pximg.net'),'image'],
  [page,master.replace('900000002_p1','900000003_p1'),'image'],
  [page,'https://i.pximg.net/user-profile/img/portrait.png','image'],
  [page,master,'none']
 ])assert.equal(downloadTarget(url,{mediaType:type,srcURL:source}),null);
});
test('a multi-page thumbnail resolves to the selected original with its real PNG extension',async()=>{
 const calls=[];
 const resolved=await resolveOriginal({fetch:async(url,options)=>{calls.push({url,options});return apiResponse();}},target());
 assert.equal(resolved.url,original);assert.equal(resolved.filename,'900000002_p1.png');
 assert.equal(calls[0].url,'https://www.pixiv.net/ajax/illust/900000002/pages');
 assert.equal(calls[0].options.headers.Referer,page);
 assert.equal(calls[0].options.credentials,'include');assert.equal(calls[0].options.redirect,'error');
});
test('Pixiv filenames with a hexadecimal token offer copy and resolve the exact original page',async()=>{
 const artwork='https://www.pixiv.net/artworks/900000005';
 const filename='900000005-0123456789abcdef0123456789abcdef_p0.jpg';
 const full='https://i.pximg.net/img-original/img/2026/11/19/15/46/12/'+filename;
 const preview=full.replace('/img-original/','/img-master/').replace('.jpg','_master1200.jpg');
 const params={mediaType:'image',srcURL:preview,x:30,y:40};
 const response=async()=>new Response(JSON.stringify({error:false,body:[{urls:{original:full}}]}),{headers:{'content-type':'application/json'}});
 const f=fixture(response);
 f.contents.getURL=()=>artwork;
 f.contents.isDestroyed=()=>false;
 const copied=[];
 f.contents.copyImageAt=(x,y)=>copied.push([x,y]);
 f.contents.emit('context-menu',{}, {...params,frame:f.contents.mainFrame});
 assert.deepEqual(f.menus[0].map(item=>item.label),['下载原图','复制图片']);
 f.menus[0][1].click();
 assert.deepEqual(copied,[[30,40]]);
 const resolved=await resolveOriginal(f.contents.session,downloadTarget(artwork,params));
 assert.equal(resolved.filename,filename);
 assert.equal(resolved.url,full);
 assert.equal(downloadTarget(full,{...params,srcURL:full}).url,full);
 assert.equal(downloadTarget(page,params),null);
 assert.equal(downloadTarget(artwork,{...params,srcURL:preview.replace(/-[a-f0-9]{4}/,'-zzzz')}),null);
 assert.equal(downloadTarget(preview,{...params,srcURL:preview}),null);
 f.controller.dispose();
});
test('access errors and a mismatched API image never fall back to guessing an original URL',async()=>{
 for(const response of [
  new Response('<html>Login</html>',{status:403,headers:{'content-type':'text/html'}}),
  apiResponse(original.replace('900000002','999999')),
  apiResponse(original.replace('_p1.','_p0.')),
  apiResponse(original.replace('i.pximg.net','evil.test'))
 ])await assert.rejects(resolveOriginal({fetch:async()=>response},target()));
});
test('right-click menu stays on artwork images and ignores embedded frames',()=>{
 const f=fixture(async()=>apiResponse());
 f.contents.emit('context-menu',{}, {mediaType:'none',srcURL:''});assert.equal(f.menus.length,0);
 f.contents.emit('context-menu',{}, {mediaType:'image',srcURL:master,frame:{}});assert.equal(f.menus.length,0);
 f.contents.emit('context-menu',{}, {mediaType:'image',srcURL:master,frame:f.contents.mainFrame});
 assert.equal(f.menus[0][0].label,'下载原图');assert.equal(f.menus[0][0].enabled,true);
 f.controller.dispose();assert.equal(f.contents.listenerCount('context-menu'),0);
});
test('copy image uses the selected image coordinates without downloading or saving a file',()=>{
 const f=fixture(()=>{throw new Error('Copy must not require a network request');});
 const copied=[];f.contents.isDestroyed=()=>false;f.contents.copyImageAt=(x,y)=>copied.push({x,y});
 f.contents.emit('context-menu',{}, {mediaType:'image',srcURL:master,frame:f.contents.mainFrame,x:124.4,y:225.6});
 const copy=f.menus[0].find(item=>item.label==='复制图片');assert.ok(copy);copy.click();
 assert.deepEqual(copied,[{x:124,y:226}]);
 f.contents.getURL=()=> 'https://www.pixiv.net/';copy.click();assert.equal(copied.length,1);
 f.controller.dispose();
});
test('canceling the save dialog makes no image request and remembers the original extension',async()=>{
 const calls=[];let options;
 const f=fixture(async(url)=>{calls.push(url);return apiResponse();},async(_window,value)=>{options=value;return{canceled:true};});
 assert.equal((await f.controller.save(target())).status,'cancelled');
 assert.equal(calls.length,1);assert.ok(options.defaultPath.endsWith('900000002_p1.png'));
 assert.equal(f.controller.busy,false);assert.equal(f.progress.at(-1),-1);
 f.controller.dispose();
});
async function assertStamped(file,png){
 assert.deepEqual(await require('../pixiv-xmp.cjs').readSource(file),{id:'900000002',index:1});
 const bytes=await fs.readFile(file);
 const start=bytes.indexOf('iTXtXML:com.adobe.xmp')-4;
 assert.ok(start>0);
 assert.deepEqual(Buffer.concat([bytes.subarray(0,start),bytes.subarray(start+12+bytes.readUInt32BE(start))]),png);
}
test('saving in a Unicode directory adds only XMP and skips duplicate clicks',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-download-test-'));
 try{
  const destination=path.join(directory,'自选文件名.png');
  const png=await fs.readFile(path.join(__dirname,'../assets/pixiv.png'));
  let release;const chosen=new Promise(resolve=>{release=resolve;});
  const f=fixture(async(url,options)=>{
   if(url.includes('/ajax/'))return apiResponse();
   assert.equal(url,original);assert.equal(options.headers.Referer,'https://www.pixiv.net/');assert.equal(options.credentials,'include');
   return new Response(png,{headers:{'content-type':'image/png','content-length':String(png.length)}});
  },async()=>{await chosen;return{filePath:destination,canceled:false};});
  const pending=f.controller.save(target());
  assert.equal((await f.controller.save(target())).status,'busy');release();
  const result=await pending;assert.equal(result.status,'saved');
  await assertStamped(destination,png);assert.equal(result.bytes,png.length);
  assert.deepEqual(await fs.readdir(directory),['自选文件名.png']);
  assert.equal(f.controller.lastDirectory,directory);assert.equal(f.progress.at(-1),-1);f.controller.dispose();
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
test('a shared download directory skips the picker and concurrent saves never overwrite existing files',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-download-test-'));
 const png=await fs.readFile(path.join(__dirname,'../assets/pixiv.png'));
 const request=async url=>url.includes('/ajax/')?apiResponse():new Response(png,{headers:{'content-type':'image/png'}});
 const unexpectedPicker=()=>{throw new Error('A configured directory must skip the save dialog');};
 const first=fixture(request,unexpectedPicker,()=>directory).controller;
 const second=fixture(request,unexpectedPicker,()=>directory).controller;
 try{
  const existing=path.join(directory,'900000002_p1.png');
  await fs.writeFile(existing,'existing user file');
  const saved=await Promise.all([first.save(target()),second.save(target())]);
  assert.deepEqual(saved.map(result=>path.basename(result.filePath)).sort(),['900000002_p1 (1).png','900000002_p1 (2).png']);
  for(const result of saved)await assertStamped(result.filePath,png);
  assert.equal(await fs.readFile(existing,'utf8'),'existing user file');
  assert.equal((await fs.readdir(directory)).length,3);
 }finally{first.dispose();second.dispose();await fs.rm(directory,{recursive:true,force:true});}
});
test('an interrupted stream preserves an existing destination and removes the partial temporary file',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-download-test-'));
 try{
  const destination=path.join(directory,'keep.png');await fs.writeFile(destination,'existing user file');
  const f=fixture(async(url)=>{
   if(url.includes('/ajax/'))return apiResponse();
   let sent=false;
   const body=new ReadableStream({pull(controller){if(!sent){sent=true;controller.enqueue(new Uint8Array([1,2,3]));}else controller.error(new Error('Network interrupted'));}});
   return new Response(body,{headers:{'content-type':'image/png','content-length':'10'}});
  },async()=>({canceled:false,filePath:destination}));
  await assert.rejects(f.controller.save(target()),/Network interrupted/);
  assert.equal(await fs.readFile(destination,'utf8'),'existing user file');
  assert.deepEqual(await fs.readdir(directory),['keep.png']);
  assert.equal(f.controller.busy,false);assert.equal(f.progress.at(-1),-1);f.controller.dispose();
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
test('HTTP 200 with a false image label or truncated PNG cannot overwrite a valid picture',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-download-test-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const destination=path.join(directory,'keep.png');
 const png=await fs.readFile(path.join(__dirname,'../assets/pixiv.png'));
 await fs.writeFile(destination,png);
 for(const body of [Buffer.from('not an image'),png.subarray(0,-2)]){
  const f=fixture(async url=>url.includes('/ajax/')?apiResponse():new Response(body,{headers:{'content-type':'image/png','content-length':String(body.length)}}),
   async()=>({canceled:false,filePath:destination}));
  await assert.rejects(f.controller.save(target()),/图片格式异常/);
  assert.deepEqual(await fs.readFile(destination),png);
  assert.deepEqual(await fs.readdir(directory),['keep.png']);
  f.controller.dispose();
 }
});
test('a login or challenge document cannot be saved as a PNG',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-download-test-'));
 try{
  const f=fixture(async(url)=>url.includes('/ajax/')?apiResponse():new Response('<html>Verify</html>',{headers:{'content-type':'text/html'}}),
   async()=>({canceled:false,filePath:path.join(directory,'image.png')}));
  await assert.rejects(f.controller.save(target()),/原图下载失败/);
  assert.deepEqual(await fs.readdir(directory),[]);f.controller.dispose();
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
test('sanitizeFolderSegment and resolveDownloadSubdirectory guard path safety and reuse artist UID folders',async t=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-org-test-'));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));
 assert.equal(sanitizeFolderSegment('  Mika:Pikazo / *test*..  '),'Mika Pikazo test');
 assert.equal(sanitizeFolderSegment('CON'),'_CON');
 assert.equal(sanitizeFolderSegment('...','fallback'),'fallback');
 assert.equal(sanitizeFolderSegment('a'.repeat(80)).length,60);

 assert.equal(await resolveDownloadSubdirectory(base,'flat',{id:'900000002'},{userId:'1039353',userName:'Mika'}),base);
 const artistDir=await resolveDownloadSubdirectory(base,'artist',{id:'900000002'},{userId:'1039353',userName:'Mika:Pikazo'});
 assert.equal(artistDir,path.join(base,'Mika Pikazo (1039353)'));
 await fs.mkdir(path.join(base,'OldName (1039353)'));
 const reused=await resolveDownloadSubdirectory(base,'artist-artwork',{id:'900000002'},{userId:'1039353',userName:'NewName'});
 assert.equal(reused,path.join(base,'OldName (1039353)','900000002'));
 const fallbackDir=await resolveDownloadSubdirectory(base,'artist-artwork',{id:'900000002'},null);
 assert.equal(fallbackDir,path.join(base,'900000002'));
});
test('artist-artwork organize mode saves downloaded original into artist/artwork subfolder with XMP',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-org-save-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const png=await fs.readFile(path.join(__dirname,'../assets/pixiv.png'));
 const f=fixture(async url=>{
  if(url.endsWith('/pages'))return apiResponse();
  if(url.includes('/ajax/illust/'))return new Response(JSON.stringify({error:false,body:{userId:'4242',userName:'画师:测试'}}),{headers:{'content-type':'application/json'}});
  return new Response(png,{headers:{'content-type':'image/png','content-length':String(png.length)}});
 },undefined,()=>directory,{getOrganizeMode:()=>'artist-artwork'});
 const result=await f.controller.save(target());
 assert.equal(result.status,'saved');
 const expected=path.join(directory,'画师 测试 (4242)','900000002','900000002_p1.png');
 assert.equal(result.filePath,expected);
 assert.deepEqual(await require('../pixiv-xmp.cjs').readSource(expected),{id:'900000002',index:1});
 f.controller.dispose();
});
test('context menu exposes open-in-RefBoard action when callback is configured',async()=>{
 const opened=[];
 const f=fixture(async()=>apiResponse(),undefined,()=>null,{openRefBoard:async t=>{opened.push(t);}});
 f.contents.emit('context-menu',{},{mediaType:'image',srcURL:master,frame:f.contents.mainFrame,x:10,y:10});
 const labels=f.menus[0].map(item=>item.label||item.type);
 assert.deepEqual(labels,['下载原图','复制图片','separator','作为参考板打开']);
 f.menus[0][3].click();
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal(opened.length,1);
 assert.equal(opened[0].id,'900000002');
 assert.equal(opened[0].index,1);
 f.controller.dispose();
});
test('isPixivURL and isAllowedBrowserDownload block external downloads while permitting Pixiv-origin downloads',()=>{
 assert.equal(isPixivURL('https://www.pixiv.net/artworks/900000002'),true);
 assert.equal(isPixivURL('https://pixiv.net/'),true);
 assert.equal(isPixivURL('https://i.pximg.net/img-original/img/a.png'),true);
 assert.equal(isPixivURL('blob:https://www.pixiv.net/1234-5678'),true);
 assert.equal(isPixivURL('http://www.pixiv.net/'),false);
 assert.equal(isPixivURL('https://notpixiv.net/'),false);
 assert.equal(isPixivURL('https://pixiv.net.evil.test/'),false);
 assert.equal(isPixivURL('https://www.pixiv.net:8443/'),false);
 assert.equal(isPixivURL('https://user:pass@www.pixiv.net/'),false);

 assert.equal(isAllowedBrowserDownload('https://www.pixiv.net/artworks/900000002',['https://www.pixiv.net/export.txt']),true);
 assert.equal(isAllowedBrowserDownload('https://www.pixiv.net/artworks/900000002',['blob:https://www.pixiv.net/abc']),true);
 assert.equal(isAllowedBrowserDownload('https://www.pixiv.net/artworks/900000002',['data:text/plain;base64,aGk=']),true);
 assert.equal(isAllowedBrowserDownload('https://external.test/page',['https://external.test/file.zip']),false);
 assert.equal(isAllowedBrowserDownload('https://external.test/page',['https://i.pximg.net/img-original/img/a.png']),false);
 assert.equal(isAllowedBrowserDownload('https://external.test/page',['data:text/plain;base64,aGk=']),false);
 assert.equal(isAllowedBrowserDownload('https://www.pixiv.net/artworks/900000002',['https://www.pixiv.net/jump.php','https://external.test/file.zip']),false);
 assert.equal(isAllowedBrowserDownload('',['https://www.pixiv.net/export.txt']),false);
 assert.equal(isAllowedBrowserDownload('https://www.pixiv.net/artworks/900000002',[]),false);
});
