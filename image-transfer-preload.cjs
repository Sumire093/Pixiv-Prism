'use strict';
const {ipcRenderer}=require('electron');
// No bridge is exposed to the website. Only real DOM gestures can start a file drag.
if(process.isMainFrame){
 const states=new Map();let timer,toast,toastTimer;
 function eligible(img){
  if(!(img instanceof HTMLImageElement)||!img.complete||!img.naturalWidth)return null;
  try{
   const url=new URL(img.currentSrc||img.src),page=new URL(location.href);
   // The sandboxed preload mirrors the filename check in image-downloads.cjs.
   const image=url.pathname.match(/\/([1-9]\d{0,11})(?:-[a-f0-9]{32})?_p\d{1,5}(?:_[a-z0-9]+)?\.(jpe?g|png|gif|webp|avif)$/i);
   const artwork=page.pathname.match(/^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?artworks\/([1-9]\d*)\/?$/);
   if(url.protocol!=='https:'||url.hostname!=='i.pximg.net'||url.username||url.password||url.port||!image)return null;
   if(page.hostname==='i.pximg.net'){if(page.href!==url.href)return null;}
   else if(page.protocol!=='https:'||!['www.pixiv.net','pixiv.net'].includes(page.hostname)||!artwork||artwork[1]!==image[1])return null;
   return url.href;
  }catch{return null;}
 }
 function prepare(img){
  const url=eligible(img);if(!url)return;
  img.draggable=true;
  const previous=states.get(url);
  if(previous&&!(previous.state==='failed'&&Date.now()-previous.at>3000))return;
  states.set(url,{state:'waiting',at:Date.now()});ipcRenderer.send('pixiv-image:prepare',url);
 }
 function hint(message,{duration=2200,completion=false}={}){
  clearTimeout(toastTimer);
  toast?.remove();toast=document.createElement('div');toast.textContent=message;
  toast.setAttribute('role','status');
  Object.assign(toast.style,{position:'fixed',bottom:'28px',left:'50%',transform:'translateX(-50%)',padding:'10px 16px',borderRadius:'8px',background:'rgba(35,38,43,.9)',color:'#fff',font:'14px sans-serif',zIndex:'2147483647',pointerEvents:'none'});
  document.documentElement.append(toast);
  if(completion){
   Object.assign(toast.style,{background:'#fff',color:'#000',boxShadow:'0 4px 16px rgba(0,0,0,.14),0 0 0 1px rgba(0,0,0,.08)'});
   const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)').matches;
   toast.animate([
    {opacity:0,translate:reducedMotion?'0 0':'0 8px',easing:'ease-out'},
    {opacity:1,translate:'0 0',offset:.09},
    {opacity:1,offset:.88,easing:'ease-in'},
    {opacity:0}
   ],{duration,fill:'both'});
  }
  toastTimer=setTimeout(()=>{toast.remove();toast=null;},duration);
 }
 ipcRenderer.on('pixiv-download:saved',(_event,xmpFailed)=>hint(xmpFailed?'下载完成，未能写入来源信息':'下载完成',{duration:2000,completion:true}));
 ipcRenderer.on('pixiv-download:toast',(_event,message)=>{if(typeof message==='string'&&message)hint(message,{duration:2200});});
 ipcRenderer.on('pixiv-image:state',(_event,result)=>{
  if(typeof result?.url!=='string'||!['ready','failed','waiting'].includes(result.state))return;
  states.set(result.url,{state:result.state,at:Date.now()});
 });
 const imageFor=event=>event.composedPath().find(node=>node instanceof HTMLImageElement)||event.target?.closest?.('a')?.querySelector('img');
 window.addEventListener('pointerover',event=>{if(event.isTrusted)prepare(imageFor(event));},true);
 window.addEventListener('pointerdown',event=>{if(event.isTrusted&&event.button===0)prepare(imageFor(event));},true);
 window.addEventListener('dragstart',event=>{
  if(!event.isTrusted)return;
  const img=imageFor(event),url=eligible(img);if(!url)return;
  event.preventDefault();event.stopPropagation();
  if(states.get(url)?.state==='ready')ipcRenderer.send('pixiv-image:drag',url);
  else{prepare(img);hint(states.get(url)?.state==='failed'?'图片暂时无法拖动，请使用右键下载原图。':'图片准备中，请稍后再拖动。');}
 },true);
 function scan(){
  for(const img of document.images){
   const rect=img.getBoundingClientRect();
   if(rect.width>=200&&rect.height>=160&&rect.bottom>0&&rect.top<innerHeight&&eligible(img)){prepare(img);break;}
  }
 }
 window.addEventListener('DOMContentLoaded',()=>{
  new MutationObserver(()=>{clearTimeout(timer);timer=setTimeout(scan,160);}).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src','srcset']});
  scan();
 },{once:true});
 window.addEventListener('load',event=>{if(event.target instanceof HTMLImageElement){clearTimeout(timer);timer=setTimeout(scan,100);}},true);
}
