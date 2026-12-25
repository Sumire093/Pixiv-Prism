'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {createRequire}=require('node:module');
const {crc32}=require('node:zlib');

// Both the gallery bundle and the shell load the same shipped native modules.
function galleryModule(name){
 const root=path.basename(__dirname)==='main' ? path.resolve(__dirname,'../..')
  : path.basename(__dirname)==='app.asar' ? path.join(path.dirname(__dirname),'prism-gallery')
  : path.join(__dirname,'.build','embedded-gallery');
 return createRequire(__filename)(path.join(root,'node_modules',name));
}

// Some decoders recover truncated images. Reject incomplete containers even
// when the HTTP content length exactly matches the damaged payload.
function validateContainer(data,format){
 if(format==='jpeg' && data.lastIndexOf(Buffer.from([0xff,0xd9]))<data.indexOf(Buffer.from([0xff,0xda]))+2)
  throw Error('Missing JPEG end marker');
 if(format!=='png')return;
 for(let offset=8;offset+12<=data.length;){
  const length=data.readUInt32BE(offset);
  const end=offset+8+length;
  if(end+4>data.length)break;
  if((data[offset+4]&32)===0&&crc32(data.subarray(offset+4,end))!==data.readUInt32BE(end))
   throw Error('Damaged critical PNG chunk');
  if(data.toString('ascii',offset+4,offset+8)==='IEND'&&length===0)return;
  offset=end+4;
 }
 throw Error('Missing PNG end marker');
}
async function validateImage(file,filename){
 try{
  const sharp=galleryModule('sharp');
  const ext=path.extname(filename).slice(1).toLowerCase();
  const format={jpg:'jpeg',avif:'heif'}[ext]||ext;
  // A buffer keeps libvips from retaining a Windows file lock on decode failure.
  const bytes=await fs.readFile(file);
  validateContainer(bytes,format);
  const decoder=sharp(bytes,{failOn:'error',animated:format==='gif'||format==='webp'});
  const info=await decoder.metadata();
  if(info.format!==format||!info.width||!info.height)throw Error('Unexpected format');
  // Decode all pixels, without retaining a large raw buffer for high-resolution images.
  if(info.width*info.height<=8_000_000)await decoder.greyscale().raw().toBuffer();
  else await decoder.stats();
 }catch(cause){
  throw new Error('图片格式异常或数据损坏，未保存。请重新下载。',{cause});
 }
}

let replace;
async function publishMetadata(tmp,file,before){
 if(process.platform!=='win32')return fs.rename(tmp,file);
 if(!replace){
  const kernel=galleryModule('koffi').load('kernel32.dll');
  replace=kernel.func('int __stdcall ReplaceFileW(const char16_t *, const char16_t *, const char16_t *, uint32_t, void *, void *)');
 }
 // Keep the old file recoverable even if Windows fails after moving it.
 // Zero flags deliberately disallow ignoring errors merging attributes or ACLs.
 const backup=tmp+'.bak';
 if(!replace(path.toNamespacedPath(file),path.toNamespacedPath(tmp),path.toNamespacedPath(backup),0,null,null)){
  try{await fs.lstat(file)}catch(err){
   if(err.code==='ENOENT')await fs.rename(backup,file);
  }
  throw Error('Windows could not preserve file metadata');
 }
 try{
  // Windows can update LastWriteTime while merging named streams.
  await fs.utimes(file,before.atimeMs/1000,before.mtimeMs/1000);
 }finally{await fs.unlink(backup);}
}
module.exports={validateImage,publishMetadata};
