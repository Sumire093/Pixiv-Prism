'use strict';
const {ipcRenderer}=require('electron');
window.addEventListener('DOMContentLoaded',()=>{
 const box=document.querySelector('.modal-box');
 const secondary=document.querySelector('.modal-cancel');
 const confirm=document.querySelector('.modal-confirm');
 let closing=false;
 const respond=async value=>{
  if(closing)return;
  closing=true;
  box.inert=true;
  void box.offsetWidth;
  document.body.classList.remove('open');
  document.body.classList.add('closing');
  const animations=box.getAnimations();
  if(animations.length>0){
   await Promise.race([
    Promise.allSettled(animations.map(a=>a.finished)),
    new Promise(resolve=>setTimeout(resolve,180))
   ]);
  }
  ipcRenderer.send('pixiv-dialog:answer',value);
 };
 const cache=location.hash==='#cache';
 if(cache){
  document.body.classList.add('cache');
  document.querySelector('.modal-box').setAttribute('role','dialog');
  document.title=document.getElementById('title').textContent='缓存管理';
  const message=document.getElementById('message'),limit=document.getElementById('limit');
  const status=document.getElementById('status');
  const mb=n=>(n/1048576).toFixed(1)+' MB';
  document.getElementById('cache-options').hidden=false;
  message.textContent='正在统计网页缓存…';
  secondary.textContent='立即清理';
  confirm.textContent='完成';
  let saved;
  async function update(action){
   secondary.disabled=limit.disabled=true;
   status.textContent=action==='clear'?'正在清理…':'仅清理网页缓存，保留登录状态和图库数据。';
   try{
    const result=await ipcRenderer.invoke('pixiv-dialog:cache',action,Number(limit.value));
    saved=limit.value=String(result.limit);
    if(action!=='limit')message.textContent='当前缓存  '+mb(result.total)+'\n网页资源  '+mb(result.http)+'　脚本  '+mb(result.code);
    if(action==='clear')status.textContent='清理完成。浏览时会重新生成部分缓存。';
    if(action==='limit')status.textContent=result.limit?'已保存，下次启动时检查缓存大小。':'已关闭自动清理。';
   }catch{
    if(saved)limit.value=saved;
    else message.textContent='无法统计网页缓存';
    status.textContent='操作未完成，请重试。';
   }finally{secondary.disabled=false;limit.disabled=!saved;}
  }
  limit.onchange=()=>void update('limit');
  secondary.onclick=()=>void update('clear');
  void update('read');
 }else if(location.hash==='#directory'){
  document.body.classList.add('directory');
  document.querySelector('.modal-box').setAttribute('role','dialog');
  document.title=document.getElementById('title').textContent='当前下载目录';
  const message=document.getElementById('message');
  const organize=document.getElementById('organize');
  const dirStatus=document.getElementById('dir-status');
  const hints={
   flat:'直接保存到下载目录，图库支持递归扫描全部子目录。',
   artist:'按「画师名 (ID)」自动建子目录，图库自动识别。',
   'artist-artwork':'按「画师名 (ID) / 作品 ID」建子目录，适合多页作品整理。'
  };
  document.getElementById('directory-options').hidden=false;
  message.textContent='';
  secondary.textContent='更改';
  confirm.textContent='确认';
  let savedOrganize='flat';
  async function refresh(action,value){
   secondary.disabled=organize.disabled=true;
   try{
    const result=await ipcRenderer.invoke('pixiv-dialog:directory',action,value);
    const dir=typeof result==='string'?result:result?.directory;
    const mode=typeof result==='object'&&result?.organize?result.organize:savedOrganize;
    savedOrganize=organize.value=mode;
    message.textContent=dir||'每次询问保存位置';
    message.scrollTop=0;
    dirStatus.textContent=action==='organize'?'已保存，后续下载将按此规则归类。':(hints[mode]||hints.flat);
   }catch{
    organize.value=savedOrganize;
    if(!message.textContent)message.textContent='无法读取下载目录';
    dirStatus.textContent='操作未完成，请重试。';
   }finally{secondary.disabled=false;organize.disabled=false;}
  }
  organize.onchange=()=>void refresh('organize',organize.value);
  secondary.addEventListener('click',()=>void refresh('choose'));
  void refresh('read');
 }else{
  secondary.addEventListener('click',()=>void respond(false));
 }
 confirm.addEventListener('click',()=>void respond(true));
 document.querySelector('.modal-overlay').addEventListener('click',event=>{
  if(event.target===event.currentTarget)void respond(false);
 });
 document.addEventListener('keydown',event=>{
  if(closing)return;
  if(event.key==='Escape')void respond(false);
  if(event.key==='Tab'&&!cache&&location.hash!=='#directory'){
   event.preventDefault();
   (document.activeElement===confirm?secondary:confirm).focus();
  }
 });
 void box.offsetWidth;
 requestAnimationFrame(()=>{
  if(!closing)document.body.classList.add('open');
 });
});
