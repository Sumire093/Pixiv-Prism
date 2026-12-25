const fs = require('fs')
const path = require('path')
const { parentPort, workerData } = require('worker_threads')
const exts = new Set(require('./image-formats.json'))
const deadline = Date.now() + 8000
let aborted = false
const allFiles = []
let realCount = 0, totalSize = 0
// BFS: queue instead of recursion - shallow multi-dir scan first
const queue = [workerData.dir]
while (queue.length > 0) {
  if (Date.now() > deadline) { aborted = true; break }
  const dir = queue.shift()
  let items
  try { items = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
  for (const entry of items) {
    if (Date.now() > deadline) { aborted = true; break }
    if (entry.isDirectory()) { queue.push(path.join(dir, entry.name)); continue }
    if (entry.isFile() && exts.has(path.extname(entry.name).toLowerCase())) {
      let st
      try { st = fs.statSync(path.join(dir, entry.name)) } catch { continue }
      realCount++; totalSize += st.size
      if (realCount <= 5000) { allFiles.push({ path: path.join(dir, entry.name), time: st.mtimeMs, size: st.size }) }
      if (realCount >= 5000) { aborted = true; break }
    }
  }
}
// 超时或达到上限时，用已扫到的图片作为结果
allFiles.sort((a, b) => b.time - a.time)
const latest = allFiles.length > 0 ? allFiles[0] : null
const recent = allFiles.filter(f => !latest || f.path !== latest.path).slice(0, 3)
// 即使 aborted 且 allFiles 为空，也发回已有数据
if (aborted && allFiles.length === 0) {
  // 没扫到任何图，尝试用一个非空 fallback
  parentPort.postMessage({ aborted, realCount: realCount || 0, totalSize, latestPath: null, recentPaths: [], countCapped: true })
} else {
  parentPort.postMessage({ aborted, realCount, totalSize, latestPath: latest ? latest.path : null, recentPaths: recent.map(f => f.path), countCapped: aborted })
}
