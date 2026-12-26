'use strict';
const base=require('./electron-builder.config.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const ia32=process.env.PRISM_TARGET_ARCH==='ia32';
const installerName='Prism-Installer-'+require('./package.json').version+(ia32?'-x86.exe':'-x64.exe');
const installerDir=process.env.PIXIV_INSTALLER_DIR;
module.exports={
 ...base,
 directories:{output:ia32?'.build/installer-ia32':'.build/installer'},
 async afterAllArtifactBuild({artifactPaths}){
  const installer=artifactPaths.find(file=>path.basename(file)===installerName);
  if(!installer)throw new Error('Missing installer: '+installerName);
  if(!installerDir || path.resolve(installerDir)===path.dirname(path.resolve(installer)))return [];
  await fs.mkdir(installerDir,{recursive:true});
  const destination=path.join(installerDir,installerName);
  await fs.copyFile(installer,destination);
  console.log('安装包已保存至 '+destination);
  return [];
 },
 compression:'maximum',
 extraResources:[...base.extraResources,{from:'assets/installed-mode.json',to:'installed-mode.json'}],
 win:{...base.win,target:[{target:'nsis',arch:[ia32?'ia32':'x64']}]},
 nsis:{
  artifactName:installerName,
  oneClick:false,perMachine:false,allowElevation:false,
  allowToChangeInstallationDirectory:true,
  createDesktopShortcut:true,createStartMenuShortcut:true,shortcutName:'Prism',
  runAfterFinish:false,
  installerLanguages:['zh_CN','en_US'],language:'2052',
  differentialPackage:false,packElevateHelper:false,
  include:'assets/installer.nsh'
 }
};
