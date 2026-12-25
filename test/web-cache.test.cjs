'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {createWebCache}=require('../web-cache.cjs');
test('cache thresholds, persistence, disabled mode, scope and serialized clear',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'web-cache-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const calls=[];
 const session={getStoragePath:()=>root,clearCodeCaches:async o=>{assert.deepEqual(o.urls,[]);calls.push('code')},clearCache:async()=>calls.push('http')};
 const cache=createWebCache(session,root);
 for(const [name,mb] of [['Cache',60],['Code Cache',50],['IndexedDB',120]]){
  await fs.mkdir(path.join(root,name));
  const file=path.join(root,name,'sample');
  await fs.writeFile(file,'');await fs.truncate(file,mb*1048576);
 }
 assert.equal((await cache('startup')).total,110*1048576);
 assert.deepEqual(calls,[]);
 await cache('limit',100);
 await createWebCache(session,root)('startup');
 assert.deepEqual(calls,['code','http']);
 await cache('limit',0);
 await cache('startup');
 assert.equal(calls.length,2);
 await assert.rejects(cache('limit',-1));
 await Promise.all([cache('clear'),cache('clear')]);
 assert.deepEqual(calls,['code','http','code','http','code','http']);
});
