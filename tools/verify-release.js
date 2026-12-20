#!/usr/bin/env node
'use strict';
// 校验 GitHub Release 附件完整性：把每个附件的 digest（sha256，由 GitHub 计算）与本地文件/分片 SHA256 比对，
// 不需要下载几十 GB，就能确认「上传的分卷 == 本地切出来的分卷」以及小文件一致。
// 用法: node tools/verify-release.js <tag> <分卷所在目录|安装程序目录> [本地模型目录] ...
//   · 分卷前缀参数从目录里实际文件推断：payload.zip.part### / models.zip.part###
//   · 小文件按文件名在给定目录里找（installer-full.exe 对应 睦子米安装程序.exe，mutsumi-online-installer.exe 对应 _upload/ 或 release/installer/）
// Token: 环境变量 GITHUB_TOKEN，或 panel-data/github-token.txt
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OWNER = 'Shitsurokumei', REPO = 'mutsumi-bot';
const CURL = 'C:\\Windows\\System32\\curl.exe';
const [tag, ...dirs] = process.argv.slice(2);
if (!tag || !dirs.length) { console.error('用法: node tools/verify-release.js <tag> <目录...>'); process.exit(1); }
const TOKEN = (process.env.GITHUB_TOKEN || fs.readFileSync(path.join(ROOT, 'panel-data', 'github-token.txt'), 'utf8')).trim();

const tmp = path.join(os.tmpdir(), 'mutsumi-release-' + tag + '.json');
execFileSync(CURL, ['-sS', '--max-time', '30', '--retry', '3', '--retry-all-errors',
  '-H', 'Authorization: Bearer ' + TOKEN, '-H', 'Accept: application/vnd.github+json', '-H', 'User-Agent: mutsumi-verify',
  '-o', tmp, `https://api.github.com/repos/${OWNER}/${REPO}/releases/tags/${encodeURIComponent(tag)}`], { windowsHide: true });
const rel = JSON.parse(fs.readFileSync(tmp, 'utf8'));
if (!rel.assets) { console.error('Release 不存在或返回异常: ' + (rel.message || '')); process.exit(1); }
const assets = new Map(rel.assets.map(a => [a.name, a]));

function findFile(name) {
  const aliases = [name];
  if (name === 'installer-full.exe') aliases.push('睦子米安装程序.exe');
  if (name === 'mutsumi-online-installer.exe') aliases.push(path.join('release', 'installer', '睦子米安装程序.exe'), path.join('_upload', 'mutsumi-online-installer.exe'));
  for (const d of dirs) for (const a of aliases) { const p = path.resolve(d, a); if (fs.existsSync(p)) return p; }
  return null;
}
function shaFile(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function shaSlice(src, off, len) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(src, 'r');
  const buf = Buffer.allocUnsafe(64 * 1024 * 1024);
  let done = 0;
  try {
    while (done < len) {
      const got = fs.readSync(fd, buf, 0, Math.min(buf.length, len - done), off + done);
      if (got <= 0) throw new Error('EOF');
      h.update(buf.slice(0, got)); done += got;
    }
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

const okArr = [], badArr = [];
function check(name, localHex, remoteDigest) {
  const r = (remoteDigest || '').replace(/^sha256:/, '');
  if (!r) { badArr.push(`${name}: 远端无 digest`); return; }
  if (localHex === r) okArr.push(name); else badArr.push(`${name}: local=${localHex} remote=${r}`);
}

// 1) 分卷：按分卷前缀分组，找出对应的本地整包（同目录下的 <base>.zip），按固定分卷长度校验每卷
const PART_PREFIXES = ['payload.zip.part', 'models.zip.part', 'core.zip.part', 'voice.zip.part'];
for (const prefix of PART_PREFIXES) {
  const names = [...assets.keys()].filter(n => n.startsWith(prefix)).sort();
  if (!names.length) continue;
  const zipName = prefix.replace('.part', '');
  const src = findFile(zipName);
  if (!src) { badArr.push(`${prefix}*: 找不到本地 ${zipName}`); continue; }
  const size = fs.statSync(src).size;
  const first = assets.get(names[0]);
  const partSize = names.length > 1 ? first.size : size;
  console.log(`${prefix}*: ${names.length} 卷, 本地 ${size} 字节, 每卷 ${partSize} 字节`);
  if (names.length !== Math.ceil(size / partSize)) { badArr.push(`${prefix}*: 卷数 ${names.length} 与本地大小/卷长不符`); continue; }
  for (let i = 0; i < names.length; i++) {
    const name = names[i], a = assets.get(name);
    const off = i * partSize, len = Math.min(partSize, size - off);
    if (a.size !== len) { badArr.push(`${name}: 大小不符 remote=${a.size} expect=${len}`); continue; }
    const t0 = Date.now();
    const hex = shaSlice(src, off, len);
    check(name, hex, a.digest);
    console.log(`  ${name} ${(len / 1048576).toFixed(0)}MB ${((Date.now() - t0) / 1000).toFixed(1)}s ${hex === (a.digest || '').replace(/^sha256:/, '') ? 'OK' : 'MISMATCH'}`);
  }
}

// 2) 小文件
for (const name of ['installer-manifest.json', 'payload.sha256', 'voice.sha256', 'models.sha256', 'installer-full.exe', 'mutsumi-online-installer.exe']) {
  const a = assets.get(name);
  if (!a) continue; // 该 Release 没有这个附件
  const p = findFile(name);
  if (!p) { badArr.push(`${name}: 本地找不到`); continue; }
  const hex = shaFile(p);
  check(name, hex, a.digest);
  console.log(`  ${name} ${a.size}B ${hex === (a.digest || '').replace(/^sha256:/, '') ? 'OK' : 'MISMATCH'}`);
}

console.log(`\n结果: OK=${okArr.length} BAD=${badArr.length}`);
if (badArr.length) { console.log(badArr.join('\n')); process.exit(1); }
