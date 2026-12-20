#!/usr/bin/env node
'use strict';
// 后台下载训练所需资产（hf-mirror）
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..');
const BASE = 'https://hf-mirror.com/';
const jobs = [];
function add(repo, file, destRel, minMB) {
  jobs.push({ url: BASE + repo + '/resolve/main/' + file, dest: path.join(ROOT, destRel), minMB });
}
const whisperDir = 'tts/models/kotoba-whisper-v2.0-faster';
for (const f of ['config.json', 'preprocessor_config.json', 'tokenizer.json', 'vocabulary.json', 'model.bin']) {
  add('kotoba-tech/kotoba-whisper-v2.0-faster', f, whisperDir + '/' + f, f === 'model.bin' ? 1400 : 0.00005);
}
add('lj1995/GPT-SoVITS', 'v2Pro/s2Gv2Pro.pth', 'tts/GPT_SoVITS/pretrained_models/v2Pro/s2Gv2Pro.pth', 150);
add('lj1995/GPT-SoVITS', 'v2Pro/s2Dv2Pro.pth', 'tts/GPT_SoVITS/pretrained_models/v2Pro/s2Dv2Pro.pth', 115);
add('lj1995/GPT-SoVITS', 's1v3.ckpt', 'tts/GPT_SoVITS/pretrained_models/s1v3.ckpt', 140);

function log(m) { console.log(`[${new Date().toISOString().slice(0, 19)}] ${m}`); }
async function dl(job) {
  const dest = job.dest;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    if (fs.existsSync(dest) && fs.statSync(dest).size > job.minMB * 1024 * 1024) { log('skip exists ' + path.basename(dest)); return; }
  } catch { }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      log(`GET ${path.basename(dest)} attempt ${attempt}`);
      const r = await fetch(job.url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const tmp = dest + '.part';
      const ws = fs.createWriteStream(tmp);
      const reader = r.body.getReader();
      let got = 0, lastLog = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (!ws.write(Buffer.from(value))) await new Promise(res => ws.once('drain', res));
        if (got - lastLog > 50 * 1024 * 1024) { lastLog = got; log(`  ${path.basename(dest)} ${(got / 1048576).toFixed(0)}MB`); }
      }
      await new Promise((res, rej) => ws.end(e => e ? rej(e) : res()));
      if (got < job.minMB * 1024 * 1024) throw new Error('too small ' + got);
      fs.renameSync(tmp, dest);
      log(`OK ${path.basename(dest)} ${(got / 1048576).toFixed(1)}MB`);
      return;
    } catch (e) {
      log(`FAIL ${path.basename(dest)} attempt ${attempt}: ${e.message}`);
      await new Promise(r => setTimeout(r, 3000));
    }
  }
}
(async () => {
  // 并发 3 个
  const q = jobs.slice();
  async function worker() { while (q.length) await dl(q.shift()); }
  await Promise.all([worker(), worker(), worker()]);
  log('ALL DONE');
})();
