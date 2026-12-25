const { parentPort, workerData } = require('worker_threads')
const fs = require('fs')
const path = require('path')
const exts = new Set(require('./image-formats.json'))
let count = 0
const stack = [workerData.dir]
while (stack.length) {
  const cur = stack.pop()
  let entries
  try { entries = fs.readdirSync(cur, { withFileTypes: true }) } catch { continue }
  for (const entry of entries) {
    if (entry.isDirectory()) { stack.push(path.join(cur, entry.name)); continue }
    if (entry.isFile() && exts.has(path.extname(entry.name).toLowerCase())) { count++; if (count >= workerData.limit) { parentPort.postMessage(true); return } }
  }
}
parentPort.postMessage(false)
