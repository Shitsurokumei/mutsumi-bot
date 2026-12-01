'use strict';
/**
 * 二进制解析：优先用包内 tools\ffmpeg，其次系统 PATH。
 * 这样「开发机装了 ffmpeg、用户机没装」导致的九宫格 / 音频转换失败不会再出现。
 *
 * 用法：在进程最早处 require 本模块并调用 ensurePath()，
 * 之后所有 execFileSync('ffmpeg') / ('ffprobe') 都会命中包内版本。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIR = path.join(ROOT, 'tools', 'ffmpeg');
const SUFFIX = process.platform === 'win32' ? '.exe' : '';

function exists(p) { try { return fs.existsSync(p); } catch (e) { return false; } }

/** 把包内目录塞进 PATH（幂等） */
function ensurePath() {
  try {
    if (!exists(DIR)) return false;
    const cur = String(process.env.PATH || '');
    const parts = cur.split(path.delimiter);
    if (!parts.includes(DIR)) process.env.PATH = DIR + path.delimiter + cur;
    return true;
  } catch (e) { return false; }
}

function resolve(name) {
  const p = path.join(DIR, name + SUFFIX);
  return exists(p) ? p : name;
}

module.exports = {
  ROOT,
  DIR,
  ensurePath,
  ffmpeg: () => resolve('ffmpeg'),
  ffprobe: () => resolve('ffprobe'),
  hasBundled: () => exists(path.join(DIR, 'ffmpeg' + SUFFIX)),
};

if (require.main === module) {
  console.log('bundled dir :', DIR);
  console.log('has ffmpeg  :', module.exports.hasBundled());
  console.log('ffmpeg      :', module.exports.ffmpeg());
  console.log('ffprobe     :', module.exports.ffprobe());
  console.log('PATH 注入   :', module.exports.ensurePath());
}
