// ============================================================
//  拼图预览：把多张图拼成一张带编号的九宫格，用来让用户挑图
//  依赖 ffmpeg（系统已装）
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const FONT = process.env.MUTSUMI_SHEET_FONT || 'C\\:/Windows/Fonts/arialbd.ttf';

// files: 本地图片路径数组；out: 输出 jpg
function buildSheet(files, out, opts = {}) {
  const list = (files || []).filter(f => { try { return fs.statSync(f).size > 0; } catch { return false; } });
  if (list.length < 2) throw new Error('至少两张图才能拼');
  const cols = Math.min(opts.cols || 3, list.length);
  const rows = Math.ceil(list.length / cols);
  const W = opts.cellW || (cols === 3 ? 300 : 260);
  const H = opts.cellH || (cols === 3 ? 380 : 340);

  const inputs = [];
  const chains = [];
  list.forEach((f, i) => {
    inputs.push('-i', f);
    chains.push(
      `[${i}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,` +
      `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=0x111111,setsar=1,` +
      `drawtext=fontfile='${FONT}':text='${i + 1}':x=8:y=6:fontsize=42:fontcolor=yellow:` +
      `box=1:boxcolor=black@0.55:boxborderw=8[v${i}]`
    );
  });

  const concatIn = list.map((_, i) => `[v${i}]`).join('');
  const fc = chains.join(';') + `;${concatIn}concat=n=${list.length}:v=1:a=0,` +
    `tile=${cols}x${rows}:padding=6:margin=8:color=0x1b1b1b[out]`;

  fs.mkdirSync(path.dirname(out), { recursive: true });
  // 优先用包内 tools\ffmpeg（用户机没装 ffmpeg 也能拼）
  let ffmpegBin = 'ffmpeg';
  try { ffmpegBin = require(path.join(__dirname, 'bin.js')).ffmpeg(); } catch (e) { /* 退回 PATH */ }
  try {
    execFileSync(ffmpegBin, [
      '-v', 'error', '-y',
      ...inputs,
      '-filter_complex', fc,
      '-map', '[out]', '-frames:v', '1',
      '-q:v', '3',
      out,
    ], { timeout: 180000 });
  } catch (e) {
    const err = new Error('拼图失败（' + (e.code === 'ENOENT' ? '找不到 ffmpeg' : String(e.message).slice(0, 80)) + '）');
    err.code = 'FFMPEG_FAIL';
    throw err;
  }

  if (!fs.existsSync(out) || fs.statSync(out).size < 1024) throw new Error('拼图失败');
  return { file: out, count: list.length, cols, rows };
}

module.exports = { buildSheet };
