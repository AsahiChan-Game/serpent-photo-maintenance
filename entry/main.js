'use strict';

const fs = require('node:fs');
const path = require('node:path').win32;
const MIN_FREE_BYTES = 20n * 1024n * 1024n * 1024n;
const CONFIG_KEY = 'storage-config';
const RESULT_KEY = 'storage-report';
const SCOPE = Object.freeze({scope: 'library'});

function normalizeDirectory(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) {
    throw new Error('请填写本地目录的完整路径。');
  }
  const input = value.trim().replace(/\//g, '\\');
  if (!/^[A-Za-z]:\\/.test(input) || /[\x00-\x1f<>"|?*]/.test(input) || input.slice(2).includes(':')) {
    throw new Error('仅接受盘符开头的本地绝对目录，例如 D:\\摄影原片；不接受网络、设备或相对路径。');
  }
  const segments = input.slice(3).split('\\').filter(Boolean);
  if (segments.length > 64) throw new Error('目录层级过深；最多检查 64 级目录。');
  if (segments.some(segment => segment === '.' || segment === '..' || /[. ]$/.test(segment)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment))) {
    throw new Error('路径包含不明确的目录片段或保留名称，请使用实际完整目录。');
  }
  return path.normalize(input);
}

function samePath(left, right) {
  const key = value => path.normalize(value).replace(/\\+$/, '').toLowerCase();
  return key(left) === key(right);
}

function checkDirectory(value, io = fs) {
  const directory = normalizeDirectory(value);
  if (typeof io.statfsSync !== 'function') throw new Error('当前 Node 运行时不支持容量检查，请升级宿主后再试。');
  const root = path.parse(directory).root;
  const segments = directory.slice(root.length).split('\\').filter(Boolean);
  // Only inspect the requested path and its ancestors; never enumerate contents.
  let current = root;
  for (const segment of [null, ...segments]) {
    if (segment !== null) current = path.join(current, segment);
    const stat = io.lstatSync(current);
    if (stat.isSymbolicLink()) throw new Error('目录或上级目录是符号链接/联接；已停止此项检查。');
    if (!stat.isDirectory()) throw new Error('路径或上级路径不是目录。');
    const resolved = io.realpathSync(current);
    if (!samePath(resolved, current)) throw new Error('目录经过重定向或联接；已停止此项检查。');
  }
  const volume = io.statfsSync(directory, {bigint: true});
  const values = ['bsize', 'blocks', 'bfree', 'bavail'].map(key => volume[key]);
  if (values.some(value => typeof value !== 'bigint' || value < 0n) || volume.bsize === 0n
      || volume.blocks === 0n || volume.bfree > volume.blocks || volume.bavail > volume.bfree) {
    throw new Error('系统返回的容量数据无效，本次不判断空间是否充足。');
  }
  const total = volume.bsize * volume.blocks;
  const free = volume.bsize * volume.bfree;
  const available = volume.bsize * volume.bavail;
  return {
    ok: true,
    directory,
    volume: root,
    totalBytes: total.toString(),
    usedBytes: (total - free).toString(),
    freeBytes: free.toString(),
    availableBytes: available.toString(),
    availablePercent: Number(available * 10000n / total) / 100,
    lowSpaceWarning: available < MIN_FREE_BYTES || available * 10n < total,
  };
}

function inspectConfiguredDirectories(raw, io = fs) {
  const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return [
    ['originalsPath', '原片目录'],
    ['libraryPath', '用户指定资源库目录'],
  ].map(([key, label]) => {
    try { return {role: key, label, ...checkDirectory(config[key], io)}; }
    catch (error) {
      const safeCode = ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EIO'].includes(error?.code) ? error.code : null;
      const messages = {
        ENOENT: '目录不存在或盘符未连接。', EACCES: '无权读取该目录。', EPERM: '系统拒绝读取该目录。',
        ENOTDIR: '路径中包含非目录项。', EIO: '系统读取目录失败；未判断磁盘健康。',
      };
      return {role: key, label, ok: false, message: safeCode ? messages[safeCode] : String(error?.message || '检查失败。')};
    }
  });
}

async function setup(context) {
  const serpent = context?.serpent ?? context;
  const library = await serpent.library.inspect();
  // v0.1.4 guest projection exposes {id, displayName}, not raw MCP {libraryId, ...}.
  if (typeof library?.id !== 'string' || !library.id) throw new Error('请在已打开的摄影资源库中启用插件。');
  const libraryId = library.id;
  let busy = false;
  serpent.commands.register('check', async invocation => {
    if (busy) throw new Error('存储检查正在进行，请稍后。');
    for (const target of [invocation?.targetLibraryId, invocation?.invocation?.libraryId]) {
      if (target !== undefined && target !== libraryId) throw new Error('不能在其他资源库执行本实例的检查。');
    }
    busy = true;
    try {
      const config = await serpent.storage.get(CONFIG_KEY, SCOPE);
      const report = {
        schemaVersion: 1,
        checkedAt: new Date().toISOString(),
        libraryId,
        libraryName: typeof library.displayName === 'string' ? library.displayName : libraryId,
        items: inspectConfiguredDirectories(config),
        notes: [
          '容量是目录所在卷的容量，不是这个目录的文件大小；同一卷的空间不能重复相加。',
          '资源库路径由用户填写，未读取数据库，也未证明它属于当前打开的库。',
          '仅为检查时刻的空间快照；未判断 SSD/HDD、SMART 硬盘健康、可写性或备份完成情况。',
          '不扫描目录内容，不读取照片，不清理缓存，不移动或复制文件。',
        ],
      };
      await serpent.storage.set(RESULT_KEY, report, SCOPE);
    } finally { busy = false; }
  });
}

exports.setup = setup;
exports.dispose = async function dispose() {};
exports.normalizeDirectory = normalizeDirectory;
exports.checkDirectory = checkDirectory;
exports.inspectConfiguredDirectories = inspectConfiguredDirectories;
