'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {normalizeDirectory, checkDirectory, inspectConfiguredDirectories} = require('../entry/main.js');
const pluginRoot = path.resolve(__dirname, '..');
const GiB = 1024n ** 3n;

function mockFs(options = {}) {
  const calls = [];
  const io = {
    lstatSync(directory) {
      calls.push(['lstat', directory]);
      if (directory === options.missing) { const error = new Error('private diagnostic'); error.code = 'ENOENT'; throw error; }
      return {isSymbolicLink: () => directory === options.link, isDirectory: () => directory !== options.file};
    },
    realpathSync(directory) { calls.push(['realpath', directory]); return directory === options.redirect ? 'Z:\\redirect' : directory; },
    statfsSync(directory, config) {
      assert.equal(config.bigint, true); calls.push(['statfs', directory]);
      return options.volume ?? {bsize: 1n, blocks: 1000n * GiB, bfree: 350n * GiB, bavail: 300n * GiB};
    },
  };
  return {io, calls};
}

test('normalizes local drive absolute directories and permits an explicitly requested drive root', () => {
  assert.equal(normalizeDirectory('d:/Photos/Originals'), 'd:\\Photos\\Originals');
  assert.equal(normalizeDirectory('C:\\'), 'C:\\');
});

test('rejects UNC/device/relative paths, traversal, ADS and Windows reserved names before filesystem access', () => {
  const {io, calls} = mockFs();
  for (const value of ['\\\\server\\photos', '//server/photos', '\\\\?\\C:\\photos', 'C:photos', '/photos', 'photos',
    'C:\\photos\\..\\secret', 'C:\\photos\\.\\next', 'C:\\photos:stream', 'C:\\A.\\B', 'C:\\A \\B', 'D:\\NUL.txt', 'D:\\x?y', 'D:\\x\u0000y']) {
    assert.throws(() => checkDirectory(value, io), undefined, value);
  }
  assert.deepEqual(calls, []);
});

test('rejects empty, nonstring and excessively deep paths', () => {
  for (const value of [null, {}, '', ' ', 'C:\\' + 'a\\'.repeat(65)]) assert.throws(() => normalizeDirectory(value));
});

test('volume calculation distinguishes free bytes and user-available bytes without assuming folder size', () => {
  const {io, calls} = mockFs();
  const report = checkDirectory('D:\\Photos\\Originals', io);
  assert.equal(report.totalBytes, (1000n * GiB).toString());
  assert.equal(report.usedBytes, (650n * GiB).toString());
  assert.equal(report.freeBytes, (350n * GiB).toString());
  assert.equal(report.availableBytes, (300n * GiB).toString());
  assert.equal(report.availablePercent, 30);
  assert.equal(report.lowSpaceWarning, false);
  assert.deepEqual(calls.map(item => item[0]), ['lstat', 'realpath', 'lstat', 'realpath', 'lstat', 'realpath', 'statfs']);
});

test('warns for low percentage or low absolute capacity', () => {
  for (const [blocks, available] of [[1000n, 99n], [100n, 19n]]) {
    const {io} = mockFs({volume: {bsize: GiB, blocks, bfree: available, bavail: available}});
    assert.equal(checkDirectory('D:\\Photos', io).lowSpaceWarning, true);
  }
});

test('rejects symbolic links at any ancestor before requesting capacity', () => {
  for (const link of ['D:\\', 'D:\\Photos', 'D:\\Photos\\Originals']) {
    const {io, calls} = mockFs({link});
    assert.throws(() => checkDirectory('D:\\Photos\\Originals', io), /符号链接/);
    assert.equal(calls.some(([method]) => method === 'statfs'), false);
  }
});

test('rejects realpath redirection and nondirectory ancestors', () => {
  assert.throws(() => checkDirectory('D:\\Photos\\Originals', mockFs({redirect: 'D:\\Photos'}).io), /重定向/);
  assert.throws(() => checkDirectory('D:\\Photos\\Originals', mockFs({file: 'D:\\Photos'}).io), /不是目录/);
});

test('reports missing path independently and does not expose raw filesystem diagnostics', () => {
  const {io} = mockFs({missing: 'D:\\Photos'});
  const results = inspectConfiguredDirectories({originalsPath: 'D:\\Photos', libraryPath: 'C:\\Catalog'}, io);
  assert.equal(results.length, 2);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].message, '目录不存在或盘符未连接。');
  assert.equal(results[1].ok, true);
});

test('both paths must be explicitly provided, unknown config fields never trigger IO', () => {
  const {io, calls} = mockFs();
  const result = inspectConfiguredDirectories({archive: 'D:\\OtherPlugin', state: 'C:\\Secret'}, io);
  assert.equal(result.every(item => item.ok === false), true);
  assert.deepEqual(calls, []);
});

test('fails clearly when statfs is unavailable or capacity figures are invalid', () => {
  assert.throws(() => checkDirectory('D:\\Photos', {}), /不支持容量检查/);
  for (const volume of [
    {bsize: 0n, blocks: 100n, bfree: 20n, bavail: 20n},
    {bsize: 1n, blocks: 100n, bfree: 20n, bavail: 30n},
    {bsize: 1n, blocks: 100n, bfree: 120n, bavail: 20n},
    {bsize: 1, blocks: 100, bfree: 20, bavail: 20},
  ]) assert.throws(() => checkDirectory('D:\\Photos', mockFs({volume}).io), /容量数据无效/);
});

function loadPlugin(io) {
  const exports = {};
  vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'entry/main.js'), 'utf8'), {
    exports,
    require(name) {
      if (name === 'node:fs') return io;
      if (name === 'node:path') return path;
      throw new Error('unexpected module ' + name);
    },
  }, {filename: 'storage-plugin-main.js'});
  return exports;
}

function host(libraryResult = {id: 'test-library', displayName: 'Test catalog'}) {
  const commands = new Map(); const storageCalls = []; const values = new Map();
  values.set('storage-config', {originalsPath: 'D:\\Photos', libraryPath: 'C:\\Catalog'});
  const serpent = {
    library: {inspect: async () => libraryResult},
    commands: {register: (id, handler) => commands.set(id, handler)},
    storage: {
      get: async (key, scope) => { storageCalls.push(['get', key, scope.scope]); return values.get(key) ?? null; },
      set: async (key, value, scope) => { storageCalls.push(['set', key, scope.scope]); values.set(key, value); },
    },
  };
  return {serpent, commands, storageCalls, values};
}

test('setup follows actual projected library id, performs no filesystem scan, and uses its own library storage keys', async () => {
  const {io, calls} = mockFs(); const plugin = loadPlugin(io); const state = host();
  await plugin.setup({serpent: state.serpent});
  assert.deepEqual(calls, []);
  assert.deepEqual(state.storageCalls, []);
  await state.commands.get('check')({targetLibraryId: 'test-library', invocation: {libraryId: 'test-library'}});
  assert.deepEqual(state.storageCalls, [['get', 'storage-config', 'library'], ['set', 'storage-report', 'library']]);
  const report = state.values.get('storage-report');
  assert.equal(report.libraryId, 'test-library');
  assert.equal(report.items.length, 2);
  assert.equal(report.items.every(item => item.ok), true);
  assert.equal(report.notes.some(note => note.includes('SMART')), true);
});

test('rejects raw MCP-shaped library data and cross-library invocation before any filesystem IO', async () => {
  const {io, calls} = mockFs(); const plugin = loadPlugin(io);
  await assert.rejects(plugin.setup({serpent: host({libraryId: 'wrong-shape'}).serpent}), /已打开/);
  const state = host(); await plugin.setup({serpent: state.serpent});
  await assert.rejects(state.commands.get('check')({targetLibraryId: 'other'}), /其他资源库/);
  await assert.rejects(state.commands.get('check')({targetLibraryId: 'test-library', invocation: {libraryId: 'other'}}), /其他资源库/);
  assert.deepEqual(calls, []);
  assert.deepEqual(state.storageCalls, []);
});

test('manifest has an independent id, bounded read-only capabilities and no unfinished buttons', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'serpent-plugin.json'), 'utf8'));
  assert.equal(manifest.id, 'local.photography.storage-inspector');
  assert.equal(manifest.name, '摄影库维护');
  assert.equal(manifest.runtime.instanceScope, 'library');
  assert.equal(manifest.runtime.mode, 'unrestricted');
  assert.deepEqual(manifest.permissions, ['library.read', 'storage.read', 'storage.write', 'ui.workspace', 'ui.settings']);
  assert.deepEqual(manifest.contributes.commands.map(command => command.id), ['check']);
  for (const view of manifest.contributes.views) assert.equal(fs.existsSync(path.join(pluginRoot, view.entry)), true);
});
