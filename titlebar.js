'use strict';
const back=document.getElementById('back'),forward=document.getElementById('forward');
function render(state){back.disabled=!state.canGoBack;forward.disabled=!state.canGoForward;}
back.addEventListener('click',()=>window.pixivNavigation.go('back').catch(()=>{}));
forward.addEventListener('click',()=>window.pixivNavigation.go('forward').catch(()=>{}));
document.getElementById('home').addEventListener('click',()=>window.pixivNavigation.go('home').catch(()=>{}));
document.getElementById('new-window').addEventListener('click',()=>window.pixivNavigation.go('new-window').catch(()=>{}));
const settingsBtn=document.getElementById('settings');
settingsBtn.addEventListener('click',event=>{
 const x=Math.round(event.currentTarget.getBoundingClientRect().left);
 window.pixivSettings.open(x).catch(()=>{});
});
window.pixivSettings.onState?.(open=>settingsBtn.setAttribute('aria-expanded',String(open)));
window.pixivNavigation.onState(render);
window.pixivNavigation.state().then(render).catch(()=>{});

const search=document.getElementById('id-search');
const fields=document.getElementById('search-fields');
const kindButton=document.getElementById('search-kind');
const input=document.getElementById('search-id');
const magnifier=document.getElementById('search-submit');
let artist=false;
function resetHint(){
 search.classList.remove('invalid');
 input.removeAttribute('aria-invalid');
 input.removeAttribute('title');
}
function expandSearch(open){
 search.classList.toggle('open',open);
 fields.inert=!open;
 magnifier.setAttribute('aria-expanded',String(open));
 magnifier.title=open?'跳转（Enter）':'搜索作品或画师 ID';
 magnifier.setAttribute('aria-label',magnifier.title);
 resetHint();
 if(open)input.focus({preventScroll:true});
}
kindButton.addEventListener('click',()=>{
 artist=!artist;
 kindButton.classList.toggle('artist',artist);
 kindButton.title=artist?'切换到作品':'切换到画师';
 kindButton.setAttribute('aria-label',(artist?'画师':'作品')+'，'+kindButton.title);
 input.setAttribute('aria-label',artist?'画师 ID':'作品 ID');
 resetHint();
 input.focus();
});
input.addEventListener('input',resetHint);
search.addEventListener('submit',event=>{
 event.preventDefault();
 if(fields.inert){expandSearch(true);return;}
 const id=input.value.trim().replace(/[０-９]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xfee0));
 if(!/^[1-9]\d{0,11}$/.test(id)){
  search.classList.add('invalid');
  input.setAttribute('aria-invalid','true');
  input.title='请输入有效的数字 ID';
  input.focus();
  input.select();
  return;
 }
 window.pixivNavigation.openId(artist?'users':'artworks',id).catch(()=>{});
 input.value='';
 expandSearch(false);
});
search.addEventListener('keydown',event=>{
 if(event.key==='Escape'&&!event.isComposing){
  expandSearch(false);
  magnifier.focus();
 }
});
search.addEventListener('focusout',event=>{
 if(!search.contains(event.relatedTarget))expandSearch(false);
});
window.addEventListener('blur',()=>expandSearch(false));

const pin=document.getElementById('pin'),maximize=document.getElementById('maximize');
function renderWindowState({pinned,maximized}){
 pin.setAttribute('aria-pressed',String(pinned));
 pin.title=pinned?'取消置顶':'窗口置顶';
 maximize.dataset.maximized=String(maximized);
 maximize.title=maximized?'还原':'最大化';
 maximize.setAttribute('aria-label',maximize.title);
}
for(const command of ['pin','minimize','maximize','close']){
 document.getElementById(command).addEventListener('click',()=>window.pixivWindow.action(command).catch(()=>{}));
}
window.pixivWindow.onState(renderWindowState);
window.pixivWindow.state().then(renderWindowState).catch(()=>{});
