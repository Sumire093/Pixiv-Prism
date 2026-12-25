'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {crc32,inflateSync}=require('node:zlib');
const sax=require('sax');
const {validateImage,publishMetadata}=require('./image-safety.cjs');

const RDF='http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const PX='urn:pixiv-desktop:source:1.0/';
const DC='http://purl.org/dc/elements/1.1/';
const PNG=Buffer.from('89504e470d0a1a0a','hex');
const KEY=Buffer.from('XML:com.adobe.xmp\0');
const APP1=Buffer.from('http://ns.adobe.com/xap/1.0/\0');
const LIMIT=1024*1024;
const supported=name=>/\.(png|jpe?g)$/i.test(name);
function fromName(name){
 const match=/^([1-9]\d{0,11})(?:-[a-f0-9]{32})?_p(\d{1,5})(?:_[a-z0-9]+)?(?: \(\d+\))?\.(?:png|jpe?g|gif|webp|avif)$/i.exec(name);
 return match?{id:match[1],index:Number(match[2])}:null;
}
function check(ok){if(!ok)throw new Error('Unsupported or damaged image metadata');}

// Locate the closing RDF tag without reserializing the artist's existing XML.
function parsePacket(bytes){
 const xml=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
 check(xml.length<=LIMIT&&!/<!DOCTYPE/i.test(xml));
 const parser=sax.parser(true,{xmlns:true,strictEntities:true});
 const stack=[];
 let end=-1,hasSource=false,id,index,source,hasPixiv=false;
 function field({uri,local},value){
  if(uri===PX){
   hasPixiv=true;
   if(local==='ArtworkID')id=value;
   if(local==='PageIndex')index=value;
  }
  if(uri===DC&&local==='source'){
   hasSource=true;
   source=/^https:\/\/(?:www\.)?pixiv\.net\/artworks\/([1-9]\d{0,11})\/?$/.exec(value)?.[1];
  }
 }
 parser.onopentag=node=>{
  check(stack.length<100);
  for(const attr of Object.values(node.attributes))field(attr,attr.value);
  stack.push({uri:node.uri,local:node.local,text:''});
 };
 parser.ontext=parser.oncdata=text=>{if(stack.length)stack.at(-1).text+=text;};
 parser.onclosetag=()=>{
  const node=stack.pop();
  field(node,node.text.trim());
  if(node.uri===RDF&&node.local==='RDF'){
   check(end<0);
   end=parser.startTagPosition-1;
   check(xml.startsWith('</',end));
  }
 };
 parser.write(xml).close();
 check(end>=0);
 if(hasPixiv)check(/^[1-9]\d{0,11}$/.test(id));
 return {xml,end,hasSource,id:id||source,index:/^\d{1,5}$/.test(index)?Number(index):undefined};
}
function packet(previous,{id,index}){
 check(typeof id==='string'&&/^[1-9]\d{0,11}$/.test(id)&&Number.isInteger(index)&&index>=0&&index<=99999);
 const url='https://www.pixiv.net/artworks/'+id;
 const source=previous?.hasSource?'':' xmlns:dc="'+DC+'" dc:source="'+url+'"';
 const entry='<rdf:Description xmlns:rdf="'+RDF+'" rdf:about="" xmlns:pixiv="'+PX+'" pixiv:ArtworkID="'+id+'" pixiv:PageIndex="'+index+'" pixiv:SourceURL="'+url+'"'+source+'/>';
 const xml=previous?previous.xml.slice(0,previous.end)+entry+previous.xml.slice(previous.end):
  '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="'+RDF+'">'+entry+'</rdf:RDF></x:xmpmeta>\n<?xpacket end="w"?>';
 return Buffer.from(xml);
}
function encode(format,xml){
 if(format==='jpeg'){
  const length=2+APP1.length+xml.length;
  check(length<=65535);
  const head=Buffer.from([255,225,length>>8,length&255]);
  return Buffer.concat([head,APP1,xml]);
 }
 const chunk=Buffer.concat([Buffer.alloc(4),Buffer.from('iTXt'),KEY,Buffer.alloc(4),xml,Buffer.alloc(4)]);
 chunk.writeUInt32BE(chunk.length-12,0);
 chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
 return chunk;
}

// Seek past pixel data. Keep only a small header window or a bounded XMP packet in memory.
async function inspect(handle,size){
 let start=-1,cache=Buffer.alloc(0),previous,replaceAt,replaceEnd;
 async function read(offset,count){
  check(offset>=0&&offset+count<=size&&count<=LIMIT);
  if(offset<start||offset+count>start+cache.length){
   start=offset;
   cache=Buffer.alloc(Math.min(size-offset,Math.max(count,8192)));
   const {bytesRead}=await handle.read(cache,0,cache.length,start);
   check(bytesRead>=count);
   cache=cache.subarray(0,bytesRead);
  }
  return cache.subarray(offset-start,offset-start+count);
 }
 function found(bytes,at,end){
  check(!previous);
  previous=parsePacket(bytes);
  replaceAt=at;replaceEnd=end;
 }
 const signature=await read(0,8);
 let insert,format;
 if(signature.equals(PNG)){
  format='png';
  let at=8;
  for(;;){
   const head=await read(at,8),length=head.readUInt32BE(),type=head.toString('latin1',4);
   const end=at+12+length;
   check(end<=size&&length<=0x7fffffff);
   if(at===8)check(type==='IHDR'&&length===13);
   if(type==='IDAT'&&insert===undefined)insert=at;
   if(type==='iTXt'&&length>=KEY.length&&(await read(at+8,KEY.length)).equals(KEY)){
    const data=await read(at+4,length+8);
    check(crc32(data.subarray(0,-4))===data.readUInt32BE(data.length-4));
    const body=data.subarray(4+KEY.length,-4);
    check(body.length>=4&&body[0]<=1&&body[1]===0);
    const lang=body.indexOf(0,2),keyword=body.indexOf(0,lang+1);
    check(lang>=2&&keyword>lang);
    const xml=body.subarray(keyword+1);
    found(body[0]?inflateSync(xml,{maxOutputLength:LIMIT}):xml,at,end);
   }
   if(type==='IEND'){check(length===0&&insert!==undefined);break;}
   at=end;
  }
 }else{
  check(signature[0]===255&&signature[1]===216);
  format='jpeg';insert=2;
  let at=2,hasFrame=false;
  for(;;){
   const head=await read(at,4);
   check(head[0]===255);
   const marker=head[1];
   if(marker===255){at++;continue;}
   const length=head.readUInt16BE(2),end=at+2+length;
   check(length>=2&&end<=size);
   if(marker===218){check(hasFrame);break;}
   if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker))hasFrame=true;
   if(marker===224||marker===225)insert=end;
   if(marker===225&&length>=APP1.length+2){
    const body=await read(at+4,length-2);
    if(body.subarray(0,APP1.length).equals(APP1))found(body.subarray(APP1.length),at,end);
   }
   at=end;
  }
 }
 return {format,previous,at:replaceAt??insert,end:replaceEnd??insert};
}
async function metadata(file){
 const handle=await fs.open(file,'r');
 try{return await inspect(handle,(await handle.stat()).size);}
 finally{await handle.close();}
}
async function readSource(file){
 if(!supported(file))return null;
 const {previous}=await metadata(file);
 return previous?.id?{id:previous.id,index:previous.index}:null;
}
async function resolveSource(file){
 return await readSource(file).catch(()=>null) || fromName(path.basename(file));
}
function stamp(stat){return [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join('/');}
async function writeSource(file,source,expected,{download=false}={}){
 const before=await fs.lstat(file);
 if(!before.isFile()||before.nlink!==1||expected&&stamp(before)!==expected)return 'changed';
 const tmp=path.join(path.dirname(file),'.pixiv-xmp-'+randomUUID()+'.tmp');
 let created=false;
 try{
  const handle=await fs.open(file,'r');
  try{
   if(stamp(await handle.stat())!==stamp(before))return 'changed';
   const {format,previous,at,end}=await inspect(handle,before.size);
   if(previous?.id)return 'existing';
   if(!download)await validateImage(file,file);
   const chunk=encode(format,packet(previous,source));
   const out=await fs.open(tmp,'wx',before.mode);
   created=true;
   try{
    const buf=Buffer.allocUnsafe(256*1024);
    async function copy(offset,stop){
     while(offset<stop){
      const {bytesRead}=await handle.read(buf,0,Math.min(stop-offset,buf.length),offset);
      check(bytesRead>0);
      await out.writeFile(buf.subarray(0,bytesRead));
      offset+=bytesRead;
     }
    }
    await copy(0,at);
    await out.writeFile(chunk);
    await copy(end,before.size);
    await out.sync();
   }finally{await out.close();}
   const verified=await metadata(tmp);
   check(verified.previous?.id===source.id&&verified.previous.index===source.index);
   check((await fs.stat(tmp)).size===before.size+chunk.length-(end-at));
  }finally{await handle.close();}
  if(!download)await fs.utimes(tmp,before.atimeMs/1000,before.mtimeMs/1000);
  if(stamp(await fs.lstat(file))!==stamp(before))return 'changed';
  if(download)await fs.rename(tmp,file);
  else await publishMetadata(tmp,file,before);
  created=false;
  return 'written';
 }finally{if(created)await fs.unlink(tmp).catch(()=>{});}
}
module.exports={supported,fromName,readSource,resolveSource,writeSource,stamp};
