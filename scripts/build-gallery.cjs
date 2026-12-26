'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const source=path.resolve(__dirname,'../prism-gallery');
const target=path.resolve(__dirname,process.env.PRISM_TARGET_ARCH==='ia32'?'../.build/embedded-gallery-ia32':'../.build/embedded-gallery');

// Always build from the same root package.json as the shell, including direct builder runs.
async function buildGallery(){
 await require('./generate-prism.cjs')();
 for(const [name,args] of [['vite',['build','--config','src/renderer/vite.config.ts']],['electron-vite',['build']]]){
  const cli=path.join(source,'node_modules',name,'bin',name+'.js');
  execFileSync(process.execPath,[cli,...args],{cwd:source,stdio:'inherit',windowsHide:true});
 }
 const assets=path.join(source,'dist/assets');
 const files=fs.readdirSync(assets);
 if(!files.some(f=>/^index-.*\.js$/.test(f)&&fs.readFileSync(path.join(assets,f),'utf8').includes(require('../package.json').version))){
  throw Error('Gallery did not embed the release version');
 }
 for(const f of ['out/main/index.js','out/preload/index.js','dist']){
  fs.cpSync(path.join(source,f),path.join(target,f),{recursive:true});
 }
 for(const f of ['thumb-worker-v2.cjs','psd-worker.cjs','scan-worker.cjs','oversize-worker.cjs','stats-worker.cjs','watcher-worker.cjs','file-record.cjs','image-formats.json']){
  fs.copyFileSync(path.join(source,'src/main',f),path.join(target,'out/main',f));
 }
 const staged=path.join(target,'dist/assets');
 if(fs.realpathSync(staged)!==staged)throw Error('Linked gallery asset folder');
 for(const name of fs.readdirSync(staged)){
  if(/^index-[\w-]+\.(js|css)$/.test(name)&&!files.includes(name))fs.unlinkSync(path.join(staged,name));
 }
}
module.exports=buildGallery;
if(require.main===module)buildGallery().catch(err=>{console.error(err);process.exitCode=1});
