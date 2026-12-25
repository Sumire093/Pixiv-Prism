'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {recycleImage}=require('../prism-gallery/src/main/recycle-image.cjs');
for(const kind of ['reject','no-op','success','missing','directory']){
 test('recycle requires a confirmed move: '+kind,async t=>{
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'pixiv-recycle-'));
  t.after(()=>fs.rm(temp,{recursive:true,force:true}));
  const fixture=path.join(temp,'[测试] & file.png'),dest=path.join(temp,'recycled.png');
  if(kind!=='missing')await fs.writeFile(fixture,'original');
  let called=0;
  const result=await recycleImage(kind==='directory'?temp:fixture,async file=>{
   called++;
   if(kind==='reject')throw new Error('access denied');
   if(kind==='success')await fs.rename(file,dest);
  });
  assert.equal(called,['missing','directory'].includes(kind)?0:1);
  assert.equal(result,kind==='success');
  if(kind!=='missing')assert.equal(await fs.readFile(result?dest:fixture,'utf8'),'original');
 });
}
