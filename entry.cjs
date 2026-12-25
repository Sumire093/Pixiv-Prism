'use strict';
const {app}=require('electron');
const path=require('node:path');

if(process.argv.includes('--pixiv-gallery')){
 const resources=app.isPackaged?process.resourcesPath:path.join(__dirname,'.build');
 const gallery=app.isPackaged?'prism-gallery':'embedded-gallery';
 require(path.join(resources,gallery,'out','main','index.js'));
}else{
 require('./shell-main.cjs');
}
