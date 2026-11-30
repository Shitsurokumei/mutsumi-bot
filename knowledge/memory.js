// ============================================================
//  记忆：全局长期记忆的语义检索 + 每个聊天对象自己的「小本子」
//  · highlights(body, text)：从长远记忆里挑最相关的几句（bge-m3 语义；失败时退回字面二元组）
//  · addUserNote(uid, text) / recallNotes(uid, text)：每个人说过的原话单独存、单独取，不串台
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const USER_DIR = path.join(ROOT, 'memory', 'users');
const VEC_FILE = path.join(ROOT, 'memory', '.memvec.json');

let semantic = null;
try { semantic = require(path.join(__dirname, 'semantic.js')); } catch (e) { /* 没有就用字面匹配 */ }

const http = require('http');

function httpJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs || 2000, () => req.destroy(new Error('超时')));
  });
}

let lastWarm = 0;
// 探测 embedding 模型是否已常驻；没有就别为了一次检索去加载（会把回复拖慢十几秒）
async function embedReady() {
  try {
    const r = await httpJson('http://127.0.0.1:11434/api/ps');
    return (r.models || []).some(m => /bge|nomic|embed/i.test(m.name));
  } catch (e) { return false; }
}
// 后台预热：把缺失的记忆行向量化，不阻塞当前回复
let warming = false;
async function warmup(lines, log) {
  if (warming || !semantic) return;
  warming = true;
  try {
    const cache = loadVec();
    const missing = lines.filter(l => !cache[sha(l)]);
    if (missing.length) {
      const vecs = await semantic.embed(missing);
      missing.forEach((l, i) => { if (vecs[i]) cache[sha(l)] = vecs[i]; });
      saveVec();
      if (log) log('记忆向量缓存已补齐：' + missing.length + ' 条');
    }
  } catch (e) { /* 忽略 */ }
  warming = false;
}

const sha = s => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 16);

// ---------------- 全局记忆：语义检索 ----------------
let vecCache = null;
function loadVec() {
  if (vecCache) return vecCache;
  try { vecCache = JSON.parse(fs.readFileSync(VEC_FILE, 'utf8')) || {}; }
  catch { vecCache = {}; }
  return vecCache;
}
function saveVec() {
  try {
    fs.mkdirSync(path.dirname(VEC_FILE), { recursive: true });
    fs.writeFileSync(VEC_FILE, JSON.stringify(vecCache || {}), 'utf8');
  } catch (e) { /* 写不进就算了 */ }
}

function bigramScore(line, q) {
  let s = 0;
  for (let i = 0; i < q.length - 1; i++) {
    const bg = q.slice(i, i + 2);
    if (bg.trim().length === 2 && line.includes(bg)) s += 2;
  }
  return s;
}

// 字面兜底：原来的逻辑
function literalHighlights(lines, text, maxChars) {
  const q = String(text || '');
  const ranked = lines.map(l => ({ l, s: bigramScore(l, q) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 6);
  if (!ranked.length) return '';
  let out = '';
  let used = 0;
  for (const r of ranked) {
    if (used + r.l.length > maxChars) break;
    out += r.l + '\n';
    used += r.l.length;
  }
  return out.trim();
}

// 语义检索：把记忆行嵌入后按余弦挑
async function semanticHighlights(lines, text, maxChars, log) {
  if (!semantic || typeof semantic.embed !== 'function') return '';
  const cache = loadVec();
  const missing = [];
  for (const l of lines) {
    const k = sha(l);
    if (!cache[k]) missing.push({ k, l });
  }
  if (missing.length) {
    try {
      const vecs = await semantic.embed(missing.map(m => m.l));
      missing.forEach((m, i) => { if (vecs[i]) cache[m.k] = vecs[i]; });
      saveVec();
    } catch (e) {
      if (log) log('记忆向量化失败，改字面匹配: ' + e.message);
      return '';
    }
  }
  let qv;
  try {
    const r = await semantic.embed([String(text || '')]);
    qv = r && r[0];
  } catch (e) { return ''; }
  if (!qv) return '';

  const scored = [];
  for (const l of lines) {
    const v = cache[sha(l)];
    if (!v) continue;
    scored.push({ l, s: semantic.cosine(qv, v) });
  }
  scored.sort((a, b) => b.s - a.s);
  const top = scored.filter(x => x.s >= 0.45).slice(0, 5);
  if (!top.length) return '';
  let out = '';
  let used = 0;
  for (const t of top) {
    if (used + t.l.length > maxChars) break;
    out += t.l + '\n';
    used += t.l.length;
  }
  return out.trim();
}

async function highlights(body, text, log, maxChars = 260) {
  const lines = String(body || '').split('\n').map(l => l.trim()).filter(l => l.startsWith('- '));
  if (!lines.length) return '';
  if (!(await embedReady())) {
    warmup(lines, log);                       // 后台补缓存，本次先字面匹配
    return literalHighlights(lines, text, maxChars);
  }
  const sem = await semanticHighlights(lines, text, maxChars, log);
  if (sem) return sem;
  return literalHighlights(lines, text, maxChars);
}

// ---------------- 每个人的小本子 ----------------
function userFile(uid) {
  const safe = String(uid || '0').replace(/[^0-9A-Za-z_-]/g, '');
  return path.join(USER_DIR, safe + '.jsonl');
}

function addUserNote(uid, text) {
  const t = String(text || '').trim();
  if (!uid || t.length < 6 || t.length > 160) return;
  if (/^(?:[#＃/／]|发图|发张|来张|音乐|搜索|查一下|提醒我|（对方发来)/.test(t)) return;
  if (t.includes('[图片]') || t.startsWith('（')) return;   // 图片描述这类合成文本不记
  try {
    fs.mkdirSync(USER_DIR, { recursive: true });
    const f = userFile(uid);
    const line = JSON.stringify({ t: Date.now(), text: t }) + '\n';
    fs.appendFileSync(f, line, 'utf8');
    // 只留最近 300 条
    const all = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
    if (all.length > 300) fs.writeFileSync(f, all.slice(-300).join('\n') + '\n', 'utf8');
  } catch (e) { /* 忽略 */ }
}

// 从这个人的历史发言里挑最相关的 3 句
function recallNotes(uid, text, k = 3) {
  try {
    const f = userFile(uid);
    if (!fs.existsSync(f)) return '';
    const rows = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean).slice(-200);
    if (!rows.length) return '';
    const q = String(text || '');
    const scored = rows.map(r => ({ r, s: bigramScore(r.text, q) }))
      .filter(x => x.s >= 2)
      .sort((a, b) => b.s - a.s)
      .slice(0, k);
    if (!scored.length) return '';
    return scored.map(x => '- ' + x.r.text.slice(0, 120)).join('\n');
  } catch (e) { return ''; }
}

module.exports = { highlights, addUserNote, recallNotes };
