'use strict';
const fs = require('node:fs/promises');

// A missing or inaccessible file is not proof of a successful recycle operation.
async function recycleImage(file, sendToTrash) {
  try {
    if (!(await fs.lstat(file)).isFile()) return false;
    await sendToTrash(file);
    // Some backends resolve without moving the file. Treat that as failure.
    try {
      await fs.lstat(file);
    } catch (error) {
      return error.code === 'ENOENT';
    }
  } catch {
    // Never fall back to permanent deletion.
  }
  return false;
}
module.exports = { recycleImage };
