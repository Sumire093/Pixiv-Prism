'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {NavigationControls}=require('../navigation-controls.cjs');
function fixture(){
 const host=new EventEmitter(),page=new EventEmitter(),handlers=new Map(),sent=[];
 host.mainFrame={};host.isDestroyed=()=>false;host.send=(_channel,state)=>sent.push(state);
 page.mainFrame={};page.isDestroyed=()=>false;
 let entries=['a'],index=0;
 page.navigationHistory={
  canGoBack:()=>index>0,canGoForward:()=>index<entries.length-1,
  goBack:()=>{index--;page.emit('did-navigate-in-page');},
  goForward:()=>{index++;page.emit('did-navigate-in-page');}
 };
 const ipc={handle:(name,fn)=>handlers.set(name,fn),removeHandler:name=>handlers.delete(name)};
 const control=new NavigationControls(host,page,ipc,undefined,undefined,url=>url);
 return{host,page,handlers,sent,control,event:{sender:host,senderFrame:host.mainFrame},
  push:value=>{entries=entries.slice(0,index+1);entries.push(value);index++;page.emit('did-navigate-in-page');}};
}
test('titlebar follows actual page history, including SPA entries and a new branch after going back',()=>{
 const f=fixture(),go=f.handlers.get('pixiv-navigation:go');
 assert.deepEqual(f.control.state(),{canGoBack:false,canGoForward:false});
 f.push('b');assert.deepEqual(f.sent.at(-1),{canGoBack:true,canGoForward:false});
 go(f.event,'back');assert.deepEqual(f.control.state(),{canGoBack:false,canGoForward:true});
 go(f.event,'forward');assert.deepEqual(f.control.state(),{canGoBack:true,canGoForward:false});
 go(f.event,'back');f.push('c');assert.equal(f.control.state().canGoForward,false);
 go(f.event,'https://example.test/');assert.deepEqual(f.control.state(),{canGoBack:true,canGoForward:false});
 f.control.dispose();assert.equal(f.handlers.size,0);assert.equal(f.page.listenerCount('did-navigate-in-page'),0);
});
test('ID navigation accepts only known categories and positive decimal IDs from the titlebar',()=>{
 const f=fixture(),open=f.handlers.get('pixiv-navigation:open-id');
 assert.equal(open(f.event,'artworks','900000006'),'https://www.pixiv.net/artworks/900000006');
 assert.equal(open(f.event,'users','123'),'https://www.pixiv.net/users/123');
 for(const id of ['','0','1.5','1/a','12?foo','-3','1234567890123',123,null]){
  assert.throws(()=>open(f.event,'users',id),/Invalid/);
 }
 assert.throws(()=>open(f.event,'other','123'),/Invalid/);
 assert.throws(()=>open({sender:f.page,senderFrame:f.page.mainFrame},'users','123'),/Invalid/);
 f.control.dispose();
 assert.equal(f.handlers.size,0);
});
test('remote content and child frames cannot invoke titlebar history controls',()=>{
 const f=fixture(),go=f.handlers.get('pixiv-navigation:go');
 f.push('b');
 assert.throws(()=>go({sender:f.page,senderFrame:f.page.mainFrame},'home'),/Invalid/);
 assert.throws(()=>go({sender:f.host,senderFrame:{}},'back'),/Invalid/);
 assert.equal(f.control.state().canGoBack,true);
 f.control.dispose();
});
