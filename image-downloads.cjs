'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {supported,writeSource}=require('./pixiv-xmp.cjs');
const {validateImage}=require('./image-safety.cjs');

const ORGANIZE_MODES=['flat','artist','artist-artwork'];
const WINDOWS_RESERVED=/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function sanitizeFolderSegment(value,fallback=''){
 if(typeof value!=='string')return fallback;
 let cleaned=value
  .replace(/[\u0000-\u001f\u007f]/g,'')
  .replace(/[<>:"/\\|?*]+/g,' ')
  .replace(/\s+/g,' ')
  .replace(/^[.\s]+|[.\s]+$/g,'');
 if(cleaned.length>60)cleaned=cleaned.slice(0,60).replace(/[.\s]+$/g,'');
 if(!cleaned)return fallback;
 if(WINDOWS_RESERVED.test(cleaned))cleaned='_'+cleaned;
 return cleaned;
}

async function resolveArtworkMeta(session,target,signal){
 const response=await session.fetch('https://www.pixiv.net/ajax/illust/'+target.id,{
  headers:{Referer:target.referer,Accept:'application/json'},credentials:'include',redirect:'error',signal
 });
 if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))return null;
 const data=await response.json();
 if(data?.error!==false||!data?.body)return null;
 const rawId=String(data.body.userId??'').trim();
 if(!/^[1-9]\d{0,15}$/.test(rawId))return null;
 return {userId:rawId,userName:typeof data.body.userName==='string'?data.body.userName:''};
}

async function resolveDownloadSubdirectory(baseDir,organizeMode,target,meta){
 if(!ORGANIZE_MODES.includes(organizeMode)||organizeMode==='flat')return baseDir;
 const resolvedBase=path.resolve(baseDir);
 let artistSegment=null;
 if(meta?.userId){
  const suffix=` (${meta.userId})`;
  try{
   const entries=await fs.readdir(resolvedBase,{withFileTypes:true});
   const existing=entries.find(e=>e.isDirectory()&&e.name.endsWith(suffix));
   if(existing)artistSegment=existing.name;
  }catch{}
  if(!artistSegment){
   const label=sanitizeFolderSegment(meta.userName,'');
   artistSegment=label?`${label}${suffix}`:`user_${meta.userId}`;
  }
 }
 const segments=[];
 if(organizeMode==='artist'){
  if(artistSegment)segments.push(artistSegment);
 }else if(organizeMode==='artist-artwork'){
  if(artistSegment)segments.push(artistSegment);
  if(target?.id&&/^[1-9]\d{0,15}$/.test(String(target.id)))segments.push(String(target.id));
 }
 if(!segments.length)return resolvedBase;
 const targetDir=path.resolve(resolvedBase,...segments);
 if(targetDir!==resolvedBase&&!targetDir.startsWith(resolvedBase+path.sep))return resolvedBase;
 return targetDir;
}

function isPixivURL(value){
 try{
  if(typeof value!=='string'||!value)return false;
  const raw=value.startsWith('blob:')?value.slice(5):value;
  const url=new URL(raw);
  if(url.protocol!=='https:'||url.port||url.username||url.password)return false;
  const host=url.hostname.toLowerCase();
  return host==='pixiv.net'||host.endsWith('.pixiv.net')||host==='pximg.net'||host.endsWith('.pximg.net');
 }catch{return false;}
}
function isAllowedBrowserDownload(pageURL,downloadURLs){
 if(!isPixivURL(pageURL))return false;
 const list=Array.isArray(downloadURLs)?downloadURLs:[downloadURLs];
 const urls=list.filter(item=>typeof item==='string'&&item.length>0);
 if(!urls.length)return false;
 return urls.every(url=>url.startsWith('data:')||isPixivURL(url));
}
function imageIdentity(value,originalOnly=false){
 try{
  const url=new URL(value);
  if(url.protocol!=='https:'||url.hostname!=='i.pximg.net'||url.port||url.username||url.password)return null;
  if(originalOnly&&!url.pathname.startsWith('/img-original/img/'))return null;
  const filename=path.posix.basename(url.pathname);
  // Pixiv can add a 32-digit hexadecimal token between the artwork ID and page number.
  const match=filename.match(/^([1-9]\d{0,11})(?:-[a-f0-9]{32})?_p(\d{1,5})(_[a-z0-9]+)?\.(jpe?g|png|gif|webp|avif)$/i);
  if(!match||originalOnly&&match[3])return null;
  return{id:match[1],index:Number(match[2]),url:url.href,filename};
 }catch{return null;}
}
function downloadTarget(pageURL,params){
 if(params.mediaType!=='image')return null;
 const image=imageIdentity(params.srcURL);
 if(!image)return null;
 try{
  const page=new URL(pageURL);
  if(page.protocol!=='https:'||page.port||page.username||page.password)return null;
  if(page.hostname==='i.pximg.net'){
   if(!imageIdentity(page.href,true)||page.href!==image.url)return null;
  }else{
   if(!['www.pixiv.net','pixiv.net'].includes(page.hostname))return null;
   const match=page.pathname.match(/^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?artworks\/([1-9]\d{0,11})\/?$/);
   if(!match||match[1]!==image.id)return null;
  }
  return{...image,referer:'https://www.pixiv.net/artworks/'+image.id};
 }catch{return null;}
}
async function resolveOriginal(session,target,signal){
 const direct=imageIdentity(target.url,true);
 if(direct&&direct.id===target.id&&direct.index===target.index)return direct;
 const response=await session.fetch('https://www.pixiv.net/ajax/illust/'+target.id+'/pages',{
  headers:{Referer:target.referer,Accept:'application/json'},credentials:'include',redirect:'error',signal
 });
 if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))
  throw new Error('无法获取原图地址，请检查网络、登录状态或官网验证后重试。');
 const data=await response.json();
 const original=imageIdentity(data?.body?.[target.index]?.urls?.original,true);
 if(data?.error!==false||!Array.isArray(data.body)||!original||original.id!==target.id||original.index!==target.index)
  throw new Error('没有找到这张图片的原图地址，请重新打开作品后重试。');
 return original;
}
function requestOriginal(net,session,url,referer,signal){
 return new Promise((resolve,reject)=>{
  const source=imageIdentity(url,true);
  const request=net.request({url,session,useSessionCookies:true,redirect:'manual'});
  let response,redirects=0;
  const cleanup=()=>signal.removeEventListener('abort',abort);
  const fail=error=>{cleanup();response?.destroy(error);reject(error);};
  const abort=()=>{request.abort();fail(new DOMException('Download cancelled','AbortError'));};
  if(signal.aborted){abort();return;}
  signal.addEventListener('abort',abort,{once:true});
  request.setHeader('Referer',referer);
  request.on('redirect',(_status,_method,destination)=>{
   const image=imageIdentity(destination,true);
   if(!image||image.id!==source.id||image.index!==source.index||++redirects>5){
    request.abort();fail(new Error('原图服务返回了无法使用的跳转地址，请稍后重试。'));
   }else request.followRedirect();
  });
  request.once('error',fail);
  request.once('response',incoming=>{
   response=incoming;
   incoming.on('error',()=>{});
   incoming.once('end',cleanup);incoming.once('close',cleanup);
   incoming.once('aborted',()=>incoming.destroy(new Error('原图下载中断，请重试。')));
   resolve({status:incoming.statusCode,headers:incoming.headers,body:incoming,cancel:()=>request.abort()});
  });
  request.end();
 });
}
class OriginalImageDownloads{
 constructor(window,contents,{Menu,dialog,app,net,getDirectory=()=>null,getOrganizeMode=()=>'flat',openRefBoard=null}){
  this.window=window;this.contents=contents;this.Menu=Menu;this.dialog=dialog;this.app=app;this.net=net;
  this.getDirectory=getDirectory;this.getOrganizeMode=getOrganizeMode;this.openRefBoard=openRefBoard;
  this.busy=false;this.openingRefBoard=false;this.disposed=false;this.lastDirectory=null;this.abort=null;
  this.onContext=(_event,params)=>{
   if(params.frame&&params.frame!==contents.mainFrame)return;
   const target=downloadTarget(contents.getURL(),params);
   if(!target||this.disposed)return;
   const template=[{
    label:this.busy?'正在下载原图…':'下载原图',enabled:!this.busy,
    click:()=>{
     void this.save(target).then(result=>{
      if(result.status==='saved'&&!this.disposed&&!contents.isDestroyed()){
       try{contents.send('pixiv-download:saved',result.xmpFailed);}catch{}
      }
     },error=>this.showError(error));
    }
   },{
    label:'复制图片',
    click:()=>{
     if(!this.disposed&&!contents.isDestroyed()&&downloadTarget(contents.getURL(),params))
      contents.copyImageAt(Math.round(params.x),Math.round(params.y));
    }
   }];
   if(typeof this.openRefBoard==='function'){
    template.push({type:'separator'},{
     label:this.openingRefBoard?'正在打开参考板…':'作为参考板打开',
     enabled:!this.openingRefBoard,
     click:()=>{void this.launchRefBoard(target);}
    });
   }
   const menu=Menu.buildFromTemplate(template);
   menu.popup({window,frame:params.frame});
  };
  contents.on('context-menu',this.onContext);
  contents.once('destroyed',()=>this.dispose());
 }
 toast(message){
  if(!this.disposed&&!this.contents.isDestroyed()){
   try{this.contents.send('pixiv-download:toast',message);}catch{}
  }
 }
 async launchRefBoard(target){
  if(this.openingRefBoard||this.disposed||typeof this.openRefBoard!=='function')return;
  this.openingRefBoard=true;
  try{
   await this.openRefBoard(target,message=>this.toast(message));
  }catch(error){
   if(!this.disposed&&!this.window.isDestroyed()){
    this.toast(error?.message||'无法打开参考板，请稍后重试。');
   }
  }finally{
   this.openingRefBoard=false;
  }
 }
 progress(value){if(!this.window.isDestroyed())this.window.setProgressBar(value);}
 async showError(error){
  if(this.disposed||this.window.isDestroyed()||error?.name==='AbortError')return;
  await this.dialog.showMessageBox(this.window,{type:'error',title:'下载原图',message:error?.name==='TimeoutError'?'下载连接超时，请稍后重试。':/net::|ECONN|ETIMEDOUT/.test(error?.message||'')?'原图下载失败，请检查网络后重试。':error.message||'原图下载失败，请稍后重试。',buttons:['确定']}).catch(()=>{});
 }
 async save(target){
  if(this.busy||this.disposed)return{status:'busy'};
  this.busy=true;this.abort=new AbortController();
  let temporary=null;
  try{
   this.progress(2);
   const original=await resolveOriginal(this.contents.session,target,AbortSignal.any([this.abort.signal,AbortSignal.timeout(15000)]));
   if(this.disposed)return{status:'cancelled'};
   this.progress(-1);
   const extension=path.extname(original.filename).slice(1);
   const directory=this.getDirectory();
   let targetDirectory=directory;
   let filePath;
   if(directory){
    const organizeMode=typeof this.getOrganizeMode==='function'?this.getOrganizeMode():'flat';
    if(organizeMode&&organizeMode!=='flat'){
     let meta=null;
     try{
      meta=await resolveArtworkMeta(this.contents.session,target,AbortSignal.any([this.abort.signal,AbortSignal.timeout(8000)]));
     }catch{}
     if(this.disposed)return{status:'cancelled'};
     targetDirectory=await resolveDownloadSubdirectory(directory,organizeMode,target,meta);
     await fs.mkdir(targetDirectory,{recursive:true}).catch(error=>{
      throw new Error('无法写入下载目录，请在设置中重新选择文件夹。\n'+targetDirectory,{cause:error});
     });
    }
    filePath=path.join(targetDirectory,original.filename);
   }else{
    const choice=await this.dialog.showSaveDialog(this.window,{
     title:'下载原图',buttonLabel:'保存',
     defaultPath:path.join(this.lastDirectory||this.app.getPath('downloads'),original.filename),
     filters:[{name:'原始图片',extensions:[extension]}],
     properties:['showOverwriteConfirmation','createDirectory']
    });
    if(choice.canceled||!choice.filePath||this.disposed)return{status:'cancelled'};
    filePath=choice.filePath;
    this.lastDirectory=path.dirname(filePath);
   }
   // A separate file preserves any existing destination if the transfer fails.
   const candidate=path.join(path.dirname(filePath),'.pixiv-download-'+randomUUID()+'.tmp');
   const handle=await fs.open(candidate,'wx').catch(error=>{
    if(directory)throw new Error('无法写入下载目录，请在设置中重新选择文件夹。\n'+directory,{cause:error});
    throw error;
   });
   temporary=candidate;
   const signal=AbortSignal.any([this.abort.signal,AbortSignal.timeout(120000)]);
   this.progress(2);
   let bytes=0,total;
   try{
    const response=await requestOriginal(this.net,this.contents.session,original.url,'https://www.pixiv.net/',signal);
    if(response.status<200||response.status>=300||!String(response.headers['content-type']||'').toLowerCase().startsWith('image/')){
     response.body.resume();response.cancel();
     throw new Error('原图下载失败，请检查网络、登录状态或官网验证后重试。');
    }
    total=Number(response.headers['content-length'])||0;
    const meter=new Transform({transform:(chunk,_encoding,callback)=>{
     bytes+=chunk.length;this.progress(total>0?Math.min(bytes/total,1):2);callback(null,chunk);
    }});
    await pipeline(response.body,meter,handle.createWriteStream(),{signal});
   }finally{await handle.close().catch(()=>{});}
   if(bytes===0||total>0&&bytes!==total)throw new Error('图片下载不完整，请重试。');
   signal.throwIfAborted();
   await validateImage(temporary,original.filename);
   signal.throwIfAborted();
   let xmpFailed=false;
   if(supported(original.filename)){
    // Preserve a successful download even if its metadata cannot be safely merged.
    try{xmpFailed=(await writeSource(temporary,original,undefined,{download:true}))==='changed';}
    catch{xmpFailed=true;}
    signal.throwIfAborted();
   }
   if(directory){
    const basename=path.basename(original.filename,'.'+extension);
    for(let index=1;;index++){
     signal.throwIfAborted();
     try{await fs.copyFile(temporary,filePath,fs.constants.COPYFILE_EXCL);break;}
     catch(error){if(error.code!=='EEXIST')throw error;}
     filePath=path.join(targetDirectory,`${basename} (${index}).${extension}`);
    }
   }else{
    await fs.rename(temporary,filePath);temporary=null;
   }
   return{status:'saved',filePath,bytes,filename:original.filename,xmpFailed};
  }finally{
   if(temporary)await fs.rm(temporary,{force:true}).catch(()=>{});
   this.progress(-1);this.busy=false;this.abort=null;
  }
 }
 dispose(){
  if(this.disposed)return;this.disposed=true;this.abort?.abort();
  this.contents.removeListener('context-menu',this.onContext);this.progress(-1);
 }
}
module.exports={imageIdentity,downloadTarget,resolveOriginal,requestOriginal,OriginalImageDownloads,ORGANIZE_MODES,sanitizeFolderSegment,resolveArtworkMeta,resolveDownloadSubdirectory,isPixivURL,isAllowedBrowserDownload};
