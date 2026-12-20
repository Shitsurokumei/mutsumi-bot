'use strict';
// 批量跑 build_dataset.py：node tools\aoki_voice\run_batch.js <a|b|c|d>
const path = require('path');
const { spawn } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const RAW = path.join(ROOT, 'tmp', 'aoki_voice', 'raw');
const PY = path.join(ROOT, 'tts', 'runtime', 'python.exe');
const BS = path.join(__dirname, 'build_dataset.py');
const tag = process.argv[2];
const MAP = {
  a: [['hinarin_radio_23_p01.m4a', 'radio23_p01'], ['hinarin_radio_23_p02.m4a', 'radio23_p02']],
  b: [['hinarin_radio_16_p01.m4a', 'radio16_p01']],
  c: [['hinarin_radio_18_p01.m4a', 'radio18_p01'], ['hinarin_radio_18_p02.m4a', 'radio18_p02']],
  d: [['hinarin_radio_19_p01.m4a', 'radio19_p01'], ['hinarin_radio_19_p02.m4a', 'radio19_p02']],
  e: [['hinarin_radio_20_p01.m4a', 'radio20_p01'], ['hinarin_radio_20_p02.m4a', 'radio20_p02']],
  f: [['hinarin_radio_17_p01.m4a', 'radio17_p01'], ['hinarin_radio_17_p02.m4a', 'radio17_p02']],
  g: [['hinarin_radio_21_p01.m4a', 'radio21_p01'], ['hinarin_radio_21_p02.m4a', 'radio21_p02']],
  h: [['hinarin_radio_22_p01.m4a', 'radio22_p01'], ['hinarin_radio_22_p02.m4a', 'radio22_p02']],
};
const jobs = MAP[tag] || [];
const ds = path.join(ROOT, 'tmp', 'aoki_voice', 'dataset_' + tag);
function runOne(job, first) {
  return new Promise((resolve) => {
    const args = ['-u', BS, '--audio', path.join(RAW, job[0]), '--name', job[1], '--mode', 'two', '--speakers', '2', '--threads', '16', '--dataset-dir', ds];
    if (first) args.push('--reset');
    const env = Object.assign({}, process.env);
    delete env.PYTHONUTF8;
    env.PYTHONIOENCODING = 'utf-8';
    console.log(`[batch ${tag}] START ${job[0]}`);
    const ch = spawn(PY, args, { cwd: ROOT, env, windowsHide: true, stdio: 'inherit' });
    ch.on('close', (code) => { console.log(`[batch ${tag}] DONE ${job[0]} exit=${code}`); resolve(); });
    ch.on('error', (e) => { console.log(`[batch ${tag}] ERR ${job[0]} ${e.message}`); resolve(); });
  });
}
(async () => {
  let first = true;
  for (const j of jobs) { await runOne(j, first); first = false; }
  console.log(`[batch ${tag}] ALL DONE`);
})();
