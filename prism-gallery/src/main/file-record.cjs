'use strict';
const fs = require('node:fs');
function fileRecord(path) {
  const s = fs.statSync(path, {bigint:true});
  if (!s.isFile()) return null;
  return {
    path, size:Number(s.size), mtimeMs:Number(s.mtimeNs/1000000n),
    // Avoid precision loss in large NTFS file IDs, inode reuse and ambiguous hard links.
    key:s.ino && s.nlink===1n ? [s.dev,s.ino,s.birthtimeNs].join(':') : ''
  };
}
module.exports={fileRecord};
