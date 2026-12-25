'use strict';
const {app,BrowserWindow,WebContentsView,session,ipcMain,Menu,dialog,net,nativeImage}=require('electron');
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {ImageTransferCache,ImageTransferController}=require('../image-transfer.cjs');
const {OriginalImageDownloads}=require('../image-downloads.cjs');
const root=path.resolve(__dirname,'..');app.setPath('userData',path.join(root,'.transfer-test-profile'));
app.whenReady().then(async()=>{
 const png=await fs.readFile(path.join(root,'assets/pixiv.png'));
 const url='https://i.pximg.net/img-original/img/2026/10/30/00/00/00/900000002_p1.png';
 const ses=session.fromPartition('transfer-fixture');
 ses.protocol.handle('https',request=>request.url===url?new Response(png,{headers:{'content-type':'image/png','content-length':String(png.length)}}):new Response('<!doctype html><body style="margin:0;background:#f7f9fc;font:16px sans-serif"><h2 style="padding:20px">测试图片</h2><img draggable="true" style="width:320px;height:320px;margin:30px" src="'+url+'"><p style="padding:20px">右键复制后粘贴到右侧，或直接拖到右侧。</p>',{headers:{'content-type':'text/html; charset=utf-8'}}));
 const win=new BrowserWindow({title:'pixiv 图片复制与拖放验证',width:1100,height:720,show:false,webPreferences:{preload:path.join(__dirname,'transfer-receiver-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}});
 const html='<!doctype html><body style="margin:0;font:16px sans-serif;background:#fff"><main style="margin-left:500px;padding:25px"><h2>文档接收区</h2><div id="editor" contenteditable="true" style="height:450px;border:2px dashed #adb5c0;border-radius:10px;padding:20px">在这里粘贴或放下图片</div></main>';
 await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));
 const source=new WebContentsView({webPreferences:{session:ses,preload:path.join(root,'image-transfer-preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true}});
 win.contentView.addChildView(source);source.setBounds({x:0,y:0,width:480,height:680});
 const cache=new ImageTransferCache({app,net,nativeImage,iconPath:path.join(root,'assets/pixiv.png')});
 const transfer=new ImageTransferController(source.webContents,ipcMain,cache);
 const downloads=new OriginalImageDownloads(win,source.webContents,{Menu,dialog,app,net});
 const report={clipboardImage:false,nativeFileDrop:false,bridgeIsolated:false};
 const write=()=>fs.writeFile(path.join(root,'.build','image-transfer-ui-result.json'),JSON.stringify(report,null,2));
 ipcMain.on('transfer-fixture:received',async(event,payload)=>{
  if(event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)return;
  const bytes=Buffer.from(payload.bytes),image=nativeImage.createFromBuffer(bytes);
  const samePixels=!image.isEmpty()&&image.toBitmap().equals(nativeImage.createFromBuffer(png).toBitmap());
  if(payload.kind==='paste'){report.clipboardImage=samePixels;report.clipboardType=payload.type;}
  else if(payload.kind==='drop'){report.nativeFileDrop=bytes.equals(png);report.dropType=payload.type;report.dropBytes=bytes.length;}
  await write();console.log(JSON.stringify(report));
 });
 await source.webContents.loadURL('https://www.pixiv.net/artworks/900000002');
 report.bridgeIsolated=await source.webContents.executeJavaScript('typeof require==="undefined" && typeof window.electron==="undefined"');
 await write();win.show();
 win.on('closed',()=>{transfer.dispose();downloads.dispose();source.webContents.close();app.quit();});
 setTimeout(()=>{if(!win.isDestroyed())win.close();},600000).unref();
 console.log(JSON.stringify({ready:true,window:'pixiv 图片复制与拖放验证'}));
}).catch(error=>{console.error(error.stack);app.exit(1);});
