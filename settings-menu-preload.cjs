'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('pixivSettingsMenu',{
 init:()=>ipcRenderer.invoke('pixiv-settings-menu:init'),
 choose:id=>ipcRenderer.send('pixiv-settings-menu:choose',id),
 dismiss:()=>ipcRenderer.send('pixiv-settings-menu:dismiss'),
 onClose:listener=>ipcRenderer.on('pixiv-settings-menu:close',()=>listener()),
 onPosition:listener=>ipcRenderer.on('pixiv-settings-menu:position',(_event,pos)=>listener(pos))
});
