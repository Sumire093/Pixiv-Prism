'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function probe(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function selectToolchain(mode, query = probe, arch = 'x64') {
  const x86 = arch === 'ia32';
  if (!['auto', 'msvc', 'mingw'].includes(mode)) {
    throw new Error('PRISM_REFBOARD_TOOLCHAIN must be auto, msvc or mingw');
  }
  if (!query('cmake', ['--version'])) throw new Error('Install CMake 3.21+ and add it to PATH.');
  if (mode !== 'mingw') {
    const vswhere = path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)',
      'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
    const version = query(vswhere, ['-products', '*', '-version', '[17.0,18.0)', '-latest',
      '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationVersion']);
    if (version.startsWith('17.')) return { name: 'msvc', args: ['-G', 'Visual Studio 17 2022', '-A', x86 ? 'Win32' : 'x64'] };
  }
  if (mode !== 'msvc' && (x86 ? /^i[3-6]86-.*mingw/ : /^x86_64-.*mingw/).test(query('g++', ['-dumpmachine'])) &&
      query('ninja', ['--version']) && query('windres', ['--version'])) {
    return { name: 'mingw', args: ['-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release',
      '-DCMAKE_CXX_COMPILER=g++'] };
  }
  throw new Error('No compatible ' + arch + ' toolchain (' + mode + '). Install Visual Studio 2022 Build Tools ' +
    'with Desktop development with C++ and Windows SDK, or add MinGW-w64 ' + arch + ' (g++, windres) and Ninja to PATH.');
}

function buildRefBoard() {
  const arch = process.env.PRISM_TARGET_ARCH || 'x64';
  const { name, args } = selectToolchain(process.env.PRISM_REFBOARD_TOOLCHAIN || 'auto', probe, arch);
  const source = path.resolve(__dirname, '../prism-gallery/refboard-d2d');
  const build = path.join(source, 'build', arch === 'ia32' ? name + '-ia32' : name);
  const run = flags => execFileSync('cmake', flags, { stdio: 'inherit', windowsHide: true });
  console.log('Building RefBoardHost (' + arch + ', ' + name + ')');
  run(['-S', source, '-B', build, '-DPRISM_ARCH=' + arch, ...args]);
  run(['--build', build, '--config', 'Release', '--target', 'RefBoardHost']);
  const file = path.join(build, 'Release', 'RefBoardHost.exe');
  if (!fs.statSync(file).isFile()) throw new Error('Missing ' + file);
  return file;
}

if (require.main === module) buildRefBoard();
module.exports = { buildRefBoard, selectToolchain };
