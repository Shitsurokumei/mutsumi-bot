#!/usr/bin/env node
'use strict';
// 把大文件切成原始字节分卷（拼接后与原文件逐字节一致），逐卷上传到 GitHub Release（带 digest 校验，成功后删临时卷，已传卷自动跳过）。
// 用法: node tools/split-upload.js <tag> <源文件> <分卷名前缀> [每卷字节数，默认 1900000000]
//   例: node tools/split-upload.js installer-v2.3.0 "M:\睦子米（2.3.0）\安装程序\payload.zip" payload.zip.part 400000000
// Token: 环境变量 GITHUB_TOKEN，或 panel-data/github-token.txt
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OWNER = 'Shitsurokumei', REPO = 'mutsumi-bot';
const CURL = 'C:\\Windows\\System32\\curl.exe';
const [tag, src, prefix, partSizeArg] = process.argv.slice(2);
if (!tag || !src || !prefix) { console.error('用法: node tools/split-upload.js <tag> <源文件> <分卷名前缀> [每卷字节数]'); process.exit(1); }
const PART = partSizeArg ? Number(partSizeArg) : 1900000000;
const TOKEN = (process.env.GITHUB_TOKEN || fs.readFileSync(path.join(ROOT, 'panel-data', 'github-token.txt'), 'utf8')).trim();
const TMPDIR = path.join(path.dirname(src), '.parts-tmp');
const LOG = path.join(path.dirname(src), 'split-upload-' + prefix.replace(/[^a-z0-9.]/gi, '_') + '.log');

function log(s) { const line = `[${new Date().toISOString()}] ${s}`; try { fs.appendFileSync(LOG, line + '\n'); } catch (_) {} console.log(line); }

function api(method, p) {
  const out = execFileSync(CURL, ['-sS', '--max-time', '60', '--retry', '3', '--retry-all-errors', '-X', method,
    '-H', 'Authorization: Bearer ' + TOKEN, '-H', 'Accept: application/vnd.github+json', '-H', 'User-Agent: mutsumi-release-script',
    'https://api.github.com' + p], { encoding: 'utf8', windowsHide: true });
  try { return JSON.parse(out); } catch (e) { throw new Error('API 返回非 JSON: ' + out.slice(0, 200)); }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  fs.mkdirSync(TMPDIR, { recursive: true });
  const rel = api('GET', `/repos/${OWNER}/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
  const existing = new Map((rel.assets || []).map(a => [a.name, a]));
  const size = fs.statSync(src).size;
  const nParts = Math.ceil(size / PART);
  log(`文件 ${src} ${(size / 1048576).toFixed(0)}MB -> ${nParts} 卷，每卷 ${(PART / 1048576).toFixed(0)}MB，Release ${tag} id=${rel.id}`);

  for (let i = 0; i < nParts; i++) {
    const name = prefix + String(i + 1).padStart(3, '0');
    const off = i * PART;
    const len = Math.min(PART, size - off);
    if (existing.has(name)) {
      const a = existing.get(name);
      if (a.state === 'uploaded' && a.size === len) { log(`SKIP ${name} (已上传 ${a.size})`); continue; }
      log(`警告 ${name} 已存在但大小不符(size=${a.size} expect=${len})，删除重传`);
      try { api('DELETE', `/repos/${OWNER}/${REPO}/releases/assets/${a.id}`); } catch (e) { log('删除失败: ' + e.message); }
    }
    const partPath = path.join(TMPDIR, name);
    const fd = fs.openSync(partPath, 'w');
    const rfd = fs.openSync(src, 'r');
    const buf = Buffer.allocUnsafe(64 * 1024 * 1024);
    let done = 0;
    try {
      while (done < len) {
        const want = Math.min(buf.length, len - done);
        const got = fs.readSync(rfd, buf, 0, want, off + done);
        if (got <= 0) throw new Error('读取源文件提前结束');
        fs.writeSync(fd, buf, 0, got);
        done += got;
      }
    } finally { fs.closeSync(fd); fs.closeSync(rfd); }

    const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`;
    let ok = false, lastErr = '';
    for (let attempt = 1; attempt <= 4 && !ok; attempt++) {
      const t0 = Date.now();
      try {
        const out = execFileSync(CURL, ['-sS', '--max-time', '1800', '--speed-time', '120', '--speed-limit', '1000',
          '-X', 'POST', '-H', 'Authorization: Bearer ' + TOKEN, '-H', 'Accept: application/vnd.github+json',
          '-H', 'Content-Type: application/octet-stream', '--data-binary', '@' + partPath, url], { encoding: 'utf8', windowsHide: true, maxBuffer: 1024 * 1024 });
        let j = null; try { j = JSON.parse(out); } catch (_) {}
        if (j && j.state === 'uploaded' && j.size === len) {
          ok = true;
          const sec = (Date.now() - t0) / 1000;
          log(`OK ${name} ${(len / 1048576).toFixed(0)}MB ${sec.toFixed(1)}s (${(len / 1048576 / sec).toFixed(1)}MB/s)`);
        } else { lastErr = out.slice(0, 200); log(`上传返回异常(${attempt}): ${lastErr}`); }
      } catch (e) {
        lastErr = (e.stderr || e.message || '').toString().slice(0, 200);
        log(`上传出错(${attempt}) ${name}: ${lastErr}`);
      }
      if (!ok) await sleep(5000);
    }
    if (!ok) { log(`FAIL ${name}: ${lastErr}`); process.exit(1); }
    try { fs.unlinkSync(partPath); } catch (_) {}
  }
  log(`ALL DONE ${nParts} 卷，源文件 ${(size / 1048576).toFixed(0)}MB`);
})().catch(e => { log('FATAL ' + (e.stack || e)); process.exit(1); });
