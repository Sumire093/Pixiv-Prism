'use strict';
const backdrop=document.getElementById('backdrop');
const anchor=document.getElementById('anchor');
const scroll=document.getElementById('scroll');
const menu=document.getElementById('menu');
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
let closing=false,anchorX=12,anchorY=48;

function applyPosition(x,y){
 anchorX=x;anchorY=y;
 const width=scroll.offsetWidth||204;
 const maxLeft=Math.max(8,window.innerWidth-width-8);
 const clamped=Math.max(8,Math.min(Math.round(x),maxLeft));
 anchor.style.setProperty('--menu-left',clamped+'px');
 anchor.style.setProperty('--menu-top',Math.round(y)+'px');
}

function enabledItems(){
 return [...menu.querySelectorAll('.menu-item:not(:disabled)')];
}

function finish(actionId){
 if(actionId)window.pixivSettingsMenu.choose(actionId);
 else window.pixivSettingsMenu.dismiss();
}

function closeMenu(actionId=null){
 if(closing)return;
 closing=true;
 menu.inert=true;
 if(reducedMotion.matches||scroll.dataset.state==='closed'){
  scroll.dataset.state='closing';
  finish(actionId);
  return;
 }
 const currentHeight=scroll.getBoundingClientRect().height;
 if(currentHeight<=0.5){
  scroll.dataset.state='closing';
  finish(actionId);
  return;
 }
 scroll.style.height=currentHeight+'px';
 void scroll.offsetHeight;
 scroll.style.removeProperty('height');
 scroll.dataset.state='closing';
 let done=false;
 const complete=()=>{
  if(done)return;
  done=true;
  clearTimeout(fallback);
  scroll.removeEventListener('transitionend',onEnd);
  finish(actionId);
 };
 const onEnd=event=>{
  if(event.target===scroll&&event.propertyName==='height')complete();
 };
 const fallback=setTimeout(complete,260);
 scroll.addEventListener('transitionend',onEnd);
 if(scroll.getAnimations().length===0)complete();
}

function render(items){
 menu.replaceChildren();
 for(const item of items){
  if(item.type==='separator'){
   const sep=document.createElement('hr');
   sep.className='menu-sep';
   sep.setAttribute('aria-hidden','true');
   menu.appendChild(sep);
   continue;
  }
  const btn=document.createElement('button');
  btn.type='button';
  btn.className='menu-item';
  btn.setAttribute('role','menuitem');
  btn.dataset.id=item.id;
  btn.textContent=item.label;
  btn.disabled=item.enabled===false;
  btn.addEventListener('click',()=>{if(!btn.disabled)closeMenu(item.id);});
  menu.appendChild(btn);
 }
}

backdrop.addEventListener('pointerdown',event=>{
 if(event.target===backdrop)closeMenu(null);
});
document.addEventListener('keydown',event=>{
 if(closing)return;
 if(event.key==='Escape'||event.key==='Tab'){
  event.preventDefault();
  closeMenu(null);
  return;
 }
 if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
 const items=enabledItems();
 if(!items.length)return;
 event.preventDefault();
 const current=items.indexOf(document.activeElement);
 let next;
 if(event.key==='Home')next=0;
 else if(event.key==='End')next=items.length-1;
 else if(current<0)next=event.key==='ArrowUp'?items.length-1:0;
 else next=(current+(event.key==='ArrowUp'?-1:1)+items.length)%items.length;
 items[next].focus({preventScroll:true});
});
window.addEventListener('resize',()=>applyPosition(anchorX,anchorY));
window.pixivSettingsMenu.onClose(()=>closeMenu(null));
window.pixivSettingsMenu.onPosition(({x,y})=>applyPosition(x,y));

window.pixivSettingsMenu.init().then(({x,y,items})=>{
 render(items);
 const cs=getComputedStyle(scroll);
 const borderY=(parseFloat(cs.borderTopWidth)||0)+(parseFloat(cs.borderBottomWidth)||0);
 const targetHeight=Math.ceil(menu.getBoundingClientRect().height+borderY);
 scroll.style.setProperty('--scroll-height',targetHeight+'px');
 applyPosition(x,y);
 void scroll.offsetHeight;
 if(reducedMotion.matches){
  scroll.dataset.state='open';
  return;
 }
 requestAnimationFrame(()=>{
  if(!closing)scroll.dataset.state='open';
 });
}).catch(()=>window.pixivSettingsMenu.dismiss());
