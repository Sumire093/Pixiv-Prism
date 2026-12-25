'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {supported,fromName,readSource,writeSource,stamp}=require('./pixiv-xmp.cjs');

// The renderer may select rows from the last preview, never supply paths to write.
class SourceBackfill{
 async scan(folder,progress=()=>{}){
  if(this.busy)throw new Error('Busy');
  this.busy=true;
  this.plan=null;
  try{
   const root=await fs.realpath(folder);
   const files=[],pending=[root];
   let skipped=0,failed=0,seen=0;
   while(pending.length){
    const dir=pending.pop();
    try{
     for await(const entry of await fs.opendir(dir)){
      if(entry.isSymbolicLink())continue;
      const file=path.join(dir,entry.name);
      if(entry.isDirectory()){pending.push(file);continue;}
      if(!entry.isFile()||!supported(entry.name))continue;
      if(++seen%25===0)progress(seen);
      try{
       const source=fromName(entry.name);
       if(!source){skipped++;continue;}
       const stat=await fs.lstat(file);
       if(!stat.isFile()||stat.nlink!==1||await readSource(file)){skipped++;continue;}
       files.push({file,source,expected:stamp(stat)});
      }catch{failed++;}
     }
    }catch(error){if(dir===root)throw error;failed++;}
   }
   const token=randomUUID();
   this.plan={root,token,files};
   return {token,skipped,failed,rows:files.map(({file,source})=>({name:path.relative(root,file),...source}))};
  }finally{this.busy=false;}
 }
 stop(){
  this.stopping=true;
  return this.pending||Promise.resolve();
 }
 async apply(token,indices,progress=()=>{},onWrite=()=>{}){
  const plan=this.plan;
  if(this.busy||!plan||plan.token!==token||!Array.isArray(indices)||indices.length>plan.files.length||
    indices.some(i=>!Number.isInteger(i)||!plan.files[i]))throw new Error('Invalid preview');
  this.plan=null;
  this.busy=true;
  let finish;
  this.pending=new Promise(resolve=>{finish=resolve;});
  let written=0,skipped=0,failed=0;
  try{
   for(const i of new Set(indices)){
    if(this.stopping)break;
    const {file,source,expected}=plan.files[i];
    try{
     if(await fs.realpath(file)!==file){skipped++;continue;}
     if(await writeSource(file,source,expected)==='written'){
      onWrite(file);
      written++;
     }
     else skipped++;
    }catch{failed++;}
    finally{progress(written+skipped+failed);}
   }
   return {written,skipped,failed};
  }finally{this.busy=false;this.pending=null;finish();}
 }
}
module.exports={SourceBackfill};
