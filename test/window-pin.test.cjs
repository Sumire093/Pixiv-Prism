'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {toggleWindowPin,bringWindowToFront}=require('../window-pin.cjs');

function fixture({pinned=false,ignoredRequests=0}={}){
 const calls=[];
 return {
  calls,
  isAlwaysOnTop:()=>pinned,
  setAlwaysOnTop(flag,level){
   calls.push([flag,level]);
   if(flag&&ignoredRequests>0){ignoredRequests--;return;}
   pinned=flag;
  }
 };
}
const pin=[true,'screen-saver'],unpin=[false,undefined];
test('a successful pin and unpin each issue one native request',()=>{
 const win=fixture();
 assert.equal(toggleWindowPin(win,'win32'),true);
 assert.equal(toggleWindowPin(win,'win32'),false);
 assert.deepEqual(win.calls,[pin,unpin]);
});
test('Windows resets the stacking order only when the first pin did not take effect',()=>{
 const win=fixture({ignoredRequests:1});
 assert.equal(toggleWindowPin(win,'win32'),true);
 assert.deepEqual(win.calls,[pin,unpin,pin]);
 assert.equal(toggleWindowPin(win,'win32'),false);
 assert.deepEqual(win.calls,[pin,unpin,pin,unpin]);
});
test('a second ignored pin returns the actual unpinned state without looping',()=>{
 const win=fixture({ignoredRequests:2});
 assert.equal(toggleWindowPin(win,'win32'),false);
 assert.deepEqual(win.calls,[pin,unpin,pin]);
});
test('other platforms do not reset the window stack',()=>{
 const win=fixture({ignoredRequests:1});
 assert.equal(toggleWindowPin(win,'darwin'),false);
 assert.deepEqual(win.calls,[pin]);
});
function frontFixture({minimized=false,focusedOnFirst=true,pinned=false}={}){
 const events=[];
 let focused=false;
 return {
  events,
  isMinimized:()=>minimized,
  isFocused:()=>focused,
  isAlwaysOnTop:()=>pinned,
  restore(){minimized=false;events.push('restore');},
  show(){events.push('show');},
  moveTop(){events.push('moveTop');},
  focus(){
   events.push('focus');
   if(focusedOnFirst)focused=true;
  },
  setAlwaysOnTop(flag){
   pinned=flag;
   events.push(flag?'top:on':'top:off');
   if(!flag)focusedOnFirst=true;
  }
 };
}
test('bringWindowToFront restores, raises and focuses without toggling pin when focus succeeds',()=>{
 const win=frontFixture({minimized:true,focusedOnFirst:true});
 bringWindowToFront(win,'win32');
 assert.deepEqual(win.events,['restore','show','moveTop','focus']);
 assert.equal(win.isAlwaysOnTop(),false);
});
test('bringWindowToFront temporarily nudges z-order on Windows when initial focus is blocked',()=>{
 const win=frontFixture({focusedOnFirst:false});
 bringWindowToFront(win,'win32');
 assert.deepEqual(win.events,['show','moveTop','focus','top:on','top:off','moveTop','focus']);
 assert.equal(win.isAlwaysOnTop(),false);
});
test('bringWindowToFront preserves always-on-top state and skips z-order nudge on other platforms',()=>{
 const pinned=frontFixture({focusedOnFirst:false,pinned:true});
 bringWindowToFront(pinned,'win32');
 assert.deepEqual(pinned.events,['show','moveTop','focus']);
 assert.equal(pinned.isAlwaysOnTop(),true);
 const mac=frontFixture({focusedOnFirst:false});
 bringWindowToFront(mac,'darwin');
 assert.deepEqual(mac.events,['show','moveTop','focus']);
});
