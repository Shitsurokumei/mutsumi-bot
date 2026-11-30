#!/usr/bin/env node
// TTS 自检（第 4 轮验收）
//   1. 服务是否可达（9880）
//   2. 文本清洗：动作括号是否被剥除
//   3. 合成一句话：时长是否正常、是否有声音（不是静音）
// 用法：node tools\check-tts.js
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const { stripActions } = require(path.join(ROOT, 'knowledge', 'text-clean.js'));
const tts = require(path.join(ROOT, 'tools', 'tts-client.js'));

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log('  PASS  ' + m); };
const no = (m) => { fail++; console.log('  FAIL  ' + m); };

function probe(file) {
  const d = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' });
  const dur = Number(String(d).trim()) || 0;
  let maxDb = -99;
  const r = spawnSync('ffmpeg', ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
  const out = String((r.stderr || '') + (r.stdout || ''));
  const m = out.match(/max_volume:\s*(-?[\d.]+) dB/);
  if (m) maxDb = Number(m[1]);
  return { dur, maxDb };
}

(async () => {
  console.log('TTS 自检\n');

  // 1) 文本清洗
  const raw = '（抿了下嘴）今天的黄瓜长得很好。';
  const cleaned = stripActions(raw);
  if (cleaned === '今天的黄瓜长得很好。') ok('动作括号已剥除：' + JSON.stringify(cleaned));
  else if (!/[（(]/.test(cleaned)) ok('动作括号已剥除：' + JSON.stringify(cleaned));
  else no('动作括号没剥干净：' + JSON.stringify(cleaned));

  // 2) 服务可达 + 合成
  const out = path.join(os.tmpdir(), 'mutsumi-tts-check.wav');
  try {
    const r = await tts.synthesize('（别开视线）今天的黄瓜长得很好。', { emotion: 'normal' });
    fs.writeFileSync(out, r.audio);
    console.log(`        合成：情绪=${r.emotion} 用时=${r.ms}ms 大小=${(r.audio.length / 1024).toFixed(1)}KB 文本="${r.text}"`);
    const p = probe(out);
    console.log(`        音频：时长=${p.dur.toFixed(2)}s 最大音量=${p.maxDb}dB`);
    if (p.dur >= 1.0) ok('时长正常（' + p.dur.toFixed(2) + 's）'); else no('时长过短（' + p.dur.toFixed(2) + 's）');
    if (p.maxDb > -60) ok('有声音（' + p.maxDb + 'dB）'); else no('是静音（' + p.maxDb + 'dB）——检查 TTS 是否在用 CPU 推理');
    console.log('        文件：' + out);
  } catch (e) {
    no('合成失败：' + e.message);
  }

  console.log('\n通过 ' + pass + ' / ' + (pass + fail));
  process.exit(fail ? 1 : 0);
})();
