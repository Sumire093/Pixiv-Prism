'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {fileRecord}=require('./file-record.cjs');
const {parentPort,workerData}=require('node:worker_threads');
const formats=new Set(require('./image-formats.json'));

try{
 const result=[];
 function walk(directory){
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
   const file=path.join(directory,entry.name);
   if(entry.isDirectory()){walk(file);continue;}
   if(!entry.isFile()||!formats.has(path.extname(file).toLowerCase()))continue;
   try{
    const record=fileRecord(file);
    if(record)result.push(record);
   }catch(error){
    if(error.code!=='ENOENT')throw error;
   }
  }
 }
 walk(workerData.dir);
 parentPort.postMessage(result);
}catch{
 // An incomplete scan must never be treated as an empty folder.
 parentPort.postMessage(null);
}
