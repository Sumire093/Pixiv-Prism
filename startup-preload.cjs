'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('startup',{
 onState:listener=>ipcRenderer.on('pixiv-startup:state',(_event,state,back)=>listener(state,back)),
 retry:action=>ipcRenderer.send('pixiv-startup:retry',action),
 faded:()=>ipcRenderer.send('pixiv-startup:faded')
});
