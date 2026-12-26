'use strict';
const path = require('node:path');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
process.chdir(root);
process.env.PRISM_TARGET_ARCH = 'ia32';
const {electronVersion, electronDist} = require('../electron-builder.config.cjs');
const run = (...args) => execFileSync(process.execPath, args, {stdio:'inherit', windowsHide:true});

async function build(){
  const name = 'electron-v' + electronVersion + '-win32-ia32.zip';
  const checksum = '78cf4392c22765c0ce50c9e91458e742df9f05bb3600fe68376e268a0ed6c2cb';
  const zip = await require('@electron/get').downloadArtifact({
    version:electronVersion, artifactName:'electron', platform:'win32', arch:'ia32',
    checksums:{[name]:checksum}
  });
  const digest = require('node:crypto').createHash('sha256');
  for await (const chunk of fs.createReadStream(zip)) digest.update(chunk);
  if(digest.digest('hex') !== checksum) throw new Error('Unexpected Electron ia32 checksum');
  await require('@electron-internal/extract-zip').extract(zip,{dir:electronDist});
  run('scripts/stage-gallery.cjs');
  run(require.resolve('electron-builder/cli'),'--win','nsis','--ia32','--config','electron-builder.installer.cjs');
  run('scripts/verify-installer.cjs');
}
build().catch(error=>{console.error(error);process.exitCode=1});
