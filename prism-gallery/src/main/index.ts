import { app, BrowserWindow, ipcMain as rawIpcMain, protocol, dialog, shell, screen, Tray, Menu, nativeImage } from 'electron'
import path from 'path'
import { toggleWindowPin } from '../../../window-pin.cjs'
import { loadWindowBounds, saveWindowBounds, trackWindowBounds } from '../../../window-bounds.cjs'
import SUPPORTED_EXTS from './image-formats.json'
import { join, basename, extname, dirname } from 'path'
import fs from 'fs'
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, createReadStream, unlinkSync, statSync, renameSync, appendFileSync } from 'fs'
import crypto from 'crypto'
import { createHash, randomUUID } from 'crypto'
import os from 'os'
import { createConnection } from 'node:net'
import { resolveSource } from '../../../pixiv-xmp.cjs'
import { SourceBackfill } from '../../../pixiv-backfill.cjs'
import { asImage, reconcile, type FileRecord } from './image-index'
import { recycleImage } from './recycle-image.cjs'
import { fileRecord } from './file-record.cjs'
import { createInterface } from 'node:readline'

const DEBUG_PERF = process.env.PRISM_DEBUG_PERF === '1'
const MAX_LOG_BYTES = 1024 * 1024
function appendBoundedLog(filePath: string, line: string, maxBytes = MAX_LOG_BYTES) {
  try {
    if (existsSync(filePath) && statSync(filePath).size >= maxBytes) {
      writeFileSync(filePath, line, 'utf8')
      return
    }
    appendFileSync(filePath, line, 'utf8')
  } catch {}
}

// 全局崩溃守护：捕获 JS 层未处理异常/rejection 写入 crash-guard.log。
// native segfault 捕获不到（进程直接被 OS 终止），但能排除 JS 层错误、留下崩溃前最后线索。
// 放在所有模块加载前注册，确保任意时机异常都能被记录。
process.on('uncaughtException', (err) => {
  try {
    const { app: _a } = require('electron')
    const _dir = _a?.isPackaged ? _a.getPath('userData') : join(process.cwd(), '_internal_data')
    appendBoundedLog(join(_dir, 'crash-guard.log'),
      `[${new Date().toISOString()}] uncaughtException: ${err?.stack || String(err)}\n`)
  } catch {}
  console.error('[crash-guard] uncaughtException:', err)
})
process.on('unhandledRejection', (reason) => {
  try {
    const { app: _a } = require('electron')
    const _dir = _a?.isPackaged ? _a.getPath('userData') : join(process.cwd(), '_internal_data')
    appendBoundedLog(join(_dir, 'crash-guard.log'),
      `[${new Date().toISOString()}] unhandledRejection: ${String(reason && (reason as any).stack || reason)}\n`)
  } catch {}
  console.error('[crash-guard] unhandledRejection:', reason)
})

// sharp 异步编码跑在 libuv 线程池（默认 4）。翻阅时大量未缓存缩略图涌入，
// 4 线程被占满会让 getImagesPage 等 IPC 抢不到线程而排队秒级。
// 扩到 16 让 sharp 与 IPC 各有可用线程。必须在 Electron 初始化前设。
try { if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '12' } catch {}

// 暴露 V8 GC：PSD 解码后主动回收大 Buffer，避免等 GC 自动周期
// --expose-gc 在下面 app.commandLine.appendSwitch('js-flags', '--expose-gc') 中（对主+渲染进程生效）
function _gc() { try { if (typeof (global as any).gc === 'function') (global as any).gc() } catch {} }
function _scheduleGC() { setTimeout(_gc, 0) }

const galleryRoot = join(__dirname, '../..')
const galleryName = 'Prism 图库'
const embedded = process.argv.includes('--pixiv-gallery')
const pixivTaskbar = embedded ? require(join(app.getAppPath(), 'pixiv-taskbar.cjs')) : null
pixivTaskbar?.initializeTaskbarIdentity()
const profileOverride = app.commandLine.getSwitchValue('user-data-dir')
const galleryProfile = path.isAbsolute(profileOverride) ? profileOverride : join(app.getPath('userData'), 'picrand')
mkdirSync(galleryProfile, { recursive: true })
app.setPath('userData', galleryProfile)
function folderArgument(args: string[]): string | null {
  const prefix = '--pixiv-folder='
  const folder = args.find(arg => arg.startsWith(prefix))?.slice(prefix.length)
  return folder && path.isAbsolute(folder) ? folder : null
}
let pixivFolder = folderArgument(process.argv)
app.commandLine.appendSwitch('js-flags', '--expose-gc')

// 主进程导入新增函数
import { initDatabase, getDb, insertImage, deleteImageByPath, getOrCreateFolder, updateFavorite, getFavoriteImages, getFavoritesCount, getFolderCachedStats, closeDatabase, updateThumbnailPath, updateImageDimensions, getAllFolders, addFolder, updateFolderName, updateFolderPath, deleteFolderById, getImagesByFolder, getImagesPage, getImagesCount, insertImagesBatch, recomputeSortOrder, getFolderStoredSortMode, getImagesPageMulti, getImagesCountMulti, getRandomSample, getRandomSampleMulti, getImagesByIds, getAllImageIds, getFeaturesByFolder, getAllFeatures, updateFolderColor, getFolderStats, updateFolderCover, getFolderStoredCover, updateFolderFavorite, updateFolderDescription, reorderFolders, searchImages, searchImagesCount, searchByDescription, searchByDescriptionCount, searchByRating, searchByRatingCount, searchByAspectRatio, searchByAspectRatioCount, searchImagesMulti, searchImagesCountMulti, searchByDescriptionMulti, searchByDescriptionCountMulti, searchByRatingMulti, searchByRatingCountMulti, searchByAspectRatioMulti, searchByAspectRatioCountMulti, searchByColor, getFolderDisplayNameByPath, getFolderRandomThumbs, getFolderRandomSeed, setFolderRandomSeed, generateRandomSeed, updateRating, updateDescription, clearRatingsInFolder, clearDescriptionsInFolder, updateColorInfo, getColorInfoByFolder, getColorInfoByPaths, countColorInfoByFolder, countColorInfoByFolders, setFormatFilter, isFormatAllowed, updateFeaturesBatch, getThumbnailPaths } from './database'
import { startWatching, stopWatching, getWatchedFolder } from './watcher'

let mainWindow: BrowserWindow | null = null
let allowClose = false
// 定时器引用：退出时清理以释放事件循环
let _gcInterval: ReturnType<typeof setInterval> | null = null
let _hbInterval: ReturnType<typeof setInterval> | null = null
let _memProbeInterval: ReturnType<typeof setInterval> | null = null

function isGallery(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame)
}
const ipcMain = {
  handle(channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => any) {
    return rawIpcMain.handle(channel, (event, ...args) => {
      if (!isGallery(event)) throw new Error('Invalid gallery IPC source: ' + channel)
      return listener(event, ...args)
    })
  },
  on(channel: string, listener: (event: Electron.IpcMainEvent, ...args: any[]) => any) {
    return rawIpcMain.on(channel, (event, ...args) => {
      if (!isGallery(event)) return
      return listener(event, ...args)
    })
  }
}
let tray: Tray | null = null
// 扫描中断机制：每次新扫描递增世代数，旧扫描检测到世代变化后立即中止
let _scanGen = 0
let _activeScanWorker: any = null
const pendingDimReads = new Map<number, Promise<void>>() // folderId → 后台补读尺寸 Promise
const _refBoardPids = new Set<number>() // 追踪所有参考板进程 PID，用于托盘批量控制
let currentLocale = 'zh'

type PinboardImage = { path: string; addedAt: string }
type Pinboard = { id: string; name: string; createdAt: string; images: PinboardImage[]; hotkey?: string }
type PinboardsState = { currentId: string | null; boards: Pinboard[] }

const exeDir = dirname(app.getPath('exe'))
const dataDir = app.getPath('userData')
const cacheDir = join(dataDir, 'cache')
const THUMB_WIDTH = 600
const THUMB_PREFIX = 'w' + THUMB_WIDTH + '-'
function thumbBase(filePath: string) {
  return THUMB_PREFIX + createHash('md5').update(filePath).digest('hex')
}
function currentThumb(file: string) {
  return dirname(file) === cacheDir && basename(file).startsWith(THUMB_PREFIX)
}
// 新建文件夹默认位置（dataDir），可在设置中改为自定义路径
let newFoldersDir = join(dataDir, '_new_folders')
const configPath = join(dataDir, 'config.json')
const windowBoundsPath = join(dataDir, 'window-bounds.json')
const defaultThemeColor = '#ffffff'

function readGalleryConfig() {
  try {
    const config = JSON.parse(readFileSync(configPath, 'utf-8'))
    if (!config.themeColor || config.themeColor === '#faf5ef') config.themeColor = defaultThemeColor
    return config
  } catch {
    return null
  }
}

// 解析 DB 中存储的路径：优先解析绝对路径，再尝试 exeDir 和 dataDir
function resolveStoredPath(storedPath: string): string {
  if (existsSync(storedPath)) return storedPath
  const resolved = join(exeDir, storedPath)
  if (existsSync(resolved)) return resolved
  const resolved2 = join(dataDir, storedPath)
  if (existsSync(resolved2)) return resolved2
  return storedPath
}
const pinboardsPath = join(dataDir, 'pinboards.json')
const logPath = join(dataDir, 'thumbnail-errors.log')

function logError(msg: string) {
  const timestamp = new Date().toISOString()
  const line = `[${timestamp}] ${msg}\n`
  appendBoundedLog(logPath, line)
}

// 托盘参考板控制诊断日志（写盘仅在 PRISM_DEBUG_PERF=1 时启用）
const _trayLogPath = join(dataDir, 'refboard-tray.log')
function _logTray(msg: string) {
  if (DEBUG_PERF) {
    const timestamp = new Date().toISOString()
    appendBoundedLog(_trayLogPath, `[${timestamp}] ${msg}\n`)
  }
  console.log('[refboard-tray]', msg)
}

// ====== PSD 格式支持：3 长期 Worker + FIFO 队列 + 闲置回收内存 ======

let _psdPoolInit = false
let _psdPoolIdleTimer: ReturnType<typeof setTimeout> | null = null
const _PSD_IDLE_MS = 5_000  // 5 秒无任务则销毁 Worker 释放 native 内存
const _PSD_WORKERS = 3
const _psdWorkers: any[] = []
const _psdPending: Array<{
  psdPath: string
  resolve: (v: { width: number; height: number; pixels: Buffer }) => void
  reject: (e: Error) => void
}> = []

function _resetPsdIdleTimer() {
  if (_psdPoolIdleTimer) clearTimeout(_psdPoolIdleTimer)
  _psdPoolIdleTimer = setTimeout(() => {
    console.log('[psd-pool] idle, terminating workers to free memory')
    for (const w of _psdWorkers) { try { w.terminate() } catch {} }
    _psdWorkers.length = 0
    _psdPoolInit = false
  }, _PSD_IDLE_MS)
}

// 立即销毁 PSD worker 池：用于切文件夹/切筛选等切换节点，不等 5 秒 idle。
// 与 _resetPsdIdleTimer 的区别：立即 terminate + 清空挂起队列（reject 上层 Promise 避免悬挂）。
function _terminatePsdPoolNow() {
  if (_psdPoolIdleTimer) { clearTimeout(_psdPoolIdleTimer); _psdPoolIdleTimer = null }
  for (const w of _psdWorkers) { try { w.terminate() } catch {} }
  _psdWorkers.length = 0
  const pending = _psdPending.splice(0)
  for (const j of pending) { try { j.reject(new Error('psd pool terminated')) } catch {} }
  _psdPoolInit = false
}

// 重置 sharp（libvips）LRU 解码缓存：重新应用 cache 配置会 evict 已缓存的解码结果。
// 不用 cache(false) + cache(true) 切换--并发解码中调 cache(false) 可能导致 native 状态不一致。
// 重新设置相同的限制即触发 LRU eviction，且对正在进行的解码无影响。
async function _clearSharpCache() {
  try {
    const sharp = (await import('sharp')).default
    sharp.cache({ memory: 10, files: 0, items: 5 })
  } catch {}
}

function _dispatchJob(w: any, job: any) {
  const cleanup = () => {
    w._busy = false
    w.off('message', handler)
    w.off('error', onErr)
    w.off('exit', onExit)
  }
  const onErr = (err: Error) => {
    logError(`[psd-worker] error on ${basename(job.psdPath)}: ${err.message}`)
    cleanup()
    job.reject(new Error(`psd worker error: ${err.message}`))
    // 从活跃池中移除崩溃的 Worker
    const idx = _psdWorkers.indexOf(w)
    if (idx >= 0) _psdWorkers.splice(idx, 1)
    // 投递队列中下一个任务（若有）
    if (_psdPending.length > 0) {
      // 先确保池中有可用 Worker（可能需要在后台补一个）
      _ensurePsdPool().then(() => {
        const nextW = _psdWorkers.find(x => !x._busy)
        if (nextW) _dispatchJob(nextW, _psdPending.shift()!)
      })
    } else {
      _resetPsdIdleTimer()
    }
  }
  const onExit = (code: number) => {
    logError(`[psd-worker] exited with code ${code} while processing ${basename(job.psdPath)}`)
    cleanup()
    job.reject(new Error(`psd worker exited with code ${code}`))
    const idx = _psdWorkers.indexOf(w)
    if (idx >= 0) _psdWorkers.splice(idx, 1)
    // 同上：处理队列中下一个任务
    if (_psdPending.length > 0) {
      _ensurePsdPool().then(() => {
        const nextW = _psdWorkers.find(x => !x._busy)
        if (nextW) _dispatchJob(nextW, _psdPending.shift()!)
      })
    } else {
      _resetPsdIdleTimer()
    }
  }
  const handler = (msg: any) => {
    if (msg.psdPath !== job.psdPath) return
    cleanup()
    if (msg.ok) job.resolve({ width: msg.width, height: msg.height, pixels: msg.pixels })
    else job.reject(new Error(msg.error || 'psd decode failed'))
    if (_psdPending.length > 0) {
      _dispatchJob(w, _psdPending.shift()!)
    } else {
      _resetPsdIdleTimer()
    }
  }
  w._busy = true
  if (_psdPoolIdleTimer) clearTimeout(_psdPoolIdleTimer)
  w.on('message', handler)
  w.on('error', onErr)
  w.on('exit', onExit)
  w.postMessage({ psdPath: job.psdPath })
}

async function _ensurePsdPool() {
  if (_psdPoolInit) return
  _psdPoolInit = true

  const { Worker } = await import('worker_threads')
  const workerPath = join(__dirname, 'psd-worker.cjs')

  for (let i = 0; i < _PSD_WORKERS; i++) {
    const w = new Worker(workerPath)
    w._busy = false
    _psdWorkers.push(w)
    // 等待当前 Worker ready 后再创建下一个（顺序初始化）
    await new Promise<void>((resolve) => {
      const onMsg = (msg: any) => { if (msg.ready) { w.off('message', onMsg); resolve() } }
      w.on('message', onMsg)
      w.on('error', (err: Error) => { logError(`[psd-worker] ${err.message}`); resolve() })
    })
  }
}

async function ensurePsdPng(psdPath: string): Promise<string> {
  const pngPath = join(cacheDir, 'psd-' + createHash('md5').update(psdPath).digest('hex') + '.png')
  if (existsSync(pngPath)) {
    // Verify cached PNG is valid
    try {
      const sharp = (await import('sharp')).default
      await sharp(pngPath).metadata()
      return pngPath
    } catch {
      // Corrupt cache, delete and re-convert
      try { const fsp = await import('fs'); fsp.unlinkSync(pngPath) } catch {}
    }
  }

  console.log('[psd] converting:', basename(psdPath))
  try {
    await _ensurePsdPool()
    console.log('[psd] pool ready, dispatching decode job')
    const job = await new Promise<{ width: number; height: number; pixels: Buffer }>((resolve, reject) => {
      const timeout = setTimeout(() => { reject(new Error('psd decode timeout')) }, 120000);
      const safeResolve = (v: any) => { clearTimeout(timeout); resolve(v) };
      const safeReject = (e: any) => { clearTimeout(timeout); reject(e) };
      const free = _psdWorkers.find(w => !w._busy)
      if (free) _dispatchJob(free, { psdPath, resolve: safeResolve, reject: safeReject })
      else _psdPending.push({ psdPath, resolve: safeResolve, reject: safeReject })
    })
    // 主进程用 sharp 直接从 RGBA Buffer 编码 PNG（跳过 Cairo canvas.toBuffer）
    const sharp = (await import('sharp')).default
    let { width, height, pixels } = job
    console.log('[psd] decoded:', width, 'x', height, 'buf:', pixels?.length)
    // Validate buffer size
    const expectedSize = width * height * 4
    if (!pixels || pixels.length < expectedSize) {
      console.error('[psd] buffer size mismatch:', pixels?.length, 'expected:', expectedSize)
      if (pixels && pixels.length > 0 && pixels.length >= width * height * 3) {
        // Probably RGB, pad to RGBA
        const rgba = Buffer.alloc(expectedSize)
        for (let i = 0; i < width * height; i++) {
          rgba[i * 4] = pixels[i * 3]
          rgba[i * 4 + 1] = pixels[i * 3 + 1]
          rgba[i * 4 + 2] = pixels[i * 3 + 2]
          rgba[i * 4 + 3] = 255
        }
        pixels = rgba
      } else {
        return psdPath
      }
    }
    await sharp(pixels, {
      raw: { width, height, channels: 4 },
    }).png().toFile(pngPath)
    updateImageDimensions(psdPath, width, height)
    _scheduleGC()  // 回收 PSD RGBA Buffer（大尺寸可达 100MB+）
    console.log('[psd] done:', basename(psdPath))
    return pngPath
  } catch (e) {
    console.error('[psd] FAILED:', basename(psdPath), (e as any)?.message || e)
    logError(`[psd-convert] ${basename(psdPath)} - ${(e as any)?.message || e}`)
    return psdPath
  }
}

async function resolveForSharp(filePath: string): Promise<string> {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.psd') return await ensurePsdPng(filePath)
  return filePath
}

// 仅读取 PSD 尺寸（跳过像素渲染，<100ms vs 5-15s）
async function readPsdDimensions(psdPath: string): Promise<{ width: number; height: number } | null> {
  try {
    const { readPsd } = await import('ag-psd')
    const fsp = await import('fs')
    const buf = await fsp.promises.readFile(psdPath)
    await new Promise(r => setImmediate(r))
    const psd = readPsd(buf, {
      skipLayerImageData: true,
      skipCompositeImageData: true,
      skipThumbnail: true,
    })
    return { width: psd.width, height: psd.height }
  } catch { return null }
}

// 统一入口：读取任意图片的宽高（PSD 走快速路径，其他走 sharp）
async function readImageDimensions(filePath: string, sharpRef?: any): Promise<{ width: number; height: number } | null> {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.psd') return await readPsdDimensions(filePath)
  // 走独立轻量 metadata 通道（8 路、独立队列），不与大图缩略图争抢 CPU 闸门，
  // 避免大图占满闸门时尺寸补读超时失败导致渲染层拿到 0 尺寸走 0.75 兜底比例
  try {
    await _metaAcquire()
    try {
      const sharp = sharpRef || (await import('sharp')).default
      const m = await sharp(filePath).metadata()
      if (m.width && m.height) return { width: m.width, height: m.height }
    } finally { _metaRelease() }
  } catch {}
  return null
}

// 8 路并发补齐一组行对象里缺失的尺寸（轻量 metadata 通道），并回写 DB。
// 用于评分搜索等会返回 width/height 为 0 图片的路径，避免瀑布流用 0.75 兜底比例显示 4:3。
async function _fillRowsDims(rows: any[]): Promise<void> {
  const need = rows.filter((r: any) => !r.width || !r.height)
  if (!need.length) return
  let cursor = 0
  const runOne = async () => {
    while (true) {
      const i = cursor++
      if (i >= need.length) break
      const r = need[i]
      try {
        const d = await readImageDimensions(r.file_path)
        if (d && d.width > 0 && d.height > 0) {
          r.width = d.width; r.height = d.height
          updateImageDimensions(r.file_path, d.width, d.height)
        }
      } catch {}
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, need.length) }, () => runOne()))
}

function ensureDataDirs() {
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true })
  if (!existsSync(cacheDir)) mkdirSync(cacheDir, { recursive: true })
  if (!existsSync(newFoldersDir)) mkdirSync(newFoldersDir, { recursive: true })
  if (!existsSync(configPath)) {
    writeFileSync(configPath, JSON.stringify({ columns: 4, picRadius: 8, picGap: 12, picShadow: 'heavy', themeColor: defaultThemeColor, sortMode: 'random', defaultSortMode: 'random', bgImagePath: '', bgBlurAmount: 12, locale: 'zh' }, null, 2))
    currentLocale = 'zh'
  } else {
    try {
      const cfg = JSON.parse(readFileSync(configPath, 'utf-8'))
      if (cfg.locale) currentLocale = cfg.locale
      // 从 config 读取自定义新建文件夹路径
      if (cfg.newFoldersPath && existsSync(cfg.newFoldersPath)) {
        newFoldersDir = cfg.newFoldersPath
      }
      // 格式筛选：每次启动默认全选，不从 config 恢复
      try { setFormatFilter(null) } catch {}
    } catch {}
  }
  if (!existsSync(pinboardsPath)) writeFileSync(pinboardsPath, JSON.stringify({ currentId: null, boards: [] }, null, 2))
}

function isGalleryImage(file: string): boolean {
  return SUPPORTED_EXTS.includes(extname(file).toLowerCase())
}

// Preserve unsupported entries on disk when editing an older board.
function visiblePinboards(state: PinboardsState): PinboardsState {
  return { ...state, boards: state.boards.map(board => ({
    ...board, images: board.images.filter(item => isGalleryImage(item.path))
  })) }
}

function readPinboards(): PinboardsState {
  try {
    if (!existsSync(pinboardsPath)) return { currentId: null, boards: [] }
    const data = JSON.parse(readFileSync(pinboardsPath, 'utf-8'))
    if (!Array.isArray(data?.boards)) return { currentId: null, boards: [] }
    return { currentId: data.currentId || null, boards: data.boards }
  } catch {
    return { currentId: null, boards: [] }
  }
}

function writePinboards(data: PinboardsState): PinboardsState {
  const tmp = pinboardsPath + '.tmp'
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
  renameSync(tmp, pinboardsPath)
  return visiblePinboards(data)
}

function createPinboardId(): string {
  try { return randomUUID() } catch { return `${Date.now()}-${Math.random().toString(36).slice(2)}` }
}

function getPinboardOrThrow(data: PinboardsState, id: string): Pinboard {
  const board = data.boards.find(b => b.id === id)
  if (!board) throw new Error('图钉板不存在')
  return board
}

async function copyFileUnique(sourcePath: string, targetDir: string): Promise<string> {
  const fs = await import('fs-extra')
  const path = await import('path')
  const ext = path.extname(sourcePath)
  const base = path.basename(sourcePath, ext)
  let dest = path.join(targetDir, path.basename(sourcePath))
  let i = 1
  while (await fs.pathExists(dest)) {
    dest = path.join(targetDir, `${base}(${i})${ext}`)
    i++
  }
  await fs.copy(sourcePath, dest)
  return dest
}

// 检查缓存文件是否存在并将路径回写到 DB（缓存文件存在但 DB 不知道的情况）
function discoverThumbnailPath(filePath: string): string {
  // 先查 DB
  const row = getDb().prepare('SELECT thumbnail_path FROM images WHERE file_path = ?').get(filePath) as { thumbnail_path: string } | undefined
  if (row?.thumbnail_path && currentThumb(row.thumbnail_path) && existsSync(row.thumbnail_path)) return row.thumbnail_path

  const ext = extname(filePath).toLowerCase()

  // 方式1：MD5 hex
  const md5Name = thumbBase(filePath) + ext
  const md5Gif = join(cacheDir, md5Name)
  const md5Webp = join(cacheDir, md5Name.replace(ext, '.webp'))
  const md5Jpg = join(cacheDir, md5Name.replace(ext, '.jpg'))
  if (ext === '.gif' && existsSync(md5Gif)) { updateThumbnailPath(filePath, md5Gif); return md5Gif }
  if (existsSync(md5Webp)) { updateThumbnailPath(filePath, md5Webp); return md5Webp }
  if (existsSync(md5Jpg)) { updateThumbnailPath(filePath, md5Jpg); return md5Jpg }

  if (row?.thumbnail_path) updateThumbnailPath(filePath, '')
  return ''
}

function registerPicRandProtocol() {
  // 协议请求探针：渲染层每请求一张图就累计，每 50 张落盘一次。
  // 不依赖渲染层主动调 IPC，是瀑布流加载图片的必经之路，能看到图就一定有计数。
  let _protoCount = 0
  let _protoLastFlush = 0
  protocol.handle('picrand', async (request) => {
    if (DEBUG_PERF) {
      _protoCount++
      if (_protoCount - _protoLastFlush >= 50 || (_protoLastFlush === 0 && _protoCount >= 1)) {
        _protoLastFlush = _protoCount
        appendBoundedLog(join(dataDir, 'perf-probe.log'), `[proto] ${new Date().toISOString()} total=${_protoCount}\n`)
      }
    }
    const url = new URL(request.url)
    // URLSearchParams 已解码一次，保留文件名中的百分号。
    const origPath = url.searchParams.get('orig') || ''
    const requestedThumb = url.searchParams.get('thumb') || ''
    const thumbPath = currentThumb(requestedThumb) ? requestedThumb : ''
    const legacyPath = url.searchParams.get('path') || ''

    let servePath = ''

    // 优先级：缓存命中 > 即时生成 > 原图 > 旧格式
    if (thumbPath && existsSync(thumbPath)) {
      servePath = thumbPath
    } else if (origPath && existsSync(origPath)) {
      if (thumbPath) {
        // 缓存缺失：用 nativeImage 即时生成轻量缩略图
        try {
          servePath = await ensureQuickThumb(origPath, thumbPath)
        } catch {
          servePath = origPath
        }
      } else {
          const ext = extname(origPath).toLowerCase()
          const base = thumbBase(origPath)
          const expectedWebp = join(cacheDir, base + '.webp')
          const expectedJpg = join(cacheDir, base + '.jpg')
          if (existsSync(expectedWebp)) {
            servePath = expectedWebp
            updateThumbnailPath(origPath, expectedWebp)
          } else if (existsSync(expectedJpg)) {
            servePath = expectedJpg
            updateThumbnailPath(origPath, expectedJpg)
          } else {
            // GIF 直接返回原图保留动画，不生成静态缩略图
            if (ext === '.gif') {
              servePath = origPath
            } else {
              try {
                servePath = await ensureQuickThumb(origPath, expectedJpg)
              } catch {
                servePath = origPath
              }
            }
          }
        }
    } else if (legacyPath && existsSync(legacyPath)) {
      servePath = legacyPath
    }

    if (!servePath) {
      return new Response(null, { status: 404, statusText: 'Not Found' })
    }

    // Chromium 不支持 TIFF，在服务前转为 JPEG（缓存到缩略图目录）
    const svcExt = extname(servePath).toLowerCase()
    if (svcExt === '.tiff' || svcExt === '.tif') {
      const sharp = (await import('sharp')).default
      const jpgName = createHash('md5').update(servePath).digest('hex') + '.jpg'
      const jpgPath = join(cacheDir, 'display-' + jpgName)
      if (!existsSync(jpgPath)) {
        await _cpuAcquire()
        try { await sharp(servePath).jpeg({ quality: 92 }).toFile(jpgPath) } catch {}
        finally { _cpuRelease() }
      }
      if (existsSync(jpgPath)) servePath = jpgPath
    }

    // Chromium 不支持 HEIC，在服务前转为 JPEG
    if (svcExt === '.heic' || svcExt === '.heif') {
      const sharp = (await import('sharp')).default
      const jpgName = createHash('md5').update(servePath).digest('hex') + '.jpg'
      const jpgPath = join(cacheDir, 'display-' + jpgName)
      if (!existsSync(jpgPath)) {
        await _cpuAcquire()
        try { await sharp(servePath).jpeg({ quality: 92 }).toFile(jpgPath) } catch {}
        finally { _cpuRelease() }
      }
      if (existsSync(jpgPath)) servePath = jpgPath
    }

    // Chromium 不支持 PSD，在服务前转为 PNG 缓存
    if (svcExt === '.psd') {
      // 与缩略图一致的超大 PSD 门槛：拒绝解码超大文件，避免 OOM（返回 404 占位）
      const PSD_MAX_PIXELS_SERVE = 64 * 1024 * 1024
      let skipPsd = false
      try {
        const dim = await readPsdDimensions(servePath)
        if (dim && dim.width > 0 && dim.height > 0 && dim.width * dim.height > PSD_MAX_PIXELS_SERVE) {
          logError(`[psd-serve] skip oversize ${basename(servePath)} ${dim.width}x${dim.height}`)
          skipPsd = true
        }
      } catch { skipPsd = true }
      if (!skipPsd) {
        const pngPath = await ensurePsdPng(servePath)
        if (existsSync(pngPath)) servePath = pngPath
      }
    }

    try {
      const ext = extname(servePath).toLowerCase()
      const mime = ext === '.png' ? 'image/png' : ext === '.gif' ? 'image/gif' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : ext === '.bmp' ? 'image/bmp' : ext === '.tiff' || ext === '.tif' ? 'image/tiff' : ext === '.avif' ? 'image/avif' : ext === '.svg' ? 'image/svg+xml' : 'application/octet-stream'
      const fileSize = statSync(servePath).size
      // 统一流式返回：避免 readFileSync 将整个文件拉入 V8 external Buffer
      // 小文件也走 ReadStream，省去 N×完整文件副本的 external 内存累积
      const { Readable } = await import('stream')
      const nodeStream = createReadStream(servePath, { highWaterMark: 256 * 1024 })
      const webStream = Readable.toWeb(nodeStream) as ReadableStream
      return new Response(webStream, { status: 200, headers: { 'Content-Type': mime, 'Content-Length': String(fileSize), 'Cache-Control': 'max-age=15' } })
    } catch (e) {
      console.warn('[picrand] 404:', servePath.slice(0, 100), (e as any)?.message || '')
      return new Response(null, { status: 404, statusText: 'Not Found' })
    }
  })
}

// 即时生成缩略图（nativeImage 同步操作，快；sharp 后续后台替换为高质量版）
// === 主进程 CPU 全局闸门 ===
const _cpuConcurrency = 6
let _cpuRunning = 0
const _cpuQueue: (() => void)[] = []

function _cpuAcquire(): Promise<void> {
  if (_cpuRunning < _cpuConcurrency) { _cpuRunning++; return Promise.resolve() }
  // 30s 超时防止死锁：若消费者异常未释放闸门，排队者不会永久悬挂
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const idx = _cpuQueue.indexOf(fn)
      if (idx >= 0) { _cpuQueue.splice(idx, 1); reject(new Error('cpu gate timeout')) }
    }, 30_000)
    const fn = () => { clearTimeout(timer); _cpuRunning++; resolve() }
    _cpuQueue.push(fn)
  })
}
function _cpuRelease() {
  _cpuRunning--
  if (_cpuQueue.length > 0) { _cpuQueue.shift()!() }
}

// === 轻量 metadata 通道（尺寸补读专用）===
// sharp().metadata() 只读文件头部几 KB，远快于整图解码，不应与大图缩略图争抢 CPU 闸门。
// 历史上尺寸补读串行 + 与缩略图共享 3 路闸门：大图缩略图占满闸门时，排在后面的尺寸补读
// 超时失败 → 渲染层拿 width=0 返回 → 瀑布池用 0.75 兜底比例（GalleryCanvas itemHeight）。
// 此通道独立 8 路并发、独立队列、独立超时，确保尺寸补读总能快速拿到、不被慢缩略图阻塞。
const _metaConcurrency = 8
let _metaRunning = 0
const _metaQueue: (() => void)[] = []
function _metaAcquire(): Promise<void> {
  if (_metaRunning < _metaConcurrency) { _metaRunning++; return Promise.resolve() }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const idx = _metaQueue.indexOf(fn)
      if (idx >= 0) { _metaQueue.splice(idx, 1); reject(new Error('meta gate timeout')) }
    }, 15_000)
    const fn = () => { clearTimeout(timer); _metaRunning++; resolve() }
    _metaQueue.push(fn)
  })
}
function _metaRelease() {
  _metaRunning--
  if (_metaQueue.length > 0) { _metaQueue.shift()!() }
}

async function _thumbAcquire(): Promise<void> { return _cpuAcquire() }
function _thumbRelease() { _cpuRelease() }

async function _ensureQuickThumbImpl(origPath: string, thumbPath: string): Promise<string> {
  // 确保目标目录存在
  const destDir = dirname(thumbPath)
  if (!existsSync(destDir)) {
    const fsp = await import('fs')
    fsp.mkdirSync(destDir, { recursive: true })
  }

  const ext = extname(thumbPath).toLowerCase()
  const origExt = extname(origPath).toLowerCase()
  if (ext === '.gif') {
    const fse = await import('fs-extra')
    await fse.copy(origPath, thumbPath)
  } else if (origExt === '.psd') {
    // PSD → 先转 PNG 缓存 → 再用 sharp 生成缩略图
    // 尺寸门槛：大 PSD 解码会产出 width*height*4 字节 RGBA，3 个 worker 并发时
    // 峰值内存极高（如 8000×8000 ≈ 256MB/张）。超过阈值时拒绝即时解码，
    // 让协议层回退到占位图，避免卡片模式批量加载时 OOM 崩溃。
    const PSD_MAX_PIXELS = 64 * 1024 * 1024  // 6400万像素上限（≈ 256MB RGBA/张）
    try {
      const dim = await readPsdDimensions(origPath)
      if (dim && dim.width > 0 && dim.height > 0 && dim.width * dim.height > PSD_MAX_PIXELS) {
        logError(`[psd-thumb] skip oversize ${basename(origPath)} ${dim.width}x${dim.height}`)
        return origPath  // 协议层将返回 404，前端显示占位
      }
      const pngPath = await ensurePsdPng(origPath)
      const sharp = (await import('sharp')).default
      await sharp(pngPath).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).jpeg({ quality: 80 }).toFile(thumbPath)
    } catch {
      return origPath
    }
  } else {
    // 用 sharp（异步，线程池）替代 nativeImage（同步阻塞）
    try {
      const sharp = (await import('sharp')).default
      await sharp(origPath).toColourspace('srgb').resize({ width: THUMB_WIDTH, withoutEnlargement: true }).jpeg({ quality: 80 }).toFile(thumbPath)
    } catch {
      // sharp 失败 → 回退 nativeImage
      const { nativeImage } = await import('electron')
      const img = nativeImage.createFromPath(origPath)
      if (img.isEmpty()) return origPath
      const resized = img.resize({ width: Math.min(THUMB_WIDTH, img.getSize().width) })
      const buf = resized.toJPEG(75)
      const fsp = await import('fs')
      fsp.writeFileSync(thumbPath, buf)
    }
  }

  try { updateThumbnailPath(origPath, thumbPath) } catch {}
  return thumbPath
}
async function ensureQuickThumb(origPath: string, thumbPath: string): Promise<string> {
  // 闸门超时重试：大图缩略图占满 3 路 CPU 闸门时，后续请求会 30s 超时。
  // 原先超时直接 reject → 协议层返回 404 → <img> 显示 broken-image（"加载失败"）。
  // 改为超时后退避重试，最多 3 轮，大图终究会解码完释放闸门让后续请求通过。
  for (let attempt = 0; attempt < 3; attempt++) {
    let acquired = false
    try {
      await _thumbAcquire()
      acquired = true
      return await _ensureQuickThumbImpl(origPath, thumbPath)
    } catch (e: any) {
      // 只有闸门超时才重试；其他错误（解码失败等）直接返回原图
      if (e?.message === 'cpu gate timeout' && attempt < 2) {
        await new Promise(r => setTimeout(r, 500))
        continue
      }
      return origPath
    } finally {
      if (acquired) _thumbRelease()
    }
  }
  return origPath
}

function showWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    if (!mainWindow.isVisible()) mainWindow.show()
    mainWindow.focus()
  }
}

// ===== 参考板窗口批量控制 =====
// 策略：FindWindowExW 按窗口类名 "PicRandRefBoard4" 遍历所有 RefBoard 窗口
// + ShowWindowAsync 跨进程最小化/恢复。完全避开 koffi 回调（EnumWindows）。
// close 动作仍用 process.kill(pid)（可靠）。
let _refWinMod: any = null
const REFBOARD_CLASS = 'PicRandRefBoard4' // 与 refboard-d2d/src/main.cpp 中一致

async function _getRefWinMod() {
  if (_refWinMod) return _refWinMod
  const koffiMod = await import('koffi')
  const k: any = (koffiMod as any).default || koffiMod
  const user32 = k.load('user32.dll')

  // FindWindowExW(HWND parent, HWND after, LPCWSTR class, LPCWSTR title) → HWND
  const findWindowEx = user32.func('__stdcall', 'FindWindowExW', 'void *', ['void *', 'void *', 'str16', 'str16'])
  // ShowWindowAsync(HWND, int) → BOOL  —  跨进程安全的窗口显示控制
  const showWinAsync = user32.func('__stdcall', 'ShowWindowAsync', 'int32', ['void *', 'int32'])
  // AllowSetForegroundWindow(DWORD dwProcessId) → BOOL  —  授权父进程接管前台焦点
  const allowSetForeground = user32.func('__stdcall', 'AllowSetForegroundWindow', 'int32', ['uint32'])

  _refWinMod = { k, findWindowEx, showWinAsync, allowSetForeground }
  return _refWinMod
}

async function _refBoardWindows(action: 'hide' | 'show' | 'close') {
  _logTray('>>> _refBoardWindows called: action=' + action + ' trackedPids=' + _refBoardPids.size)

  // ---- close: 杀进程（纯 Node.js，已验证可靠） ----
  if (action === 'close') {
    for (const pid of _refBoardPids) { try { process.kill(pid, 0) } catch { _refBoardPids.delete(pid) } }
    const pids = [..._refBoardPids]
    if (pids.length === 0) { _logTray('no tracked PIDs to close'); return }
    for (const pid of pids) { try { process.kill(pid) } catch {}; _refBoardPids.delete(pid) }
    _logTray('closed ' + pids.length + ' refboard(s)')
    return
  }

  // ---- hide/show: 按窗口类名遍历所有 RefBoard 窗口 ----
  // SW_MINIMIZE=6  SW_RESTORE=9
  const nCmd = action === 'hide' ? 6 : 9
  _logTray(action + ' all RefBoard windows by class, nCmd=' + nCmd)

  try {
    const mod = await _getRefWinMod()
    const { k, findWindowEx, showWinAsync } = mod
    let hwnd: any = null
    let count = 0

    // 遍历所有类名为 PicRandRefBoard4 的顶层窗口
    while (true) {
      hwnd = findWindowEx(null, hwnd, REFBOARD_CLASS, null)
      if (!hwnd) break
      showWinAsync(hwnd, nCmd)
      count++
    }

    _logTray('FindWindowEx loop done, found ' + count + ' RefBoard windows, nCmd=' + nCmd)
  } catch (e: any) {
    _logTray('koffi ' + action + ' FAILED: ' + (e?.message || e))
  }
}

async function chooseRefBoardImage() {
  const result = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['jpg','jpeg','png','gif','bmp','webp','tiff','tif','ico','heic','heif','avif','svg','psd'] }]
  })
  if (result.canceled || !result.filePaths[0]) return
  const [cx, cy] = computeCascadePos()
  await createRefWin(randomUUID(), result.filePaths[0], cx, cy)
}

function createTray() {
  if (tray || embedded) return
  try {
    const icon = nativeImage.createFromPath(join(galleryRoot, 'icon.png')).resize({ width: 16, height: 16 })
    tray = new Tray(icon)
  } catch {
    tray = new Tray(nativeImage.createEmpty())
  }
  tray.setToolTip(galleryName)
  const ctx = Menu.buildFromTemplate([
    { label: '显示 ' + galleryName, click: () => showWindow() },
    { type: 'separator' },
    { label: '新建参考板', click: () => { void chooseRefBoardImage().catch(console.error) } },
    { type: 'separator' },
    { label: '隐藏所有参考板', click: () => _refBoardWindows('hide') },
    { label: '显示所有参考板', click: () => _refBoardWindows('show') },
    { label: '关闭所有参考板', click: () => _refBoardWindows('close') },
    { type: 'separator' },
    { label: '退出', click: () => { allowClose = true; app.quit() } },
  ])
  tray.setContextMenu(ctx)
  tray.on('double-click', () => showWindow())
}

function createWindow() {
  if (mainWindow) return  // 防重入
  const preloadPath = join(__dirname, '../preload/index.js')
  // 读用户主题色作为窗口底色，避免冷启动先闪默认深蓝
  const themeColor = readGalleryConfig()?.themeColor
  const bgColor = themeColor && themeColor !== 'glass' ? (themeColor === '#ffffff' ? '#fafafa' : themeColor) : '#fafafa'
  const savedBounds = loadWindowBounds(windowBoundsPath, screen, { width: 1400, height: 900, minWidth: 720, minHeight: 520 })
  mainWindow = new BrowserWindow({
    width: savedBounds.width,
    height: savedBounds.height,
    ...(savedBounds.x !== undefined && savedBounds.y !== undefined ? { x: savedBounds.x, y: savedBounds.y } : {}),
    minWidth: 720,
    minHeight: 520,
    frame: false,
    show: false,
    backgroundColor: bgColor,
    title: galleryName,
    icon: pixivTaskbar?.iconPath ?? join(galleryRoot, 'icon.png'),
    webPreferences: { preload: preloadPath, contextIsolation: true, nodeIntegration: false, webSecurity: false }
  })
  if (savedBounds.x !== undefined && savedBounds.y !== undefined) {
    mainWindow.setBounds({ x: savedBounds.x, y: savedBounds.y, width: savedBounds.width, height: savedBounds.height })
  }
  trackWindowBounds(mainWindow, windowBoundsPath)
  pixivTaskbar?.setWindowTaskbarIdentity(mainWindow)
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', event => event.preventDefault())
  if (!app.isPackaged) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return
      const toggle = input.key === 'F12' || ((input.control || input.meta) && input.shift && input.key.toLowerCase() === 'i')
      if (!toggle || !mainWindow || mainWindow.isDestroyed()) return
      event.preventDefault()
      if (mainWindow.webContents.isDevToolsOpened()) mainWindow.webContents.closeDevTools()
      else mainWindow.webContents.openDevTools()
    })
  }
  mainWindow.once('ready-to-show', () => {
    if (savedBounds.maximized && mainWindow && !mainWindow.isDestroyed()) mainWindow.maximize()
    showWindow()
    setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      createTray()
      void import('sharp').then(({ default: sharp }) => sharp.cache({ memory: 10, files: 0, items: 5 })).catch(() => {})
    }, 350).unref()
  })
  mainWindow.on('close', async (event) => {
    if (allowClose) {
      if (backfill.pending) {
        event.preventDefault()
        await backfill.stop()
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
      }
      return
    }
    event.preventDefault()
    mainWindow?.webContents.send('confirm-close')
  })
  const window = mainWindow
  void window.loadFile(join(galleryRoot, 'dist/index.html')).catch(error => {
    if (window.isDestroyed()) return
    dialog.showErrorBox(galleryName, '无法加载图库界面，请重新打开。\n' + error.message)
    window.destroy()
  })
}

ipcMain.handle('pixiv-start-folder', () => pixivFolder)
ipcMain.handle('get-paths', () => ({ dataDir, cacheDir, configPath, newFoldersDir }))

ipcMain.handle('set-new-folders-dir', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory', 'createDirectory'] })
  if (result.canceled || !result.filePaths[0]) return null
  const newPath = result.filePaths[0]
  // 迁移已有文件夹到新位置
  if (existsSync(newFoldersDir) && newFoldersDir !== newPath) {
    try {
      const fse = await import('fs-extra')
      const items = readdirSync(newFoldersDir)
      for (const item of items) {
        const src = join(newFoldersDir, item)
        const dst = join(newPath, item)
        try { const s = statSync(src); if (s.isDirectory()) { await fse.copy(src, dst) } } catch {}
      }
    } catch {}
  }
  newFoldersDir = newPath
  if (!existsSync(newFoldersDir)) mkdirSync(newFoldersDir, { recursive: true })
  // 持久化到 config
  const cfg = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf-8')) : {}
  cfg.newFoldersPath = newPath
  writeFileSync(configPath, JSON.stringify(cfg, null, 2))
  return newPath
})

ipcMain.handle('read-config', () => {
  return readGalleryConfig() ?? { columns: 4, picRadius: 8, picGap: 12, picShadow: 'light', themeColor: defaultThemeColor, sortMode: 'random', defaultSortMode: 'random' }
})

// === 性能探针日志（仅 PRISM_DEBUG_PERF=1 时写入）===
ipcMain.handle('perf-probe', (_event, payload: any) => {
  if (!DEBUG_PERF) return true
  appendBoundedLog(join(dataDir, 'perf-probe.log'), `[${new Date().toISOString()}] ${JSON.stringify(payload)}\n`)
  return true
})

ipcMain.handle('save-config', (_event, config: any) => {
  // merge 而非整份覆写，避免渲染层多个并发 saveConfig 互相丢字段（如 welcomeSeen 被后续 lastOpenedFolder 写入覆盖）
  const merged = (() => {
    try {
      if (!existsSync(configPath)) return { ...config }
      const cur = JSON.parse(readFileSync(configPath, 'utf-8'))
      return { ...cur, ...config }
    } catch { return { ...config } }
  })()
  writeFileSync(configPath, JSON.stringify(merged, null, 2))
  if (config.locale) currentLocale = config.locale
  return true
})

// 格式筛选：渲染层更新勾选列表 → 立即生效并持久化到 config
ipcMain.handle('set-format-filter', (_event, exts: unknown) => {
  const list = Array.isArray(exts) ? exts.filter((e): e is string => typeof e === 'string') : null
  setFormatFilter(list)
  try {
    const cur = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf-8')) : {}
    cur.formatFilter = list
    writeFileSync(configPath, JSON.stringify(cur, null, 2))
  } catch {}
  return true
})

// 切文件夹/切筛选/切排序等切换节点：终止 PSD worker + 清 sharp 缓存 + 主动 GC。
// 渲染层已清 <img src> 和 preloadCache，GPU 纹理由 Chromium 在引用释放后异步回收。
// 注意：不调用 session.clearStorageData/clearCache--它们清的是 Service Worker CacheStorage
// 和 HTTP 缓存，非 GPU 纹理；且在 picrand:// 流式加载中调用会中断请求导致崩溃。
// 此处只回收主进程 native 内存（PSD worker、sharp LRU、external Buffer）。
ipcMain.handle('clear-image-cache', async () => {
  _terminatePsdPoolNow()
  await _clearSharpCache()
  _scheduleGC()
  return true
})
async function prefetchDimensions(sharp: any, paths: string[]) {
  const BATCH = 50
  let done = 0
  console.log('[prefetch] starting %d images in background', paths.length)
  for (let i = 0; i < paths.length; i += BATCH) {
    await new Promise(resolve => setImmediate(resolve))
    const batch = paths.slice(i, i + BATCH)
    for (const p of batch) {
      try {
        const m = await sharp(p).metadata()
        updateImageDimensions(p, m.width || 0, m.height || 0)
        done++
      } catch {}
    }
    if (i % 500 === 0 && i > 0) console.log('[prefetch] progress %d/%d', done, paths.length)
  }
  console.log('[prefetch] done, %d dimensions cached', done)
}

// 后台异步全量生成缩略图
async function prefetchThumbnails(paths: string[], dataDir: string) {
  const sharp = (await import('sharp')).default
  const fse = await import('fs-extra')
  const fsp = await import('fs')
  const { nativeImage } = await import('electron')
  const cacheDir = join(dataDir, 'cache')
  fsp.mkdirSync(cacheDir, { recursive: true })

  let done = 0
  console.log('[prefetch] thumbnails starting %d images', paths.length)
  for (let i = 0; i < paths.length; i++) {
    await new Promise(resolve => setImmediate(resolve))
    const p = paths[i]
    try {
      const ext = extname(p).toLowerCase()
      const hashName = thumbBase(p) + ext
      const outputPath = join(cacheDir, hashName)
      if (await fse.pathExists(outputPath)) { done++; continue }

      if (ext === '.gif') {
        const gifPath = outputPath.replace(/\.gif$/i, '.gif')
        if (!(await fse.pathExists(gifPath))) {
          try { await sharp(p, { animated: true }).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).gif({ colours: 48, dither: 1.0 }).toFile(gifPath); updateThumbnailPath(p, gifPath) } catch {}
        }
      } else {
        const webpPath = outputPath.replace(ext, '.webp')
        if (!(await fse.pathExists(webpPath))) {
          try {
            await sharp(p).toColourspace('srgb').resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 75 }).toFile(webpPath)
            updateThumbnailPath(p, webpPath)
          } catch {
            try {
              const img = nativeImage.createFromPath(p)
              if (!img.isEmpty()) { const resized = img.resize({ width: Math.min(THUMB_WIDTH, img.getSize().width) }); fsp.writeFileSync(webpPath, resized.toPNG()); updateThumbnailPath(p, webpPath) }
            } catch {}
          }
        }
      }
      done++
    } catch {}
    if (i > 0 && i % 200 === 0) console.log('[prefetch] thumbnails %d/%d', done, paths.length)
  }
  console.log('[prefetch] thumbnails done, %d cached', done)
}

// ====== 风格漫游：特征提取（HSV 64 + LBP 64 + 边缘 32 = 160 维） ======
function extractFeatures(rgba: Uint8Array, w: number, h: number): Float32Array {
  const feat = new Float32Array(160)
  const hBins = 32, sBins = 16, vBins = 16, totalHsv = hBins + sBins + vBins
  let i = 0
  // HSV histogram: 32+16+16 = 64 bins
  for (let y = 0; y < h; y += 4) {
    for (let x = 0; x < w; x += 4) {
      const idx = (y * w + x) * 3
      const r = rgba[idx] / 255, g = rgba[idx + 1] / 255, b = rgba[idx + 2] / 255
      const cmax = Math.max(r, g, b), cmin = Math.min(r, g, b), delta = cmax - cmin
      let hh = 0, s = 0
      if (delta > 0.001) {
        if (cmax === r) hh = ((g - b) / delta) % 6
        else if (cmax === g) hh = (b - r) / delta + 2
        else hh = (r - g) / delta + 4
        hh = (hh < 0 ? hh + 6 : hh) / 6
        s = delta / cmax
      }
      feat[Math.floor(hh * hBins)]++
      feat[hBins + Math.floor(s * sBins)]++
      feat[hBins + sBins + Math.floor(cmax * vBins)]++
      i++
    }
  }
  // LBP 64 bins
  const neighbors = [[-1,-1],[-1,0],[-1,1],[0,1],[1,1],[1,0],[1,-1],[0,-1]]
  for (let y = 1; y < h - 1; y += 3) {
    for (let x = 1; x < w - 1; x += 3) {
      const ci = (y * w + x) * 3, cv = rgba[ci] + rgba[ci + 1] + rgba[ci + 2]
      let pat = 0
      for (let n = 0; n < 8; n++) {
        const nx = x + neighbors[n][0], ny = y + neighbors[n][1]
        const ni = (ny * w + nx) * 3, nv = rgba[ni] + rgba[ni + 1] + rgba[ni + 2]
        if (nv > cv) pat |= (1 << n)
      }
      feat[totalHsv + (pat % 64)]++
    }
  }
  // Edge direction: 32 bins (Sobel)
  const edgeOff = totalHsv + 64
  for (let y = 1; y < h - 1; y += 3) {
    for (let x = 1; x < w - 1; x += 3) {
      const gx = rgba[((y * w + x + 1) * 3 + 1)] - rgba[((y * w + x - 1) * 3 + 1)]
      const gy = rgba[(((y + 1) * w + x) * 3 + 1)] - rgba[(((y - 1) * w + x) * 3 + 1)]
      const angle = (Math.atan2(gy, gx) + Math.PI) / (Math.PI * 2)
      feat[edgeOff + Math.floor(angle * 32)]++
    }
  }
  // Normalize all bins
  for (let j = 0; j < 160; j++) {
    const sum = feat[j]
    feat[j] = sum > 0 ? sum / (i || 1) : 0
  }
  return feat
}

// 风格分析用的源图：优先用已缓存的缩略图，免去整张原图解码（实测快约 14 倍）。
// GIF 缩略图是 48 色压缩版，色彩直方图会明显失真，仍回退原图。
function analysisSource(filePath: string, thumbnailPath?: string | null): string {
  if (!thumbnailPath) return filePath
  if (extname(filePath).toLowerCase() === '.gif') return filePath
  const p = resolveStoredPath(thumbnailPath)
  return existsSync(p) ? p : filePath
}

// 解码到 128×128 原始像素。优先走缩略图；缩略图损坏时回退原图，保证与旧行为一致。
async function readAnalysisPixels(sharp: any, filePath: string, thumbnailPath?: string | null) {
  const src = analysisSource(filePath, thumbnailPath)
  try {
    const { data, info } = await sharp(src).resize(128, 128, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    return { data, width: info.width, height: info.height }
  } catch (err) {
    if (src === filePath) throw err
    const resolved = await resolveForSharp(filePath)
    const { data, info } = await sharp(resolved).resize(128, 128, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    return { data, width: info.width, height: info.height }
  }
}

async function prefetchFeatures(sharp: any, paths: string[], thumbs?: Map<string, string>) {
  const BATCH = 20
  let done = 0
  console.log('[prefetch] features starting %d images', paths.length)
  for (let i = 0; i < paths.length; i += BATCH) {
    await new Promise(resolve => setImmediate(resolve))
    const pending: { filePath: string; features: Float32Array }[] = []
    for (const p of paths.slice(i, i + BATCH)) {
      try {
        const { data, width, height } = await readAnalysisPixels(sharp, p, thumbs?.get(p))
        pending.push({ filePath: p, features: extractFeatures(data, width, height) })
        done++
      } catch {}
    }
    if (pending.length) updateFeaturesBatch(pending)
    if (i % 500 === 0 && i > 0) console.log('[prefetch] features %d/%d', done, paths.length)
  }
  console.log('[prefetch] features done, %d cached', done)
}

ipcMain.handle('compute-feature', async (_event, filePath: string) => {
  try {
    const sharp = (await import('sharp')).default
    const { data, width, height } = await readAnalysisPixels(sharp, filePath, getThumbnailPaths([filePath]).get(filePath))
    return Array.from(extractFeatures(data, width, height))
  } catch { return null }
})

// 批量计算特征（优先查 DB 缓存，仅对缺失的调用 sharp）
ipcMain.handle('compute-features-batch', async (_event, paths: string[]) => {
  try {
    const results: { file_path: string; features: number[] | null }[] = []

    // 1. 批量查 DB 已有缓存
    const placeholders = paths.map(() => '?').join(',')
    const cachedRows = getDb().prepare(
      `SELECT file_path, features FROM images WHERE file_path IN (${placeholders}) AND features IS NOT NULL`
    ).all(...paths) as { file_path: string; features: Buffer }[]
    const cached = new Map<string, number[]>()
    for (const row of cachedRows) {
      const arr = new Float32Array(row.features.buffer, row.features.byteOffset, row.features.byteLength / 4)
      cached.set(row.file_path, Array.from(arr))
    }

    // 已缓存的直接返回
    for (const p of paths) {
      if (cached.has(p)) results.push({ file_path: p, features: cached.get(p)! })
    }

    // 2. 仅对缺失的调用 sharp 计算（优先解码缩略图，24 路并发）
    const missing = paths.filter(p => !cached.has(p))
    if (missing.length > 0) {
      const sharp = (await import('sharp')).default
      const thumbs = getThumbnailPaths(missing)
      const lim = 24 // concurrency limit：线程池 12 线程，排 24 个任务可隐藏解码抖动
      const pending: { filePath: string; features: Float32Array }[] = []
      for (let i = 0; i < missing.length; i += lim) {
        const batch = missing.slice(i, i + lim)
        const feats = await Promise.all(batch.map(async (p) => {
          try {
            const { data, width, height } = await readAnalysisPixels(sharp, p, thumbs.get(p))
            const feat = extractFeatures(data, width, height)
            pending.push({ filePath: p, features: feat })
            return { file_path: p, features: Array.from(feat) }
          } catch { return { file_path: p, features: null } }
        }))
        results.push(...feats)
      }
      // 单事务写回 DB 缓存
      if (pending.length) updateFeaturesBatch(pending)
    }

    return results
  } catch { return [] }
})

ipcMain.handle('prefetch-features', async (_event, folderId: number) => {
  const paths = getFeaturesByFolder(folderId).filter(r => !r.features).map(r => r.file_path)
  if (!paths.length) return
  try {
    const sharp = (await import('sharp')).default
    await prefetchFeatures(sharp, paths, getThumbnailPaths(paths))
  } catch {}
})

// 风格漫游：获取全部图片的特征向量
ipcMain.handle('get-all-features', () => {
  return getAllFeatures().map(r => ({
    file_path: r.file_path,
    features: r.features ? Array.from(new Float32Array(r.features.buffer, r.features.byteOffset, r.features.byteLength / 4)) : null
  }))
})

// ====== 色彩索引（色相/饱和度/明度均值，批量计算并持久化） ======
async function _computeColorInfo(filePath: string): Promise<object | null> {
  try {
    const sharp = (await import('sharp')).default
    const resolved = await resolveForSharp(filePath)
    // 强制降到 8-bit sRGB 3 通道，避免 16-bit 图 .raw() 输出每通道 2 字节导致 v 计算 >1 / 错位
    const { data, info } = await sharp(resolved)
      .removeAlpha()
      .resize(128, 128, { fit: 'inside' })
      .toColorspace('srgb')
      .raw({ depth: 'uchar' } as any)
      .toBuffer({ resolveWithObject: true })
    const { width, height } = info
    const count = width * height
    if (!count) return null

    let hueSum = 0, satSum = 0, valSum = 0
    for (let i = 0; i < data.length; i += 3) {
      const r = data[i], g = data[i + 1], b = data[i + 2]
      const max = Math.max(r, g, b), min = Math.min(r, g, b)
      const val = max / 255
      const sat = max === 0 ? 0 : (max - min) / max
      let hue = 0
      if (max !== min) {
        if (max === r) hue = ((g - b) / (max - min) + 6) % 6
        else if (max === g) hue = (b - r) / (max - min) + 2
        else hue = (r - g) / (max - min) + 4
        hue *= 60
      }
      hueSum += hue; satSum += sat; valSum += val
    }

    return {
      h: Math.round(hueSum / count * 10) / 10,
      s: Math.round(satSum / count * 100) / 100,
      v: Math.round(valSum / count * 100) / 100,
    }
  } catch { return null }
}

ipcMain.handle('build-color-index', async (_event, folderId: number, force?: boolean) => {
  let firstError = ''
  try {
    const rows = getColorInfoByFolder(folderId)
    const missing = (force ? rows : rows.filter(r => !r.color_info)).map(r => r.file_path)
    if (force) { try { getDb().prepare(`UPDATE images SET color_info = NULL WHERE folder_id = ?`).run(folderId) } catch {} }
    const total = missing.length
    const sendP = (d: number, t: number) => { try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('color-index-progress', { done: d, total: t }) } catch {} }
    if (total === 0) { sendP(0, 0); return { ok: true, total: 0, done: 0 } }
    sendP(0, total)
    let done = 0
    for (const fp of missing) {
      const info = await _computeColorInfo(fp)
      done++
      if (info) { updateColorInfo(fp, info) }
      else { if (!firstError) firstError = `failed: ${fp.slice(-40)}` }
      if (done % 10 === 0) sendP(done, total)
    }
    sendP(total, total)
    const allOk = (done === total && !firstError)
    return allOk ? { ok: true, total, done } : { ok: false, total, done, error: firstError }
  } catch (err: any) {
    console.error('[build-color-index]', err)
    return { ok: false, total: 0, done: 0, error: String(err?.message || err) }
  }
})

ipcMain.handle('build-color-index-multi', async (_event, folderIds: number[]) => {
  let firstError = ''
  try {
    const ids = Array.isArray(folderIds) ? folderIds.filter((x: number) => x > 0) : []
    if (!ids.length) return { ok: false, total: 0, done: 0, error: 'no folders' }
    const allRows: { file_path: string; color_info: string | null }[] = []
    for (const id of ids) allRows.push(...getColorInfoByFolder(id))
    const missing = allRows.filter(r => !r.color_info).map(r => r.file_path)
    const total = missing.length
    const sendP = (d: number, t: number) => { try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('color-index-progress', { done: d, total: t }) } catch {} }
    if (total === 0) { sendP(0, 0); return { ok: true, total: 0, done: 0 } }
    sendP(0, total)
    let done = 0
    for (const fp of missing) {
      const info = await _computeColorInfo(fp)
      done++
      if (info) { updateColorInfo(fp, info) }
      else { if (!firstError) firstError = `failed: ${fp.slice(-40)}` }
      if (done % 10 === 0) sendP(done, total)
    }
    sendP(total, total)
    const allOk = (done === total && !firstError)
    return allOk ? { ok: true, total, done } : { ok: false, total, done, error: firstError }
  } catch (err: any) {
    return { ok: false, total: 0, done: 0, error: String(err?.message || err) }
  }
})

ipcMain.handle('color-index-status', async (_event, folderId: number) => {
  try { return countColorInfoByFolder(folderId) } catch { return { total: 0, indexed: 0 } }
})

ipcMain.handle('color-index-status-multi', async (_event, folderIds: number[]) => {
  try { return countColorInfoByFolders(Array.isArray(folderIds) ? folderIds : []) } catch { return { total: 0, indexed: 0 } }
})

ipcMain.handle('get-color-info-by-paths', async (_event, paths: string[]) => {
  try { return getColorInfoByPaths(Array.isArray(paths) ? paths : []) } catch { return [] }
})

const OVERSIZE_LIMIT = 50000
const OVERSIZE_TIMEOUT_MS = 8000
function _ensureOversizeWorkerPath(): string {
  return join(__dirname, 'oversize-worker.cjs')
}

async function checkFolderOversize(dir: string): Promise<boolean> {
  const { Worker } = await import('worker_threads')
  let workerPath = await _ensureOversizeWorkerPath()
  if (!workerPath || !require('fs').existsSync(workerPath)) { try { workerPath = await _ensureOversizeWorkerPath() } catch {} }
  if (!workerPath || !require('fs').existsSync(workerPath)) { return false }
  return new Promise<boolean>((resolve) => {
    let done = false
    const finish = (v: boolean, tag: string) => { if (done) return; done = true; try { worker.terminate() } catch {}; clearTimeout(timer); resolve(v) }
    const worker = new Worker(workerPath, { workerData: { dir, limit: OVERSIZE_LIMIT } })
    const timer = setTimeout(() => finish(true, 'timeout'), OVERSIZE_TIMEOUT_MS)
    worker.once('message', (limited: boolean) => finish(!!limited, 'message'))
    worker.once('error', (e: Error) => { finish(true, 'error') })
  })
}
// Returns true = join, false = cancel
let _oversizeResolver: ((v: boolean) => void) | null = null
async function confirmOversizeDialog(): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    _oversizeResolver = resolve
    try { mainWindow?.webContents.send('confirm-oversize') } catch { resolve(false) }
  })
}
ipcMain.on('confirm-oversize-response', (_event, confirmed: boolean) => {
  if (_oversizeResolver) { _oversizeResolver(confirmed); _oversizeResolver = null }
})

function _ensureScanWorkerPath(): string {
  return join(__dirname, 'scan-worker.cjs')
}

async function _scanFolderWorker(dir: string, opts?: { onWorker?: (w: any) => void }): Promise<FileRecord[] | null> {
  try {
    const { Worker } = await import('worker_threads')
    const wp = await _ensureScanWorkerPath()
    if (!wp || !require('fs').existsSync(wp)) return null
    return new Promise((resolve) => {
      let done = false
      const finish = (v: any) => { if (done) return; done = true; try { worker.terminate() } catch {}; clearTimeout(timer); resolve(v) }
      const worker = new Worker(wp, { workerData: { dir } })
      if (opts?.onWorker) opts.onWorker(worker)
      const timer = setTimeout(() => finish(null), 120000)
      worker.once('message', (r: any) => finish(r))
      worker.once('error', () => finish(null))
      worker.once('exit', () => finish(null))  // 外部 terminate() 杀 worker 时不触发 message/error，靠 exit 兜底
    })
  } catch { return null }
}

ipcMain.handle('scan-folder', async (_event, folderPath: string, sortMode?: string, forceShuffle?: boolean, hueOrigin?: number) => {
  _scanGen++
  const myGen = _scanGen
  if (_activeScanWorker) {
    try { _activeScanWorker.terminate() } catch {}
    _activeScanWorker = null
  }
  const _stale = (): boolean => _scanGen !== myGen
  let _sharp: any

  try {
    	const _tTotal = Date.now()
	const scanResult = await _scanFolderWorker(folderPath, { onWorker: (w: any) => { _activeScanWorker = w } })
    if (_stale()) { console.log('[scan] aborted after walk:', folderPath.slice(0, 80)); return { error: true, message: 'Scan superseded' } }
    _activeScanWorker = null
    if (!scanResult) return { error: true, message: '无法读取下载文件夹，请检查目录是否可用。' }
    const folderId = getOrCreateFolder(folderPath)
    const allImages = scanResult.map(asImage)
    const _tSaveAll = Date.now()
    const {added} = reconcile(folderId, allImages)
    invalidateStatsCache(folderId)
	const _tSaveAllMs = Date.now() - _tSaveAll
	const _tSyncRestoreMs = 0

    
    // 快速读取前300张尺寸（首屏足够），剩余后台异步补读
    // 每 20 张检查一次世代，切换文件夹后快速中止
    if (_stale()) { console.log('[scan] aborted before dim read:', folderPath.slice(0, 80)); return { error: true, message: 'Scan superseded' } }
    const DIM_FIRST_BATCH = 300
    try {
      const firstBatch = allImages.slice(0, DIM_FIRST_BATCH)
      // 增量模式下 kept 行尺寸已在 DB，只对 added（新文件，DB 里 width=0）读尺寸
      const addedPathSet = new Set(added.map((a: any) => a.file_path))
      // #1 并发池读尺寸（8 并发），保留每 20 张的世代检查
      _sharp = (await import('sharp')).default
      let _dimCheck = 0
      let cursor = 0
      const _runOne = async (img: any) => {
        if (_stale()) return
        try { const d = await readImageDimensions(img.file_path, _sharp); if (d) updateImageDimensions(img.file_path, d.width, d.height) } catch {}
      }
      const CONCURRENCY = 3
      const workers: Promise<void>[] = []
      for (let w = 0; w < CONCURRENCY; w++) {
        workers.push((async () => {
          while (true) {
            const myIdx = cursor++
            if (myIdx >= firstBatch.length) break
            if (++_dimCheck % 20 === 0 && _stale()) { console.log('[scan] aborted during dim read:', folderPath.slice(0, 80)); return }
            if (!addedPathSet.has(firstBatch[myIdx].file_path)) continue  // kept 行尺寸已在 DB，跳过
            await _runOne(firstBatch[myIdx])
          }
        })())
      }
      await Promise.all(workers)
      if (_stale()) { console.log('[scan] aborted during dim read:', folderPath.slice(0, 80)); return { error: true, message: 'Scan superseded' } }
      const remaining = allImages.slice(DIM_FIRST_BATCH)
      // 后台异步补读剩余尺寸（也检查世代，切换后提前退出）
      // addedPathSet 过滤与首屏 300 张一致：kept 行尺寸已在 DB，只读本次新增（width=0）的行，
      // 否则每次打开文件夹都全量重读几万张文件头 + 重写几万次 DB（纯空转，白占 CPU/磁盘/内存）
      if (remaining.length > 0) {
        const bgGen = myGen
        const bgPromise = (async () => {
          let _bgCheck = 0
          for (const img of remaining) {
            if (++_bgCheck % 10 === 0 && _scanGen !== bgGen) return
            if (!addedPathSet.has(img.file_path)) continue
            try { const d = await readImageDimensions(img.file_path); if (d) updateImageDimensions(img.file_path, d.width, d.height) } catch {}
          }
        })()
        pendingDimReads.set(folderId, bgPromise)
        bgPromise.then(() => pendingDimReads.delete(folderId))
      }
    } catch {}

    // 尺寸排序模式：分页直接走 SQL ORDER BY width*height，不读 sort_order，
    // 首屏 300 张尺寸已在前面同步读好，无需等后台补读完整文件夹全部尺寸。
    // 跳过 await Promise.all + recomputeSortOrder，否则大文件夹要等数秒~十几秒才返回。
    const finalSortMode = sortMode || 'random'
    const _isDimSort = finalSortMode === 'dim-asc' || finalSortMode === 'dim-desc'

		// scan-folder 删旧记录重新插入，旧 _randomBackup 中的 id 已失效；revisit 时不强制洗牌
		// 增量同步：kept 行保留原有 sort_order，added 行初始 sort_order 为索引号（与 allImages 遍历顺序一致）。
		// 只有排序模式变更或强制洗牌时，才全量重排（同步事务逐行 UPDATE，大文件夹耗时 2-5s 阻塞主线程）。
		if (_stale()) { console.log('[scan] aborted before recompute sort:', folderPath.slice(0, 80)); return { error: true, message: 'Scan superseded' } }
		if (!_isDimSort) {
			const prevSort = getFolderStoredSortMode(folderId)
			const needsFullRecompute = forceShuffle || prevSort !== finalSortMode || (prevSort === 'random' && finalSortMode === 'random' && added.length > 0)
			if (needsFullRecompute) {
				recomputeSortOrder(folderId, finalSortMode, forceShuffle ?? true, hueOrigin ?? 0)
			} else if (added.length > 0) {
				// 保留行 sort_order 不变，仅给新行分配递增的 sort_order（追加到已有最高 sort_order 之后）
				const maxSo = (getDb().prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM images WHERE folder_id = ?').get(folderId) as any)?.m ?? -1
				const upd = getDb().prepare('UPDATE images SET sort_order = ? WHERE file_path = ?')
				for (let ai = 0; ai < added.length; ai++) { upd.run(maxSo + 1 + ai, added[ai].file_path) }
				console.log('[scan] assign sort_order to %d new images (skip full recompute)', added.length)
			}
		}
		invalidateStatsCache(folderId)

		// 增量模式下 kept 行的 is_favorite 已在 DB 行里，firstPage 查询直接带出，无需 favSet 覆盖
		const firstPage = getImagesPage(folderId, 0, 100, finalSortMode)

		// 补读首屏尺寸 + 发现已有缩略图（每 20 张检查世代）
		let _fpCheck = 0
		for (const img of firstPage) {
			if (!img.thumbnail_path) img.thumbnail_path = discoverThumbnailPath(img.file_path)
		}
		// 首屏缺尺寸的图片并发补读（8 并发）-- kept 行尺寸已在 DB，只有 added 行 width=0 需补读
		const _needDim = firstPage.filter((img: any) => !img.width || !img.height)
		let _fpCursor = 0
		const _fpRun = async (ent: any) => {
			if (_stale()) return
			try { const d = await readImageDimensions(ent.file_path, _sharp); if (d) { ent.width = d.width; ent.height = d.height } } catch {}
		}
		const _fpWorkers: Promise<void>[] = []
		for (let w = 0; w < 8 && w < _needDim.length; w++) {
			_fpWorkers.push((async () => {
				while (true) {
					if (_stale()) { console.log('[scan] aborted during first-page dim:', folderPath.slice(0, 80)); return }
					const myIdx = _fpCursor++
					if (myIdx >= _needDim.length) break
					if (++_fpCheck % 20 === 0 && _stale()) { console.log('[scan] aborted during first-page dim:', folderPath.slice(0, 80)); return }
					await _fpRun(_needDim[myIdx])
				}
			})())
		}
		await Promise.all(_fpWorkers)
		if (_stale()) { console.log('[scan] aborted during first-page dim:', folderPath.slice(0, 80)); return { error: true, message: 'Scan superseded' } }

    // 若文件夹尚无封面，锁定第一张图片为封面
    if (!getFolderStoredCover(folderId) && allImages.length > 0) {
      updateFolderCover(folderId, allImages[0].file_path)
    }

    // timing logged to scan-timing.log only when PRISM_DEBUG_PERF=1
    if (DEBUG_PERF) {
      const _tTotalMs = Date.now() - _tTotal
      appendBoundedLog(path.join(dataDir, 'scan-timing.log'), '[' + new Date().toISOString() + '] folder=' + folderPath + ' save=' + _tSaveAllMs + 'ms restore_sync=' + _tSyncRestoreMs + 'ms total=' + _tTotalMs + 'ms' + os.EOL)
    }
    console.log('[scan] returning firstPage=%d total=%d (bg prefetch queued for %d)', firstPage.length, allImages.length, Math.max(0, allImages.length - 100))
    return { images: firstPage, total: allImages.length, folderId }
  } catch (err: any) {
    if (_stale()) { console.log('[scan] aborted (superseded):', folderPath.slice(0, 80)); return { error: true, message: 'Scan superseded' } }
    console.error('scan-folder:', err)
    return { error: true, message: err?.message || '路径无法访问或权限不足' }
  }
})

// 快照增量同步：轻量 walk+diff 代替完整 scan-folder，用于文件夹记忆切回时后台校验。
// 不做 _bgRestore / recomputeSortOrder / readImageDimensions —— 仅 diff 增减并推 sync-db。
// 
// 世代安全：与 scan-folder 共享 _scanGen 和 _activeScanWorker，新 scan-folder/sync-folder-snapshot
// 会终止前一个 worker 并递增世代，旧 walk 完成后检测到世代变化则跳过 DB 写入。
ipcMain.handle('sync-folder-snapshot', async (_event, folderPath: string) => {
  try {
    // 递增世代 + 终止上一个 worker（与 scan-folder 共享取消机制）
    _scanGen++
    const myGen = _scanGen
    const _stale = (): boolean => _scanGen !== myGen
    if (_activeScanWorker) {
      try { _activeScanWorker.terminate() } catch {}
      _activeScanWorker = null
    }

    const walkResult = await _scanFolderWorker(folderPath, { onWorker: (w: any) => { _activeScanWorker = w } })
    if (_stale()) return { ok: false }
    _activeScanWorker = null
    if (!walkResult) return { ok: false }

    const folderId = getOrCreateFolder(folderPath)
    const changes = reconcile(folderId, walkResult.map(asImage))
    notifyChanges(folderId, changes)
    return {ok:true, added:changes.added.length, removed:changes.removed.length}
  } catch (e: any) {
    console.error('[sync-folder-snapshot] error:', e?.message || e)
    return { ok: false }
  }
})

ipcMain.handle('get-images-page', async (_event, folderId: number, offset: number, limit: number, sortMode?: string) => {
  console.log('[db] get-images-page folderId=%d offset=%d limit=%d', folderId, offset, limit)
  const page = getImagesPage(folderId, offset, limit, sortMode)
  console.log('[db] get-images-page returned %d rows', page?.length || 0)
  // 校验缩略图和原始文件（不受 sharp 加载失败影响）
  const valid: typeof page = []
  for (const img of page) {
    // 缩略图不存在 → 尝试从缓存目录发现已有文件
    if (img.thumbnail_path && !existsSync(img.thumbnail_path)) {
      img.thumbnail_path = ''
    }
    if (!img.thumbnail_path) {
      img.thumbnail_path = discoverThumbnailPath(img.file_path)
    }
    // 原始文件也不存在 → 从 DB 删除，永不返回
    if (!existsSync(img.file_path)) {
      deleteImageByPath(img.file_path)
      continue // 跳过这条记录
    }
    valid.push(img)
  }
  // 再补读尺寸（失败不影响返回）：8 路并发 + 独立轻量 metadata 通道，
  // 不再串行等大图 metadata，避免排在后面的图拿不到尺寸走 0.75 兜底比例
  try {
    const needDim = valid.filter(img => !img.width || !img.height)
    let cursor = 0
    const runOne = async () => {
      while (true) {
        const i = cursor++
        if (i >= needDim.length) break
        const img = needDim[i]
        try {
          const d = await readImageDimensions(img.file_path)
          if (d) { img.width = d.width; img.height = d.height; updateImageDimensions(img.file_path, d.width, d.height) }
        } catch {}
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, needDim.length) }, () => runOne()))
  } catch {}
  return valid
})

ipcMain.handle('get-images-count', (_event, folderId: number) => {
  return getImagesCount(folderId)
})

ipcMain.handle('search-images', async (_event, folderId: number, query: string, offset: number, limit: number) => {
  if (!query.trim()) return []
  const rows = searchImages(folderId, query.trim(), offset, limit)
  const fse = await import('fs-extra')
  const valid = []
  for (const img of rows) {
    const exists = await fse.pathExists(img.file_path).catch(() => false)
    if (!exists) continue
    if (!img.thumbnail_path) {
      img.thumbnail_path = discoverThumbnailPath(img.file_path)
    }
    valid.push(img)
  }
  // 补读尺寸：8 路并发 + 独立轻量 metadata 通道（与翻页一致）
  try {
    const needDim = valid.filter((img: any) => !img.width || !img.height)
    let cursor = 0
    const runOne = async () => {
      while (true) {
        const i = cursor++
        if (i >= needDim.length) break
        const img = needDim[i]
        try {
          const d = await readImageDimensions(img.file_path)
          if (d) { img.width = d.width; img.height = d.height; updateImageDimensions(img.file_path, d.width, d.height) }
        } catch {}
      }
    }
    await Promise.all(Array.from({ length: Math.min(8, needDim.length) }, () => runOne()))
  } catch {}
  return valid
})

ipcMain.handle('search-images-count', (_event, folderId: number, query: string) => {
  return searchImagesCount(folderId, query.trim())
})

// 描述搜索
ipcMain.handle('search-by-description', async (_event, folderId: number, query: string, offset: number, limit: number) => {
  if (!query.trim()) return []
  const rows = searchByDescription(folderId, query.trim(), offset, limit)
  const fse = await import('fs-extra')
  const valid = []
  for (const img of rows) {
    const exists = await fse.pathExists(img.file_path).catch(() => false)
    if (!exists) continue
    if (!img.thumbnail_path) {
      img.thumbnail_path = discoverThumbnailPath(img.file_path)
    }
    valid.push(img)
  }
  try {
    for (const img of valid) {
      if (!img.width || !img.height) {
        try {
          const d = await readImageDimensions(img.file_path)
          if (d) { img.width = d.width; img.height = d.height; updateImageDimensions(img.file_path, d.width, d.height) }
        } catch {}
      }
    }
  } catch {}
  return valid
})

ipcMain.handle('search-by-description-count', (_event, folderId: number, query: string) => {
  return searchByDescriptionCount(folderId, query.trim())
})

// 评分搜索
ipcMain.handle('search-by-rating', async (_event, folderId: number, ratings: number[], offset: number, limit: number) => {
  const rows = searchByRating(folderId, ratings, offset, limit)
  const fse = await import('fs-extra')
  const valid = []
  for (const img of rows) {
    const exists = await fse.pathExists(img.file_path).catch(() => false)
    if (!exists) continue
    if (!img.thumbnail_path) {
      img.thumbnail_path = discoverThumbnailPath(img.file_path)
    }
    valid.push(img)
  }
  // 补读尺寸：评分搜索可能返回 width/height=0 的图，补齐避免瀑布流显示 4:3
  try { await _fillRowsDims(valid) } catch {}
  return valid
})

ipcMain.handle('search-by-rating-count', (_event, folderId: number, ratings: number[]) => {
  return searchByRatingCount(folderId, ratings)
})

// 宽高比搜索
ipcMain.handle('search-by-aspect-ratio', async (_event, folderId: number, ratioW: number, ratioH: number, tolerance: number, offset: number, limit: number) => {
  const rows = searchByAspectRatio(folderId, ratioW, ratioH, tolerance, offset, limit)
  const fse = await import('fs-extra')
  const valid = []
  for (const img of rows) {
    const exists = await fse.pathExists(img.file_path).catch(() => false)
    if (!exists) continue
    if (!img.thumbnail_path) {
      img.thumbnail_path = discoverThumbnailPath(img.file_path)
    }
    valid.push(img)
  }
  return valid
})

ipcMain.handle('search-by-aspect-ratio-count', (_event, folderId: number, ratioW: number, ratioH: number, tolerance: number) => {
  return searchByAspectRatioCount(folderId, ratioW, ratioH, tolerance)
})

// 多文件夹搜索统一后处理：过滤已消失文件、补缩略图路径、按需补尺寸。
async function _prepareMultiSearchRows(rows: any[], fillDims = true): Promise<any[]> {
  const fse = await import('fs-extra')
  const valid = []
  for (const img of rows) {
    const exists = await fse.pathExists(img.file_path).catch(() => false)
    if (!exists) continue
    if (!img.thumbnail_path) img.thumbnail_path = discoverThumbnailPath(img.file_path)
    valid.push(img)
  }
  if (fillDims) { try { await _fillRowsDims(valid) } catch {} }
  return valid
}

ipcMain.handle('search-images-multi', async (_event, folderIds: number[], query: string, offset: number, limit: number, sortMode?: string) => {
  if (!query.trim()) return []
  return _prepareMultiSearchRows(searchImagesMulti(folderIds, query.trim(), offset, limit, sortMode), true)
})
ipcMain.handle('search-images-count-multi', (_event, folderIds: number[], query: string) => {
  return searchImagesCountMulti(folderIds, query.trim())
})

ipcMain.handle('search-by-description-multi', async (_event, folderIds: number[], query: string, offset: number, limit: number, sortMode?: string) => {
  if (!query.trim()) return []
  return _prepareMultiSearchRows(searchByDescriptionMulti(folderIds, query.trim(), offset, limit, sortMode), true)
})
ipcMain.handle('search-by-description-count-multi', (_event, folderIds: number[], query: string) => {
  return searchByDescriptionCountMulti(folderIds, query.trim())
})

ipcMain.handle('search-by-rating-multi', async (_event, folderIds: number[], ratings: number[], offset: number, limit: number, sortMode?: string) => {
  return _prepareMultiSearchRows(searchByRatingMulti(folderIds, ratings, offset, limit, sortMode), true)
})
ipcMain.handle('search-by-rating-count-multi', (_event, folderIds: number[], ratings: number[]) => {
  return searchByRatingCountMulti(folderIds, ratings)
})

ipcMain.handle('search-by-aspect-ratio-multi', async (_event, folderIds: number[], ratioW: number, ratioH: number, tolerance: number, offset: number, limit: number, sortMode?: string) => {
  return _prepareMultiSearchRows(searchByAspectRatioMulti(folderIds, ratioW, ratioH, tolerance, offset, limit, sortMode), false)
})
ipcMain.handle('search-by-aspect-ratio-count-multi', (_event, folderIds: number[], ratioW: number, ratioH: number, tolerance: number) => {
  return searchByAspectRatioCountMulti(folderIds, ratioW, ratioH, tolerance)
})

// 印象色搜索：按图片平均色 HSV 距离过滤，保持当前排序顺序。
// tolerance 为归一化色差阈值（0..1），由渲染层把用户输入的差值换算后传入。
ipcMain.handle('search-by-color', async (_event, folderIds: number[], target: { h: number; s: number; v: number }, tolerance: number, offset: number, limit: number, sortMode?: string, useHue = true, useSat = true, useValue = true) => {
  const ids = Array.isArray(folderIds) ? folderIds.filter((x: number) => x > 0) : []
  const t = target && typeof target === 'object'
    ? { h: Number(target.h) || 0, s: Number(target.s) || 0, v: Number(target.v) || 0 }
    : { h: 0, s: 0, v: 0 }
  const tol = Math.max(0, Math.min(1, Number(tolerance) || 0))
  const off = Math.max(0, Number(offset) || 0)
  const lim = Math.max(1, Math.min(1000, Number(limit) || 100))
  const { rows, total } = searchByColor(ids, t, tol, off, lim, sortMode, useHue, useSat, useValue)
  for (const img of rows) {
    img.is_favorite = img.is_favorite || 0
    if (!img.thumbnail_path) img.thumbnail_path = discoverThumbnailPath(img.file_path)
  }
  return { rows, total }
})

// 多文件夹分页
ipcMain.handle('get-images-page-multi', async (_event, folderIds: number[], offset: number, limit: number, sortMode?: string) => {
  const page = getImagesPageMulti(folderIds, offset, limit, sortMode)
  const result = page.map((r: any) => {
    const img = { ...r, is_favorite: r.is_favorite || 0 }
    // 发现缓存中已有的缩略图
    if (!img.thumbnail_path) {
      img.thumbnail_path = discoverThumbnailPath(img.file_path)
    } else if (!existsSync(img.thumbnail_path)) {
      img.thumbnail_path = ''
      img.thumbnail_path = discoverThumbnailPath(img.file_path)
    }
    // 原始文件不存在 → 从 DB 删除
    if (!existsSync(img.file_path)) {
      deleteImageByPath(img.file_path)
      return null
    }
    return img
  }).filter(Boolean) as any[]
  // 补读尺寸
  try {
    for (const img of result) {
      if (!img.width || !img.height) {
        try {
          const d = await readImageDimensions(img.file_path)
          if (d) { img.width = d.width; img.height = d.height; updateImageDimensions(img.file_path, d.width, d.height) }
        } catch {}
      }
    }
  } catch {}
  return result
})
ipcMain.handle('get-images-count-multi', (_event, folderIds: number[]) => {
  return getImagesCountMulti(folderIds)
})

// 风格漫游：获取文件夹内全部图片 ID+路径（一次 IPC，渲染进程自己洗牌）
ipcMain.handle('get-all-image-ids', (_event, folderId: number) => {
  return getAllImageIds(folderId)
})

// 风格漫游：按主键 ID 批量查图片行
ipcMain.handle('get-images-by-ids', (_event, ids: number[]) => {
  return getImagesByIds(ids)
})

// 风格漫游：从 DB 随机抽样（第一批秒出用，自动补全缺失的尺寸）
ipcMain.handle('get-random-sample', async (_event, folderId: number | number[], excludePath: string, count: number) => {
  const rows = Array.isArray(folderId)
    ? getRandomSampleMulti(folderId, excludePath, count)
    : getRandomSample(folderId, excludePath, count)
  // 补全 width/height（DB 中可能为 0，导致画廊渲染为方形）
  const needDim = rows.filter((r: any) => !r.width || !r.height)
  if (needDim.length > 0) {
    try {
      const sharp = (await import('sharp')).default
      const lim = 16
      for (let i = 0; i < needDim.length; i += lim) {
        await Promise.all(needDim.slice(i, i + lim).map(async (r: any) => {
          try {
            const m = await sharp(r.file_path).metadata()
            r.width = m.width || 0; r.height = m.height || 0
            updateImageDimensions(r.file_path, r.width, r.height)
          } catch {}
        }))
      }
    } catch {}
  }
  return rows
})

ipcMain.handle('set-titlebar-theme', (_event, isLight: boolean) => {
  if (!mainWindow) return
  try {
    mainWindow.setTitleBarOverlay({
      color: isLight ? '#fafafa' : '#161626',
      symbolColor: isLight ? '#555a64' : '#aaaaaa',
      height: 48
    })
  } catch {}
})

ipcMain.handle('generate-thumbnail', async (_event, sourcePath: string) => {
  const sharp = (await import('sharp')).default
  const fse = await import('fs-extra')
  const { nativeImage } = await import('electron')
  const ext = extname(sourcePath).toLowerCase()
  const hashName = thumbBase(sourcePath) + ext
  const outputPath = join(cacheDir, hashName)

  async function fallback(dest: string): Promise<{ w: number; h: number } | null> {
    try {
      const img = nativeImage.createFromPath(sourcePath)
      if (img.isEmpty()) return null
      const size = img.getSize()
      const resized = img.resize({ width: Math.min(THUMB_WIDTH, img.getSize().width) })
      const buf = resized.toJPEG(75)
      await fse.writeFile(dest, buf as any)
      return { w: size.width, h: size.height }
    } catch { return null }
  }

  if (ext === '.gif') {
    if (await fse.pathExists(outputPath)) {
      let origW = 0, origH = 0
      try { const m = await sharp(sourcePath).metadata(); origW = m.width || 0; origH = m.height || 0 } catch {}
      return { thumbnail_path: outputPath, width: origW, height: origH }
    }
    try {
      let origW = 0, origH = 0
      try { const m = await sharp(sourcePath).metadata(); origW = m.width || 0; origH = m.height || 0 } catch {}
      await sharp(sourcePath, { animated: true }).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).gif({ colours: 48, dither: 1.0 }).toFile(outputPath)
      return { thumbnail_path: outputPath, width: origW, height: origH }
    } catch (e: any) {
      console.error('[thumbnail:single] sharp gif failed, trying fallback:', basename(sourcePath), e?.message || e)
      logError(`[single-gif] ${basename(sourcePath)} - sharp failed: ${e?.message || e}`)
      const fb = await fallback(outputPath)
      if (fb) return { thumbnail_path: outputPath, width: fb.w, height: fb.h }
      logError(`[single-gif] ${basename(sourcePath)} - fallback also failed`)
      throw e
    }
  }
  if (ext === '.psd') {
    const pngPath = await ensurePsdPng(sourcePath)
    const webpPath = outputPath.replace(ext, '.webp')
    if (await fse.pathExists(webpPath)) {
      try { const m = await sharp(pngPath).metadata(); return { thumbnail_path: webpPath, width: m.width || 0, height: m.height || 0 } } catch { return { thumbnail_path: webpPath } }
    }
    try {
      let origW = 0, origH = 0
      try { const m = await sharp(pngPath).metadata(); origW = m.width || 0; origH = m.height || 0 } catch {}
      await sharp(pngPath).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 75 }).toFile(webpPath)
      return { thumbnail_path: webpPath, width: origW, height: origH }
    } catch (e: any) {
      logError(`[single-psd] ${basename(sourcePath)} - convert failed: ${e?.message || e}`)
      const fb = await fallback(webpPath)
      if (fb) return { thumbnail_path: webpPath, width: fb.w, height: fb.h }
      throw e
    }
  }
  const webpPath = outputPath.replace(ext, '.webp')
  if (await fse.pathExists(webpPath)) {
    try { const m = await sharp(sourcePath).metadata(); return { thumbnail_path: webpPath, width: m.width || 0, height: m.height || 0 } } catch { return { thumbnail_path: webpPath } }
  }
  try {
    let origW = 0, origH = 0
    try { const m = await sharp(sourcePath).metadata(); origW = m.width || 0; origH = m.height || 0 } catch {}
    await sharp(sourcePath).toColourspace('srgb').resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 75 }).toFile(webpPath)
    return { thumbnail_path: webpPath, width: origW, height: origH }
  } catch (e: any) {
    console.error('[thumbnail:single] sharp failed, trying fallback:', basename(sourcePath), e?.message || e)
    logError(`[single-webp] ${basename(sourcePath)} - sharp failed: ${e?.message || e}`)
    const jpgPath = webpPath.replace(/\.webp$/, '.jpg')
    const fb = await fallback(jpgPath)
    if (fb) return { thumbnail_path: jpgPath, width: fb.w, height: fb.h }
    logError(`[single-webp] ${basename(sourcePath)} - fallback also failed`)
    throw e
  }
})

// ==== 独立子进程批量缩略图（native 内存用完即还） ====
// 主进程内联 sharp 解码普通静态图会留下 libvips native 缓冲驻留 RSS（不归还 OS）。
// 改为 spawn 独立 Node 子进程（Electron 二进制 + ELECTRON_RUN_AS_NODE）批量解码，
// 子进程 exit(0) 时 OS 强制回收其全部物理内存。失败返回 null，调用方回退主进程内联解码。
function _ensureThumbWorkerPath(): string {
  return join(__dirname, 'thumb-worker-v2.cjs')
}

// 批量静态图解码交独立子进程：主进程内联 sharp 会留下 libvips native 驻留 RSS（不归还 OS）。
// spawn 独立 Node 子进程（ELECTRON_RUN_AS_NODE）批量解码，exit(0) 时 OS 强制回收全部物理内存。
// 失败返回 null，调用方回退主进程内联解码。worker 脚本一次性输出 JSON 数组。
async function _generateThumbsInChild(tasks: { file_path: string; input: string; output: string; format?: 'webp' | 'jpg'; quality?: number; noResize?: boolean }[]): Promise<{ ok: boolean; file_path: string; thumbnail_path?: string; width?: number; height?: number; error?: string }[] | null> {
  try {
    const workerPath = await _ensureThumbWorkerPath()
    const { spawn } = await import('child_process')
    const os = await import('os')
    const taskFile = join(os.tmpdir(), 'picrand-thumbs-' + randomUUID() + '.json')
    writeFileSync(taskFile, JSON.stringify(tasks.map(task => ({ ...task, thumbWidth: THUMB_WIDTH }))))
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [workerPath, taskFile], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
      let out = '', err = ''
      child.stdout.on('data', (d: any) => { out += d })
      child.stderr.on('data', (d: any) => { err += d })
      child.on('error', (e: any) => reject(e))
      child.on('exit', (code: number) => { code === 0 ? resolve(out) : reject(new Error('thumb-worker exit ' + code + (err ? ' | ' + err.slice(0, 500) : ''))) })
    })
    try { unlinkSync(taskFile) } catch {}
    const parsed = JSON.parse(stdout)
    return Array.isArray(parsed) ? parsed : null
  } catch (e: any) {
    console.error('[thumb-worker] batch failed:', e?.message || e)
    return null
  }
}

// 批量生成缩略图（返回原图尺寸）
ipcMain.handle('generate-thumbnails-batch', async (_event, filePaths: string[]) => {
  const sharp = (await import('sharp')).default
  const fse = await import('fs-extra')
  const { nativeImage } = await import('electron')
  const results: { file_path: string; thumbnail_path: string; width?: number; height?: number }[] = []
  const errors: string[] = []

  // 兜底：用 Electron nativeImage 生成缩略图（处理 sharp 不支持的格式如 CMYK JPEG）
  async function fallbackThumb(fp: string, dest: string): Promise<{ w: number; h: number } | null> {
    try {
      const img = nativeImage.createFromPath(fp)
      if (img.isEmpty()) return null
      const size = img.getSize()
      const resized = img.resize({ width: Math.min(THUMB_WIDTH, img.getSize().width) })
      const buf = resized.toJPEG(75)
      await fse.writeFile(dest, buf as any)
      return { w: size.width, h: size.height }
    } catch { return null }
  }

  // 静态图（jpg/png/bmp/webp/tiff/heic/avif 等）：收集后一次性交独立子进程解码，用完即还 native 内存
  const childTasks: { file_path: string; input: string; output: string }[] = []

  for (const fp of filePaths) {
    await _thumbAcquire()
    try {
      const ext = extname(fp).toLowerCase()
      const hashName = thumbBase(fp) + ext
      const tp = join(cacheDir, hashName)
      let origW = 0, origH = 0
      if (ext === '.gif') {
        if (!(await fse.pathExists(tp))) {
          try { await sharp(fp, { animated: true }).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).gif({ colours: 48, dither: 1.0 }).toFile(tp); results.push({ file_path: fp, thumbnail_path: tp, width: origW, height: origH }) }
          catch (e: any) {
            // GIF fallback
            logError(`[batch-gif] ${basename(fp)} - sharp failed: ${e?.message || e}`)
            const fb = await fallbackThumb(fp, tp)
            if (fb) { origW = fb.w; origH = fb.h; results.push({ file_path: fp, thumbnail_path: tp, width: origW, height: origH }) }
            else {
              logError(`[batch-gif] ${basename(fp)} - fallback also failed`)
              console.error('[thumbnail] gif+fallback failed:', basename(fp), e?.message || e);
              errors.push(basename(fp));
              results.push({ file_path: fp, thumbnail_path: '' })
            }
          }
        } else { results.push({ file_path: fp, thumbnail_path: tp, width: origW, height: origH }) }
        continue
      }
      if (ext === '.psd') {
        const wp = tp.replace(ext, '.webp')
        if (await fse.pathExists(wp)) {
          results.push({ file_path: fp, thumbnail_path: wp, width: origW, height: origH })
          continue
        }
        try {
          const pngPath = await ensurePsdPng(fp)
          const m = await sharp(pngPath).metadata()
          origW = m.width || 0; origH = m.height || 0
          await sharp(pngPath).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 75 }).toFile(wp)
          results.push({ file_path: fp, thumbnail_path: wp, width: origW, height: origH })
          updateImageDimensions(fp, origW, origH)
        } catch (e: any) {
          logError(`[batch-psd] ${basename(fp)} - convert failed: ${e?.message || e}`)
          const fb = await fallbackThumb(fp, wp)
          if (fb) { origW = fb.w; origH = fb.h; results.push({ file_path: fp, thumbnail_path: wp, width: origW, height: origH }) }
          else {
            errors.push(basename(fp))
            results.push({ file_path: fp, thumbnail_path: '' })
          }
        }
        continue
      }
      // 静态图：收集进子进程批次
      const wp = tp.replace(ext, '.webp')
      if (!(await fse.pathExists(wp))) {
        childTasks.push({ file_path: fp, input: fp, output: wp })
      } else {
        results.push({ file_path: fp, thumbnail_path: wp, width: origW, height: origH })
      }
    } finally { _thumbRelease() }
  }

  // 静态图一次性交子进程批解码（native 内存用完即还）
  if (childTasks.length > 0) {
    const childRes = await _generateThumbsInChild(childTasks)
    if (childRes) {
      for (const cr of childRes) {
        if (cr.ok && cr.thumbnail_path) {
          results.push({ file_path: cr.file_path, thumbnail_path: cr.thumbnail_path, width: cr.width || 0, height: cr.height || 0 })
        } else {
          // 子进程失败 → 回退主进程内联 + nativeImage 兜底
          const fp = cr.file_path
          const ext = extname(fp).toLowerCase()
          const wp = join(cacheDir, thumbBase(fp) + '.webp')
          try {
            const m = await sharp(fp).metadata()
            await sharp(fp).toColourspace('srgb').resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 75 }).toFile(wp)
            results.push({ file_path: fp, thumbnail_path: wp, width: m.width || 0, height: m.height || 0 })
          } catch (e: any) {
            logError(`[batch-webp] ${basename(fp)} - sharp failed: ${e?.message || e}`)
            const jpgPath = wp.replace(/\.webp$/, '.jpg')
            const fb = await fallbackThumb(fp, jpgPath)
            if (fb) { results.push({ file_path: fp, thumbnail_path: jpgPath, width: fb.w, height: fb.h }) }
            else {
              logError(`[batch-webp] ${basename(fp)} - fallback also failed`)
              errors.push(basename(fp));
              results.push({ file_path: fp, thumbnail_path: '' })
            }
          }
        }
      }
    } else {
      // 整个子进程调用失败（异常/超时）：全部回退主进程内联
      for (const t of childTasks) {
        const fp = t.file_path
        try {
          const m = await sharp(fp).metadata()
          await sharp(fp).toColourspace('srgb').resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 75 }).toFile(t.output)
          results.push({ file_path: fp, thumbnail_path: t.output, width: m.width || 0, height: m.height || 0 })
        } catch (e: any) {
          const jpgPath = t.output.replace(/\.webp$/, '.jpg')
          const fb = await fallbackThumb(fp, jpgPath)
          if (fb) { results.push({ file_path: fp, thumbnail_path: jpgPath, width: fb.w, height: fb.h }) }
          else { errors.push(basename(fp)); results.push({ file_path: fp, thumbnail_path: '' }) }
        }
      }
    }
  }
  return { results, errors }
})

ipcMain.handle('db-init-folder', (_event, folderPath: string) => getOrCreateFolder(folderPath))
ipcMain.handle('db-insert-image', (_event, image: any) => { insertImage(image.folderId, image.filePath, image.fileName, image.fileSize, image.modifyTime, image.width, image.height, image.thumbnailPath) })
ipcMain.handle('db-delete-image', (_event, filePath: string) => { deleteImageByPath(filePath) })

ipcMain.handle('db-get-images-by-folder', (_event, folderId: number) => getImagesByFolder(folderId))
ipcMain.handle('update-image-dimensions', (_event, filePath: string, width: number, height: number) => { updateImageDimensions(filePath, width, height) })
ipcMain.handle('update-image-thumbnail', (_event, filePath: string, thumbnailPath: string) => { updateThumbnailPath(filePath, thumbnailPath) })

// 批量读取 DB 中已补全的尺寸数据（dim 排序前补坑用）
ipcMain.handle('get-dimensions-batch', (_event, paths: string[]) => {
  if (!paths.length) return []
  const placeholders = paths.map(() => '?').join(',')
  const rows = getDb().prepare(
    `SELECT file_path, width, height FROM images WHERE file_path IN (${placeholders})`
  ).all(...paths) as { file_path: string; width: number; height: number }[]
  return rows
})

// 批量补读尺寸：一次性返回大量路径时，对 DB 中 width/height 缺失的路径
// 用轻量 metadata 通道探测并回写，避免瀑布流长期停留在 0.75 兜底比例（显示为 4:3）。
ipcMain.handle('fill-image-dims', async (_event, paths: string[]) => {
  if (!Array.isArray(paths) || paths.length === 0) return {}
  const placeholders = paths.map(() => '?').join(',')
  const rows = getDb().prepare(
    `SELECT file_path, width, height FROM images WHERE file_path IN (${placeholders})`
  ).all(...paths) as { file_path: string; width: number; height: number }[]
  const need = rows.filter(r => !r.width || !r.height).map(r => r.file_path)
  const out: Record<string, { width: number; height: number }> = {}
  let cursor = 0
  const runOne = async () => {
    while (true) {
      const i = cursor++
      if (i >= need.length) break
      const p = need[i]
      try {
        const d = await readImageDimensions(p)
        if (d && d.width > 0 && d.height > 0) {
          out[p] = { width: d.width, height: d.height }
          updateImageDimensions(p, d.width, d.height)
        }
      } catch {}
    }
  }
  await Promise.all(Array.from({ length: Math.min(8, need.length) }, () => runOne()))
  return out
})

function cleanupTempFrames() {
  try {
    const tmpDir = join(os.tmpdir(), 'picrand-frames')
    if (!existsSync(tmpDir)) return
    for (const entry of readdirSync(tmpDir, { withFileTypes: true })) {
      if (entry.isFile() && /^frame-.*\.png$/i.test(entry.name)) {
        try { unlinkSync(join(tmpDir, entry.name)) } catch {}
      }
    }
  } catch {}
}

ipcMain.handle('write-temp-png', (_event, data: Uint8Array) => {
  try {
    const tmpDir = join(os.tmpdir(), 'picrand-frames')
    if (!existsSync(tmpDir)) mkdirSync(tmpDir, { recursive: true })
    const tmpPath = join(tmpDir, 'frame-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.png')
    writeFileSync(tmpPath, Buffer.from(data))
    return tmpPath
  } catch (e) {
    console.error('[write-temp-png] failed:', e)
    return null
  }
})

ipcMain.handle('read-file-buffer', (_event, filePath: string) => {
  try {
    if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || !SUPPORTED_EXTS.includes(extname(filePath).toLowerCase())) {
      return null
    }
    const buf = readFileSync(filePath)
    return new Uint8Array(buf)
  } catch (e) {
    console.error('[read-file-buffer] failed:', e)
    return null
  }
})

ipcMain.handle('get-image-info', async (_event, filePath: string) => {
  const stat = statSync(filePath)
  let width = 0, height = 0, dpi = 72
  try {
    const sharp = (await import('sharp')).default
    const resolved = await resolveForSharp(filePath)
    const meta = await sharp(resolved).metadata()
    width = meta.width || 0
    height = meta.height || 0
    if (meta.density && meta.density > 0) dpi = meta.density
  } catch {
    try {
      const { nativeImage } = await import('electron')
      const img = nativeImage.createFromPath(filePath)
      if (!img.isEmpty()) {
        const size = img.getSize()
        width = size.width
        height = size.height
      }
    } catch {}
  }
  return {
    file_path: filePath,
    file_name: basename(filePath),
    file_size: stat.size,
    modify_time: Math.floor(stat.mtimeMs / 1000),
    width,
    height,
    dpi,
    thumbnail_path: filePath,
    is_favorite: 0
  }
})

// ====== F1 图形审计：图片元数据 ======
ipcMain.handle('get-image-metadata', async (_event, filePath: string) => {
  try {
    const sharp = (await import('sharp')).default
    const resolved = await resolveForSharp(filePath)
    const meta = await sharp(resolved).metadata()
    const stat = statSync(filePath)
    const w = meta.width || 0, h = meta.height || 0
    return {
      width: w, height: h,
      space: meta.space || 'srgb',
      channels: meta.channels || 3,
      hasAlpha: meta.hasAlpha ?? false,
      format: meta.format || '',
      fileSize: stat.size,
      isPotWidth: (w & (w - 1)) === 0 && w > 0,
      isPotHeight: (h & (h - 1)) === 0 && h > 0,
    }
  } catch { return null }
})

// ====== F1 图形审计：像素采样 ======
ipcMain.handle('sample-pixel', async (_event, filePath: string, x: number, y: number) => {
  try {
    const sharp = (await import('sharp')).default
    const resolved = await resolveForSharp(filePath)
    const { data } = await sharp(resolved)
      .extract({ left: Math.max(0, Math.round(x)), top: Math.max(0, Math.round(y)), width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true })
    const r = data[0], g = data[1] ?? r, b = data[2] ?? r, a = data[3] ?? 255
    const hex = '#' + [r,g,b].map(c => c.toString(16).padStart(2,'0')).join('').toUpperCase()
    const fr = r / 255, fg = g / 255, fb = b / 255
    const cmax = Math.max(fr, fg, fb), cmin = Math.min(fr, fg, fb), delta = cmax - cmin
    let h = 0, s = 0
    if (delta > 0.001) {
      if (cmax === fr) h = ((fg - fb) / delta) % 6
      else if (cmax === fg) h = (fb - fr) / delta + 2
      else h = (fr - fg) / delta + 4
      h = (h < 0 ? h + 6 : h) * 60
      s = delta / cmax
    }
    return { r, g, b, a, hex, floatR: fr, floatG: fg, floatB: fb, h: Math.round(h), s: +s.toFixed(4), v: +cmax.toFixed(4) }
  } catch { return null }
})

// ====== F1 图形审计：区域取色平均色 ======
ipcMain.handle('sample-rect', async (_event, filePath: string, x: number, y: number, w: number, h: number) => {
  try {
    const rw = Math.max(1, Math.round(w)), rh = Math.max(1, Math.round(h))
    const rx = Math.max(0, Math.round(x)), ry = Math.max(0, Math.round(y))
    const sharp = (await import('sharp')).default
    const resolved = await resolveForSharp(filePath)
    const { data, info } = await sharp(resolved)
      .extract({ left: rx, top: ry, width: rw, height: rh })
      .raw()
      .toBuffer({ resolveWithObject: true })
    const channels = info.channels || 3
    let sumR = 0, sumG = 0, sumB = 0, count = 0
    for (let i = 0; i < data.length; i += channels) {
      sumR += data[i]; sumG += data[i + 1] ?? data[i]; sumB += data[i + 2] ?? data[i]
      count++
    }
    if (count === 0) return null
    const r = Math.round(sumR / count), g = Math.round(sumG / count), b = Math.round(sumB / count)
    const hex = '#' + [r,g,b].map(c => c.toString(16).padStart(2,'0')).join('').toUpperCase()
    const fr = r / 255, fg = g / 255, fb = b / 255
    const cmax = Math.max(fr, fg, fb), cmin = Math.min(fr, fg, fb), delta = cmax - cmin
    let hh = 0, s = 0
    if (delta > 0.001) {
      if (cmax === fr) hh = ((fg - fb) / delta) % 6
      else if (cmax === fg) hh = (fb - fr) / delta + 2
      else hh = (fr - fg) / delta + 4
      hh = (hh < 0 ? hh + 6 : hh) * 60
      s = delta / cmax
    }
    return { r, g, b, hex, h: Math.round(hh), s: +s.toFixed(4), v: +cmax.toFixed(4) }
  } catch { return null }
})

// ====== F1 图形审计：多通道直方图 ======
ipcMain.handle('compute-histogram', async (_event, filePath: string, sampleStep: number = 4) => {
  try {
    const sharp = (await import('sharp')).default
    const resolved = await resolveForSharp(filePath)
    const { data, info } = await sharp(resolved).raw().toBuffer({ resolveWithObject: true })
    const channels = info.channels || 3
    const lumas = new Array(256).fill(0), reds = new Array(256).fill(0)
    const greens = new Array(256).fill(0), blues = new Array(256).fill(0)
    let step = sampleStep
    // 大图自动加大采样步长
    const totalPixels = info.width * info.height
    if (totalPixels > 16_000_000) step = Math.max(step, 8)
    let count = 0
    for (let i = 0; i < data.length; i += step * channels) {
      const r = data[i], g = data[i + 1] ?? r, b_ = data[i + 2] ?? r
      const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b_)
      lumas[luma]++; reds[r]++; greens[g]++; blues[b_]++
      count++
    }
    return { luma: lumas, red: reds, green: greens, blue: blues, totalPixels: count }
  } catch { return null }
})

// ====== F1 图形审计：颜色分析（平均色 + HSV 分布 + 主色环） ======
ipcMain.handle('compute-color-analysis', async (_event, filePath: string) => {
  try {
    const sharp = (await import('sharp')).default
    const resolved = await resolveForSharp(filePath)
    const { data, info } = await sharp(resolved).raw().toBuffer({ resolveWithObject: true })
    const channels = info.channels || 3
    const totalPixels = info.width * info.height
    let step = 4
    if (totalPixels > 16_000_000) step = Math.max(step, 8)

    let sumR = 0, sumG = 0, sumB = 0, count = 0
    const hueHist = new Array(360).fill(0)
    const satHist = new Array(100).fill(0)
    const valHist = new Array(100).fill(0)

    // 颜色量化桶：R/G/B 各分 8 级 = 512 桶，桶内累加真实 RGB 均值
    const buckets = new Map<number, { r: number; g: number; b: number; n: number }>()

    for (let i = 0; i < data.length; i += step * channels) {
      const r = data[i], g = data[i + 1] ?? r, b = data[i + 2] ?? r
      sumR += r; sumG += g; sumB += b; count++

      // RGB → HSV
      const fr = r / 255, fg = g / 255, fb = b / 255
      const cmax = Math.max(fr, fg, fb), cmin = Math.min(fr, fg, fb), delta = cmax - cmin
      let h = 0, s = 0
      if (delta > 0.0001) {
        if (cmax === fr) h = ((fg - fb) / delta) % 6
        else if (cmax === fg) h = (fb - fr) / delta + 2
        else h = (fr - fg) / delta + 4
        h = (h < 0 ? h + 6 : h) * 60
        s = delta / cmax
      }
      hueHist[Math.min(359, Math.floor(h))]++
      satHist[Math.min(99, Math.floor(s * 100))]++
      valHist[Math.min(99, Math.floor(cmax * 100))]++

      // 量化到 512 桶，累加真实 RGB
      const bk = (Math.floor(r / 32) << 6) | (Math.floor(g / 32) << 3) | Math.floor(b / 32)
      const bv = buckets.get(bk)
      if (bv) { bv.r += r; bv.g += g; bv.b += b; bv.n++ }
      else buckets.set(bk, { r, g, b, n: 1 })
    }

    const avgR = Math.round(sumR / count), avgG = Math.round(sumG / count), avgB = Math.round(sumB / count)
    const avgHex = '#' + [avgR, avgG, avgB].map(c => c.toString(16).padStart(2, '0')).join('').toUpperCase()

    // 加权平均 HSV（基于累加的 bins）
    let sinSum = 0, cosSum = 0
    const rad = Math.PI / 180
    for (let i = 0; i < 360; i++) { sinSum += Math.sin(i * rad) * hueHist[i]; cosSum += Math.cos(i * rad) * hueHist[i] }
    let hueAvg = 0
    if (Math.abs(sinSum) > 1e-9 || Math.abs(cosSum) > 1e-9) { hueAvg = Math.atan2(sinSum, cosSum) / rad; if (hueAvg < 0) hueAvg += 360 }
    let satSum = 0, satWt = 0
    for (let i = 0; i < 100; i++) { satSum += i * satHist[i]; satWt += satHist[i] }
    const satAvg = satWt > 0 ? satSum / satWt / 100 : 0
    let valSum = 0, valWt = 0
    for (let i = 0; i < 100; i++) { valSum += i * valHist[i]; valWt += valHist[i] }
    const valAvg = valWt > 0 ? valSum / valWt / 100 : 0

    // 主色提取：取 top 20 桶（按像素数）→ 桶内真实平均色 → 合并相近色 → 前 8 名
    const topBuckets = Array.from(buckets.entries())
      .sort((a, b) => b[1].n - a[1].n)
      .slice(0, 20)
      .map(([bk, bv]) => {
        const r = Math.round(bv.r / bv.n), g = Math.round(bv.g / bv.n), b = Math.round(bv.b / bv.n)
        return { r, g, b, hex: '#' + [r, g, b].map(c => c.toString(16).padStart(2, '0')).join('').toUpperCase(), count: bv.n }
      })

    // 合并相近色
    const merged: typeof topBuckets = []
    for (const c of topBuckets) {
      let found = false
      for (const m of merged) {
        const dr = c.r - m.r, dg = c.g - m.g, db = c.b - m.b
        if (Math.sqrt(dr * dr + dg * dg + db * db) < 48) {
          const total = m.count + c.count
          m.r = Math.round((m.r * m.count + c.r * c.count) / total)
          m.g = Math.round((m.g * m.count + c.g * c.count) / total)
          m.b = Math.round((m.b * m.count + c.b * c.count) / total)
          m.hex = '#' + [m.r, m.g, m.b].map(c => c.toString(16).padStart(2, '0')).join('').toUpperCase()
          m.count = total
          found = true; break
        }
      }
      if (!found) merged.push({ ...c })
    }

    const dominantColors = merged
      .sort((a, b) => b.count - a.count)
      .slice(0, 8)
      .map(c => ({ r: c.r, g: c.g, b: c.b, hex: c.hex, percent: Math.round(c.count / count * 1000) / 10 }))

    return { avgR, avgG, avgB, avgHex, hueHist, satHist, valHist, hueAvg, satAvg, valAvg, dominantColors, totalPixels: count }
  } catch { return null }
})

// 文件夹管理
ipcMain.handle('get-all-folders', () => {
  const folders = getAllFolders()
  return folders.map((f: any) => ({ ...f, path: resolveStoredPath(f.path) }))
})

// 手动拖拽排序文件夹
ipcMain.handle('reorder-folders', (_event, orderedIds: number[]) => {
  reorderFolders(orderedIds); return true
})

function _toastChecking() { try { mainWindow?.webContents.send('show-toast', { msg: (currentLocale === 'en') ? 'Adding…' : (currentLocale === 'ja') ? '追加中…' : '正在添加…', ms: 60000 }) } catch {} }
function _toastClear() { try { mainWindow?.webContents.send('show-toast', { msg: '', ms: 100 }) } catch {} }

ipcMain.handle('add-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory'] })
  if (result.canceled || !result.filePaths[0]) return null
  const p = result.filePaths[0]; const name = p.split('\\').pop() || p
  _toastChecking()
  const _ovResult2 = await checkFolderOversize(p)
  if (_ovResult2) {
    if (!(await confirmOversizeDialog())) { _toastClear(); return null }
    _toastClear()
  } else { _toastClear() }
  const id = addFolder(p, name); invalidateStatsCache(); return { id, path: p, display_name: name }
})
// 拖放导入：将拖入的路径解析为有效的文件夹路径列表（文件取父目录，去重）
ipcMain.handle('resolve-drop-paths', (_event, paths: string[]) => {
  if (!Array.isArray(paths)) return []
  const dirs = new Set<string>()
  for (const p of paths) {
    if (!p || typeof p !== 'string') continue
    try {
      if (!existsSync(p)) continue
      if (statSync(p).isDirectory()) dirs.add(p)
    } catch {}
  }
  return Array.from(dirs)
})
// 拖放导入：preload 在隔离世界解析路径后发送，主进程扫描并通知渲染层加载
ipcMain.on('drop-folders', async (_event, paths: string[]) => {
  const payload = paths as { paths?: string[]; diag?: string } | string[]
  const rawPaths = Array.isArray(payload) ? payload : (payload?.paths || [])
  const diag = Array.isArray(payload) ? '' : (payload?.diag || '')
  const dirs: string[] = []
  const imgFiles: string[] = []
  const IMG_EXTS = new Set(SUPPORTED_EXTS)
  let nonDirCount = 0
  let notExistCount = 0
  for (const p of rawPaths) {
    if (!p || typeof p !== 'string') continue
    try {
      if (!existsSync(p)) { notExistCount++; continue }
      if (statSync(p).isDirectory()) { dirs.push(p) }
      else if (IMG_EXTS.has(extname(p).toLowerCase())) { imgFiles.push(p) }
      else { nonDirCount++ }
    } catch {}
  }
  mainWindow?.webContents.send('drop-result', { folders: dirs, imgFiles, diag, nonDirCount, notExistCount })
})
ipcMain.handle('add-folder-by-path', async (_event, folderPath: string) => {
  if (!existsSync(folderPath)) return null
  if (!statSync(folderPath).isDirectory()) return null
  const name = folderPath.split('\\').pop() || folderPath
  _toastChecking()
  const _ovResult3 = await checkFolderOversize(folderPath)
  if (_ovResult3) {
    if (!(await confirmOversizeDialog())) { _toastClear(); return null }
    _toastClear()
  } else { _toastClear() }
  const id = addFolder(folderPath, name); invalidateStatsCache(); return { id, path: folderPath, display_name: name }
})

ipcMain.handle('get-folder-name-by-path', (_event, folderPath: string) => {
  return getFolderDisplayNameByPath(folderPath)
})

ipcMain.handle('get-folder-random-thumbs', async (_event, folderId: number, count: number) => {
  const dbResult = getFolderRandomThumbs(folderId, count)
  if (dbResult.length > 0) return dbResult
  // DB has no images for this folder, fallback: walk the folder path to find images
  try {
    const row = getDb().prepare('SELECT path FROM folders WHERE id = ?').get(folderId) as { path: string } | undefined
    const resolved = row?.path ? resolveStoredPath(row.path) : ''
    if (resolved && existsSync(resolved)) {
      const wresult = await _walkFolderWorker(resolved)
      if (wresult && wresult.recentPaths && wresult.recentPaths.length > 0) {
        const paths = wresult.recentPaths.slice(0, count)
        return paths.map(p => ({ file_path: p, thumbnail_path: discoverThumbnailPath(p) || null }))
      }
      if (wresult && wresult.latestPath) {
        return [{ file_path: wresult.latestPath, thumbnail_path: discoverThumbnailPath(wresult.latestPath) || null }]
      }
    }
  } catch {}
  return []
})
ipcMain.handle('create-new-folder', async (_event, name: string) => {
  const safeName = name.trim()
  if (!safeName) return null
  const fs = await import('fs-extra')
  const folderPath = join(newFoldersDir, safeName)
  // 同名时加序号
  let finalPath = folderPath, finalName = safeName
  let i = 1
  while (await fs.pathExists(finalPath)) {
    finalName = `${safeName}(${i})`
    finalPath = join(newFoldersDir, finalName)
    i++
  }
  await fs.ensureDir(finalPath)
  const id = addFolder(finalPath, finalName)
  return { id, path: finalPath, display_name: finalName }
})
ipcMain.handle('update-folder-name', (_event, id: number, name: string) => { updateFolderName(id, name); return true })
ipcMain.handle('update-folder-description', (_event, id: number, desc: string) => { updateFolderDescription(id, desc); return true })
ipcMain.handle('update-folder-path', async (_event, id: number) => {
  const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory'] })
  if (result.canceled || !result.filePaths[0]) return null
  const p = result.filePaths[0]; updateFolderPath(id, p)
  return { path: p, display_name: p.split('\\').pop() || p }
})
ipcMain.handle('delete-folder', (_event, id: number, folderPath?: string) => {
  if (folderPath && getWatchedFolder() === folderPath) stopWatching()
  deleteFolderById(id); invalidateStatsCache(id); return true
})

// 收藏图片
ipcMain.handle('favorite-image', async (_event, sourcePath: string) => {
  updateFavorite(sourcePath, 1); return sourcePath
})

// 文件夹归类色
ipcMain.handle('update-folder-color', (_event, folderId: number, color: string) => {
  updateFolderColor(folderId, color); return true
})

// 更新文件夹封面图
ipcMain.handle('update-folder-cover', (_event, folderId: number, coverPath: string) => {
  updateFolderCover(folderId, coverPath); invalidateStatsCache(folderId); return true
})

// 切换文件夹收藏
ipcMain.handle('toggle-folder-favorite', (_event, folderId: number, val: number) => {
  updateFolderFavorite(folderId, val); return true
})

// 文件夹统计（图片数、总大小、封面图）
function _ensureStatsWorkerPath(): string {
  return join(__dirname, 'stats-worker.cjs')
}


async function _walkFolderWorker(dir: string): Promise<{ realCount: number; totalSize: number; latestPath: string | null; recentPaths: string[]; countCapped: boolean } | null> {
  try {
    const { Worker } = await import('worker_threads')
    const wp = await _ensureStatsWorkerPath()
    if (!wp || !require('fs').existsSync(wp)) return null
    return new Promise((resolve) => {
      let done = false
      const finish = (v: any) => { if (done) return; done = true; try { worker.terminate() } catch {}; clearTimeout(timer); resolve(v) }
      const worker = new Worker(wp, { workerData: { dir } })
      const timer = setTimeout(() => finish(null), 9000)
      worker.once('message', (r: any) => finish(r))
      worker.once('error', () => finish(null))
    })
  } catch { return null }
}

const _statsCache = new Map<number, any>()
function invalidateStatsCache(folderId?: number) { if (folderId != null) _statsCache.delete(folderId); else _statsCache.clear() }

async function _buildFolderStatsImpl(folderId: number) {
  const stats = getFolderStats(folderId)
  const stored = getFolderStoredCover(folderId)
  const resolvedStored = stored ? resolveStoredPath(stored) : ''
  if (resolvedStored && existsSync(resolvedStored)) {
    stats.latestPath = resolvedStored
    stats.latestThumb = discoverThumbnailPath(resolvedStored) || ''
  }

  if (stats.count === 0 || stats.recentPaths.length === 0 || !stats.latestPath) {
    const row = getDb().prepare('SELECT path FROM folders WHERE id = ?').get(folderId) as { path: string } | undefined
    const resolvedPath = row?.path ? resolveStoredPath(row.path) : ''
    if (resolvedPath && existsSync(resolvedPath)) {
      try {
        const wresult = await _walkFolderWorker(resolvedPath)
        if (wresult) {
          if (wresult.realCount > 0) {
            stats.count = wresult.realCount; stats.totalSize = wresult.totalSize
            (stats as any).countCapped = !!(wresult as any).countCapped
          }
          // 即使超时只扫到少量图片，也用作封面
          const coverCandidate = wresult.latestPath || (wresult.recentPaths && wresult.recentPaths.length > 0 ? wresult.recentPaths[0] : null)
          if (coverCandidate && (!stats.latestPath || !existsSync(stats.latestPath))) {
            stats.latestPath = coverCandidate
            stats.latestThumb = discoverThumbnailPath(coverCandidate) || ''
            updateFolderCover(folderId, coverCandidate)
          }
          if (wresult.recentPaths && wresult.recentPaths.length > 0) {
            stats.recentPaths = wresult.recentPaths.map((p: string) => ({
              file_path: p, thumbnail_path: discoverThumbnailPath(p) || null,
            }))
          }
        }
      } catch (e) { console.error('[get-folder-stats] walk failed:', e) }
    }
  }

  for (const rp of stats.recentPaths) {
    if (!rp.thumbnail_path) rp.thumbnail_path = discoverThumbnailPath(rp.file_path) || null
  }
  return stats
}

ipcMain.handle('get-folder-stats', async (_event, folderId: number) => {
  return buildFolderStats(folderId)
})

async function buildFolderStats(folderId: number) {
  const cached = _statsCache.get(folderId)
  if (cached) return cached
  const result = await _buildFolderStatsImpl(folderId)
  if (result && result.count > 0) _statsCache.set(folderId, result)
  return result
}

ipcMain.handle('get-all-folder-stats', async () => {
  const folders = getAllFolders()
  const result: Record<number, any> = {}
  await Promise.all(folders.map(async (f) => {
    try { result[f.id] = await buildFolderStats(f.id) } catch {}
  }))
  return result
})

// 开始界面 dashboard 的轻量统计：只点查 folders 缓存列 + 全局收藏计数，
// 不读任何 BLOB、不跑 SUM 全扫。10万+ 库下从"冻结数秒"降到点查即出。
// 仅返回数字；封面/最近图等由 get-all-folder-stats 按需补。
ipcMain.handle('get-dashboard-stats', async () => {
  const folders = getAllFolders()
  const result: Record<number, { count: number; totalSize: number }> = {}
  for (const f of folders) {
    const s = getFolderCachedStats(f.id)
    result[f.id] = { count: s.image_count, totalSize: s.total_size }
  }
  return { folderStats: result, favoritesCount: getFavoritesCount() }
})

// FolderSelector 网格模式：一次 IPC 拿所有文件夹的统计+封面+随机缩略图。
// 旧方案每个文件夹 2 次 IPC（getFolderStats + getFolderRandomThumbs），20 个 = 40 次往返，
// 且 picrand:// 协议对每张封面/缩略图触发 ensureQuickThumb 即时解码，主进程 I/O 与 UI 互斥。
// 新方案：主进程侧一次性组装好 picrand:// URL 返回，不走 image protocol 即时解码；优先
// 走 DB 缓存列 + 索引查 latest/recent（毫秒级），仅 0 数据空文件夹降级到 _walkFolderWorker。
ipcMain.handle('get-all-folder-grid-data', async () => {
  const folders = getAllFolders()
  const result: Record<number, {
    count: number; countCapped: boolean; totalSize: number
    coverUrl: string; thumbUrls: string[]
  }> = {}
  for (const f of folders) {
    try {
      const fid = f.id
      const stats = getFolderStats(fid) // DB 点查 + 索引查 latest/recent，毫秒级
      if (stats.count === 0 || !stats.latestPath) {
        // 真的空文件夹：一次 _walkFolderWorker 补齐数据（会更新 DB 缓存列和封面）
        try {
          const row = getDb().prepare('SELECT path FROM folders WHERE id = ?').get(fid) as { path: string } | undefined
          const resolvedPath = row?.path ? resolveStoredPath(row.path) : ''
          if (resolvedPath && existsSync(resolvedPath)) {
            const wres = await _walkFolderWorker(resolvedPath)
            if (wres && wres.latestPath) {
              stats.latestPath = wres.latestPath
              stats.recentPaths = (wres.recentPaths || []).slice(0, 3).map((p: string) => ({ file_path: p, thumbnail_path: null }))
              if (wres.realCount > 0) { stats.count = wres.realCount; stats.totalSize = wres.totalSize }
              updateFolderCover(fid, wres.latestPath) // 持久化封面
              _statsCache.set(fid, stats) // 写缓存
            }
          }
        } catch {}
      }
      // 优先使用用户手动设置的封面（cover_path），与 buildFolderStats 保持一致；
      // 否则卡片模式总是按 modify_time 取最新图，手动换封面后关窗重开会显示旧封面。
      const storedCover = getFolderStoredCover(fid)
      const resolvedStoredCover = storedCover ? resolveStoredPath(storedCover) : ''
      if (resolvedStoredCover && existsSync(resolvedStoredCover)) {
        stats.latestPath = resolvedStoredCover
        stats.latestThumb = discoverThumbnailPath(resolvedStoredCover) || ''
      }
      // 组装 URL：主进程直接拼 picrand://，不依赖渲染层小并发逐条请求协议解码
      const toUrl = (p: string, thumb: string | null) => {
        const orig = encodeURIComponent(p)
        const t = thumb ? `&thumb=${encodeURIComponent(thumb)}` : ''
        return `picrand://get-image?orig=${orig}${t}`
      }
      const coverUrl = stats.latestPath ? toUrl(stats.latestPath, stats.latestThumb || discoverThumbnailPath(stats.latestPath) || null) : ''
      const thumbUrls: string[] = []
      for (const rp of (stats.recentPaths || []).slice(0, 3)) {
        const tp = rp.thumbnail_path || discoverThumbnailPath(rp.file_path) || null
        thumbUrls.push(toUrl(rp.file_path, tp))
      }
      result[fid] = {
        count: stats.count, countCapped: !!(stats as any).countCapped, totalSize: stats.totalSize,
        coverUrl, thumbUrls,
      }
    } catch {}
  }
  return result
})

ipcMain.handle('preload-folder-stats', async () => {
  const folders = getAllFolders()
  await Promise.all(folders.map(async (f) => {
    try { await buildFolderStats(f.id) } catch {}
  }))
  return true
})

ipcMain.handle('select-cover-image', async (_event, folderPath: string) => {
  const result = await dialog.showOpenDialog(mainWindow!, {
    properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['jpg','jpeg','png','bmp','webp','gif','tiff','tif','avif','svg'] }],
    defaultPath: existsSync(folderPath) ? folderPath : undefined,
  })
  if (result.canceled || !result.filePaths[0]) return null
  return result.filePaths[0]
})

// 取消收藏
ipcMain.handle('unfavorite-image', async (_event, sourcePath: string) => {
  updateFavorite(sourcePath, 0); return true
})

ipcMain.handle('set-image-rating', async (_event, filePath: string, rating: number) => {
  updateRating(filePath, rating); return true
})

ipcMain.handle('set-image-description', async (_event, filePath: string, desc: string) => {
  updateDescription(filePath, desc); return true
})

ipcMain.handle('clear-ratings-in-folder', async (_event, folderPath: string) => {
  const folderId = getOrCreateFolder(folderPath)
  return { cleared: clearRatingsInFolder(folderId) }
})

ipcMain.handle('clear-descriptions-in-folder', async (_event, folderPath: string) => {
  const folderId = getOrCreateFolder(folderPath)
  return { cleared: clearDescriptionsInFolder(folderId) }
})

ipcMain.handle('load-favorites', async () => {
  const favs = getFavoriteImages().map((img: any) => ({ ...img, is_favorite: 1 }))
  // 补读尺寸，防止收藏夹中显示为正方形
  try {
    for (const img of favs) {
      if (!img.width || !img.height) {
        try { const d = await readImageDimensions(img.file_path); if (d) { img.width = d.width; img.height = d.height; updateImageDimensions(img.file_path, d.width, d.height) } } catch {}
      }
    }
  } catch {}
  return favs
})

// 仅返回收藏总数，不解 BLOB。dashboard 只需要数字，idx_images_favorite 让点查即出。
ipcMain.handle('get-favorites-count', async () => {
  return getFavoritesCount()
})

ipcMain.handle('save-as', async (_event, sourcePath: string) => {
  const result = await dialog.showSaveDialog(mainWindow!, { defaultPath: basename(sourcePath) })
  if (!result.canceled && result.filePath) { const fs = await import('fs-extra'); await fs.copy(sourcePath, result.filePath) }
  return !result.canceled
})

  ipcMain.handle('save-as-batch', async (_event, sourcePaths: string[], destFolder: string) => {
    const fse = await import('fs-extra');
    let copied = 0;
    for (const sp of sourcePaths) {
      try {
        const dest = join(destFolder, basename(sp));
        await fse.copy(sp, dest);
        copied++;
      } catch (e) { console.error('[save-as-batch] copy failed:', sp, e); }
    }
    return { success: true, count: copied, total: sourcePaths.length };
  })

ipcMain.handle('delete-image', async (_event, filePath: string) => {
  const fileRemoved = await recycleImage(filePath, async (file: string) => {
    if (process.arch === 'ia32') return shell.trashItem(file)
    const { default: trash } = await import('trash')
    await trash([file], { glob: false })
  })
  if (!fileRemoved) return { success: false, fileRemoved: false }
  deleteImageByPath(filePath)
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sync-db', { type: 'unlink', path: filePath })
  }
  return { success: true, fileRemoved }
})

const PROJECT_REPO_URL = 'https://github.com/Sumire093/Pixiv-Prism'

ipcMain.handle('open-in-folder', (_event, filePath: string) => { shell.showItemInFolder(filePath) })

ipcMain.handle('open-project-url', async () => {
  await shell.openExternal(PROJECT_REPO_URL)
  return true
})

ipcMain.handle('open-with-default', (_event, filePath: string) => {
  if (!isGalleryImage(filePath) && extname(filePath).toLowerCase() !== '.ico') return 'Unsupported image format'
  return shell.openPath(filePath)
})

// 拖入/粘贴图片文件 → 写入 DB + 推送画廊，不依赖 目录监听器 异步检测
	ipcMain.handle('import-images-to-folder', async (_event, imgPaths: string[], destFolder: string) => {
	  const fse = await import('fs-extra')
	  const sharp = (await import('sharp')).default
	  let copied = 0
	  let firstDest = ''
	  for (const src of imgPaths) {
      if (!isGalleryImage(src)) continue
	    try {
	      const ext = extname(src)
	      const baseName = basename(src, ext)
	      const name = basename(src)
	      let dest = join(destFolder, name)
	      let i = 1
	      while (await fse.pathExists(dest)) {
	        dest = join(destFolder, `${baseName}(${i})${ext}`)
	        i++
	      }
	      await fse.copy(src, dest)
	      copied++
	      if (!firstDest) firstDest = dest

	      // 立即写入 DB 并推送 sync-db，不等待 目录监听器
	      try {
	        const folderId = getOrCreateFolder(destFolder)
	        const stat = statSync(dest)
	        let imgWidth = 0, imgHeight = 0
	        try {
	          const d = await readImageDimensions(dest, sharp)
	          if (d) { imgWidth = d.width; imgHeight = d.height }
	          if (!imgWidth || !imgHeight) {
	            const { nativeImage: ni } = await import('electron')
	            const img = ni.createFromPath(dest)
	            if (!img.isEmpty()) { const s = img.getSize(); imgWidth = s.width; imgHeight = s.height }
	          }
	        } catch {}

	        // 立即生成缩略图（同步执行，保证粘贴后立即可见）
	        let thumbPath = ''
	        try {
	          const hashName = thumbBase(dest) + ext
	          const outPath = join(cacheDir, hashName)
	          const destExt = ext.toLowerCase()
	          if (destExt === '.gif') {
	            if (!existsSync(outPath)) {
	              await sharp(dest, { animated: true }).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).gif({ colours: 48, dither: 1 }).toFile(outPath)
	            }
	            thumbPath = outPath
	          } else {
	            const webpPath = outPath.replace(ext, '.webp')
	            if (!existsSync(webpPath)) {
	              await sharp(dest).resize({ width: THUMB_WIDTH, withoutEnlargement: true }).webp({ quality: 75 }).toFile(webpPath)
	            }
	            thumbPath = webpPath
	          }
	        } catch {}

	        insertImage(folderId, dest, basename(dest), stat.size, Math.floor(stat.mtimeMs / 1000), imgWidth, imgHeight, thumbPath)
	        if (isFormatAllowed(dest) && mainWindow && !mainWindow.isDestroyed()) {
	          mainWindow.webContents.send('sync-db', { type: 'add', image: { file_path: dest, file_name: basename(dest), file_size: stat.size, modify_time: Math.floor(stat.mtimeMs / 1000), thumbnail_path: thumbPath, width: imgWidth, height: imgHeight, is_favorite: 0 } })
	        }
	      } catch (e: any) {
	        console.error('[import-images] db insert failed:', basename(dest), e?.message || e)
	      }
	    } catch (e: any) {
	      console.error('[import-images] copy failed:', basename(src), e?.message || e)
	    }
	  }
	  return { ok: true, copied, firstFile: firstDest || null }
	})

ipcMain.handle('copy-image-to-clipboard', async (_event, filePath: string) => {
  try {
    let cp = filePath
    const ext = extname(filePath).toLowerCase()
    if (ext === '.psd') cp = await ensurePsdPng(filePath)
    const { nativeImage, clipboard } = await import('electron')
    const img = nativeImage.createFromPath(cp)
    if (!img.isEmpty()) { clipboard.writeImage(img); return true }
    return false
  } catch { return false }
})

// 多选复制: CF_HDROP 写文件进剪贴板（资源管理器可粘贴；异步执行不阻塞主进程，Base64+JSON 避免路径注入）
ipcMain.handle('copy-files-to-clipboard', async (_event, filePaths: string[]) => {
  try {
    const valid = (Array.isArray(filePaths) ? filePaths : [])
      .filter((p): p is string => typeof p === 'string' && p.length > 0 && existsSync(p))
      .map(p => path.resolve(p))
    if (!valid.length) return false
    const { execFile } = await import('child_process')
    const payloadB64 = Buffer.from(JSON.stringify(valid), 'utf8').toString('base64')
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      `$items = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}')) | ConvertFrom-Json`,
      '$c = New-Object System.Collections.Specialized.StringCollection',
      'foreach ($item in @($items)) { [void]$c.Add([string]$item) }',
      '[System.Windows.Forms.Clipboard]::SetFileDropList($c)'
    ].join('\n')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    await new Promise<void>((resolve, reject) => {
      execFile('powershell.exe', ['-STA', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeout: 10000, windowsHide: true }, err => err ? reject(err) : resolve())
    })
    return true
  } catch (e) { console.error('copy-files-to-clipboard:', e); return false }
})

// Ctrl+V 粘贴: 读 CF_HDROP 中的文件路径（异步执行 + UTF-8 JSON Base64 回传，兼容中文与特殊字符路径）
ipcMain.handle('read-clipboard-files', async () => {
  try {
    const { execFile } = await import('child_process')
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$paths = try { [System.Windows.Forms.Clipboard]::GetFileDropList() } catch { $null }',
      'if ($paths -and $paths.Count -gt 0) { $json = ConvertTo-Json -InputObject @($paths) -Compress; [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json)) } else { "" }'
    ].join('\n')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const out = await new Promise<string>((resolve, reject) => {
      execFile('powershell.exe', ['-STA', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeout: 5000, windowsHide: true, encoding: 'utf8' }, (err, stdout) => err ? reject(err) : resolve(stdout || ''))
    })
    const b64 = out.trim()
    if (!b64) return []
    const parsed = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : []
  } catch { return [] }
})

ipcMain.handle("select-folder", async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle("select-folders", async () => {
  const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "multiSelections"] });
  return result.canceled ? [] : result.filePaths;
});
ipcMain.handle("select-image", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ["openFile"],
    filters: [{ name: "图片", extensions: ["jpg", "jpeg", "png", "bmp", "webp", "tiff", "tif", "avif", "svg"] }]
  });
  return result.canceled ? null : result.filePaths[0];
});
// 背景图明暗分析：玻璃主题下据此切换深/浅两套玻璃配色
// 返回 'dark' | 'bright' | null（解码失败），阈值取感知亮度 128
ipcMain.handle("analyze-bg-brightness", async (_event, filePath: string) => {
  try {
    if (!filePath || !existsSync(filePath)) return null;
    const sharpMod = (await import("sharp"));
    const sharp = (sharpMod as any).default || sharpMod;
    const resolved = await resolveForSharp(filePath);
    const stats = await sharp(resolved).stats();
    const [r, g, b] = stats.channels.map((c: any) => c.mean as number);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return luma >= 128 ? "bright" : "dark";
  } catch { return null }
});
ipcMain.handle("pinboards-read", () => visiblePinboards(readPinboards()));
ipcMain.handle("pinboards-create", (_event, name) => {
  const trimmed = (name || "").trim();
  if (!trimmed) return { error: true, message: "名称不能为空" };
  const data = readPinboards();
  if (data.boards.some((b) => b.name === trimmed)) return { error: true, message: "名称已存在" };
  const board = { id: createPinboardId(), name: trimmed, createdAt: (/* @__PURE__ */ new Date()).toISOString(), images: [], hotkey: "" };
  data.boards.push(board);
  data.currentId = board.id;
  return writePinboards(data);
});
ipcMain.handle("pinboards-set-current", (_event, id) => {
  const data = readPinboards();
  if (id && data.boards.some((b) => b.id === id)) data.currentId = id;
  return writePinboards(data);
});
ipcMain.handle("pinboards-rename", (_event, id, name) => {
  const trimmed = (name || "").trim();
  if (!trimmed) return { error: true, message: "名称不能为空" };
  const data = readPinboards();
  const board = data.boards.find((b) => b.id === id);
  if (!board) return { error: true, message: "图钉板不存在" };
  if (data.boards.some((b) => b.id !== id && b.name === trimmed)) return { error: true, message: "名称已存在" };
  board.name = trimmed;
  return writePinboards(data);
});
ipcMain.handle("pinboards-set-hotkey", (_event, id, hotkey) => {
  const data = readPinboards();
  const board = data.boards.find((b) => b.id === id);
  if (!board) return { error: true, message: "图钉板不存在" };
  const key = (hotkey || "").trim();
  let displaced = null;
  if (key) {
    for (const b of data.boards) {
      if (b.id !== id && b.hotkey === key) {
        displaced = { name: b.name };
        b.hotkey = "";
      }
    }
  }
  board.hotkey = key;
  return { state: writePinboards(data), displaced };
});
ipcMain.handle("pinboards-delete", (_event, id) => {
  const data = readPinboards();
  data.boards = data.boards.filter((b) => b.id !== id);
  if (data.currentId === id) data.currentId = data.boards[0]?.id || null;
  return writePinboards(data);
});
ipcMain.handle("pinboards-clear", (_event, id) => {
  const data = readPinboards();
  const board = getPinboardOrThrow(data, id);
  board.images = [];
  return writePinboards(data);
});
ipcMain.handle("pinboards-add-image", (_event, id, imagePath) => {
  const data = readPinboards();
  const board = getPinboardOrThrow(data, id);
  if (isGalleryImage(imagePath) && !board.images.some((i) => i.path === imagePath)) {
    board.images.push({ path: imagePath, addedAt: (/* @__PURE__ */ new Date()).toISOString() });
  }
  return writePinboards(data);
});
ipcMain.handle("pinboards-reorder", (_event, orderedIds) => {
  const data = readPinboards();
  const idSet = new Map(data.boards.map((b) => [b.id, b]));
  const next = [];
  for (const id of orderedIds || []) {
    const b = idSet.get(id);
    if (b) {
      next.push(b);
      idSet.delete(b.id);
    }
  }
  for (const b of idSet.values()) next.push(b);
  data.boards = next;
  return writePinboards(data);
});
ipcMain.handle("pinboards-remove-image", (_event, id, imagePath) => {
  const data = readPinboards();
  const board = getPinboardOrThrow(data, id);
  board.images = board.images.filter((i) => i.path !== imagePath);
  return writePinboards(data);
});
ipcMain.handle("pinboards-export", async (_event, id) => {
  const data = readPinboards();
  const board = getPinboardOrThrow(data, id);
  const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory", "createDirectory"] });
  if (result.canceled || !result.filePaths[0]) return { canceled: true, count: 0, folderPath: "" };
  const folderPath = result.filePaths[0];
  let count = 0;
  for (const item of board.images) {
    if (!isGalleryImage(item.path)) continue;
    try {
      await copyFileUnique(item.path, folderPath);
      count++;
    } catch (err) {
      logError(`[pinboard-export] ${item.path} - ${err}`);
    }
  }
  return { canceled: false, count, folderPath };
});
ipcMain.handle("pinboards-export-to-folder", async (_event, id, folderPath) => {
  const data = readPinboards();
  const board = getPinboardOrThrow(data, id);
  let count = 0;
  for (const item of board.images) {
    if (!isGalleryImage(item.path)) continue;
    try {
      await copyFileUnique(item.path, folderPath);
      count++;
    } catch (err) {
      logError(`[pinboard-export] ${item.path} - ${err}`);
    }
  }
  return { count, folderPath };
});
ipcMain.handle("pinboards-has-nonempty", () => {
  const state = visiblePinboards(readPinboards());
  return state.boards.some((b) => b.images && b.images.length > 0);
});
ipcMain.handle("pinboards-clear-all", () => {
  try {
    writePinboards({ currentId: null, boards: [] });
    return true;
  } catch {
    return false;
  }
});
function notifyChanges(folderId:number, changes:ReturnType<typeof reconcile>) {
  invalidateStatsCache(folderId)
  if (!mainWindow || mainWindow.isDestroyed()) return
  const {added,removed,updated,renamed}=changes
  if (!added.length && !removed.length && !updated.length && !renamed.length) return
  const select=getDb().prepare('SELECT id,file_path,file_name,file_size,modify_time,thumbnail_path,width,height,is_favorite,rating,description FROM images WHERE file_path=?')
  const visible=added.filter(img=>isFormatAllowed(img.file_path)).map(img=>select.get(img.file_path))
  mainWindow.webContents.send('sync-db',{type:'batch',added:visible,removed,updated,renamed})
  for (const file of changes.changed) mainWindow.webContents.send('sync-db',{type:'change',path:file})
}

ipcMain.handle("start-watcher", (_event, folderPath:string) => {
  if (!mainWindow) return
  const folderId=getOrCreateFolder(folderPath)
  startWatching(folderPath, ({entries,removed,full}) => {
    const changes=reconcile(folderId,entries.map(asImage),full ? undefined : removed)
    notifyChanges(folderId,changes)
  })
})
ipcMain.handle("stop-watcher", () => {
  stopWatching();
});
ipcMain.handle("recompute-sort-order", async (_event, folderId, sortMode, forceShuffle, hueOrigin) => {
  if ((sortMode === "dim-asc" || sortMode === "dim-desc") && pendingDimReads.has(folderId)) {
    await pendingDimReads.get(folderId);
  }
  recomputeSortOrder(folderId, sortMode, forceShuffle, hueOrigin ?? 0);
});
ipcMain.handle("get-random-seed", (_event, folderId) => {
  return getFolderRandomSeed(folderId);
});
ipcMain.handle("set-random-seed", (_event, folderId, seed) => {
  setFolderRandomSeed(folderId, seed);
});
ipcMain.on("confirm-close-response", (_event, confirmed) => {
  if (confirmed) {
    allowClose = true;
    mainWindow?.close();
  }
});
ipcMain.on("window-minimize", () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
});
ipcMain.on("window-maximize", () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
});
ipcMain.on("window-close", () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});
ipcMain.handle("window-is-maximized", () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false);
ipcMain.handle("window-is-always-on-top", () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.isAlwaysOnTop() : false);
ipcMain.handle("window-toggle-always-on-top", (event) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return false;
  return toggleWindowPin(mainWindow);
});
async function splitGifFrames(gifPath, id) {
  try {
    ;
    const tmpRoot = path.join(os.tmpdir(), "picrand-frames", id);
    if (fs.existsSync(tmpRoot)) {
      try {
        const rm = (await import("fs-extra")).remove;
        await rm(tmpRoot);
      } catch {
      }
    }
    fs.mkdirSync(tmpRoot, { recursive: true });
    const buf = fs.readFileSync(gifPath);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const { parseGIF, decompressFrames } = require("gifuct-js");
    const parsed = parseGIF(ab);
    const all = decompressFrames(parsed, true);
    if (!all || all.length === 0) return null;
    const W = parsed.lsd.width, H = parsed.lsd.height;
    const sharpMod = (await import("sharp")).default;
    const delays = [];
    let comp = new Uint8Array(W * H * 4);
    let snap = null;
    const clearRect = (b, w, d) => {
      for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
        const di = ((d.top + y) * w + (d.left + x)) * 4;
        b[di] = b[di + 1] = b[di + 2] = b[di + 3] = 0;
      }
    };
    const putPatch = (b, w, patch, d) => {
      for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
        const si = (y * d.width + x) * 4, di = ((d.top + y) * w + (d.left + x)) * 4;
        const a = patch[si + 3];
        if (a > 0) {
          b[di] = patch[si];
          b[di + 1] = patch[si + 1];
          b[di + 2] = patch[si + 2];
          b[di + 3] = a;
        }
      }
    };
    const framePaths = [];
    for (let k = 0; k < all.length; k++) {
      const f = all[k];
      if (k > 0) {
        const pv = all[k - 1];
        if (pv.disposalType === 2) clearRect(comp, W, pv.dims);
        else if (pv.disposalType === 3 && snap) comp.set(snap);
      }
      if (f.disposalType === 3) snap = new Uint8Array(comp);
      putPatch(comp, W, f.patch, f.dims);
      const pngPath = path.join(tmpRoot, k + ".png");
      await sharpMod(Buffer.from(comp.buffer, comp.byteOffset, comp.byteLength), { raw: { width: W, height: H, channels: 4 } }).png().toFile(pngPath);
      framePaths.push(pngPath);
      delays.push(Math.max(20, f.delay || 100));
    }
    const enc = new TextEncoder();
    const pathBufs = framePaths.map((p) => enc.encode(p));
    let bodyLen = 4 + 4 + delays.length * 4;
    for (const b of pathBufs) bodyLen += 4 + b.length;
    const out = Buffer.alloc(bodyLen);
    let o = 0;
    out.write("GIF1", o, 4, "latin1");
    o += 4;
    out.writeInt32LE(framePaths.length, o);
    o += 4;
    for (const d of delays) {
      out.writeInt32LE(d, o);
      o += 4;
    }
    for (const b of pathBufs) {
      out.writeInt32LE(b.length, o);
      o += 4;
      bopy(Buffer.from(b.buffer, b.byteOffset, b.byteLength), out, o);
      o += b.length;
    }
    const manifestPath = path.join(tmpRoot, "manifest.bin");
    fs.writeFileSync(manifestPath, out);
    return { manifestPath };
  } catch (e) {
    console.error("[RefBoard] splitGifFrames failed:", e);
    return null;
  }
}
function bopy(src, dst, offset) {
  for (let i = 0; i < src.length; i++) dst[offset + i] = src[i];
}
let _refCascadeIdx = 0;
function computeCascadePos() {
  try {
    const wa = screen.getPrimaryDisplay().workArea;
    const step = 32, tileW = 300, tileH = 220;
    const centerX = wa.x + Math.round((wa.width - tileW) / 2);
    const centerY = wa.y + Math.round((wa.height - tileH) / 2);
    const x = centerX + _refCascadeIdx * step;
    const y = centerY + _refCascadeIdx * step;
    if (x + tileW > wa.x + wa.width || y + tileH > wa.y + wa.height) {
      _refCascadeIdx = 1;
      return [centerX, centerY];
    }
    _refCascadeIdx++;
    return [x, y];
  } catch {
    return [-1, -1];
  }
}
async function createRefWin(_id, filePath, posX = -1, posY = -1) {
  const posArgs = posX >= 0 && posY >= 0 ? ["--x", String(posX), "--y", String(posY)] : [];
  try {
    const fse = await import("fs-extra");
    if (!await fse.pathExists(filePath)) {
      _logTray("createRefWin: FILE NOT FOUND: " + filePath);
      throw new Error("File not found: " + filePath);
    }
    _logTray("createRefWin: file exists, ext=" + path.extname(filePath).toLowerCase());
    if (path.extname(filePath).toLowerCase() === ".gif") {
      const res = await splitGifFrames(filePath, _id);
      if (res) {
        const hostPath2 = resolveRefBoardHostPath();
        if (!hostPath2) throw new Error("Reference board host is not bundled yet");
        const { spawn: spawn2 } = await import("child_process");
        const child2 = spawn2(hostPath2, ["--manifest", res.manifestPath, "--locale", currentLocale, ...posArgs], {
          detached: true,
          stdio: "ignore",
          windowsHide: true
        });
        if (child2.pid) {
          _refBoardPids.add(child2.pid);
          child2.on("exit", () => {
            _refBoardPids.delete(child2.pid);
            _logTray("pid " + child2.pid + " exited (manifest)");
          });
          _logTray("tracked pid " + child2.pid + " (GIF manifest) total=" + _refBoardPids.size);
        }
        child2.unref();
        return;
      }
    }
    let refPath = filePath;
    if (path.extname(refPath).toLowerCase() === ".psd") {
      refPath = await resolveForSharp(refPath);
    }
    const WIC_UNSUPPORTED = /* @__PURE__ */ new Set([".webp", ".avif", ".svg", ".heic", ".heif"]);
    const srcExt = path.extname(refPath).toLowerCase();
    if (WIC_UNSUPPORTED.has(srcExt)) {
      try {
        const cacheName = "refboard-" + crypto.createHash("md5").update(refPath).digest("hex") + ".png";
        const pngPath = path.join(cacheDir, cacheName);
        if (!fs.existsSync(pngPath)) {
          const sharpMod = (await import("sharp")).default;
          if (srcExt === ".svg") {
            await sharpMod(refPath, { density: 144 }).resize({ width: 2e3, withoutEnlargement: true }).png().toFile(pngPath);
          } else {
            await sharpMod(refPath).png().toFile(pngPath);
          }
        }
        refPath = pngPath;
      } catch (e) {
        console.error("[RefBoard] WIC-unsupported format conversion failed:", e);
      }
    }
    const refExt = path.extname(refPath).toLowerCase();
    if ([".jpg", ".jpeg", ".png", ".gif", ".webp"].includes(refExt)) {
      try {
        const refStat = fs.statSync(refPath);
        let needScale = refStat.size > 2 * 1024 * 1024;
        if (!needScale) {
          try {
            const refMeta = await (await import("sharp")).default(refPath).metadata();
            needScale = (refMeta.width || 0) > 2e3 || (refMeta.height || 0) > 2e3 || (refMeta.width || 0) * (refMeta.height || 0) > 4e6;
          } catch {
          }
        }
        if (needScale) {
          const tmpDir = path.join(dataDir, "tmp_refboard");
          if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
          const tmpPath = path.join(tmpDir, _id + ".jpg");
          const sharpMod = (await import("sharp")).default;
          await sharpMod(refPath).resize({ width: 1500, withoutEnlargement: true }).jpeg({ quality: 85 }).toFile(tmpPath);
          refPath = tmpPath;
        }
      } catch (e) {
        console.error("[RefBoard] Pre-scale failed:", e);
      }
    }
    const hostPath = resolveRefBoardHostPath();
    if (!hostPath) throw new Error("Reference board host is not bundled yet");
    _logTray("createRefWin: hostPath=" + hostPath);
    const { spawn } = await import("child_process");
    const child = spawn(hostPath, ["--image", refPath, "--locale", currentLocale, ...posArgs], {
      detached: true,
      stdio: "ignore",
      windowsHide: true
    });
    _logTray("createRefWin: spawned pid=" + child.pid + " args: --image " + refPath);
    child.on("error", (e) => { _logTray("createRefWin: spawn ERROR: " + (e?.message || String(e))); });
    if (child.pid) {
      _refBoardPids.add(child.pid);
      child.on("exit", (code) => {
        _refBoardPids.delete(child.pid);
        _logTray("pid " + child.pid + " exited code=" + code);
      });
      _logTray("tracked pid " + child.pid + " (image) total=" + _refBoardPids.size);
    }
    child.unref();
  } catch (error) {
    console.error("[RefBoard] Failed to create reference host:", error);
    throw error;
  }
}
ipcMain.handle("open-ref-board", async (_event, filePath) => {
  if (!isGalleryImage(filePath) && extname(filePath).toLowerCase() !== '.ico') return { ok: false, error: 'Unsupported image format' };
  try {
    _logTray(">>> open-ref-board filePath=" + filePath);
    const [cx, cy] = computeCascadePos();
    await createRefWin(crypto.randomUUID(), filePath, cx, cy);
    _logTray("<<< open-ref-board OK");
    return { ok: true };
  } catch (error) {
    _logTray("!!! open-ref-board FAILED: " + (error?.message || String(error)));
    console.error("[IPC] open-ref-board failed:", error);
    return { ok: false, error: error.message || String(error) };
  }
});
ipcMain.handle("reset-ref-cascade", () => {
  _refCascadeIdx = 0;
});
const SHELL_MENU_KEY = "PixivRefBoard";
const SHELL_MENU_EXTS = ["jpg", "jpeg", "png", "gif", "bmp", "webp", "tiff", "tif", "ico", "heic", "heif", "avif", "svg"];
const SHELL_MENU_ROOT_FULL = `HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations`;
const SHELL_MENU_ROOT_SHORT = `HKCU\\Software\\Classes\\SystemFileAssociations`;
function resolveRefBoardHostPath() {
  const bundled = join(galleryRoot, "refboard", "RefBoardHost.exe");
  return existsSync(bundled) ? bundled : null;
}
function runReg(args) {
  return new Promise((resolve) => {
    import("child_process").then(({ spawn }) => {
      const p = spawn("reg", args, { windowsHide: true });
      let stderr = "";
      p.stderr.on("data", (d) => {
        stderr += d.toString("utf8");
      });
      p.on("error", () => resolve({ code: 1, stderr: "failed to spawn reg.exe" }));
      p.on("close", (code) => resolve({ code: code ?? 1, stderr }));
    }).catch(() => resolve({ code: 1, stderr: "child_process unavailable" }));
  });
}
function buildRegContent(lines) {
  return "\uFEFF" + [
    "Windows Registry Editor Version 5.00",
    "",
    ...lines,
    ""
  ].join("\r\n");
}
async function regImport(lines) {
  const os = await import("os");
  const tmpPath = path.join(os.tmpdir(), `picrand-shell-${Date.now()}-${Math.floor(Math.random() * 1e6)}.reg`);
  try {
    fs.writeFileSync(tmpPath, buildRegContent(lines), "utf16le");
    const r = await runReg(["import", tmpPath]);
    if (r.code !== 0) return { ok: false, error: r.stderr || `reg import exit ${r.code}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  } finally {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
    }
  }
}
ipcMain.handle("install-shell-menu", async () => {
  try {
    const hostPath = resolveRefBoardHostPath();
    if (!hostPath) return { ok: false, error: "RefBoardHost.exe not found" };
    const label = "新建参考板";
    const regEsc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const iconVal = regEsc(hostPath);
    const cmdVal = regEsc(`"${hostPath}" --image "%1"`);
    const lines = [];
    for (const ext of SHELL_MENU_EXTS) {
      const base = `${SHELL_MENU_ROOT_FULL}\\.${ext}\\shell\\${SHELL_MENU_KEY}`;
      lines.push(`[${base}]`, `@="${regEsc(label)}"`, `"Icon"="${iconVal}"`, `[${base}\\command]`, `@="${cmdVal}"`, "");
    }
    return await regImport(lines);
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
});
ipcMain.handle("uninstall-shell-menu", async () => {
  try {
    let anyFail = null;
    for (const ext of SHELL_MENU_EXTS) {
      const basePath = `${SHELL_MENU_ROOT_SHORT}\\.${ext}\\shell\\${SHELL_MENU_KEY}`;
      const r = await runReg(["delete", basePath, "/f"]);
      if (r.code !== 0 && !/找不到|cannot find/i.test(r.stderr)) anyFail = r.stderr;
    }
    return anyFail ? { ok: false, error: anyFail } : { ok: true };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
});
ipcMain.handle("shell-menu-status", async () => {
  try {
    const basePath = `${SHELL_MENU_ROOT_SHORT}\\.jpg\\shell\\${SHELL_MENU_KEY}`;
    const { code } = await runReg(["query", basePath]);
    return { installed: code === 0 };
  } catch {
    return { installed: false };
  }
});
const gotLock = app.requestSingleInstanceLock({ pixivFolder });
if (!gotLock) {
  if (DEBUG_PERF) {
    appendBoundedLog(path.join(os.tmpdir(), 'picrand-oversize-debug.log'), `[${new Date().toISOString()}] second instance detected, exiting (old process is still running)\n`)
  }
  app.exit(0);
}
const lifetimePipe = app.commandLine.getSwitchValue('pixiv-lifetime-pipe')
const rawParentPid = Number(app.commandLine.getSwitchValue('pixiv-parent-pid'))
const pixivParentPid = Number.isInteger(rawParentPid) && rawParentPid > 0 ? rawParentPid : 0
let pixivParent: ReturnType<typeof createConnection> | undefined
async function allowParentForeground() {
  if (process.platform !== 'win32' || !pixivParentPid) return
  try {
    const { allowSetForeground } = await _getRefWinMod()
    allowSetForeground(pixivParentPid)
  } catch {}
}
const backfill = new SourceBackfill()
function reportProgress(event: Electron.IpcMainInvokeEvent) {
  return (done: number) => {
    if (!event.sender.isDestroyed()) event.sender.send('pixiv-source-progress', done)
  }
}
ipcMain.handle('pixiv-source-scan', (event, folder: string) => {
  if (!isGallery(event) || !getAllFolders().some(f => resolveStoredPath(f.path) === folder)) throw Error('Unknown folder')
  return backfill.scan(folder, reportProgress(event))
})
ipcMain.handle('pixiv-source-apply', (event, token: string, rows: number[]) => {
  if (!isGallery(event)) throw Error('Unknown sender')
  return backfill.apply(token, rows, reportProgress(event), (file:string) => {
    const record=fileRecord(file)
    const row=getDb().prepare('SELECT folder_id FROM images WHERE file_path=?').get(file)
    if (record && row) {
      const folderId=Number(row.folder_id)
      notifyChanges(folderId,reconcile(folderId,[asImage(record,0)],[]))
    }
  })
})
async function getSourceId(event: Electron.IpcMainInvokeEvent, filePath: string) {
  if (!isGallery(event) || !pixivParent?.writable || typeof filePath !== 'string' || !path.isAbsolute(filePath)) return null
  return (await resolveSource(filePath))?.id ?? null
}
ipcMain.handle('pixiv-source-id', getSourceId)
ipcMain.handle('open-pixiv-source', async (event, filePath: string) => {
  const id = await getSourceId(event, filePath)
  if (!id || !pixivParent?.writable) return false
  await allowParentForeground()
  pixivParent.write(JSON.stringify({ type: 'open-artwork', id }) + '\n')
  return true
})
if (gotLock && lifetimePipe) {
  const closeWithPixiv = () => {
    if (allowClose) return
    allowClose = true
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close()
    else app.quit()
  }
  const parent = pixivParent = createConnection(lifetimePipe)
  parent.once('close', closeWithPixiv)
  parent.on('error', closeWithPixiv)
  createInterface({ input: parent }).on('line', action => {
    if (allowClose || !mainWindow || mainWindow.isDestroyed()) return
    if (action === 'new') void chooseRefBoardImage().catch(console.error)
    else if (action === 'hide' || action === 'show' || action === 'close') void _refBoardWindows(action)
  })
}
app.on("second-instance", (_event, args, _cwd, extra) => {
  const directory = folderArgument(typeof extra?.pixivFolder === 'string' ? ['--pixiv-folder=' + extra.pixivFolder] : args)
  if (directory) pixivFolder = directory
  if (mainWindow && !mainWindow.isDestroyed()) {
    showWindow();
    if (directory && !mainWindow.webContents.isLoadingMainFrame()) mainWindow.webContents.send('pixiv-open-folder', directory)
  } else {
    createWindow()
  }
});
try {
  const { crashReporter } = require("electron");
  crashReporter.start({ productName: "Prism", companyName: "Prism", submitURL: "", uploadToServer: false });
} catch {
}
app.whenReady().then(() => {
  ensureDataDirs();
  cleanupTempFrames();
  initDatabase(dataDir);
  registerPicRandProtocol();
  createWindow();
  if (DEBUG_PERF) {
    appendBoundedLog(path.join(dataDir, "perf-probe.log"), `[boot] ${new Date().toISOString()} exe=${app.getPath("exe")}\n`);
    let _hbLast = Date.now();
    _hbInterval = setInterval(() => {
      const now = Date.now();
      const gap = now - _hbLast;
      _hbLast = now;
      if (gap > 800) {
        appendBoundedLog(path.join(dataDir, "perf-probe.log"), `[heartbeat] gap=${gap}ms\n`);
      }
    }, 500);
    _memProbeInterval = setInterval(() => {
      try {
        const mu = process.memoryUsage();
        const rss = Math.round(mu.rss / 1024 / 1024);
        const heap = Math.round(mu.heapUsed / 1024 / 1024);
        const heapTotal = Math.round(mu.heapTotal / 1024 / 1024);
        const ext = Math.round(mu.external / 1024 / 1024);
        const ab = Math.round(mu.arrayBuffers / 1024 / 1024);
        const native = rss - heapTotal - ext;
        const metrics = app.getAppMetrics();
        const parts: string[] = [
          `main=${rss}MB`, `heap=${heap}MB`, `heapTotal=${heapTotal}MB`,
          `ext=${ext}MB`, `ab=${ab}MB`, `native=${native}MB`,
          `cpuRun=${_cpuRunning}`,
        ];
        for (const m of metrics) {
          const mb = Math.round((m.memory?.workingSetSize || 0) / 1024);
          if (m.type !== 'Browser') parts.push(`${m.type || m.name || 'proc'}=${mb}MB`);
        }
        appendBoundedLog(path.join(dataDir, "memory-probe.log"), `[${new Date().toISOString()}] ${parts.join(" ")}\n`);
      } catch {
      }
    }, 3000);
  }
  mainWindow?.on("maximize", () => mainWindow?.webContents.send("window-state-changed", true));
  mainWindow?.on("unmaximize", () => mainWindow?.webContents.send("window-state-changed", false));
  mainWindow?.on("minimize", () => mainWindow?.webContents.send("window-state-changed", "minimized"));
  mainWindow?.on("restore", () => {
    mainWindow?.webContents.send("window-state-changed", "restored");
  });
  mainWindow?.on("show", () => {
  });
}).catch(error => {
  dialog.showErrorBox('Prism 图库', '图库启动失败，请重新打开。\n' + error.message)
  app.exit(1)
});
function cleanupOnExit() {
  try {
    const rmSync = require("fs").rmSync;
    if (fs.existsSync(cacheDir)) {
      try {
        const keepSet = /* @__PURE__ */ new Set();
        const folders = getAllFolders();
        for (const f of folders) {
          const cover = getFolderStoredCover(f.id);
          if (cover) {
            const tp = discoverThumbnailPath(resolveStoredPath(cover) || cover);
            if (tp) keepSet.add(tp);
          }
          const rows = getDb().prepare("SELECT thumbnail_path FROM images WHERE folder_id = ? AND thumbnail_path IS NOT NULL AND thumbnail_path != ? ORDER BY modify_time DESC LIMIT 10").all(f.id, "");
          for (const r of rows) {
            if (r.thumbnail_path && fs.existsSync(r.thumbnail_path)) keepSet.add(r.thumbnail_path);
          }
        }
        const cacheFiles = require("fs").readdirSync(cacheDir);
        for (const cf of cacheFiles) {
          if (cf.startsWith("psd-")) {
            keepSet.add(path.join(cacheDir, cf));
          }
        }
        for (const cf of cacheFiles) {
          const fullP = path.join(cacheDir, cf);
          if (!keepSet.has(fullP)) {
            try {
              require("fs").unlinkSync(fullP);
            } catch {
            }
          }
        }
      } catch (e) {
        try {
          rmSync(cacheDir, { recursive: true, force: true });
        } catch {
        }
      }
    }
    const framesDir = require("path").join(require("os").tmpdir(), "picrand-frames");
    if (fs.existsSync(framesDir)) {
      try {
        rmSync(framesDir, { recursive: true, force: true });
      } catch {
      }
    }
    try {
      const tmp = require("os").tmpdir();
      for (const f of require("fs").readdirSync(tmp)) {
        if (f.startsWith("picrand-") && (f.endsWith(".cjs") || f.endsWith(".log"))) {
          try {
            require("fs").unlinkSync(require("path").join(tmp, f));
          } catch {
          }
        }
      }
    } catch {
    }
    const refTmp = require("path").join(dataDir, "tmp_refboard");
    if (fs.existsSync(refTmp)) {
      try {
        rmSync(refTmp, { recursive: true, force: true });
      } catch {
      }
    }
    const logF = require("path").join(dataDir, "thumbnail-errors.log");
    if (fs.existsSync(logF)) {
      try {
        require("fs").unlinkSync(logF);
      } catch {
      }
    }
    if (_refBoardPids.size > 0) {
      for (const pid of _refBoardPids) {
        try {
          process.kill(pid);
        } catch {
        }
      }
      _refBoardPids.clear();
    }
  } catch {
  }
}
app.on("before-quit", (event) => {
  if (backfill.pending) {
    event.preventDefault()
    allowClose = true
    void backfill.stop().then(() => app.quit())
    return
  }
  // 清理定时器，释放事件循环引用，防止进程残留
  if (_hbInterval) { clearInterval(_hbInterval); _hbInterval = null }
  if (_gcInterval) { clearInterval(_gcInterval); _gcInterval = null }
  if (_memProbeInterval) { clearInterval(_memProbeInterval); _memProbeInterval = null }
  // 销毁 PSD Worker 池（worker_threads 不销毁会阻塞事件循环）
  _terminatePsdPoolNow()
  if (mainWindow && !mainWindow.isDestroyed()) saveWindowBounds(windowBoundsPath, mainWindow)
  // 显式置空 mainWindow，防止退出序列中其他回调在已销毁窗口上操作
  mainWindow = null
  if (tray) {
    try {
      tray.destroy();
    } catch {
    }
    tray = null;
  }
  try {
    stopWatching();
  } catch {
  }
  try {
    const cfg = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, "utf-8")) : {};
    if (cfg.pinboardEnabled !== false && cfg.pinboardMemoryEnabled === false) {
      writePinboards({ currentId: null, boards: [] });
    }
  } catch {
  }
});
app.on("window-all-closed", () => {
  cleanupOnExit();
  closeDatabase();
  // app.quit() 只是"请求"退出，若事件循环仍有活跃句柄（native addon 线程、
  // 目录监听器 子进程 exit 监听器等）则进程不终止。用 app.exit(0) 强制退出，
  // 绕过事件循环阻塞。Crashpad/GPU/Utility 子进程由 Chromium 自动回收。
  // 销毁托盘图标，避免 app.exit(0) 跳过 before-quit 时留下幽灵托盘图标
  // (Windows 只在鼠标划过/定时刷新时探测死进程图标并清除)。
  if (tray) {
    try { tray.destroy(); } catch {}
    tray = null;
  }
  if (process.platform !== "darwin") app.exit(0)
});
