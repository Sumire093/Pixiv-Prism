'use strict';

function toggleWindowPin(win,platform=process.platform){
 if(win.isAlwaysOnTop()){
  win.setAlwaysOnTop(false);
 }else{
  win.setAlwaysOnTop(true,'screen-saver');
  // On Windows a background window can emit "changed" without becoming topmost.
  // Reset its position in the window stack before retrying once.
  if(platform==='win32'&&!win.isAlwaysOnTop()){
   win.setAlwaysOnTop(false);
   win.setAlwaysOnTop(true,'screen-saver');
  }
 }
 return win.isAlwaysOnTop();
}

function bringWindowToFront(win,platform=process.platform){
 if(win.isMinimized())win.restore();
 win.show();
 win.moveTop?.();
 win.focus();
 if(platform==='win32'&&!win.isFocused()&&!win.isAlwaysOnTop()){
  win.setAlwaysOnTop(true);
  win.setAlwaysOnTop(false);
  win.moveTop?.();
  win.focus();
 }
}

module.exports={toggleWindowPin,bringWindowToFront};
