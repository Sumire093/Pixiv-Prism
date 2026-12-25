'use strict';
const {test,before}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {fromName,resolveSource,writeSource,readSource}=require('../pixiv-xmp.cjs');
const {SourceBackfill}=require('../pixiv-backfill.cjs');
const sharp=require('../.build/embedded-gallery/node_modules/sharp');
const source={id:'900000001',index:14};
let pngBytes,jpeg;
before(async()=>{
 const base=sharp({create:{width:4,height:4,channels:4,background:{r:0,g:150,b:250,alpha:1}}});
 pngBytes=await base.clone().png().toBuffer();
 jpeg=await base.clone().jpeg({quality:90}).toBuffer();
});
async function folder(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-xmp-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 return dir;
}
function withPacket(xml){
 const data=Buffer.from('http://ns.adobe.com/xap/1.0/\0'+xml);
 const head=Buffer.from([255,225,0,0]);
 head.writeUInt16BE(data.length+2,2);
 return Buffer.concat([jpeg.subarray(0,2),head,data,jpeg.subarray(2)]);
}
test('JPEG retains compressed bytes and original XMP after merging, renaming and a second pass',async t=>{
 const dir=await folder(t);
 const file=path.join(dir,'原图.jpg'),renamed=path.join(dir,'111111_p0.jpeg');
 const original='<r:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:source="camera" dc:title="絵 🎨 &amp; 云"/>';
 const xmp='<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'+original+'</r:RDF>';
 await fs.writeFile(file,withPacket(xmp));
 assert.equal(await writeSource(file,source),'written');
 await fs.rename(file,renamed);
 assert.deepEqual(await resolveSource(renamed),source);
 const bytes=await fs.readFile(renamed);
 assert.ok(bytes.includes(original));
 assert.ok(bytes.includes('https://www.pixiv.net/artworks/900000001'));
 assert.deepEqual(bytes.subarray(4+bytes.readUInt16BE(4)),jpeg.subarray(2));
 assert.equal(await writeSource(renamed,fromName(path.basename(renamed))),'existing');
 assert.deepEqual(await fs.readFile(renamed),bytes);
});
test('PNG source survives arbitrary rename and duplicate filenames still resolve',async t=>{
 const dir=await folder(t),file=path.join(dir,'900000001_p14 (1).PNG'),renamed=path.join(dir,'我的图.png');
 await fs.writeFile(file,pngBytes);
 assert.deepEqual(await resolveSource(file),source);
 assert.equal(await writeSource(file,source),'written');
 await fs.rename(file,renamed);
 assert.deepEqual(await resolveSource(renamed),source);
 assert.deepEqual(fromName('900000001_p14.webp'),source);
});
test('truncated JPEGs cannot be published even when a decoder accepts them',async t=>{
 const file=path.join(await folder(t),'10000_p1.jpg');
 await fs.writeFile(file,jpeg.subarray(0,-2));
 await assert.rejects(writeSource(file,source));
 assert.deepEqual(await fs.readFile(file),jpeg.subarray(0,-2));
});
test('historical source updates preserve NTFS named streams and modification time',{skip:process.platform!=='win32'},async t=>{
 const file=path.join(await folder(t),'20202020_p0.png');
 await fs.writeFile(file,pngBytes);
 await fs.writeFile(file+':sample','attachment');
 await fs.utimes(file,1577836800,1577836800);
 assert.equal(await writeSource(file,source),'written');
 assert.equal((await fs.stat(file)).mtimeMs,1577836800000);
 assert.equal(await fs.readFile(file+':sample','utf8'),'attachment');
});
test('invalid XML and damaged headers never replace the original file',async t=>{
 const dir=await folder(t),file=path.join(dir,'10000_p1.jpg');
 for(const data of [withPacket('<not-closed>'),Buffer.from('broken')]){
  await fs.writeFile(file,data);
  await assert.rejects(writeSource(file,source));
  assert.deepEqual(await fs.readFile(file),data);
 }
 assert.deepEqual(await fs.readdir(dir),[path.basename(file)]);
});
test('backfill is preview-only until confirmed and skips changed, excluded and unrelated files',async t=>{
 const root=await folder(t),dir=path.join(root,'子文件夹');
 await fs.mkdir(dir);
 const files=['900000001_p14.png','17_p2.png','123_p5.png','ordinary.png','11_p3.png'].map(name=>path.join(dir,name));
 for(const file of files)await fs.writeFile(file,pngBytes);
 await writeSource(files[4],source);
 const batch=new SourceBackfill();
 const p=await batch.scan(root);
 assert.equal(p.rows.length,3);assert.equal(p.skipped,2);
 assert.equal(await readSource(files[0]),null);
 assert.deepEqual(await readSource(files[4]),source);
 await fs.writeFile(files[1],'new contents');
 await assert.rejects(batch.apply('wrong',[0]));
 await assert.rejects(batch.apply(p.token,[-1]));
 const selected=p.rows.map((row,i)=>row.id==='123'?-1:i).filter(i=>i>=0);
 assert.deepEqual(await batch.apply(p.token,selected),{written:1,skipped:1,failed:0});
 await assert.rejects(batch.apply(p.token,[0]));
 assert.deepEqual(await readSource(files[0]),source);
 assert.equal(await fs.readFile(files[1],'utf8'),'new contents');
 for(const file of files.slice(2,4))assert.deepEqual(await fs.readFile(file),pngBytes);
 assert.equal((await batch.scan(root)).rows.length,1);
});
