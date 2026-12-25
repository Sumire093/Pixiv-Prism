'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

// Compact only shipped, read-mostly files. Never traverse a user profile.
if(process.platform!=='win32')throw new Error('Windows executable compression is only available on Windows.');
const target=fs.realpathSync(process.argv[2]||path.join(__dirname,'..','.build','win-unpacked'));
for(const required of ['Prism.exe',path.join('resources','app.asar')]){
 if(!fs.statSync(path.join(target,required)).isFile())throw new Error('Not a packaged pixiv directory: '+target);
}
const files=[];
function collect(directory){
 for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
  if(entry.isSymbolicLink())throw new Error('Refusing linked runtime entry: '+entry.name);
  const filename=path.join(directory,entry.name);
  if(entry.isDirectory())collect(filename);
  else if(entry.isFile())files.push(filename);
 }
}
for(const entry of fs.readdirSync(target,{withFileTypes:true})){
 const filename=path.join(target,entry.name);
 if(entry.isSymbolicLink())throw new Error('Refusing linked runtime entry: '+entry.name);
 if(entry.isFile())files.push(filename);
 else if(entry.isDirectory()&&['locales','resources'].includes(entry.name))collect(filename);
}
const compact=path.join(process.env.SystemRoot||'C:\\Windows','System32','compact.exe');
const before=files.reduce((sum,file)=>sum+fs.statSync(file).size,0);
for(let start=0;start<files.length;start+=64){
 execFileSync(compact,['/C','/EXE:LZX','/Q',...files.slice(start,start+64)],{windowsHide:true});
}
console.log(JSON.stringify({runtimeDirectory:target,algorithm:'LZX',files:files.length,logicalBytes:before,userDataExcluded:true}));
