#!/usr/bin/env node
// 音乐索引生成：扫描曲库，输出 _index.json（曲名 / 乐队 / 时长 / 大小 / 相对路径）
// 用法：node tools\make-music-index.js ["曲库目录"]
'use strict';
// 包内 ffmpeg/ffprobe 优先
try { require(require('path').join(__dirname, '..', 'knowledge', 'bin.js')).ensurePath(); } catch (e) { /* 退回 PATH */ }
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const LIB = process.argv[2] || 'M:\\MYGO！！！！！';
const OUT = path.join(LIB, '_index.json');
const EXT = new Set(['.mp3', '.flac', '.m4a', '.wav', '.ogg', '.aac', '.opus']);

function walk(dir, acc, depth = 0) {
  if (depth > 3) return acc;
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of ents) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) { walk(abs, acc, depth + 1); continue; }
    if (!EXT.has(path.extname(e.name).toLowerCase())) continue;
    acc.push(abs);
  }
  return acc;
}

function duration(file) {
  try {
    const o = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file,
    ], { encoding: 'utf8', timeout: 20000 });
    const v = parseFloat(String(o).trim());
    return Number.isFinite(v) ? Math.round(v) : 0;
  } catch { return 0; }
}

// 从文件名推 乐队 / 曲名：兼容「乐队 - 曲名」「曲名 - 乐队」两种写法
function splitName(base, parentFolder) {
  const parts = base.split(/\s+-\s+/);
  let band = '';
  let title = base;
  if (parts.length >= 2) {
    const first = parts[0].trim();
    const last = parts[parts.length - 1].trim();
    if (/^(MyGO!!!!!|CRYCHIC|Ave Mujica|Morfonica|Roselia|Poppin'Party)$/i.test(first)) {
      band = first; title = parts.slice(1).join(' - ');
    } else if (/^(MyGO!!!!!|CRYCHIC|Ave Mujica|Morfonica|Roselia|Poppin'Party)$/i.test(last)) {
      band = last; title = parts.slice(0, -1).join(' - ');
    }
  }
  if (!band) band = parentFolder;
  const cover = /\(cover\)/i.test(title) || /Cover/i.test(base);
  title = title.replace(/\(cover\)/i, '').replace(/\s*-\s*From THE FIRST TAKE(_EM)?$/i, '').trim();
  return { band, title, cover };
}

const files = walk(LIB, []).sort();
const items = [];
for (const abs of files) {
  const rel = path.relative(LIB, abs);
  const base = path.basename(abs, path.extname(abs));
  const parent = path.dirname(rel) === '.' ? path.basename(LIB) : path.basename(path.dirname(rel));
  const { band, title, cover } = splitName(base, parent);
  const st = fs.statSync(abs);
  items.push({
    file: rel,
    band,
    title,
    cover,
    sec: duration(abs),
    bytes: st.size,
    mtime: st.mtimeMs,
  });
  process.stdout.write('.');
}

const out = {
  updated: new Date().toISOString(),
  lib: LIB,
  count: items.length,
  totalBytes: items.reduce((s, x) => s + x.bytes, 0),
  items,
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');

const bands = {};
for (const it of items) bands[it.band] = (bands[it.band] || 0) + 1;
console.log('\n索引已写入 ' + OUT);
console.log('共 ' + out.count + ' 首，' + (out.totalBytes / 1024 / 1024).toFixed(1) + ' MB');
console.log('分乐队：' + Object.entries(bands).map(([k, v]) => k + ' ' + v).join('，'));
const bad = items.filter(x => !x.sec);
if (bad.length) console.log('时长读取失败 ' + bad.length + ' 首：' + bad.map(x => x.file).slice(0, 3).join(', '));
