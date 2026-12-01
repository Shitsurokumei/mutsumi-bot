#!/usr/bin/env node
// silk 预转码：把曲库里的音频转成 QQ 语音条用的 silk
// 用法：node tools\make-silk-cache.js ["曲库目录"] [秒数]
//   秒数省略或填 0 = 整首（默认）；填 60 = 只转前 60 秒
// 输出：<曲库>\_silk\<同名>_full.silk 或 _<秒数>s.silk
'use strict';
// 包内 ffmpeg 优先
try { require(require('path').join(__dirname, '..', 'knowledge', 'bin.js')).ensurePath(); } catch (e) { /* 退回 PATH */ }
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { encode } = require(path.join(__dirname, '..', 'node_modules', 'silk-wasm'));

const LIB = process.argv[2] || 'M:\\MYGO！！！！！';
const SECONDS = Number(process.argv[3] || 0);
const INDEX = path.join(LIB, '_index.json');
const OUT_DIR = path.join(LIB, '_silk');
const TMP = path.join(os.tmpdir(), 'mutsumi-silk.pcm');

function silkNameFor(rel, sec) {
  const tag = sec > 0 ? sec + 's' : 'full';
  return rel.replace(/[\\/]/g, '__').replace(/\.[^.]+$/, '') + '_' + tag + '.silk';
}

async function main() {
  if (!fs.existsSync(INDEX)) {
    console.error('找不到索引：' + INDEX + '\n先运行 node tools\\make-music-index.js');
    process.exit(1);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const idx = JSON.parse(fs.readFileSync(INDEX, 'utf8'));
  const items = idx.items || [];
  console.log('曲库 ' + items.length + ' 首，' + (SECONDS > 0 ? '每首前 ' + SECONDS + ' 秒' : '整首') + ' → ' + OUT_DIR);

  let done = 0, skip = 0, fail = 0;
  const t0 = Date.now();

  for (const it of items) {
    const src = path.join(LIB, it.file);
    const dst = path.join(OUT_DIR, silkNameFor(it.file, SECONDS));
    try {
      const srcStat = fs.statSync(src);
      if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= srcStat.mtimeMs) { skip++; continue; }

      const args = ['-v', 'error', '-y', '-i', src];
      if (SECONDS > 0) args.push('-t', String(SECONDS));
      args.push('-f', 's16le', '-ar', '24000', '-ac', '1', '-acodec', 'pcm_s16le', TMP);
      execFileSync('ffmpeg', args, { timeout: 300000 });

      const pcm = new Uint8Array(fs.readFileSync(TMP));
      if (pcm.length < 9600) throw new Error('PCM 太短');
      const res = await encode(pcm, 24000);
      fs.writeFileSync(dst, Buffer.from(res.data));
      done++;
      process.stdout.write('.');
    } catch (e) {
      fail++;
      console.log('\n  FAIL ' + it.file + ' :: ' + e.message);
    }
  }

  try { fs.unlinkSync(TMP); } catch {}
  const files = fs.readdirSync(OUT_DIR);
  const total = files.reduce((s, f) => s + fs.statSync(path.join(OUT_DIR, f)).size, 0);
  console.log('\n完成：新转 ' + done + '，跳过 ' + skip + '，失败 ' + fail + '，用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + ' 秒');
  console.log('silk 目录 ' + files.length + ' 个文件，' + (total / 1024 / 1024).toFixed(1) + ' MB');
}

main().catch(e => { console.error(e); process.exit(1); });
