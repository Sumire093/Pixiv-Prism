'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

function intersectionArea(a,b){
 const x=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x));
 const y=Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
 return x*y;
}

function sanitizeWindowBounds(saved,displays,defaults){
 const minWidth=defaults.minWidth||800;
 const minHeight=defaults.minHeight||600;
 const fallback={width:defaults.width||1440,height:defaults.height||960,maximized:false};
 if(!saved||typeof saved!=='object')return fallback;
 let width=Number.isFinite(saved.width)?Math.round(saved.width):fallback.width;
 let height=Number.isFinite(saved.height)?Math.round(saved.height):fallback.height;
 width=Math.max(minWidth,width);
 height=Math.max(minHeight,height);
 const maximized=saved.maximized===true;
 const areas=Array.isArray(displays)
  ?displays.map(d=>d?.workArea).filter(w=>w&&Number.isFinite(w.width)&&Number.isFinite(w.height)&&w.width>0&&w.height>0)
  :[];
 if(!areas.length){
  const result={width,height,maximized};
  if(Number.isFinite(saved.x)&&Number.isFinite(saved.y)){
   result.x=Math.round(saved.x);
   result.y=Math.round(saved.y);
  }
  return result;
 }
 const hasPos=Number.isFinite(saved.x)&&Number.isFinite(saved.y);
 let targetArea=areas[0];
 let matched=false;
 if(hasPos){
  const rect={x:Math.round(saved.x),y:Math.round(saved.y),width,height};
  let bestArea=0;
  for(const wa of areas){
   const overlap=intersectionArea(rect,wa);
   if(overlap>bestArea){bestArea=overlap;targetArea=wa;}
  }
  matched=bestArea>=80*48;
 }
 const clampedW=Math.min(width,Math.max(minWidth,targetArea.width));
 const clampedH=Math.min(height,Math.max(minHeight,targetArea.height));
 if(!hasPos||!matched){
  return {
   width:clampedW,
   height:clampedH,
   x:Math.round(targetArea.x+Math.max(0,(targetArea.width-clampedW)/2)),
   y:Math.round(targetArea.y+Math.max(0,(targetArea.height-clampedH)/2)),
   maximized
  };
 }
 const minVisibleX=Math.min(100,clampedW);
 const minVisibleY=Math.min(48,clampedH);
 const x=Math.max(targetArea.x-clampedW+minVisibleX,Math.min(Math.round(saved.x),targetArea.x+targetArea.width-minVisibleX));
 const y=Math.max(targetArea.y,Math.min(Math.round(saved.y),targetArea.y+targetArea.height-minVisibleY));
 return {width:clampedW,height:clampedH,x,y,maximized};
}

function loadWindowBounds(filePath,screenObj,defaults){
 let saved=null;
 try{saved=JSON.parse(fs.readFileSync(filePath,'utf8'));}catch{}
 const displays=(()=>{
  try{return screenObj?.getAllDisplays?.()||[];}
  catch{return [];}
 })();
 return sanitizeWindowBounds(saved,displays,defaults);
}

function saveWindowBounds(filePath,win){
 if(!win||win.isDestroyed?.()||win.isMinimized?.())return false;
 try{
  const maximized=Boolean(win.isMaximized?.());
  const rect=win.getNormalBounds?.()||win.getBounds?.();
  if(!rect||!Number.isFinite(rect.width)||!Number.isFinite(rect.height)||rect.width<=0||rect.height<=0)return false;
  const payload=JSON.stringify({
   x:Math.round(rect.x),
   y:Math.round(rect.y),
   width:Math.round(rect.width),
   height:Math.round(rect.height),
   maximized
  });
  fs.mkdirSync(path.dirname(filePath),{recursive:true});
  const tmp=filePath+'.'+randomUUID()+'.tmp';
  try{
   fs.writeFileSync(tmp,payload,{flag:'wx'});
   fs.renameSync(tmp,filePath);
  }catch(error){
   fs.rmSync(tmp,{force:true});
   throw error;
  }
  return true;
 }catch{return false;}
}

function trackWindowBounds(win,filePath,{delayMs=350}={}){
 let timer=null;
 const flush=()=>{
  if(timer){clearTimeout(timer);timer=null;}
  saveWindowBounds(filePath,win);
 };
 const schedule=()=>{
  if(timer)clearTimeout(timer);
  timer=setTimeout(flush,delayMs);
  timer.unref?.();
 };
 win.on('resize',schedule);
 win.on('move',schedule);
 win.on('maximize',schedule);
 win.on('unmaximize',schedule);
 win.on('close',flush);
 win.once('closed',()=>{if(timer){clearTimeout(timer);timer=null;}});
 return {flush,dispose(){
  if(timer){clearTimeout(timer);timer=null;}
  if(!win.isDestroyed?.()){
   win.off?.('resize',schedule);
   win.off?.('move',schedule);
   win.off?.('maximize',schedule);
   win.off?.('unmaximize',schedule);
   win.off?.('close',flush);
  }
 }};
}

module.exports={sanitizeWindowBounds,loadWindowBounds,saveWindowBounds,trackWindowBounds};
