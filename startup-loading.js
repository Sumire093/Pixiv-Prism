'use strict';
const screen=document.getElementById('loading-screen');
const title=document.getElementById('loading-title');
const hint=document.getElementById('loading-hint');
const retry=document.getElementById('retry');
let fading=false,acknowledged=false;
function faded(){
 if(!fading||acknowledged)return;
 acknowledged=true;
 window.startup.faded();
}
const previous=document.getElementById('previous');
const home=document.getElementById('home');
previous.addEventListener('click',()=>window.startup.retry('back'));
home.addEventListener('click',()=>window.startup.retry('home'));
window.startup.onState((state,canGoBack)=>{
 previous.hidden=state!=='error'||!canGoBack;
 home.hidden=state!=='error';
 if(state!=='fading'){
  fading=false;
  screen.classList.remove('leaving');
 }
 screen.classList.toggle('failed',state==='error');
 retry.hidden=state!=='error'&&state!=='slow';
 if(state==='loading'){
  title.textContent='正在加载 Prism…';
  hint.textContent='请稍候';
 }else if(state==='slow'){
  title.textContent='仍在加载，请稍候…';
  hint.textContent='连接时间较长，可以继续等待或重新加载';
 }else if(state==='error'){
  title.textContent='暂时无法连接 pixiv';
  hint.textContent='请检查网络连接后重试';
 }else if(state==='fading'&&!fading){
  fading=true;
  screen.setAttribute('aria-busy','false');
  screen.classList.add('leaving');
  setTimeout(faded,650);
 }
});
screen.addEventListener('transitionend',event=>{
 if(event.target===screen&&event.propertyName==='opacity')faded();
});
retry.addEventListener('click',()=>window.startup.retry());
