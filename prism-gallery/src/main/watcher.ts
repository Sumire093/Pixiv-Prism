import { appendFileSync } from 'fs'
import { join } from 'path'
import { Worker } from 'worker_threads'
import { app } from 'electron'
import type { FileRecord } from './image-index'

type Batch = { entries: FileRecord[], removed: string[], full: boolean }
let activeChild: Worker | null = null
let watchedFolder: string | null = null
let timer: ReturnType<typeof setTimeout> | undefined

const DEBUG_PERF = process.env.PRISM_DEBUG_PERF === '1'

function probe(message: string) {
  console.log('[watcher]', message)
  if (!DEBUG_PERF) return
  try { appendFileSync(join(app.getPath('userData'), 'perf-probe.log'), '[watcher] ' + new Date().toISOString() + ' ' + message + '\n') } catch {}
}

export function startWatching(folder: string, onBatch: (batch: Batch) => void, retries = 0) {
  stopWatching()
  watchedFolder = folder
  probe('start: ' + folder.slice(-60))
  const worker = new Worker(join(__dirname, 'watcher-worker.cjs'), {workerData: {dir:folder}})
  activeChild = worker
  worker.on('message', message => {
    if (worker !== activeChild) return
    if (message.ready) return probe('ready: 0ms')
    if (message.error) return probe(message.error)
    try { onBatch(message) } catch (e) { probe(String(e)) }
  })
  worker.on('error', e => probe(String(e)))
  worker.on('exit', () => {
    if (worker !== activeChild) return
    activeChild = null
    if (retries < 3) timer = setTimeout(() => startWatching(folder, onBatch, retries + 1), 2000 * (retries + 1))
  })
}

export function stopWatching() {
  clearTimeout(timer)
  const worker = activeChild
  activeChild = null
  watchedFolder = null
  if (worker) void worker.terminate().catch(() => {})
}
export function getWatchedFolder() { return watchedFolder }
export function isWatching() { return !!activeChild }
