// ============================================================
//  语义检索（semantic.js）
//  用 Ollama 的 nomic-embed-text 给知识模块建向量索引，
//  提问时按余弦相似度挑最相关的模块。
//
//  · 模块按 ~320 字切片，每片一个向量，取最大相似度作为该模块得分
//  · 索引缓存在 knowledge/.index.json，文件内容或模型变了才重建
//  · 任何一步失败都返回空数组，由调用方回退到关键词匹配
// ============================================================

'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const KD = __dirname;
const INDEX_PATH = path.join(KD, '.index.json');
const EMBED_MODEL = process.env.GW_EMBED_MODEL || 'bge-m3';
const CHUNK_SIZE = 320;

// ---------- 工具 ----------
function hash(s) {
  return crypto.createHash('sha1').update(s, 'utf8').digest('hex').slice(0, 16);
}

function post(pathname, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj);
    const req = http.request({
      hostname: '127.0.0.1', port: 11434, path: pathname, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('返回不是 JSON')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('embedding 超时')));
    req.write(body);
    req.end();
  });
}

async function embed(inputs) {
  const r = await post('/api/embed', { model: EMBED_MODEL, input: inputs });
  if (!r || !r.embeddings) throw new Error('embedding 返回为空');
  return r.embeddings;
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d ? dot / d : 0;
}

// ---------- 收集模块 ----------
function listModules() {
  const out = [];
  const skip = new Set(['README.md', 'core.md', 'bangdream-mini.md']);
  const walk = (dir, prefix) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { walk(full, prefix + e.name + '/'); continue; }
      if (!e.name.endsWith('.md')) continue;
      if (!prefix && skip.has(e.name)) continue;
      out.push(prefix + e.name);
    }
  };
  walk(KD, '');
  return out.sort();
}

function chunk(text) {
  const lines = text.split(/\r?\n/);
  const chunks = [];
  let buf = '';
  for (const l of lines) {
    if ((buf + l).length > CHUNK_SIZE && buf) { chunks.push(buf.trim()); buf = ''; }
    buf += l + '\n';
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks.length ? chunks : [text.trim()];
}

// ---------- 建索引 ----------
let index = null;
let building = null;

async function buildIndex(force = false) {
  if (building) return building;
  building = (async () => {
    let saved = null;
    try { if (fs.existsSync(INDEX_PATH)) saved = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8')); } catch (e) {}
    const savedFiles = (saved && saved.model === EMBED_MODEL && saved.files) || {};

    const files = listModules();
    const next = { model: EMBED_MODEL, builtAt: new Date().toISOString(), files: {} };
    const todo = [];

    for (const rel of files) {
      const text = fs.readFileSync(path.join(KD, rel), 'utf8');
      const h = hash(text);
      const prev = savedFiles[rel];
      if (!force && prev && prev.hash === h && Array.isArray(prev.chunks)) {
        next.files[rel] = prev;          // 命中缓存
      } else {
        todo.push({ rel, text, h });
      }
    }

    if (todo.length) {
      // 一次性把所有切片送进 embedding
      const inputs = [];
      const plan = [];
      for (const t of todo) {
        const cs = chunk(t.text);
        plan.push({ rel: t.rel, hash: t.h, count: cs.length, start: inputs.length });
        for (const c of cs) inputs.push(c);
      }
      const vecs = await embed(inputs);
      for (const p of plan) {
        next.files[p.rel] = { hash: p.hash, chunks: vecs.slice(p.start, p.start + p.count) };
      }
    }

    index = next;
    try { fs.writeFileSync(INDEX_PATH, JSON.stringify(next), 'utf8'); } catch (e) {}
    return { total: files.length, rebuilt: todo.map(t => t.rel) };
  })();
  try { return await building; } finally { building = null; }
}

// ---------- 检索 ----------
async function search(query, opts = {}) {
  const topN = opts.topN || 3;
  const threshold = opts.threshold != null ? opts.threshold : 0.72;
  try {
    if (!index) await buildIndex();
    if (!index) return [];
    const [qv] = await embed([query]);
    const scored = [];
    for (const [rel, info] of Object.entries(index.files)) {
      let best = -1;
      for (const cv of info.chunks) {
        const s = cosine(qv, cv);
        if (s > best) best = s;
      }
      scored.push({ file: rel, score: best });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.filter(x => x.score >= threshold).slice(0, topN);
  } catch (e) {
    return [];
  }
}

// 命令行自测：node semantic.js "查询" [阈值]
if (require.main === module) {
  (async () => {
    const q = process.argv[2] || '宇田川亚子是谁';
    const th = process.argv[3] ? Number(process.argv[3]) : 0;
    const r = await buildIndex(false);
    console.log('索引：', r.total, '个模块，本次重建', r.rebuilt.length ? r.rebuilt.join(',') : '无');
    const all = await search(q, { threshold: th, topN: 8 });
    console.log(`查询「${q}」的相似度排序：`);
    for (const x of all) console.log(`  ${x.score.toFixed(3)}  ${x.file}`);
  })();
}

module.exports = { buildIndex, search, listModules, embed, cosine };
