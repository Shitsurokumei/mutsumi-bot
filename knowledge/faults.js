'use strict';
/**
 * 失败归因台：把「搜索 / 搜歌 / TTS / 模型 / 生图」的失败统一记到 logs/faults.jsonl
 * 控制台「诊断 → 最近失败」直接读这个文件，用户能看到「为什么坏了」
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'logs');
const FILE = path.join(DIR, 'faults.jsonl');
const MAX = 500;

function ensure() { try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) {} }

/** 记一条：{ kind, name, ok, ms, error, detail } */
function add(entry) {
  try {
    ensure();
    const rec = {
      t: new Date().toISOString(),
      kind: String(entry.kind || 'other'),
      name: String(entry.name || ''),
      ok: entry.ok !== false,
      ms: Number(entry.ms || 0),
      error: String(entry.error || '').slice(0, 200),
      detail: String(entry.detail || '').slice(0, 300),
    };
    fs.appendFileSync(FILE, JSON.stringify(rec) + '\n', 'utf8');
    trim();
    return rec;
  } catch (e) { return null; }
}

/** 只记失败的简写 */
function fail(kind, name, error, extra) {
  return add(Object.assign({ kind, name, ok: false, error }, extra || {}));
}

function trim() {
  try {
    const txt = fs.readFileSync(FILE, 'utf8');
    const lines = txt.split('\n').filter(Boolean);
    if (lines.length <= MAX) return;
    fs.writeFileSync(FILE, lines.slice(lines.length - MAX).join('\n') + '\n', 'utf8');
  } catch (e) {}
}

/** 最近 N 条，新的在前 */
function recent(limit) {
  try {
    const lines = fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-(limit || 50)).reverse().map((l) => {
      try { return JSON.parse(l); } catch (e) { return null; }
    }).filter(Boolean);
  } catch (e) { return []; }
}

/** 按类型汇总：kind -> {ok, fail, last} */
function summary() {
  const out = {};
  for (const r of recent(MAX)) {
    const k = r.kind || 'other';
    if (!out[k]) out[k] = { ok: 0, fail: 0, lastError: '', lastAt: '' };
    if (r.ok) out[k].ok++; else { out[k].fail++; out[k].lastError = r.error; out[k].lastAt = r.t; }
  }
  return out;
}

module.exports = { add, fail, recent, summary, FILE };

if (require.main === module) {
  fail('test', 'demo', '这是测试条目');
  console.log(JSON.stringify(recent(3), null, 2));
}
