#!/usr/bin/env node
// ============================================================
//  睦子米翻唱 · Node 封装 (tools/rvc_cover/run-cover.js)
//  给 QQ 插件 / 命令行调用：找歌 → 调 rvc-cover.py（RVC runtime python）→ 返回 mp3 路径
//
//  CLI:  node tools\rvc_cover\run-cover.js "春日影" [--key -3] [--protect 0.6] [--orig-intro 48]
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const CFG_PATH = path.join(__dirname, 'config.json');

function loadCfg() {
  try { return JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')); } catch (e) { return {}; }
}

function norm(s) {
  return String(s || '').normalize('NFC').toLowerCase()
    .replace(/[\s！!？?。、，,．.・·'‘’"“”「」『』\-—_~～〜:：;；()（）\[\]【】]/g, '')
    .replace(/[隱隠]/g, '隐').replace(/[桜櫻]/g, '樱').replace(/[氣]/g, '气').replace(/[聲]/g, '声');
}
function bigrams(s) { const set = new Set(); for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2)); return set; }
function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit++;
  return hit / Math.min(A.size, B.size);
}

// ---------------- 翻唱白名单：只允许指定乐队的原创曲 ----------------
function normBand(s) {
  return String(s || '').toLowerCase()
    .replace(/[\s'’"“”「」『』！!？?。、，,．.・·\-—_~～:：;；()（）\[\]【】＊*★☆]/g, '');
}
function allowedBandSet() {
  const cfg = loadCfg();
  const arr = Array.isArray(cfg.allowed_bands) ? cfg.allowed_bands : [];
  return new Set(arr.map(normBand));
}
function coverBlacklist() {
  const cfg = loadCfg();
  const arr = Array.isArray(cfg.cover_title_blacklist) ? cfg.cover_title_blacklist : [];
  return new Set(arr.map(norm));
}
function isCoverTitle(title) {
  if (/[（(]\s*cover\s*[）)]/i.test(String(title || ''))) return true;
  return coverBlacklist().has(norm(title));
}
function judgeItem(it) {
  // 返回 '' 表示可以翻唱；否则返回拒绝原因：band / cover / not_original
  const bs = allowedBandSet();
  if (bs.size && !bs.has(normBand(it.band))) return 'band';
  // 曲名或文件名带 (Cover) / 黑名单翻唱曲 → 不允许
  if (isCoverTitle(it.title) || isCoverTitle(it.file)) return 'cover';
  // 原创曲审核目录（whitelist\原创曲目录.json）：不在目录里的一律不翻
  const cat = loadCatalog();
  if (cat && cat.union.size) {
    const t = norm(it.title);
    if (cat.union.has(t)) return '';
    const base = path.basename(String(it.file || ''), path.extname(String(it.file || '')));
    const fn = norm(base);
    for (const k of cat.union) {
      if (k.length >= 3 && (fn === k || fn.endsWith(k) || fn.includes(k))) return '';
    }
    return 'not_original';
  }
  return '';
}

// 原创曲审核目录（whitelist/原创曲目录.json）
let _catalog = null, _catalogMtime = 0;
function catalogPath() { return path.join(__dirname, 'whitelist', '原创曲目录.json'); }
function loadCatalog() {
  try {
    const p = catalogPath();
    const st = fs.statSync(p);
    if (_catalog && _catalogMtime === st.mtimeMs) return _catalog;
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    const byBand = new Map(); const union = new Set();
    for (const b of Object.keys(j.bands || {})) {
      const s = new Set((j.bands[b] || []).map(norm).filter(Boolean));
      byBand.set(normBand(b), s);
      for (const x of s) union.add(x);
    }
    _catalog = { byBand, union }; _catalogMtime = st.mtimeMs;
    return _catalog;
  } catch (e) { return null; }
}

// 从曲库索引里按曲名/乐队模糊匹配（只返回本地曲库、且在白名单内的原创曲）
function findSongs(query, limit, opts) {
  opts = opts || {};
  limit = limit || 6;
  const lib = path.join(ROOT, '素材库', '音乐');
  let idx = null;
  try { idx = JSON.parse(fs.readFileSync(path.join(lib, '_index.json'), 'utf8')); } catch (e) { idx = null; }
  let items = [];
  if (idx && Array.isArray(idx.items)) items = idx.items;
  if (!items.length) {
    // 没索引就扫目录兜底
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) { if (f.name !== '_silk') walk(p); }
        else if (/\.(mp3|flac|m4a|wav)$/i.test(f.name)) {
          items.push({ file: path.relative(lib, p), title: f.name.replace(/\.[^.]+$/, ''), band: '' });
        }
      }
    };
    try { walk(lib); } catch (e) { }
  }
  const q = norm(query);
  const scored = [];
  for (const it of items) {
    if (!opts.ignoreFilter && judgeItem(it)) continue;
    const nt = norm(it.title), nf = norm(it.file);
    let s = 0;
    if (!q) s = 0.5;
    else if (nt === q) s = 1;
    else if (nt.includes(q)) s = 0.95 - Math.min(0.3, (nt.length - q.length) * 0.02);
    else if (nf.includes(q)) s = 0.9;
    else s = Math.max(similarity(nt, q), similarity(nf, q)) * 0.85;
    if (q && norm(it.band).includes(q)) s = Math.max(s, 0.55);
    if (s >= 0.45) scored.push({ it, s });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, limit).map(x => ({
    file: path.isAbsolute(x.it.file) ? x.it.file : path.join(lib, x.it.file),
    title: x.it.title, band: x.it.band || '', score: x.s,
  }));
}

// 当 findSongs 返回空时，诊断是否是被白名单/原创规则拦截（给插件用友好提示）
function blockedInfo(query) {
  const raw = findSongs(query, 3, { ignoreFilter: true });
  if (!raw.length) return null;
  for (const it of raw) {
    const why = judgeItem(it);
    if (why === 'cover') return { reason: 'cover', title: it.title, band: it.band };
    if (why === 'band') return { reason: 'band', title: it.title, band: it.band };
    if (why === 'not_original') return { reason: 'not_original', title: it.title, band: it.band };
  }
  return null;
}
function allowedBands() {
  const cfg = loadCfg();
  return Array.isArray(cfg.allowed_bands) ? cfg.allowed_bands.slice() : [];
}

// 启动翻唱任务（异步，返回 Promise）。opts: {song, title, key, protect, origIntro, onLog}
function startCover(opts) {
  return new Promise((resolve) => {
    const cfg = loadCfg();
    const rvc = cfg.rvc_dir || 'D:\\RVC\\RVC20240604Nvidia50x0';
    const py = path.join(rvc, 'runtime', 'python.exe');
    const script = path.join(__dirname, 'rvc-cover.py');
    const args = [script, '--song', opts.song];
    if (opts.title) args.push('--title', opts.title);
    if (opts.key !== undefined && opts.key !== null && opts.key !== '') args.push('--key', String(opts.key));
    if (opts.protect !== undefined && opts.protect !== null && opts.protect !== '') args.push('--protect', String(opts.protect));
    if (opts.origIntro) args.push('--orig-intro', String(opts.origIntro));
    if (opts.trim) args.push('--trim', String(opts.trim));
    if (opts.outDir) args.push('--out-dir', opts.outDir);
    if (opts.keepWork) args.push('--keep-work');
    if (opts.variant === 'aoki') {
      args.push('--config', path.join(__dirname, 'config_aoki.json'));
      args.push('--suffix', opts.suffix || '乐奈翻唱');
    } else if (opts.suffix) {
      args.push('--suffix', opts.suffix);
    }

    const env = Object.assign({}, process.env);
    delete env.PYTHONUTF8;
    env.PYTHONIOENCODING = 'utf-8';

    const child = spawn(py, args, { cwd: rvc, env, windowsHide: true });
    let out = '', err = '', result = null;
    const onLog = typeof opts.onLog === 'function' ? opts.onLog : () => { };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      out += d;
      for (const line of String(d).split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        if (t.startsWith('RESULT_JSON:')) {
          try { result = JSON.parse(t.slice('RESULT_JSON:'.length)); } catch (e) { }
        } else {
          try { onLog(t); } catch (e) { }
        }
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ ok: false, error: '启动失败: ' + e.message }));
    child.on('close', (code) => {
      if (code === 0 && result && result.output && fs.existsSync(result.output)) {
        resolve({ ok: true, meta: result });
      } else {
        const tail = (err || out || '').trim().split(/\r?\n/).slice(-6).join('\n');
        resolve({ ok: false, error: '退出码 ' + code + '\n' + tail, log: out });
      }
    });
  });
}

function runCli() {
  const argv = process.argv.slice(2);
  const query = argv[0];
  if (!query) { console.log('用法: node tools/rvc_cover/run-cover.js "歌名" [--key -3] [--protect 0.6] [--orig-intro 48] [--trim auto|on|off]'); process.exit(1); }
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--key') flags.key = argv[++i];
    else if (argv[i] === '--protect') flags.protect = argv[++i];
    else if (argv[i] === '--orig-intro') flags.origIntro = argv[++i];
    else if (argv[i] === '--trim') flags.trim = argv[++i];
    else if (argv[i] === '--keep-work') flags.keepWork = true;
  }
  const cands = findSongs(query);
  if (!cands.length) { console.error('曲库里没有匹配的歌: ' + query); process.exit(2); }
  console.log('匹配: ' + cands.map(c => c.title + '[' + c.band + ']').join(' / '));
  startCover(Object.assign({ song: cands[0].file, title: cands[0].title, onLog: (l) => console.log(l) }, flags))
    .then((r) => {
      if (r.ok) { console.log('OK: ' + r.meta.output); console.log(JSON.stringify(r.meta)); process.exit(0); }
      console.error('FAIL: ' + r.error); process.exit(3);
    });
}

if (require.main === module) runCli();
module.exports = { findSongs, startCover, loadCfg, norm, similarity, judgeItem, blockedInfo, allowedBands, isCoverTitle, normBand, loadCatalog };
