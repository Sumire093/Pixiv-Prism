'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
const MB=1024*1024;
const limits=[0,100,200,500,1024];

// Count only the site partition. Ignore links and files evicted during inspection.
async function size(dir){
 try{
  if(!(await fs.lstat(dir)).isDirectory())return 0;
  const entries=await fs.readdir(dir,{withFileTypes:true});
  let bytes=0;
  for(let i=0;i<entries.length;i+=32){
   const group=await Promise.all(entries.slice(i,i+32).map(async entry=>{
    const file=path.join(dir,entry.name);
    if(entry.isDirectory())return size(file);
    if(!entry.isFile())return 0;
    try{return (await fs.lstat(file)).size;}
    catch(error){if(error.code==='ENOENT')return 0;throw error;}
   }));
   bytes+=group.reduce((a,b)=>a+b,0);
  }
  return bytes;
 }catch(error){if(error.code==='ENOENT')return 0;throw error;}
}

function createWebCache(session,profile){
 const config=path.join(profile,'web-cache-limit.json');
 const measure=async()=>{
  const root=session.getStoragePath();
  if(!root)throw new Error('Missing session directory');
  const http=await size(path.join(root,'Cache'));
  const code=await size(path.join(root,'Code Cache'));
  return {http,code,total:http+code};
 };
 let queue=Promise.resolve();
 async function run(action,value){
  let limit=200;
  if(action==='limit'){
   if(!limits.includes(value))throw new Error('Invalid limit');
   await fs.writeFile(config+'.tmp',JSON.stringify(value));
   await fs.rename(config+'.tmp',config);
   return {limit:value};
  }
  try{
   const saved=JSON.parse(await fs.readFile(config,'utf8'));
   if(limits.includes(saved))limit=saved;
  }catch(error){if(error.code!=='ENOENT'&&!(error instanceof SyntaxError))throw error;}
  if(action==='startup'&&!limit)return;
  const before=await measure();
  if(action==='clear'||(action==='startup'&&before.total>limit*MB)){
   // Electron owns both backends. Never remove profile directories or site storage.
   await session.clearCodeCaches({urls:[]});
   await session.clearCache();
   return {limit,...await measure()};
  }
  return {limit,...before};
 }
 return (action,value)=>{
  const next=queue.then(()=>run(action,value));
  queue=next.catch(()=>{});
  return next;
 };
}
module.exports={createWebCache};
