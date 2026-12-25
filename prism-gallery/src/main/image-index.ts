import { basename } from 'node:path'
import { getDb } from './database'

export type FileRecord = {path:string, key:string, size:number, mtimeMs:number}
type Row = {file_path:string, file_key:string, file_size:number, modify_time:number}
type Image = {file_path:string, file_name:string, file_key:string, file_size:number, modify_time:number, sort_order:number}

export function asImage(e:FileRecord, order:number): Image {
  return {file_path:e.path, file_name:basename(e.path), file_key:e.key, file_size:e.size,
    modify_time:Math.floor(e.mtimeMs/1000), sort_order:order}
}

// Reconcile a complete scan or one coalesced watcher batch. Thumbnail generation
// never owns insertion, so a late async completion cannot resurrect a deleted row.
export function reconcile(folderId:number, images:Image[], missing?:string[]) {
  const db=getDb()
  const fields='SELECT file_path,file_key,file_size,modify_time FROM images WHERE folder_id=?'
  const byPath=new Map<string,Row>()
  if(missing===undefined){
    for(const item of db.prepare(fields).all(folderId) as Row[])byPath.set(item.file_path,item)
  }else{
    const find=db.prepare(fields+' AND file_path=?')
    for(const name of [...missing,...images.map(i=>i.file_path)]){
      const row=find.get(folderId,name) as Row|undefined
      if(row)byPath.set(name,row)
    }
  }
  const current=new Set(images.map(i=>i.file_path))
  const removed=new Set<string>()
  const byKey=new Map<string,string|null>()
  for(const row of byPath.values()){
    if(current.has(row.file_path))continue
    removed.add(row.file_path)
    if(row.file_key)byKey.set(row.file_key,byKey.has(row.file_key)?null:row.file_path)
  }
  const add=db.prepare(`INSERT INTO images(folder_id,file_path,file_name,file_key,file_size,modify_time,width,height,thumbnail_path,sort_order)
    VALUES(?,?,?,?,?,?,0,0,'',?) ON CONFLICT(file_path) DO UPDATE SET folder_id=excluded.folder_id,
    file_key=excluded.file_key,file_size=excluded.file_size,modify_time=excluded.modify_time`)
  const move=db.prepare("UPDATE images SET file_path=?,file_name=?,file_size=?,modify_time=?,thumbnail_path='' WHERE file_path=? AND folder_id=?")
  const cover=db.prepare("UPDATE folders SET cover_path=? WHERE cover_path=? AND id=?")
  const update=db.prepare("UPDATE images SET file_size=?,modify_time=?,file_key=? WHERE file_path=?")
  const drop=db.prepare("DELETE FROM images WHERE folder_id=? AND file_path=?")
  const added:Image[]=[], updated:Image[]=[], renamed:{from:string,to:string}[]=[], changed:string[]=[]
  db.transaction(()=>{
    for(const img of images){
      const {file_path:name,file_name:base,file_key:key,file_size:size,modify_time:time}=img
      const old=byPath.get(name)
      if(old){
        if(old.file_size!==size||old.modify_time!==time||old.file_key!==key){
          update.run(size,time,key,name)
          updated.push(img)
          if(old.modify_time!==time)changed.push(name)
        }
        continue
      }
      const from=key && byKey.get(key)
      if(from&&removed.has(from)){
        move.run(name,base,size,time,from,folderId)
        cover.run(name,from,folderId)
        removed.delete(from)
        renamed.push({from,to:name})
      }else{
        add.run(folderId,name,base,key,size,time,img.sort_order)
        added.push(img)
      }
    }
    for(const name of removed)drop.run(folderId,name)
  })()
  return {added, updated, removed:[...removed], renamed, changed}
}
