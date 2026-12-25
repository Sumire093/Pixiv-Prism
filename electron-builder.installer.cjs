'use strict';
const base=require('./electron-builder.config.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const installerName='Prism-Installer-'+require('./package.json').version+'-x64.exe';
const installerDir=process.env.PIXIV_INSTALLER_DIR;
module.exports={
 ...base,
 directories:{output:'.build/installer'},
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
 win:{...base.win,target:[{target:'nsis',arch:['x64']}]},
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
