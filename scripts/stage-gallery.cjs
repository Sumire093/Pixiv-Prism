'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');

// Stage the embedded gallery runtime directly from local prism-gallery sources and npm lockfile.
const root=path.resolve(__dirname,'..');
const source=path.join(root,'prism-gallery');
const target=path.join(root,'.build','embedded-gallery');
const stageDir=path.join(root,'.build','stage-deps');

function copy(file,destination){
 const output=path.join(target,destination);
 fs.mkdirSync(path.dirname(output),{recursive:true});
 fs.copyFileSync(file,output);
}

function removeSafely(directory){
 if(!fs.existsSync(directory))return;
 if(fs.realpathSync(directory)!==path.resolve(directory)){
  throw new Error('Refusing to remove linked directory: '+directory);
 }
 fs.rmSync(directory,{recursive:true,force:true});
}

function runNpm(args,cwd){
 const npmCli=path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
 if(fs.existsSync(npmCli)){
  execFileSync(process.execPath,[npmCli,...args],{cwd,stdio:'inherit',windowsHide:true});
  return;
 }
 execFileSync(process.platform==='win32'?'npm.cmd':'npm',args,{cwd,stdio:'inherit',windowsHide:true,shell:process.platform==='win32'});
}

function ensureRefBoardHost(){
 const stagedHost=path.join(source,'resources','refboard','RefBoardHost.exe');
 if(fs.existsSync(stagedHost))return stagedHost;
 const refboardDir=path.join(source,'refboard-d2d');
 const builtHost=path.join(refboardDir,'build','Release','RefBoardHost.exe');
 if(!fs.existsSync(builtHost)){
  execFileSync('cmake',['-S',refboardDir,'-B',path.join(refboardDir,'build'),'-A','x64'],{cwd:source,stdio:'inherit',windowsHide:true});
  execFileSync('cmake',['--build',path.join(refboardDir,'build'),'--config','Release'],{cwd:source,stdio:'inherit',windowsHide:true});
 }
 if(!fs.existsSync(builtHost))throw new Error('Missing compiled RefBoardHost.exe: '+builtHost);
 fs.mkdirSync(path.dirname(stagedHost),{recursive:true});
 fs.copyFileSync(builtHost,stagedHost);
 return stagedHost;
}

function collectRuntimePackages(modulesDir){
 const packages=[];
 function walk(dir){
  if(!fs.existsSync(dir))return;
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
   if(!entry.isDirectory()||entry.name.startsWith('.'))continue;
   const full=path.join(dir,entry.name);
   if(entry.name.startsWith('@')){
    walk(full);
    continue;
   }
   const pkgPath=path.join(full,'package.json');
   if(fs.existsSync(pkgPath)){
    const pkg=JSON.parse(fs.readFileSync(pkgPath,'utf8'));
    const licenseFile=fs.readdirSync(full).find(f=>/^(LICENSE|LICENCE|COPYING|COPYRIGHT)(\.|$)/i.test(f));
    const licenseText=licenseFile&&fs.statSync(path.join(full,licenseFile)).isFile()
     ? fs.readFileSync(path.join(full,licenseFile),'utf8').trim()
     : '';
    packages.push({
     name:pkg.name||entry.name,
     version:pkg.version||'unknown',
     license:typeof pkg.license==='string'?pkg.license:(pkg.license?.type||'UNKNOWN'),
     author:typeof pkg.author==='string'?pkg.author:(pkg.author?.name||''),
     repository:typeof pkg.repository==='string'?pkg.repository:(pkg.repository?.url||''),
     licenseText
    });
   }
   const nested=path.join(full,'node_modules');
   if(fs.existsSync(nested))walk(nested);
  }
 }
 walk(modulesDir);
 packages.sort((a,b)=>(a.name+'@'+a.version).localeCompare(b.name+'@'+b.version));
 return packages;
}

function writeThirdPartyNotices(modulesDir,destination){
 const packages=collectRuntimePackages(modulesDir);
 const byName=new Map(packages.map(pkg=>[pkg.name,pkg]));
 const lines=[
  'Prism Embedded Gallery Third-Party Runtime Notices',
  `Generated from actual staged runtime dependencies (${packages.length} packages).`,
  ''
 ];
 for(const pkg of packages){
  lines.push('========================================================================');
  lines.push(`${pkg.name}@${pkg.version}`);
  lines.push(`License: ${pkg.license}`);
  if(pkg.author)lines.push(`Author: ${pkg.author}`);
  if(pkg.repository)lines.push(`Repository: ${pkg.repository}`);
  lines.push('');
  let text=pkg.licenseText;
  if(!text&&pkg.name==='@koromix/koffi-win32-x64'&&byName.get('koffi')?.licenseText){
   text=byName.get('koffi').licenseText;
  }
  if(text){
   lines.push(text);
   lines.push('');
  }else if(pkg.license&&pkg.license!=='UNKNOWN'){
   lines.push(`(Declared as ${pkg.license} in package.json; no standalone LICENSE file shipped in this npm package.)`);
   lines.push('');
  }
  if(pkg.name==='@img/sharp-win32-x64'){
   lines.push('Note: This package bundles prebuilt libvips binaries licensed under LGPL-3.0-or-later.');
   lines.push('Corresponding source code is available at https://github.com/lovell/sharp and https://github.com/libvips/libvips.');
   lines.push('');
  }
 }
 fs.mkdirSync(path.dirname(destination),{recursive:true});
 fs.writeFileSync(destination,lines.join('\n'),'utf8');
}

fs.mkdirSync(target,{recursive:true});
removeSafely(stageDir);
fs.mkdirSync(stageDir,{recursive:true});
fs.copyFileSync(path.join(source,'package.json'),path.join(stageDir,'package.json'));
fs.copyFileSync(path.join(source,'package-lock.json'),path.join(stageDir,'package-lock.json'));

runNpm(['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--prefer-offline'],stageDir);

const stagedModules=path.join(target,'node_modules');
removeSafely(stagedModules);
fs.renameSync(path.join(stageDir,'node_modules'),stagedModules);
removeSafely(stageDir);

fs.rmSync(path.join(target,'out','main','steam-check.cjs'),{force:true});
copy(path.join(source,'src','main','thumb-worker-v2.cjs'),path.join('out','main','thumb-worker-v2.cjs'));
copy(ensureRefBoardHost(),'refboard/RefBoardHost.exe');
copy(path.join(source,'LICENSE'),'LICENSE');
const saxLicense=path.join(root,'node_modules','sax','LICENSE.md');
if(fs.existsSync(saxLicense))copy(saxLicense,'licenses/sax.txt');
writeThirdPartyNotices(stagedModules,path.join(target,'licenses','THIRD_PARTY.txt'));

require('./build-gallery.cjs')().then(()=>console.log(target)).catch(e=>{console.error(e);process.exitCode=1});
