'use strict';
const {ipcRenderer}=require('electron');
for(const kind of ['paste','drop'])window.addEventListener(kind,async event=>{
 event.preventDefault();
 const file=(kind==='paste'?event.clipboardData:event.dataTransfer)?.files?.[0];
 if(!file)return;
 const bytes=new Uint8Array(await file.arrayBuffer());
 ipcRenderer.send('transfer-fixture:received',{kind,type:file.type,name:file.name,bytes});
 const img=new Image();img.src=URL.createObjectURL(file);img.style.maxWidth='260px';
 document.getElementById('editor').replaceChildren(img,document.createTextNode(kind==='paste'?'粘贴图片成功':'拖入原图成功'));
},true);
window.addEventListener('dragover',event=>{event.preventDefault();event.dataTransfer.dropEffect='copy';},true);
