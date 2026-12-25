'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {sanitizeWindowBounds,loadWindowBounds,saveWindowBounds}=require('../window-bounds.cjs');

const primary={workArea:{x:0,y:0,width:1920,height:1040}};
const secondary={workArea:{x:1920,y:0,width:1920,height:1040}};
const defaults={width:1440,height:960,minWidth:800,minHeight:600};

test('sanitizeWindowBounds restores valid bounds on primary or secondary monitor',()=>{
 const a=sanitizeWindowBounds({x:120,y:80,width:1280,height:820,maximized:false},[primary,secondary],defaults);
 assert.deepEqual(a,{x:120,y:80,width:1280,height:820,maximized:false});
 const b=sanitizeWindowBounds({x:2100,y:100,width:1200,height:760,maximized:true},[primary,secondary],defaults);
 assert.deepEqual(b,{x:2100,y:100,width:1200,height:760,maximized:true});
});

test('sanitizeWindowBounds recenters onto primary monitor when previous monitor is unplugged',()=>{
 const restored=sanitizeWindowBounds({x:2200,y:120,width:1200,height:760,maximized:false},[primary],defaults);
 assert.equal(restored.width,1200);
 assert.equal(restored.height,760);
 assert.equal(restored.x,360);
 assert.equal(restored.y,140);
 assert.equal(restored.maximized,false);
});

test('sanitizeWindowBounds clamps oversized dimensions and off-top titlebars',()=>{
 const restored=sanitizeWindowBounds({x:100,y:-200,width:3000,height:2000,maximized:false},[primary],defaults);
 assert.equal(restored.width,1920);
 assert.equal(restored.height,1040);
 assert.equal(restored.y,0);
});

test('saveWindowBounds and loadWindowBounds persist normal bounds while maximized and skip minimized windows',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'prism-bounds-'));
 const file=path.join(dir,'window-bounds.json');
 try{
  const fakeWin={
   isDestroyed:()=>false,
   isMinimized:()=>false,
   isMaximized:()=>true,
   getNormalBounds:()=>({x:150,y:90,width:1180,height:740})
  };
  assert.equal(saveWindowBounds(file,fakeWin),true);
  const loaded=loadWindowBounds(file,{getAllDisplays:()=>[primary]},defaults);
  assert.deepEqual(loaded,{x:150,y:90,width:1180,height:740,maximized:true});

  const minimizedWin={...fakeWin,isMinimized:()=>true,getNormalBounds:()=>({x:0,y:0,width:100,height:100})};
  assert.equal(saveWindowBounds(file,minimizedWin),false);
  const stillSaved=loadWindowBounds(file,{getAllDisplays:()=>[primary]},defaults);
  assert.deepEqual(stillSaved,{x:150,y:90,width:1180,height:740,maximized:true});
 }finally{
  fs.rmSync(dir,{recursive:true,force:true});
 }
});
