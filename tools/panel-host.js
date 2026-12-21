// ============================================================
//  控制台宿主（独立进程）
//  · 面板 UI 跑在这里，所以「停止机器人」不会把面板一起关掉
//  · 数据来自网关的内部接口 127.0.0.1:6703（token 鉴权）
//  · 机器人启停 / 整理记忆：调用 tools\bot-service.ps1 与 ingest-memory.ps1
//  启动：node tools\panel-host.js
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFile, execFileSync, spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
// 包内 ffmpeg 优先（拼图/转码/时长探测都靠它）
try { require(path.join(ROOT, 'knowledge', 'bin.js')).ensurePath(); } catch (e) { /* 退回 PATH */ }
const DATA = path.join(ROOT, 'panel-data');
const TOKEN_FILE = path.join(DATA, 'internal-token.txt');
const LOG_DIR = path.join(ROOT, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'panel-host.log');
const GALLERY_LOG = path.join(LOG_DIR, 'gallery-fetch.log');

const panel = require(path.join(ROOT, 'knowledge', 'panel.js'));
const store = require(path.join(ROOT, 'knowledge', 'panel-store.js'));
const ttsModels = require(path.join(ROOT, 'tools', 'tts-models.js'));

function log(s) {
  const line = `[${new Date().toISOString()}] ${s}`;
  console.log(line);
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(LOG_FILE, line + '\n', 'utf8'); } catch (e) {}
}

function token() {
  try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch (e) { return ''; }
}

function gw(method, pathname, body, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const t = token();
    if (!t) return reject(new Error('没有内部令牌（网关从未启动过？）'));
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request({
      host: '127.0.0.1', port: 6799, path: pathname, method,
      headers: Object.assign({ 'x-panel-token': t },
        data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
    }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(d);
          if (!j.ok) return reject(new Error(j.error || '网关返回失败'));
          resolve(j);
        } catch (e) { reject(new Error('网关返回解析失败')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('网关无响应')));
    if (data) req.write(data);
    req.end();
  });
}

async function getStatus() {
  try {
    const j = await gw('GET', '/status');
    const s = j.status || {};
    s.gatewayDown = false;
    return s;
  } catch (e) {
    let stats7 = [];
    try { stats7 = store.readStats(7); } catch (e2) {}
    return {
      gatewayDown: true, gatewayError: e.message,
      online: false, conns: 0, model: '-', groupModel: '',
      uptimeSec: 0, msgs: 0, msgsPerMin: 0, errors: 0, modelCalls: 0, modelAvgMs: 0,
      plugins: [], models: [], stats7, logSize: 0,
    };
  }
}

// 同步跑脚本（用于「停止」，几秒就结束）
function runPs(script, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, script), ...(args || [])],
      { cwd: ROOT, timeout: timeoutMs, windowsHide: true, encoding: 'buffer' },
      (err, stdout, stderr) => {
        const out = Buffer.concat([Buffer.from(stdout || []), Buffer.from(stderr || [])]).toString('utf8').trim();
        if (err && !out) return reject(new Error(err.message));
        resolve({ output: out.slice(-1500) });
      });
  });
}

// 后台跑脚本（启动 / 整理记忆，可能要几十秒到几分钟）
function spawnPs(script, args) {
  // 注意：Windows 下 stdio:'ignore' + detached 会让 powershell 瞬间退出，必须用管道
  const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, script), ...(args || [])],
    { cwd: ROOT, detached: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.on('data', d => {
    const t = d.toString('utf8').trim();
    if (t) log('[script] ' + t);
  });
  child.stderr.on('data', d => {
    const t = d.toString('utf8').trim();
    if (t) log('[script:err] ' + t);
  });
  child.on('error', e => log('后台脚本启动失败: ' + e.message));
  child.on('exit', c => log('后台脚本退出: ' + script + ' code=' + c));
  log('后台脚本已启动: ' + script + ' pid=' + child.pid);
}

// ---------------- 抓图（tools/gallery-fetch.js） ----------------
function startGalleryFetch({ url, out, name, dry }) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('请填 http(s) 开头的网页链接');
  const script = path.join(ROOT, 'tools', 'gallery-fetch.js');
  if (!fs.existsSync(script)) throw new Error('缺少 tools/gallery-fetch.js');
  const args = [script, u];
  if (name) { args.push('-n', String(name).trim()); }
  if (out === '素材库') { args.push('--out', path.join(ROOT, '素材库')); }
  if (dry) args.push('--dry');

  try { fs.mkdirSync(path.dirname(GALLERY_LOG), { recursive: true }); } catch (e) {}
  fs.writeFileSync(GALLERY_LOG, '[' + new Date().toISOString() + '] 开始抓取：' + u + '\n', 'utf8');

  const child = spawn(process.execPath, args, { cwd: ROOT, detached: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const sink = d => { try { fs.appendFileSync(GALLERY_LOG, d.toString('utf8')); } catch (e) {} };
  child.stdout.on('data', sink);
  child.stderr.on('data', sink);
  child.on('exit', c => { try { fs.appendFileSync(GALLERY_LOG, '\n[结束] code=' + c + '\n'); } catch (e) {} });
  log('抓图任务已启动 pid=' + child.pid + ' → ' + u);
  return { started: true, pid: child.pid, log: 'logs/gallery-fetch.log' };
}

function tailGalleryLog(lines = 200) {
  try {
    const buf = fs.readFileSync(GALLERY_LOG, 'utf8').split('\n').filter(Boolean);
    return buf.slice(-lines);
  } catch (e) { return []; }
}

// ---------------- 音乐入库：转 mp3 + silk + 更新索引 ----------------
function libDirOf() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugins', 'music-send.json'), 'utf8'));
    const raw = String(c.libDir || '').trim() || 'M:\\MYGO！！！！！';
    return path.isAbsolute(raw) ? raw : path.resolve(ROOT, '..', raw);
  } catch (e) { return 'M:\\MYGO！！！！！'; }
}

function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
}

function ffprobeSec(file) {
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
      { encoding: 'utf8', timeout: 30000 });
    const v = parseFloat(String(out).trim());
    return Number.isFinite(v) ? Math.round(v) : 0;
  } catch (e) { return 0; }
}

async function addMusic({ file, filename, title, band }) {
  if (!file || !fs.existsSync(file)) throw new Error('没有收到文件');
  const lib = libDirOf();
  if (!fs.existsSync(lib)) throw new Error('曲库目录不存在：' + lib);

  const base = safeName((filename || '').replace(/\.[^.]+$/, '')) || '未命名';
  const t = safeName(title) || base;
  const b = safeName(band);
  const finalName = (b ? b + ' - ' : '') + t + '.mp3';
  const dest = path.join(lib, finalName);
  if (fs.existsSync(dest)) throw new Error('曲库里已经有同名文件：' + finalName);

  // 1) 转 mp3
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-vn', '-acodec', 'libmp3lame', '-b:a', '192k', dest],
    { timeout: 180000 });
  const sec = ffprobeSec(dest);
  const bytes = fs.statSync(dest).size;

  // 2) 转 silk（整首，命名与 music-send 的 silkNameFor 一致）
  let silkPath = '';
  try {
    const silkLib = require(path.join(ROOT, 'node_modules', 'silk-wasm'));
    const silkDir = path.join(lib, '_silk');
    fs.mkdirSync(silkDir, { recursive: true });
    const tmpPcm = path.join(require('os').tmpdir(), 'panel-music-' + Date.now() + '.pcm');
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', dest, '-f', 's16le', '-ar', '24000', '-ac', '1', '-acodec', 'pcm_s16le', tmpPcm],
      { timeout: 300000 });
    const pcm = new Uint8Array(fs.readFileSync(tmpPcm));
    try { fs.unlinkSync(tmpPcm); } catch (e) {}
    const res = await silkLib.encode(pcm, 24000);
    silkPath = path.join(silkDir, (b ? b + '__' : '') + t + '_full.silk');
    fs.writeFileSync(silkPath, Buffer.from(res.data));
  } catch (e) {
    log('silk 生成失败（不影响 mp3 入库）: ' + e.message);
    silkPath = '';
  }

  // 3) 更新索引
  let indexUpdated = false;
  try {
    const idxFile = path.join(lib, '_index.json');
    let idx = { updated: '', lib, count: 0, totalBytes: 0, items: [] };
    try { idx = JSON.parse(fs.readFileSync(idxFile, 'utf8')); } catch (e) {}
    idx.items = Array.isArray(idx.items) ? idx.items : [];
    idx.items = idx.items.filter(x => x.file !== finalName);
    idx.items.push({ file: finalName, band: b || path.basename(lib), title: t, cover: false, sec, bytes, mtime: Date.now() });
    idx.updated = new Date().toISOString();
    idx.count = idx.items.length;
    idx.totalBytes = idx.items.reduce((a, x) => a + (x.bytes || 0), 0);
    idx.lib = lib;
    fs.writeFileSync(idxFile, JSON.stringify(idx, null, 1), 'utf8');
    indexUpdated = true;
  } catch (e) { log('索引更新失败: ' + e.message); }

  log('音乐入库：' + finalName + ' / ' + sec + 's / ' + silkPath);
  return {
    file: finalName, sec, mb: +(bytes / 1048576).toFixed(1),
    silk: silkPath ? path.basename(silkPath) : '', indexUpdated,
  };
}

// ---------------- 开机自启（HKCU\...\Run） ----------------
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'MutsumiPanel';

// 优先 MyGo 原生桌面端（desktop-app\睦子米.exe），旧 WebView2 壳作回退
function appExePath() {
  const desk = path.join(ROOT, 'desktop-app', '睦子米.exe');
  if (fs.existsSync(desk)) return desk;
  return path.join(ROOT, 'app', '睦子米.exe');
}

function autostartState() {
  let enabled = false;
  try {
    execFileSync('reg', ['query', RUN_KEY, '/v', RUN_NAME], { windowsHide: true, stdio: 'ignore' });
    enabled = true;
  } catch (e) { enabled = false; }
  return { enabled: enabled, target: enabled ? appExePath() : '' };
}

function setAutostart(on) {
  if (on) {
    const exe = appExePath();
    if (!fs.existsSync(exe)) throw new Error('找不到 app\\睦子米.exe，没法设置开机自启');
    execFileSync('reg', ['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', '"' + exe + '"', '/f'], { windowsHide: true });
  } else {
    try { execFileSync('reg', ['delete', RUN_KEY, '/v', RUN_NAME, '/f'], { windowsHide: true }); }
    catch (e) { /* 本来就没有 */ }
  }
  return autostartState();
}

// ---------------- 记忆库 ----------------
const MEM_DIR = path.join(ROOT, 'memory');
const MEM_USERS = path.join(MEM_DIR, 'users');
const REMIND_FILE = path.join(MEM_DIR, 'reminders.json');
const TRANSCRIPT = path.join(MEM_DIR, 'transcript.jsonl');
const KNOW_DIR = path.join(ROOT, 'knowledge');

function safeId(s) { return String(s || '').replace(/[^0-9A-Za-z_-]/g, ''); }

function listMemoryUsers() {
  const out = [];
  let files = [];
  try { files = fs.readdirSync(MEM_USERS).filter(f => f.endsWith('.jsonl')); } catch (e) { return out; }
  for (const f of files) {
    const p = path.join(MEM_USERS, f);
    try {
      const st = fs.statSync(p);
      const lines = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean);
      let last = '';
      if (lines.length) { try { last = JSON.parse(lines[lines.length - 1]).text || ''; } catch (e) {} }
      out.push({ id: f.replace(/\.jsonl$/, ''), count: lines.length, last, mtime: st.mtimeMs });
    } catch (e) {}
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function readMemoryNotes(id, limit) {
  const f = path.join(MEM_USERS, safeId(id) + '.jsonl');
  if (!fs.existsSync(f)) return { id, items: [] };
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  const n = Math.min(Math.max(Number(limit) || 300, 1), 500);
  const items = [];
  for (let i = lines.length - 1; i >= 0 && items.length < n; i--) {
    try {
      const j = JSON.parse(lines[i]);
      items.push({ raw: lines[i], text: j.text || '', t: j.t || 0 });
    } catch (e) {}
  }
  return { id, items };
}

function addMemoryNote(id, text) {
  const uid = safeId(id);
  const t = String(text || '').trim();
  if (!uid) throw new Error('先选一个人');
  if (t.length < 3 || t.length > 160) throw new Error('内容要 3~160 字');
  fs.mkdirSync(MEM_USERS, { recursive: true });
  const f = path.join(MEM_USERS, uid + '.jsonl');
  fs.appendFileSync(f, JSON.stringify({ t: Date.now(), text: t }) + '\n', 'utf8');
  log('记忆新增：' + uid + ' ← ' + t.slice(0, 30));
  return { count: fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length };
}

function delMemoryNote(id, raw) {
  const uid = safeId(id);
  const f = path.join(MEM_USERS, uid + '.jsonl');
  if (!fs.existsSync(f)) throw new Error('没有这个人的记忆');
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  const keep = lines.filter(l => l !== String(raw || ''));
  if (keep.length === lines.length) throw new Error('没找到这条记忆（可能已刷新）');
  fs.writeFileSync(f, keep.join('\n') + (keep.length ? '\n' : ''), 'utf8');
  log('记忆删除：' + uid + ' 一条');
  return { count: keep.length };
}

function searchMemory(q) {
  const kw = String(q || '').trim().toLowerCase();
  if (!kw) return { items: [] };
  const items = [];
  let files = [];
  try { files = fs.readdirSync(MEM_USERS).filter(f => f.endsWith('.jsonl')); } catch (e) {}
  for (const f of files) {
    const uid = f.replace(/\.jsonl$/, '');
    let lines = [];
    try { lines = fs.readFileSync(path.join(MEM_USERS, f), 'utf8').split('\n').filter(Boolean); } catch (e) { continue; }
    for (let i = lines.length - 1; i >= 0; i--) {
      if (items.length >= 120) break;
      try {
        const j = JSON.parse(lines[i]);
        if (String(j.text || '').toLowerCase().indexOf(kw) >= 0) items.push({ id: uid, text: j.text, t: j.t || 0, raw: lines[i] });
      } catch (e) {}
    }
  }
  return { items };
}

// ---------------- 人格与知识 ----------------
const KNOW_RE = /^(?:bands\/)?[a-z0-9_.-]+\.md$/i;
function listKnowledge() {
  const out = [];
  const push = rel => {
    try { const st = fs.statSync(path.join(KNOW_DIR, rel)); out.push({ name: rel, kb: +(st.size / 1024).toFixed(1), mtime: st.mtimeMs }); } catch (e) {}
  };
  try { fs.readdirSync(KNOW_DIR).filter(f => f.endsWith('.md')).forEach(push); } catch (e) {}
  try { fs.readdirSync(path.join(KNOW_DIR, 'bands')).filter(f => f.endsWith('.md')).forEach(f => push('bands/' + f)); } catch (e) {}
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function readKnowledge(name) {
  if (!KNOW_RE.test(name)) throw new Error('文件名不合法');
  const p = path.join(KNOW_DIR, name);
  if (!fs.existsSync(p)) throw new Error('没有这个文件');
  return { name, text: fs.readFileSync(p, 'utf8'), kb: +(fs.statSync(p).size / 1024).toFixed(1) };
}
function saveKnowledge(name, content) {
  if (!KNOW_RE.test(name)) throw new Error('文件名不合法');
  const p = path.join(KNOW_DIR, name);
  const old = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  if (old === content) return { changed: false };
  try { store.backup(name.replace(/[\\/]/g, '_'), old); } catch (e) {}
  fs.writeFileSync(p, String(content), 'utf8');
  log('知识文件已保存: ' + name);
  return { changed: true, kb: +(fs.statSync(p).size / 1024).toFixed(1) };
}

// ---------------- 提醒 ----------------
function loadReminders() {
  try { return JSON.parse(fs.readFileSync(REMIND_FILE, 'utf8')) || []; } catch (e) { return []; }
}
function saveReminders(list) {
  fs.mkdirSync(MEM_DIR, { recursive: true });
  fs.writeFileSync(REMIND_FILE, JSON.stringify(list, null, 1), 'utf8');
}
function addReminder(a) {
  const t = String((a && a.text) || '').trim();
  const when = Number(a && a.at);
  const target = String((a && a.target) || '').trim();
  const isGroup = a && a.kind === 'group';
  if (!t) throw new Error('提醒内容不能为空');
  if (!when || when < Date.now() + 30000) throw new Error('时间要选在 30 秒之后');
  if (!/^\d{5,12}$/.test(target)) throw new Error('目标 QQ / 群号不合法');
  const list = loadReminders();
  const item = {
    id: 'rm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    userId: isGroup ? '' : target,
    groupId: isGroup ? target : '',
    at: when,
    text: t.slice(0, 120),
    createdAt: Date.now(),
    fired: 0,
  };
  list.push(item);
  saveReminders(list);
  log('新增提醒：' + (isGroup ? '群 ' + target : '私聊 ' + target) + ' / ' + new Date(when).toLocaleString('zh-CN'));
  return { item, count: list.length };
}
function delReminder(id) {
  const list = loadReminders().filter(x => x.id !== String(id || ''));
  saveReminders(list);
  return { count: list.length };
}

// ---------------- 对话存档 ----------------
function readTranscript(limit, q) {
  let lines = [];
  try { lines = fs.readFileSync(TRANSCRIPT, 'utf8').split('\n').filter(Boolean); } catch (e) { return { items: [], total: 0 }; }
  const n = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const kw = String(q || '').trim();
  const items = [];
  for (let i = lines.length - 1; i >= 0 && items.length < n; i--) {
    let j;
    try { j = JSON.parse(lines[i]); } catch (e) { continue; }
    if (kw && String(j.text || '').indexOf(kw) < 0) continue;
    items.push({ t: j.t || '', ts: j.ts || 0, role: j.role || '', text: j.text || '' });
  }
  return { items, total: lines.length };
}

// ---------------- 诊断 ----------------
function portOpen(p) {
  return new Promise(resolve => {
    const s = require('net').connect({ host: '127.0.0.1', port: p });
    let done = false;
    const fin = ok => { if (done) return; done = true; try { s.destroy(); } catch (e) {} resolve(ok); };
    s.setTimeout(800, () => fin(false));
    s.on('connect', () => fin(true));
    s.on('error', () => fin(false));
  });
}

async function diag() {
  const ports = { gateway: 6700, logger: 6701, panel: 6702, internal: 6799, tts: 9880, asr: 9881, napcat: 6099, ollama: 11434 };
  const up = {};
  for (const k of Object.keys(ports)) up[k] = await portOpen(ports[k]);
  let disk = null;
  try {
    const st = fs.statfsSync(ROOT);
    disk = { freeGB: +(st.bavail * st.bsize / 1073741824).toFixed(1), totalGB: +(st.blocks * st.bsize / 1073741824).toFixed(1) };
  } catch (e) {}
  let models = [];
  try {
    const j = await fetch('http://127.0.0.1:11434/api/ps', { signal: AbortSignal.timeout(2500) }).then(r => r.json());
    models = (j.models || []).map(m => ({ name: m.name, vramMB: Math.round((m.size_vram || 0) / 1048576) }));
  } catch (e) {}
  let gs = null;
  try { gs = (await gw('GET', '/status', null, 3000)).status; } catch (e) {}
  // 自检明细：网关在就跑网关的；网关死了就本地跑一遍，照样能说清「为什么」
  let doctor = null;
  try { doctor = (await gw('GET', '/doctor', null, 20000)).result; }
  catch (e) {
    try { doctor = await require(path.join(ROOT, 'tools', 'doctor.js')).runAll({}); }
    catch (e2) { doctor = null; }
  }
  return { ports: up, portNumbers: ports, disk, models, gateway: gs, doctor, node: process.version, panelMemMB: Math.round(process.memoryUsage().rss / 1048576) };
}

function spawnNapcat() {
  const ncDir = path.join(ROOT, 'NapCat');
  const ncLog = path.join(ROOT, 'logs', 'napcat.out.log');
  fs.mkdirSync(path.dirname(ncLog), { recursive: true });
  const child = spawn('cmd.exe', ['/c', 'chcp 65001>nul && title NapCat && node.exe index.js > "' + ncLog + '" 2>&1'],
    { cwd: ncDir, windowsHide: true, stdio: 'ignore' });
  child.on('error', e => log('NapCat 启动失败: ' + e.message));
}

async function restartNapcat() {
  const ps = 'Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" | Where-Object { $_.CommandLine -match \'index\\.js|napcat\\.mjs\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }';
  try { execFileSync('powershell', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 20000 }); } catch (e) {}
  await new Promise(r => setTimeout(r, 1200));
  spawnNapcat();
  log('已请求重启 NapCat');
  return { restarted: true };
}

// ---------------- TTS 试听 ----------------
async function ttsPreview(text) {
  const t = String(text || '').trim();
  if (!t) throw new Error('先输入要合成的话');
  const tts = require(path.join(ROOT, 'tools', 'tts-client.js'));
  const isJa = /[\u3040-\u30ff]/.test(t);
  const curId = ttsModels.getCurrentModel();
  const cur = ttsModels.getModel(curId) || { name: curId };
  if (curId === 'rana' && !isJa) throw new Error('乐奈模型仅支持日语（请输入含假名的日文）');
  const res = await tts.synthesize(t.slice(0, 120), { textLang: isJa ? 'ja' : 'zh' });
  const wav = res && res.audio ? res.audio : res;
  if (!wav || !wav.length) throw new Error('合成没有返回音频');
  const out = path.join(ROOT, 'panel-data', 'tts-preview.wav');
  fs.writeFileSync(out, wav);
  return { text: t.slice(0, 120), kb: +(fs.statSync(out).size / 1024).toFixed(0), ms: (res && res.ms) || 0, lang: isJa ? 'ja' : 'zh', model: curId, modelName: cur.name };
}

// ---------------- QQ 接入修复 ----------------
// 症状：QQ 已登录、网关 0 连接、账号 —。原因通常是 NapCat 的 onebot11_<uin>.json 里
// 没有指向网关（6700）的反向 WS 客户端（新装机、NapCat 重建过配置都会这样）。
// 修法：补写配置 + 重启 NapCat，让它拿着新配置重新连。
let qqRepair = { noConn: 0, running: false, lastAt: 0, lastMsg: '', fails: 0 };

async function fixQQImpl(opts) {
  const o = opts || {};
  let out = '';
  try {
    const r = await runPs('tools/fix-onebot.ps1', [], 90000);
    out = String(r.output || '');
  } catch (e) {
    return { ok: false, msg: '补写 OneBot 客户端失败：' + e.message };
  }
  const result = (out.match(/^RESULT=(.+)$/m) || [])[1] || '';
  const uin = (out.match(/^UIN=(\d+)$/m) || [])[1] || '';
  if (result === 'NOLOGIN') {
    return { ok: false, nologin: true, msg: '还没有登录记录：先扫码让 QQ 登录成功，再点一次「修复接入」。' };
  }
  if (result !== 'OK') {
    const tail = out.split(/\r?\n/).filter(Boolean).slice(-3).join(' / ');
    return { ok: false, msg: '补写 OneBot 客户端失败' + (tail ? '：' + tail : '（脚本没有输出）') };
  }
  if (o.writeOnly) return { ok: true, uin, msg: '已为账号 ' + (uin || '当前登录号') + ' 补写 6700 客户端。' };
  await restartNapcat();
  qqRepair.noConn = 0;
  return { ok: true, uin, msg: '已为账号 ' + (uin || '当前登录号') + ' 补写 6700 客户端并重启 NapCat，约 10~20 秒后看「网关连接」。' };
}

// 面板轮询 /qq/state 时顺手自检：已登录但没连接连续 3 次（约 10 秒）就自动修一次，60 秒内不重复
async function qqStateImpl() {
  const st = (await gw('GET', '/qq', null, 6000)).state;
  if (!st) return st;
  if (st.isLogin && !st.online) {
    qqRepair.noConn++;
    if (!qqRepair.running && qqRepair.noConn >= 3 && qqRepair.fails < 3 && Date.now() - qqRepair.lastAt > 60000) {
      qqRepair.running = true;
      qqRepair.lastAt = Date.now();
      log('检测到「QQ 已登录但网关 0 连接」，自动补写 OneBot 客户端…');
      fixQQImpl({}).then(r => {
        qqRepair.lastMsg = r.msg || '';
        qqRepair.fails = r.ok ? 0 : (qqRepair.fails + 1);
        if (qqRepair.fails >= 3) qqRepair.lastMsg = '自动修复连续失败 3 次，已暂停；请检查 logs\\gateway.log 或点「修复接入」手动重试';
        log('自动修复接入：' + (r.msg || (r.ok ? '完成' : '失败')));
      }).catch(e => log('自动修复接入失败：' + e.message))
        .finally(() => { qqRepair.running = false; qqRepair.noConn = 0; });
    }
  } else if (st.online) {
    qqRepair.noConn = 0;
  }
  st.autoFixing = qqRepair.running;
  st.repairMsg = qqRepair.lastMsg || '';
  return st;
}

const actions = {
  async sendText(a) { return (await gw('POST', '/action', { op: 'sendText', args: a })).result; },
  async runPlugin(a) { return (await gw('POST', '/action', { op: 'runPlugin', args: a })).result; },
  async clearCache(a) { return (await gw('POST', '/action', { op: 'clearCache', args: a })).result; },
  async rebuildIndex() { return (await gw('POST', '/action', { op: 'rebuildIndex', args: {} })).result; },

  // ---- 检测版本 ----
  async versionInfo() {
    let v = {};
    try { v = JSON.parse(fs.readFileSync(path.join(ROOT, 'version.json'), 'utf8')) || {}; } catch (e) { v = {}; }
    return v;
  },
  async versionCheck() {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    let rels = [];
    try {
      const r = await fetch('https://api.github.com/repos/Shitsurokumei/mutsumi-bot/releases?per_page=50', {
        signal: ctl.signal, headers: { 'User-Agent': 'mutsumi-panel', 'Accept': 'application/vnd.github+json' },
      });
      if (!r.ok) throw new Error('GitHub HTTP ' + r.status);
      rels = await r.json();
    } catch (e) {
      throw new Error(e.name === 'AbortError' ? 'GitHub 请求超时（网络不可用？）' : ('GitHub 请求失败：' + e.message));
    } finally { clearTimeout(timer); }
    if (!Array.isArray(rels)) rels = [];
    const local = await actions.versionInfo();
    const comp = (local && local.components) || {};
    const defs = [
      { key: 'installer', label: '安装包（控制台/机器人）', prefix: 'installer-v', cur: comp.installer || (local.version ? ('v' + local.version) : '') },
      { key: 'desktop', label: '桌面端', prefix: 'desktop-v', cur: comp.desktop || '' },
      { key: 'mobile', label: '手机端', prefix: 'mobile-v', cur: comp.mobile || '' },
    ];
    const nums = s => String(s || '').replace(/^v/i, '').split(/[.\-+]/).map(x => parseInt(x, 10) || 0);
    const cmp = (a, b) => { const A = nums(a), B = nums(b); for (let i = 0; i < Math.max(A.length, B.length); i++) { const d = (A[i] || 0) - (B[i] || 0); if (d) return d; } return 0; };
    const items = defs.map(d => {
      const cand = rels.filter(r => r && !r.draft && !r.prerelease && typeof r.tag_name === 'string' && r.tag_name.startsWith(d.prefix));
      cand.sort((a, b) => cmp(b.tag_name.slice(d.prefix.length), a.tag_name.slice(d.prefix.length)));
      const top = cand[0];
      if (!top) return { key: d.key, label: d.label, current: d.cur || '—', latest: '—', tag: '', state: 'none', publishedAt: '', url: '' };
      const latestV = 'v' + top.tag_name.slice(d.prefix.length);
      let state = 'unknown';
      if (d.cur) state = cmp(latestV, d.cur) > 0 ? 'newer' : 'latest';
      return { key: d.key, label: d.label, current: d.cur || '—', latest: latestV, tag: top.tag_name, state, publishedAt: top.published_at || top.created_at || '', url: top.html_url || '' };
    });
    return { items, checkedAt: new Date().toISOString() };
  },

  async qqState() { return await qqStateImpl(); },
  async fixQQ(a) { return await fixQQImpl(a || {}); },
  async qqRefresh() { return (await gw('POST', '/qq/refresh', {}, 9000)).state; },
  async autostart(a) {
    if (a && typeof a.enabled === 'boolean') setAutostart(a.enabled);
    const st = autostartState();
    log('开机自启：' + (st.enabled ? '开启' : '关闭') + (a ? '' : '（读取）'));
    return st;
  },
  async contacts(a) {
    return (await gw('GET', '/contacts' + (a && a.force ? '?force=1' : ''), null, 15000)).result;
  },

  async providers() { return (await gw('POST', '/action', { op: 'providers', args: {} }, 20000)).result; },
  async saveProvider(a) { return (await gw('POST', '/action', { op: 'saveProvider', args: a }, 20000)).result; },
  async setModel(a) { return (await gw('POST', '/action', { op: 'setModel', args: a }, 20000)).result; },
  async testProvider(a) { return (await gw('POST', '/action', { op: 'testProvider', args: a }, 35000)).result; },
  async searchLog(a) { return (await gw('POST', '/action', { op: 'searchLog', args: a || {} }, 20000)).result; },

  async memoryUsers() { return { users: listMemoryUsers() }; },
  async memoryNotes(a) { return readMemoryNotes(a.id, a.limit); },
  async memoryAdd(a) { return addMemoryNote(a.id, a.text); },
  async memoryDel(a) { return delMemoryNote(a.id, a.raw); },
  async memorySearch(a) { return searchMemory(a.q); },
  async knowledgeList() { return { files: listKnowledge() }; },
  async knowledgeRead(a) { return readKnowledge(a.name); },
  async knowledgeSave(a) { return saveKnowledge(a.name, a.content); },
  async reminders() { return { items: loadReminders() }; },
  async reminderAdd(a) { return addReminder(a); },
  async reminderDel(a) { return delReminder(a.id); },
  async chatlog(a) { return readTranscript(a.limit, a.q); },
  async diag() { return diag(); },
  async restartNapcat() { return restartNapcat(); },
  async tts(a) { return ttsPreview(a.text); },
  async ttsModel() { return await ttsModels.info(); },
  async ttsModelSet(a) {
    const r = await ttsModels.setModel(a && a.model);
    log('TTS 模型切换：' + (r && r.msg ? r.msg : JSON.stringify(r)));
    return r;
  },
  async usage() { return (await gw('POST', '/action', { op: 'usage', args: {} }, 8000)).result; },
  async latency() {
    try { return (await gw('POST', '/action', { op: 'latency', args: {} }, 5000)).result; }
    catch (e) { return null; }
  },

  async startBot() {
    spawnPs('tools/bot-service.ps1');
    log('已请求启动机器人');
    return { output: '已开始启动：网关 / 记录器 / NapCat / TTS / ASR 会陆续起来，10~30 秒后看仪表盘。' };
  },
  async stopBot() {
    const r = await runPs('tools/bot-service.ps1', ['-Stop']);
    log('已请求停止机器人');
    return r;
  },
  async galleryFetch(a) { return startGalleryFetch(a || {}); },
  async galleryLog(a) { return { lines: tailGalleryLog(Number((a && a.tail) || 200)) }; },
  async addMusic(a) { return addMusic(a || {}); },

  // ---- 桌宠（Electron）----
  async petStatus() {
    let pid = 0;
    try { pid = Number(fs.readFileSync(path.join(ROOT, 'panel-data', 'pet.pid'), 'utf8').trim()); } catch (e) {}
    let alive = false;
    if (pid) { try { process.kill(pid, 0); alive = true; } catch (e) { alive = false; } }
    return { running: alive, pid, model: 'mutsumi' };
  },
  async petStart(model) {
    const st = await actions.petStatus();
    if (st.running) return { started: false, msg: '已经在运行（先停止再切换）' };
    const cfgPath = path.join(ROOT, 'panel-data', 'pet.json');
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {}; } catch (e) {}
    cfg.model = 'mutsumi';
    try { fs.mkdirSync(path.dirname(cfgPath), { recursive: true }); fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8'); } catch (e) {}
    const appDir = path.join(ROOT, 'pet-electron');
    const exe = path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe');
    if (!fs.existsSync(exe)) throw new Error('没找到 electron（pet-electron 依赖未安装）');
    const child = spawn(exe, [appDir], { cwd: appDir, detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    log('已启动桌宠：' + cfg.model);
    return { started: true, model: cfg.model };
  },
  async petStop() {
    const st = await actions.petStatus();
    if (!st.running) return { stopped: false, msg: '没在运行' };
    try { process.kill(st.pid); } catch (e) {
      try { execFileSync('taskkill', ['/PID', String(st.pid), '/T', '/F']); } catch (e2) {}
    }
    log('已停止桌宠');
    return { stopped: true };
  },

  // ---- 桌宠选项：开机自启 / 点击穿透 ----
  async petAutostart(on) {
    const startup = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    const bat = path.join(startup, '睦子米桌宠.bat');
    if (on === undefined) return { on: fs.existsSync(bat) };
    if (on) {
      const appDir = path.join(ROOT, 'pet-electron');
      const exe = path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe');
      if (!fs.existsSync(exe)) throw new Error('桌宠没装（缺 electron）');
      fs.mkdirSync(startup, { recursive: true });
      fs.writeFileSync(bat, '@echo off\r\nstart "" "' + exe + '" "' + appDir + '"\r\nexit\r\n', 'utf8');
      log('桌宠开机自启：开');
      return { on: true };
    }
    try { if (fs.existsSync(bat)) fs.unlinkSync(bat); } catch (e) {}
    log('桌宠开机自启：关');
    return { on: false };
  },
  async petPassthrough(on) {
    const cfgPath = path.join(ROOT, 'panel-data', 'pet.json');
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || {}; } catch (e) {}
    if (on === undefined) return { clickThrough: !!cfg.clickThrough };
    cfg.clickThrough = !!on;
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2), 'utf8');
    // 运行中就重启一下，让 electron 读到新设置
    const st = await actions.petStatus();
    if (st.running) {
      await actions.petStop();
      await new Promise((r) => setTimeout(r, 600));
      await actions.petStart();
    }
    log('桌宠点击穿透：' + (on ? '开' : '关'));
    return { clickThrough: !!on };
  },

  async openModelLab() {
    const url = 'http://127.0.0.1:6702/pet/model-lab.html';
    try { spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch (e) {}
    return { url };
  },

  async ingest() {
    spawnPs('ingest-memory.ps1');
    log('已请求整理记忆');
    return { output: '已在后台整理记忆；完成后面板「统计/审计」与机器人记忆会更新（几分钟）。' };
  },
};

try {
  panel.start({ getStatus, log, actions });
  log('控制台宿主已启动（独立进程，端口由 panel.js 决定）');
} catch (e) {
  log('控制台启动失败: ' + e.message);
}

// 保持进程存活
setInterval(() => {}, 1 << 30);
