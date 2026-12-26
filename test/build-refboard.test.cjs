'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectToolchain } = require('../scripts/build-refboard.cjs');
const tools = { cmake: 'cmake version 4.0', ninja: '1', windres: '1', 'g++': 'x86_64-w64-mingw32' };
const query = (cmd) => tools[cmd] || '';
test('RefBoard prefers VS 2022 x64 and accepts an explicit MinGW override', () => {
  const both = cmd => cmd.endsWith('vswhere.exe') ? '17.9' : query(cmd);
  assert.deepEqual(selectToolchain('auto', both).args, ['-G', 'Visual Studio 17 2022', '-A', 'x64']);
  assert.equal(selectToolchain('mingw', both).name, 'mingw');
});
test('RefBoard Ninja uses Release without a VS platform argument', () => {
  const { args } = selectToolchain('auto', query);
  assert.ok(args.includes('Ninja') && args.includes('-DCMAKE_BUILD_TYPE=Release') && !args.includes('-A'));
});
test('RefBoard diagnoses missing tools and rejects 32-bit compilers', () => {
  assert.throws(() => selectToolchain('auto', () => ''), /CMake/);
  assert.throws(() => selectToolchain('msvc', query), /Windows SDK/);
  assert.throws(() => selectToolchain('auto', cmd => cmd === 'g++' ? 'i686-w64-mingw32' : query(cmd)), /MinGW/);
  assert.throws(() => selectToolchain('unknown', query), /PRISM_REFBOARD_TOOLCHAIN/);
});

test('x86 selects Win32 or an i686 compiler without mixing x64 outputs', () => {
  const both = cmd => cmd.endsWith('vswhere.exe') ? '17.9' : query(cmd);
  assert.equal(selectToolchain('auto', both, 'ia32').args.at(-1), 'Win32');
  assert.equal(selectToolchain('auto', cmd => cmd === 'g++' ? 'i686-w64-mingw32' : query(cmd), 'ia32').name, 'mingw');
  assert.throws(() => selectToolchain('mingw', query, 'ia32'), /ia32/);
});
