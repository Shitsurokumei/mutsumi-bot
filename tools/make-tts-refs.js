#!/usr/bin/env node
// 生成 tools\tts-refs.json：每种情绪挑一条参考音频 + 它的转写文本（日语原声）
// 用法：node tools\make-tts-refs.js ["参考音频根目录"] ["ASR 结果 JSON"]
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = process.argv[2] || 'M:\\睦子米\\tts\\ai Mutsumi-Sound';
const ASR = process.argv[3] || 'C:\\Users\\Public\\tts-ref-texts-ja.json';
const OUT = path.join(__dirname, 'tts-refs.json');

const EMOTIONS = ['normal', 'cold', 'doubt', 'excited'];

function durationSec(file) {
  try {
    const o = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' });
    return Number(String(o).trim()) || 0;
  } catch { return 0; }
}

const asr = JSON.parse(fs.readFileSync(ASR, 'utf8'));
const refs = {};
const report = [];

for (const emo of EMOTIONS) {
  // 只在 Mutsumi-Sound 里挑，时长 3~12 秒最稳
  const cands = Object.entries(asr)
    .filter(([rel, txt]) => rel.toLowerCase().startsWith('mutsumi-sound\\' + emo + '\\') && txt && txt.trim().length >= 4)
    .map(([rel, txt]) => {
      const abs = path.join(ROOT, rel);
      return { rel, txt: txt.trim(), abs, sec: fs.existsSync(abs) ? durationSec(abs) : 0 };
    })
    .filter(c => c.sec >= 3 && c.sec <= 12)
    .sort((a, b) => Math.abs(a.sec - 5) - Math.abs(b.sec - 5));   // 越接近 5 秒越优先

  if (!cands.length) { report.push(emo + ': 无合适参考音频'); continue; }
  const c = cands[0];
  refs[emo] = { audio: c.abs, text: c.txt, lang: 'ja' };
  report.push(`${emo}: ${path.basename(c.abs)} (${c.sec.toFixed(1)}s)  "${c.txt}"`);
}

fs.writeFileSync(OUT, JSON.stringify(refs, null, 2), 'utf8');
console.log('已写入 ' + OUT);
report.forEach(r => console.log('  ' + r));
