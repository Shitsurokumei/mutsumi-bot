#!/usr/bin/env node
// ============================================================
//  睦子米翻唱 · 双模型稳定性压力测试
//  用法: node tools\rvc_cover\stability-test.js [--seconds 7200]
//  两个模型（watase / aoki）在固定歌单上交替循环翻唱，记录每轮耗时/成败/显存/参数，
//  带单轮超时保护（默认 15 分钟），到时长后停止（最后一轮允许跑完）。
//  输出目录: tmp\stability\  （status.json / runs.jsonl / stability.log / logs\ / out\）
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const rc = require('./run-cover.js');

const ROOT = path.resolve(__dirname, '..', '..');
const TEST_DIR = path.join(ROOT, 'tmp', 'stability');
const OUT_DIR = path.join(TEST_DIR, 'out');
const LOG_DIR = path.join(TEST_DIR, 'logs');
const STATUS_PATH = path.join(TEST_DIR, 'status.json');
const RUNS_PATH = path.join(TEST_DIR, 'runs.jsonl');
const MAIN_LOG = path.join(TEST_DIR, 'stability.log');
const SUMMARY_TXT = path.join(TEST_DIR, 'summary.txt');
const CONFIG_WATASE = path.join(__dirname, 'config.json');
const CONFIG_AOKI = path.join(__dirname, 'config_aoki.json');
const SCRIPT = path.join(__dirname, 'rvc-cover.py');

function parseArgs() {
  const a = process.argv.slice(2);
  const out = { seconds: 2 * 3600, timeoutMs: 15 * 60 * 1000 };
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--seconds') out.seconds = Math.max(60, parseInt(a[++i], 10) || 7200);
    else if (a[i] === '--timeout-min') out.timeoutMs = Math.max(1, parseInt(a[++i], 10) || 15) * 60000;
  }
  return out;
}

function nowStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function log(msg) {
  const line = `[${nowStr()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(MAIN_LOG, line + '\r\n', 'utf8'); } catch (e) { }
}

function vramFreeMB() {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { timeout: 8000, encoding: 'utf8' }).trim().split(/\r?\n/)[0];
    const v = parseFloat(out);
    return isFinite(v) ? Math.round(v) : -1;
  } catch (e) { return -1; }
}
function probeDuration(file) {
  try {
    const out = execFileSync(path.join(ROOT, 'tools', 'ffmpeg', 'ffprobe.exe'),
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 15000, encoding: 'utf8' }).trim();
    const d = parseFloat(out);
    return isFinite(d) ? Math.round(d * 10) / 10 : 0;
  } catch (e) { return 0; }
}

// ---------- 歌单 ----------
function findNetwork(keyword) {
  const dir = path.join(ROOT, '联网下载', '音乐');
  try {
    for (const f of fs.readdirSync(dir)) {
      if (/\.(mp3|m4a|flac|wav)$/i.test(f) && f.includes(keyword)) return path.join(dir, f);
    }
  } catch (e) { }
  return null;
}
function buildPlaylist() {
  const list = [];
  const locals = [
    ['春日影', { note: 'FIRST TAKE' }],
    ['壱雫空', {}],
    ['迷星叫', {}],
    ['Mas_uerade Rhapsody Re_uest', {}],
    ['KiLLKiSS', {}],
    ['碧天伴走', {}],
    ['詩超絆', { origIntro: 48 }],
  ];
  for (const [q, opt] of locals) {
    const c = rc.findSongs(q, 3);
    if (!c.length) { log('歌单跳过（本地曲库未找到）: ' + q); continue; }
    list.push(Object.assign({ song: c[0].file, title: c[0].title, band: c[0].band, source: 'local' }, opt));
  }
  const net = [
    ['BLACK SHOUT', 'Roselia - BLACK SHOUT.mp3'],
    ['寄る辺のSunny, Sunny', 'Morfonica - 寄る辺のSunny, Sunny.mp3'],
    ['星降之海', '星降之海'],
  ];
  for (const [title, kw] of net) {
    const f = findNetwork(kw);
    if (!f) { log('歌单跳过（联网下载未找到）: ' + title); continue; }
    list.push({ song: f, title, band: '', source: 'network' });
  }
  return list;
}

function loadConfig(cfgPath) {
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}
function resolveRvcDir() {
  const cfg = loadConfig(CONFIG_WATASE);
  return cfg.rvc_dir || 'D:\\RVC\\RVC20240604Nvidia50x0';
}

// ---------- 单轮运行 ----------
function runCover(entry, variant, opts, runIdx, summary) {
  return new Promise((resolve) => {
    const cfgPath = variant === 'aoki' ? CONFIG_AOKI : CONFIG_WATASE;
    const suffix = variant === 'aoki' ? '乐奈翻唱' : '睦子米翻唱';
    const rvcDir = resolveRvcDir();
    const py = path.join(rvcDir, 'runtime', 'python.exe');
    const args = [SCRIPT, '--song', entry.song, '--title', entry.title,
      '--config', cfgPath, '--suffix', suffix, '--out-dir', OUT_DIR, '--trim', 'auto'];
    if (entry.origIntro) args.push('--orig-intro', String(entry.origIntro));
    const env = Object.assign({}, process.env);
    delete env.PYTHONUTF8;
    env.PYTHONIOENCODING = 'utf-8';
    const t0 = Date.now();
    const runStart = nowStr();
    const freeBefore = vramFreeMB();
    const tag = `run${String(runIdx).padStart(2, '0')}_${variant}_${entry.title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 20)}`;
    const logPath = path.join(LOG_DIR, tag + '.log');
    const logFd = fs.openSync(logPath, 'w');
    log(`第 ${runIdx} 轮开始: [${variant}] 《${entry.title}》 (${entry.source})  显存可用 ${freeBefore} MB`);
    let out = '', err = '';
    let timedOut = false;
    const child = spawn(py, args, { cwd: rvcDir, env, windowsHide: true });
    const timer = setTimeout(() => {
      timedOut = true;
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { timeout: 10000 }); } catch (e) { try { child.kill('SIGKILL'); } catch (e2) { } }
    }, opts.timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { out += d; try { fs.writeSync(logFd, d); } catch (e) { } });
    child.stderr.on('data', (d) => { err += d; try { fs.writeSync(logFd, d); } catch (e) { } });
    child.on('error', (e) => {
      clearTimeout(timer);
      try { fs.closeSync(logFd); } catch (x) { }
      finish({ exitCode: -1, errorMsg: '启动失败: ' + e.message });
    });
    let finished = false;
    function finish(x) {
      if (finished) return; finished = true;
      const t1 = Date.now();
      const elapsed = Math.round((t1 - t0) / 100) / 10;
      let result = null;
      for (const line of out.split(/\r?\n/)) {
        const t = line.trim();
        if (t.startsWith('RESULT_JSON:')) {
          try { result = JSON.parse(t.slice('RESULT_JSON:'.length)); } catch (e) { }
        }
      }
      let outFile = result && result.output ? result.output : '';
      let outSize = 0, outDur = 0;
      if (outFile && fs.existsSync(outFile)) { outSize = fs.statSync(outFile).size; outDur = probeDuration(outFile); }
      const ok = !timedOut && x.exitCode === 0 && !!outFile && outSize > 200000;
      const freeAfter = vramFreeMB();
      const tail = (err || out || '').trim().split(/\r?\n/).slice(-4).join('\n');
      const rec = {
        idx: runIdx, model: variant, title: entry.title, band: entry.band || '', source: entry.source,
        song: entry.song, start: runStart, end: nowStr(), elapsed_sec: elapsed,
        ok, exitCode: x.exitCode, timedOut,
        key_semitones: result ? result.key_semitones : null,
        protect: result ? result.protect : null,
        median_f0: result ? result.median_f0 : null,
        trim_head_sec: result ? result.trim_head_sec : null,
        trim_tail_sec: result ? result.trim_tail_sec : null,
        out_duration_sec: outDur, out_size: outSize,
        vram_free_before_mb: freeBefore, vram_free_after_mb: freeAfter,
        error: ok ? '' : (x.errorMsg || (timedOut ? '超时 ' + Math.round(opts.timeoutMs / 1000) + 's 被杀' : ('退出码 ' + x.exitCode + ' | ' + tail))),
        log: path.relative(ROOT, logPath)
      };
      try { fs.appendFileSync(RUNS_PATH, JSON.stringify(rec) + '\n', 'utf8'); } catch (e) { }
      if (result) {
        try { fs.writeFileSync(path.join(LOG_DIR, tag + '.json'), JSON.stringify(result, null, 1), 'utf8'); } catch (e) { }
      }
      // 汇总
      if (!summary.byModel[variant]) summary.byModel[variant] = { runs: 0, ok: 0, fail: 0, total_sec: 0, max_sec: 0, min_sec: 0, failures: [] };
      const bm = summary.byModel[variant];
      bm.runs++; if (ok) bm.ok++; else { bm.fail++; bm.failures.push({ idx: runIdx, title: entry.title, error: rec.error.slice(0, 300) }); }
      bm.total_sec += elapsed; bm.max_sec = Math.max(bm.max_sec, elapsed);
      bm.min_sec = bm.min_sec ? Math.min(bm.min_sec, elapsed) : elapsed;
      summary.runs = runIdx;
      summary.okCount += ok ? 1 : 0;
      summary.failCount += ok ? 0 : 1;
      summary.lastRun = rec;
      writeStatus(summary, opts, false);
      log(`第 ${runIdx} 轮${ok ? '成功' : '失败'}: [${variant}] 《${entry.title}》 ${elapsed}s` +
        (ok ? ` key=${rec.key_semitones} protect=${rec.protect} 时长=${outDur}s 显存余 ${freeAfter}MB` : ` 错误: ${rec.error.split('\n')[0]}`));
      resolve(rec);
    }
    child.on('close', (code) => {
      clearTimeout(timer);
      try { fs.closeSync(logFd); } catch (e) { }
      finish({ exitCode: code == null ? -1 : code });
    });
  });
}

function writeStatus(summary, opts, done) {
  const st = Object.assign({}, summary, {
    plannedSeconds: opts.seconds,
    elapsedSeconds: Math.round((Date.now() - summary._startMs) / 1000),
    done: !!done,
    updatedAt: nowStr()
  });
  delete st._startMs;
  try { fs.writeFileSync(STATUS_PATH, JSON.stringify(st, null, 1), 'utf8'); } catch (e) { }
}

function writeSummaryTxt(summary, opts) {
  const lines = [];
  lines.push('睦子米翻唱双模型稳定性测试');
  lines.push(`开始: ${summary.startedAt}   结束: ${nowStr()}   计划时长: ${opts.seconds / 3600} 小时   实际: ${(summary.elapsedSeconds / 60).toFixed(1)} 分钟`);
  lines.push(`总轮数: ${summary.runs}   成功: ${summary.okCount}   失败: ${summary.failCount}`);
  for (const m of ['watase', 'aoki']) {
    const b = summary.byModel[m];
    if (!b) { lines.push(`${m}: 未运行`); continue; }
    const avg = b.runs ? (b.total_sec / b.runs).toFixed(1) : 0;
    lines.push(`${m === 'watase' ? '渡濑结月' : '青木阳菜'}: 轮数 ${b.runs} / 成功 ${b.ok} / 失败 ${b.fail} / 平均 ${avg}s / 最长 ${b.max_sec}s / 最短 ${b.min_sec}s`);
    for (const f of b.failures) lines.push(`  失败 #${f.idx} 《${f.title}》: ${f.error.split('\n')[0]}`);
  }
  try { fs.writeFileSync(SUMMARY_TXT, lines.join('\r\n') + '\r\n', 'utf8'); } catch (e) { }
}

async function main() {
  const opts = parseArgs();
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.mkdirSync(LOG_DIR, { recursive: true });
  fs.writeFileSync(MAIN_LOG, '', 'utf8');
  fs.writeFileSync(RUNS_PATH, '', 'utf8');
  try { fs.unlinkSync(path.join(TEST_DIR, 'done.flag')); } catch (e) { }
  const playlist = buildPlaylist();
  if (!playlist.length) { console.error('歌单为空，退出'); process.exit(1); }
  const summary = {
    startedAt: nowStr(), runs: 0, okCount: 0, failCount: 0,
    playlist: playlist.map((p) => ({ title: p.title, band: p.band, source: p.source, origIntro: p.origIntro || 0 })),
    byModel: {}, lastRun: null, _startMs: Date.now()
  };
  log(`稳定性测试启动: 计划 ${opts.seconds / 60} 分钟，歌单 ${playlist.length} 首 × 2 模型，单轮超时 ${opts.timeoutMs / 60000} 分钟`);
  log('歌单: ' + playlist.map((p) => p.title).join(' / '));
  writeStatus(summary, opts, false);

  const variants = ['watase', 'aoki'];
  let runIdx = 0;
  const deadline = summary._startMs + opts.seconds * 1000;
  outer:
  for (let cycle = 0; ; cycle++) {
    for (const entry of playlist) {
      for (const variant of variants) {
        const remaining = deadline - Date.now();
        if (remaining < 150000) {
          log(`剩余 ${Math.round(remaining / 1000)} 秒，不足一轮，停止安排新任务`);
          break outer;
        }
        runIdx++;
        await runCover(entry, variant, opts, runIdx, summary);
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  }
  summary.elapsedSeconds = Math.round((Date.now() - summary._startMs) / 1000);
  writeStatus(summary, opts, true);
  writeSummaryTxt(summary, opts);
  log(`稳定性测试完成: 共 ${summary.runs} 轮，成功 ${summary.okCount}，失败 ${summary.failCount}，用时 ${(summary.elapsedSeconds / 60).toFixed(1)} 分钟`);
  try { fs.writeFileSync(path.join(TEST_DIR, 'done.flag'), nowStr(), 'utf8'); } catch (e) { }
}

if (require.main === module) {
  main().catch((e) => {
    try { log('稳定性测试异常退出: ' + (e && e.stack ? e.stack : e)); } catch (x) { }
    process.exit(1);
  });
}
module.exports = { buildPlaylist };
