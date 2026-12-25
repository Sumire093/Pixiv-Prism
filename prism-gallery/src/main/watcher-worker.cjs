'use strict';
const {parentPort,workerData:{dir}}=require('node:worker_threads');
const fs=require('node:fs'),path=require('node:path');
const formats=new Set(require('./image-formats.json'));
const {fileRecord}=require('./file-record.cjs');
const pending=new Set();
let timer,full=false,first=0;
function schedule(){
 if(!first)first=Date.now();
 clearTimeout(timer);
 timer=setTimeout(flush,Math.min(250,Math.max(0,1500-(Date.now()-first))));
}
function flush(){
 first=0;
 const entries=[],removed=[];
 try{
  if(full){
   // A directory move or an overflow has no reliable list of image paths.
   function walk(folder){
    for(const item of fs.readdirSync(folder,{withFileTypes:true})){
     const file=path.join(folder,item.name);
     if(item.isDirectory())walk(file);
     else if(item.isFile()&&formats.has(path.extname(file).toLowerCase()))read(file);
    }
   }
   walk(dir);
  }else{
   fs.accessSync(dir);
   for(const file of pending)read(file);
  }
  parentPort.postMessage({entries,removed,full});
  pending.clear();
  full=false;
 }catch(e){
  // An unavailable folder must never be treated as a mass deletion.
  parentPort.postMessage({error:e.message});
  full=true;
 }
 function read(file){
  try{const item=fileRecord(file);if(item)entries.push(item)}
  catch(e){if(e.code==='ENOENT')removed.push(file);else throw e}
 }
}
const watcher=fs.watch(dir,{recursive:true},(event,rel)=>{
 if(!rel)full=true;
 else if(path.basename(rel).startsWith('.pixiv-'))return;
 else if(formats.has(path.extname(rel).toLowerCase()))pending.add(path.join(dir,rel));
 else if(event==='rename'&&(!path.extname(rel)||fs.statSync(path.join(dir,rel),{throwIfNoEntry:false})?.isDirectory()))full=true;
 else return;
 schedule();
});
watcher.on('error',e=>{throw e});
parentPort.postMessage({ready:true});
