const {app}=require('electron'),fs=require('fs'),path=require('path'),assert=require('assert/strict'),{pathToFileURL}=require('url');
const base=path.resolve(process.argv[2]||'.build/installer/win-unpacked/resources','prism-gallery/node_modules');
const work=fs.mkdtempSync(path.join(app.getPath('temp'),'pixiv-native-'));
app.setPath('userData',fs.mkdtempSync(path.join(work,'native-')));
app.whenReady().then(async()=>{
 const dep=n=>require(path.join(base,n));
 const bin=path.join(base,'trash/lib/windows-trash.exe');
 if(process.arch==='ia32'){
  assert.ok(!fs.existsSync(bin));
  const fixture=path.join(work,'prism-recycle-test.txt');
  fs.writeFileSync(fixture,'Prism test fixture');
  await require('electron').shell.trashItem(fixture);
  assert.ok(!fs.existsSync(fixture));
  const user32=dep('koffi').load('user32.dll');
  assert.ok(user32.func('__stdcall','GetDesktopWindow','void *',[])());
  console.log('x86 recycle and Koffi OK');
 }else{
 assert.ok(fs.existsSync(bin));
 const trash=(await import(pathToFileURL(path.join(base,'trash/index.js')).href)).default;
 await import(pathToFileURL(path.join(base,'trash/lib/windows.js')).href);
 await trash([path.join(work,'no-file-here')],{glob:false});
 console.log('trash modules OK');
 }
 const sharp=dep('sharp');
 const gif=dep('gifuct-js');
 const data=await sharp({create:{width:1,height:1,channels:4,background:{r:0,g:150,b:250,alpha:1}}}).gif().toBuffer();
 const frames=gif.decompressFrames(gif.parseGIF(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)),true);
 assert.equal(frames[0].patch.length,4);console.log('GIF decode OK');
 assert.ok(!fs.existsSync(path.join(base,'canvas')));
 const psd=dep('ag-psd');
 const pixels=new Uint8ClampedArray(16*12*4);
 for(let i=0;i<pixels.length;i+=4){pixels[i]=255;pixels[i+3]=255;}
 const temp=path.join(work,'fixture.psd');
 fs.writeFileSync(temp,psd.writePsdBuffer({width:16,height:12,imageData:{width:16,height:12,data:pixels},children:[]}));
 const worker=new (require('node:worker_threads').Worker)(path.join(base,'../out/main/psd-worker.cjs'));
 const msg=new Promise((r,e)=>{worker.on('message',v=>{if(!v.ready)r(v)});worker.once('error',e)});
 worker.postMessage({psdPath:temp});
 const result=await msg;await worker.terminate();
 assert.equal(result.ok,true);assert.equal(result.width,16);assert.equal(result.height,12);assert.equal(result.pixels[0],255);assert.equal(result.pixels[1],0);assert.equal(result.pixels[2],0);assert.equal(result.pixels[3],255);
 console.log('PSD worker OK');
 const sample=await sharp({create:{width:64,height:64,channels:4,background:{r:0,g:150,b:250,alpha:1}}}).png().toBuffer();
 for(const fmt of ['jpeg','webp','png','avif']){
 const raw=await sharp(sample).resize(40,40).toFormat(fmt).toBuffer();
 assert.equal((await sharp(raw).metadata()).width,40);
 }
 console.log('sharp 4 formats OK');
 app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)});
setTimeout(()=>app.exit(2),15000)
