// ============================================================
//  面板数据层：账号、密钥、审计、统计
//  目录：panel-data/（升级与重装时保留，绝不进安装包）
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'panel-data');
const USERS = path.join(DIR, 'users.json');
const SECRET = path.join(DIR, 'secret.key');
const AUDIT = path.join(DIR, 'audit.jsonl');
const STATS_DIR = path.join(DIR, 'stats');

function ensure() {
  fs.mkdirSync(STATS_DIR, { recursive: true });
}
ensure();

// ---------------- 账号 ----------------
function loadUsers() {
  try { return JSON.parse(fs.readFileSync(USERS, 'utf8')) || []; }
  catch { return []; }
}
function saveUsers(list) {
  ensure();
  fs.writeFileSync(USERS, JSON.stringify(list, null, 2), 'utf8');
}

function hashPassword(pw, salt) {
  return crypto.scryptSync(String(pw), salt, 64).toString('hex');
}

function setPassword(username, pw) {
  const list = loadUsers();
  const salt = crypto.randomBytes(16).toString('hex');
  const rec = { username, salt, hash: hashPassword(pw, salt), updatedAt: new Date().toISOString() };
  const i = list.findIndex(u => u.username === username);
  if (i >= 0) list[i] = { ...list[i], ...rec };
  else list.push({ ...rec, createdAt: new Date().toISOString() });
  saveUsers(list);
  return rec;
}

function verify(username, pw) {
  const u = loadUsers().find(x => x.username === username);
  if (!u) return false;
  const h = hashPassword(pw, u.salt);
  try { return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(u.hash, 'hex')); }
  catch { return false; }
}

function hasUser() {
  return loadUsers().length > 0;
}

// 首次启动：生成随机口令（16 位，去掉易混字符）
function createInitialUser(username = 'admin') {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(16);
  let pw = '';
  for (const b of bytes) pw += alphabet[b % alphabet.length];
  setPassword(username, pw);
  // 口令单独落文件，方便用户查看；不写进日志
  fs.writeFileSync(path.join(DIR, 'panel-password.txt'),
    `面板账号：${username}\n面板口令：${pw}\n\n首次登录后请在面板里改掉。\n`, 'utf8');
  return { username, password: pw };
}

// ---------------- 会话密钥 ----------------
function secret() {
  try { return fs.readFileSync(SECRET, 'utf8').trim(); } catch (e) {}
  const s = crypto.randomBytes(32).toString('hex');
  try { fs.writeFileSync(SECRET, s, 'utf8'); } catch (e) {}
  return s;
}

// ---------------- 审计 ----------------
function audit(entry) {
  try {
    ensure();
    const line = JSON.stringify(Object.assign({ t: new Date().toISOString() }, entry)) + '\n';
    fs.appendFileSync(AUDIT, line, 'utf8');
  } catch (e) { /* 审计写失败不影响主流程 */ }
}

function readAudit(limit = 200) {
  try {
    const all = fs.readFileSync(AUDIT, 'utf8').split('\n').filter(Boolean);
    return all.slice(-limit).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).reverse();
  } catch (e) { return []; }
}

// ---------------- 统计 ----------------
let buf = {};
function bump(kind, n = 1) {
  buf[kind] = (buf[kind] || 0) + n;
}
function flush() {
  const keys = Object.keys(buf);
  if (!keys.length) return;
  try {
    ensure();
    const day = new Date().toISOString().slice(0, 10);
    const file = path.join(STATS_DIR, day + '.jsonl');
    const t = Date.now();
    fs.appendFileSync(file, keys.map(k => JSON.stringify({ t, k, n: buf[k] })).join('\n') + '\n', 'utf8');
    buf = {};
  } catch (e) { /* 忽略 */ }
}
// 按天汇总：返回 [{day, 插件/模型各类计数}]
function readStats(days = 7) {
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const file = path.join(STATS_DIR, d + '.jsonl');
    const row = { day: d };
    try {
      for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
        try { const o = JSON.parse(line); row[o.k] = (row[o.k] || 0) + o.n; } catch (e) {}
      }
    } catch (e) { /* 当天没有 */ }
    out.push(row);
  }
  return out;
}

setInterval(flush, 30000).unref();

// ---------------- 插件开关 / 覆盖层 / 备份 ----------------
const PLUGIN_STATE = path.join(DIR, 'plugin-state.json');
const OVERRIDES = path.join(DIR, 'overrides.json');
const BACKUP_DIR = path.join(DIR, 'backups');

function readJsonFile(p, def) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { return def; }
}
function writeJsonFile(p, obj) {
  ensure();
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
}

function pluginState() { return readJsonFile(PLUGIN_STATE, {}); }
function setPluginState(id, enabled) {
  const st = pluginState();
  st[id] = !!enabled;
  writeJsonFile(PLUGIN_STATE, st);
  return st;
}
function overrides() { return readJsonFile(OVERRIDES, {}); }
function setOverrides(obj) { writeJsonFile(OVERRIDES, obj || {}); return obj; }

// 改文件前先备份一份
function backup(name, content) {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = path.join(BACKUP_DIR, `${name}-${stamp}.bak`);
    fs.writeFileSync(file, content, 'utf8');
    return file;
  } catch (e) { return ''; }
}

module.exports = {
  DIR, ensure, hasUser, createInitialUser, setPassword, verify, secret,
  audit, readAudit, bump, flush, readStats,
  PLUGIN_STATE, OVERRIDES, pluginState, setPluginState, overrides, setOverrides, backup,
};
