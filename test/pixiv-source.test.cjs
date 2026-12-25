'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fromName}=require('../pixiv-xmp.cjs');
const pixivArtworkId=name=>fromName(name)?.id??null;

test('recognizes Pixiv original filenames including later pages and hashed variants',()=>{
 for(const name of ['900000001_p0.png','900000002_p12.jpg','900000002-'+'a'.repeat(32)+'_p0_master1200.JPG']){
  assert.equal(pixivArtworkId(name),name.split(/[_-]/)[0]);
 }
});
test('does not infer an artwork from unrelated filenames or paths',()=>{
 for(const name of ['photo.png','900000001.png','photo_p0.png','0_p0.png','900000001_p0.png.exe','other900000001_p0.png','C:\\images\\900000001_p0.png']){
  assert.equal(pixivArtworkId(name),null,name);
 }
});
