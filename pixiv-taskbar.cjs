'use strict';
const {app}=require('electron');
const path=require('node:path');

const appId='pixiv.desktop';
const iconPath=app.isPackaged
 ? path.join(process.resourcesPath,'prism-fold-v3.ico')
 : path.join(__dirname,'assets','pixiv.ico');

function initializeTaskbarIdentity(){
 if(process.platform==='win32')app.setAppUserModelId(appId);
}

function setWindowTaskbarIdentity(window){
 if(process.platform!=='win32')return;
 const relaunchCommand=app.isPackaged
  ? '"'+process.execPath+'"'
  : '"'+process.execPath+'" "'+__dirname+'"';
 window.setAppDetails({appId,appIconPath:iconPath,relaunchCommand,relaunchDisplayName:'Prism'});
}

module.exports={iconPath,initializeTaskbarIdentity,setWindowTaskbarIdentity};
