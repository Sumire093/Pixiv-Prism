'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('pixivNavigation',{
 state:()=>ipcRenderer.invoke('pixiv-navigation:state'),
 go:direction=>ipcRenderer.invoke('pixiv-navigation:go',direction),
 openId:(kind,id)=>ipcRenderer.invoke('pixiv-navigation:open-id',kind,id),
 onState:listener=>ipcRenderer.on('pixiv-navigation:state',(_event,state)=>listener(state))
});
contextBridge.exposeInMainWorld('pixivSettings',{
 open:x=>ipcRenderer.invoke('pixiv-settings:open',x),
 onState:listener=>ipcRenderer.on('pixiv-settings:state',(_event,open)=>listener(open))
});
contextBridge.exposeInMainWorld('pixivWindow',{
 state:()=>ipcRenderer.invoke('pixiv-window:state'),
 action:command=>ipcRenderer.invoke('pixiv-window:action',command),
 onState:listener=>ipcRenderer.on('pixiv-window:state-changed',(_event,state)=>listener(state))
});
