// ============================================================
//  本地控制台（面板）· M1
//  · 只绑 127.0.0.1，端口默认 6702（占用自动顺延）
//  · 登录：scrypt 校验 + HMAC 签名 cookie + 失败限流
//  · 只读展示：状态 / 插件 / 日志流 / 审计 / 统计
//  用法：require('./panel.js').start({ getStatus, log })
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const store = require(path.join(__dirname, 'panel-store.js'));
const region = require(path.join(__dirname, 'region.js'));
let weatherMod = null;
try { weatherMod = require(path.join(__dirname, 'weather.js')); } catch (e) { /* 无天气模块 */ }

const ROOT = path.join(__dirname, '..');
const UI = path.join(ROOT, 'panel');
const LOGFILE = path.join(__dirname, 'gateway.log');
const PORT_FILE = path.join(ROOT, 'panel-data', 'panel-port.txt');

const sessions = new Map();   // token -> { user, exp }
const fails = new Map();      // ip -> { n, until }
const SESSION_DAYS = 7;
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;

// ---------------- 会话 ----------------
function hmac(s) {
  return crypto.createHmac('sha256', store.secret()).update(s).digest('hex').slice(0, 32);
}
function createSession(user) {
  const id = crypto.randomBytes(12).toString('hex');
  const exp = Date.now() + SESSION_DAYS * 86400000;
  const token = id + '.' + exp + '.' + hmac(id + '.' + exp);
  sessions.set(token, { user, exp });
  return token;
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function currentUser(req) {
  const token = parseCookies(req).mp_session;
  if (!token) return null;
  const id = token.split('.')[0] + '.' + token.split('.')[1];
  if (token !== id + '.' + hmac(id)) return null;
  const s = sessions.get(token);
  if (!s || s.exp < Date.now()) { sessions.delete(token); return null; }
  return s.user;
}

// ---------------- 工具 ----------------
function sendJson(res, code, obj, extraHeaders) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(code, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  }, extraHeaders || {}));
  res.end(body);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { resolve({}); }
    });
    req.on('error', reject);
  });
}

function serveFile(res, file, type) {
  try {
    const buf = fs.readFileSync(file);
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch (e) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  }
}

// 读日志末尾 N 行
function tailLog(n = 200, q = '') {
  try {
    const size = fs.statSync(LOGFILE).size;
    const readBytes = Math.min(size, 256 * 1024);
    const fd = fs.openSync(LOGFILE, 'r');
    const buf = Buffer.alloc(readBytes);
    fs.readSync(fd, buf, 0, readBytes, size - readBytes);
    fs.closeSync(fd);
    let lines = buf.toString('utf8').split('\n').filter(Boolean);
    if (q) lines = lines.filter(l => l.includes(q));
    return lines.slice(-n);
  } catch (e) { return []; }
}

// ---------------- 启动 ----------------
function start(opts = {}) {
  const log = opts.log || (() => {});
  const getStatus = opts.getStatus || (() => ({}));
  const actions = opts.actions || {};

  // 首次运行：生成账号口令
  if (!store.hasUser()) {
    const u = store.createInitialUser('admin');
    log(`控制台首次启动：已生成账号 ${u.username}，口令见 panel-data\\panel-password.txt`);
  }

  // 读面板自身配置
  let conf = { bind: '127.0.0.1', port: Number(process.env.MUTSUMI_PANEL_PORT || 6702) };
  try {
    const p = path.join(store.DIR, 'panel-config.json');
    if (fs.existsSync(p)) {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (j && j.panel) {
        if (j.panel.port) conf.port = Number(j.panel.port);
        if (j.panel.allowLan) conf.bind = '0.0.0.0';
        else if (j.panel.bind) conf.bind = j.panel.bind;
      }
    }
  } catch (e) { /* 用默认 */ }

  const server = http.createServer(async (req, res) => {
    const ip = (req.socket.remoteAddress || '').replace('::ffff:', '');
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;

    try {
      // ---- 静态 ----
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveFile(res, path.join(UI, 'index.html'), 'text/html; charset=utf-8');
      if (req.method === 'GET' && p === '/app.js') return serveFile(res, path.join(UI, 'app.js'), 'application/javascript; charset=utf-8');
      if (req.method === 'GET' && p === '/style.css') return serveFile(res, path.join(UI, 'style.css'), 'text/css; charset=utf-8');
      if (req.method === 'GET' && p === '/qrcode.js') return serveFile(res, path.join(UI, 'qrcode.js'), 'application/javascript; charset=utf-8');

      // 桌宠页面与静态资源（/pet/*、/vendor/*）
      if (req.method === 'GET' && (p.startsWith('/pet/') || p.startsWith('/vendor/'))) {
        const isPet = p.startsWith('/pet/');
        const rel = decodeURIComponent(p.slice(isPet ? 5 : 8)).replace(/\.\./g, '');
        const file = path.join(UI, isPet ? 'pet' : 'vendor', rel || 'index.html');
        if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return sendJson(res, 404, { ok: false, error: 'not found' });
        const ext = path.extname(file).toLowerCase();
        const types = {
          '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
          '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
          '.moc3': 'application/octet-stream', '.moc': 'application/octet-stream',
        };
        return serveFile(res, file, types[ext] || 'application/octet-stream');
      }
      if (req.method === 'GET' && p.startsWith('/bg/')) {
        const name = p.slice(4);
        if (!/^[a-z0-9_.-]+\.(jpg|jpeg|png|webp)$/i.test(name)) return sendJson(res, 404, { ok: false });
        const ext = name.split('.').pop().toLowerCase();
        const mime = ext === 'png' ? 'image/png' : (ext === 'webp' ? 'image/webp' : 'image/jpeg');
        return serveFile(res, path.join(UI, 'bg', name), mime);
      }
      if (req.method === 'GET' && (p === '/favicon.ico' || p === '/icon.ico')) {
        const ic = path.join(UI, 'icon.ico');
        if (fs.existsSync(ic)) {
          const buf = fs.readFileSync(ic);
          res.writeHead(200, { 'Content-Type': 'image/x-icon', 'Cache-Control': 'max-age=86400', 'Content-Length': buf.length });
          return res.end(buf);
        }
        return sendJson(res, 404, { ok: false });
      }

      // ---- 登录 ----
      if (p === '/api/login' && req.method === 'POST') {
        const rec = fails.get(ip);
        if (rec && rec.until > Date.now()) {
          return sendJson(res, 429, { ok: false, error: `失败次数过多，请 ${Math.ceil((rec.until - Date.now()) / 60000)} 分钟后再试` });
        }
        const body = await readBody(req);
        if (store.verify('admin', body.password)) {
          fails.delete(ip);
          const token = createSession('admin');
          store.audit({ who: 'admin', ip, action: 'login', target: 'panel', result: 'ok' });
          return sendJson(res, 200, { ok: true }, {
            'Set-Cookie': `mp_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`,
          });
        }
        const n = (rec ? rec.n : 0) + 1;
        const locked = n >= MAX_FAILS;
        fails.set(ip, { n: locked ? 0 : n, until: locked ? Date.now() + LOCK_MINUTES * 60000 : 0 });
        store.audit({ who: '?', ip, action: 'login', target: 'panel', result: 'fail' });
        return sendJson(res, 401, { ok: false, error: locked ? '密码错误次数过多，已锁定 15 分钟' : '口令不对' });
      }

      if (p === '/api/logout') {
        const token = parseCookies(req).mp_session;
        if (token) sessions.delete(token);
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': 'mp_session=; Path=/; Max-Age=0' });
      }

      // ---- 本机桌宠免登录：猫娘模型状态 / 默认参数（仅 127.0.0.1）----
      if ((p === '/api/nizima/state' || p === '/api/nizima/default') && (ip === '127.0.0.1' || ip === '::1')) {
        const file = path.join(ROOT, 'panel-data', p.endsWith('/default') ? 'nizima-default.json' : 'nizima-state.json');
        const nizimaReady = fs.existsSync(path.join(ROOT, 'panel', 'pet', 'model_nizima', 'model3.json'));
        if (req.method === 'GET') {
          let st = { on: [], params: {}, updated: 0 };
          try { st = JSON.parse(fs.readFileSync(file, 'utf8')) || st; } catch (e) {}
          st.available = nizimaReady;
          return sendJson(res, 200, st);
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          const st = { on: Array.isArray(b.on) ? b.on.filter(x => typeof x === 'string').slice(0, 64) : [], params: {}, updated: Date.now() };
          if (b.params && typeof b.params === 'object') {
            for (const k of Object.keys(b.params)) { const v = Number(b.params[k]); if (isFinite(v)) st.params[k] = v; }
          }
          try { fs.writeFileSync(file, JSON.stringify(st), 'utf8'); } catch (e) {}
          return sendJson(res, 200, { ok: true, updated: st.updated });
        }
      }

      // ---- 以下都要登录 ----
      const user = currentUser(req);
      if (!user) return sendJson(res, 401, { ok: false, needLogin: true });

      if (p === '/api/status') {
        let status = {};
        try { status = await getStatus(); } catch (e) { status = { error: e.message }; }
        // 显存 / 模型
        try {
          const r = await fetch('http://127.0.0.1:11434/api/ps', { signal: AbortSignal.timeout(2500) });
          const j = await r.json();
          status.models = (j.models || []).map(m => ({ name: m.name, vramMB: Math.round((m.size_vram || 0) / 1048576) }));
        } catch (e) { status.models = []; }
        status.stats7 = store.readStats(7);
        try { const a = server.address(); status.panel = { bind: conf.bind, port: a ? a.port : 0, allowLan: conf.bind === '0.0.0.0' }; } catch (e) {}
        status.logSize = (() => { try { return fs.statSync(LOGFILE).size; } catch (e) { return 0; } })();
        return sendJson(res, 200, { ok: true, status });
      }

      if (p === '/api/logs') {
        const n = Math.min(2000, Number(url.searchParams.get('tail') || 300));
        const q = (url.searchParams.get('q') || '').trim();
        return sendJson(res, 200, { ok: true, lines: tailLog(n, q) });
      }

      // ---- 插件列表与启停 ----
      if (p === '/api/plugins' && req.method === 'GET') {
        let list = [];
        try { const st = await getStatus(); list = st.plugins || []; } catch (e) {}
        return sendJson(res, 200, { ok: true, plugins: list });
      }

      const mToggle = p.match(/^\/api\/plugins\/([A-Za-z0-9_-]+)\/toggle$/);
      if (mToggle && req.method === 'POST') {
        const id = mToggle[1];
        const file = path.join(ROOT, 'plugins', id + '.js');
        if (!fs.existsSync(file)) return sendJson(res, 404, { ok: false, error: '没有这个插件' });
        const body = await readBody(req);
        store.setPluginState(id, !!body.enabled);
        store.audit({ who: user, ip, action: 'plugin-toggle', target: id, detail: body.enabled ? '启用' : '停用' });
        return sendJson(res, 200, { ok: true, enabled: !!body.enabled });
      }

      // ---- 插件配置文件（plugins/*.json）----
      const mJson = p.match(/^\/api\/plugin-json\/([A-Za-z0-9_-]+)$/);
      if (mJson) {
        const id = mJson[1];
        const file = path.join(ROOT, 'plugins', id + '.json');
        if (req.method === 'GET') {
          let text = '';
          try { text = fs.readFileSync(file, 'utf8'); }
          catch (e) { return sendJson(res, 404, { ok: false, error: '没有这个配置文件' }); }
          return sendJson(res, 200, { ok: true, text });
        }
        if (req.method === 'POST') {
          const body = await readBody(req);
          const text = String(body.text || '');
          let parsed;
          try { parsed = JSON.parse(text); }
          catch (e) { return sendJson(res, 400, { ok: false, error: 'JSON 格式不对：' + e.message }); }
          let old = '';
          try { old = fs.readFileSync(file, 'utf8'); } catch (e) {}
          const bak = store.backup(id + '.json', old);
          fs.writeFileSync(file, JSON.stringify(parsed, null, 2), 'utf8');
          store.audit({ who: user, ip, action: 'plugin-config', target: id, detail: '备份 ' + path.basename(bak || '') });
          return sendJson(res, 200, { ok: true, backup: path.basename(bak || '') });
        }
      }

      // ---- 群聊主动回复（按群开关）----
      if (p === '/api/group-active') {
        if (req.method === 'GET') {
          const ov = store.overrides() || {};
          const g = (ov['chat.active_groups'] && typeof ov['chat.active_groups'] === 'object') ? ov['chat.active_groups'] : {};
          const cd = Number(g.cooldown);
          return sendJson(res, 200, {
            ok: true,
            enabled: !!g.enabled,
            groups: Array.isArray(g.groups) ? g.groups.map(String) : [],
            cooldown: isFinite(cd) && cd >= 0 ? cd : 20,
          });
        }
        const b = await readBody(req);
        const ov = store.overrides() || {};
        const groups = Array.isArray(b.groups)
          ? b.groups.map(x => String(x).replace(/\D/g, '')).filter(x => x.length >= 5).slice(0, 200)
          : [];
        const rawCd = Number(b.cooldown);
        const cd = isFinite(rawCd) ? Math.max(0, Math.min(3600, Math.round(rawCd))) : 20;
        ov['chat.active_groups'] = { enabled: !!b.enabled, groups, cooldown: cd };
        store.setOverrides(ov);
        store.audit({ who: user, ip, action: 'group-active', target: 'groups', detail: JSON.stringify(ov['chat.active_groups']) });
        return sendJson(res, 200, { ok: true, enabled: ov['chat.active_groups'].enabled, groups, cooldown: cd });
      }

      // ---- 群列表（给选择器用）----
      if (p === '/api/groups') {
        try {
          const r = await actions.contacts({ force: url.searchParams.get('force') === '1' });
          const list = ((r && r.groups) || []).map(g => ({
            id: String(g.group_id || g.id || ''),
            name: g.group_name || g.name || '',
          })).filter(x => x.id);
          return sendJson(res, 200, { ok: true, groups: list });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message, groups: [] }); }
      }

      // ---- 配置覆盖层 ----
      if (p === '/api/overrides') {
        if (req.method === 'GET') return sendJson(res, 200, { ok: true, overrides: store.overrides() });
        if (req.method === 'POST') {
          const body = await readBody(req);
          const src = (body.overrides && typeof body.overrides === 'object') ? body.overrides : {};
          const allow = ['chat.max_reply_chars', 'chat.cooldown_seconds', 'chat.history_turns', 'defaults.temperature', 'defaults.max_tokens'];
          const clean = {};
          for (const k of allow) {
            if (src[k] === undefined || src[k] === '' || src[k] === null) continue;
            const v = Number(src[k]);
            if (isFinite(v)) clean[k] = v;
          }
          if (typeof src['chat.group_model'] === 'string') clean['chat.group_model'] = src['chat.group_model'].trim();
          // 保留 API 服务页写入的当前模型，不要被运行参数保存抹掉
          let prev = {};
          try { prev = store.overrides() || {}; } catch (e2) {}
          const keep = {};
          if (typeof prev['defaults.model'] === 'string' && prev['defaults.model']) keep['defaults.model'] = prev['defaults.model'];
          if (typeof prev['chat.group_model'] === 'string' && prev['chat.group_model']) keep['chat.group_model'] = prev['chat.group_model'];
          // 从旧值开始，只覆盖本次提交的参数；weather.card / collab / 群聊主动回复等不被抹掉
          const merged = Object.assign({}, prev);
          for (const k of allow) delete merged[k];
          delete merged['chat.group_model'];
          Object.assign(merged, clean, keep);
          store.setOverrides(merged);
          store.audit({ who: user, ip, action: 'overrides', target: 'config', detail: JSON.stringify(merged) });
          return sendJson(res, 200, { ok: true, overrides: merged });
        }
      }

      // ---- 桌宠（启停 / 消息气泡）----
      if (p === '/api/pet/status') {
        try { return sendJson(res, 200, { ok: true, data: await actions.petStatus() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/pet/start' && req.method === 'POST') {
        try {
          let b = {};
          try { b = await readBody(req); } catch (e) {}
          return sendJson(res, 200, { ok: true, data: await actions.petStart(b && b.model) });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/modellab/open' && req.method === 'POST') {
        try { return sendJson(res, 200, { ok: true, data: await actions.openModelLab() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/pet/stop' && req.method === 'POST') {
        try { return sendJson(res, 200, { ok: true, data: await actions.petStop() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/pet/feed') {
        let f = null;
        try { f = JSON.parse(fs.readFileSync(path.join(ROOT, 'panel-data', 'pet-feed.json'), 'utf8')); } catch (e) {}
        return sendJson(res, 200, { ok: true, feed: f });
      }
      if (p === '/api/pet/autostart') {
        if (req.method === 'GET') {
          try { return sendJson(res, 200, { ok: true, data: await actions.petAutostart() }); }
          catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
        }
        const b = await readBody(req);
        try { return sendJson(res, 200, { ok: true, data: await actions.petAutostart(!!b.on) }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/pet/passthrough') {
        if (req.method === 'GET') {
          try { return sendJson(res, 200, { ok: true, data: await actions.petPassthrough() }); }
          catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
        }
        const b = await readBody(req);
        try { return sendJson(res, 200, { ok: true, data: await actions.petPassthrough(!!b.on) }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }

      // ---- 修改登录口令 ----
      if (p === '/api/password' && req.method === 'POST') {
        const b = await readBody(req);
        if (!store.verify('admin', String(b.old || ''))) return sendJson(res, 200, { ok: false, error: '原口令不对' });
        const nw = String(b.new || '');
        if (nw.length < 6) return sendJson(res, 200, { ok: false, error: '新口令至少 6 位' });
        store.setPassword('admin', nw);
        try {
          fs.writeFileSync(path.join(ROOT, 'panel-data', 'panel-password.txt'), '面板账号：admin\n面板口令：' + nw + '\n\n首次登录后请在面板里改掉。\n', 'utf8');
        } catch (e) {}
        store.audit({ who: user, ip, action: 'password', target: 'admin', result: 'ok' });
        return sendJson(res, 200, { ok: true });
      }

      // ---- 戳一戳互动 ----
      if (p === '/api/interaction') {
        let poke = null;
        try { poke = require(path.join(__dirname, 'poke.js')); } catch (e) {}
        if (!poke) return sendJson(res, 200, { ok: false, error: '没有互动模块' });
        if (req.method === 'GET') return sendJson(res, 200, { ok: true, cfg: poke.load() });
        const b = await readBody(req);
        const split = (s) => String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        const prev = poke.load();
        const cfg = {
          enable: !!b.enable,
          pokeBack: !!b.pokeBack,
          cooldownSec: Math.max(0, Math.min(60, Number(b.cooldownSec) || 0)),
          lines: { stranger: split(b.stranger), friend: split(b.friend), master: split(b.master) },
          stats: prev.stats || { stranger: 0, friend: 0, master: 0 },
        };
        poke.save(cfg);
        store.audit({ who: user, ip, action: 'interaction', target: 'poke', detail: 'enable=' + cfg.enable });
        return sendJson(res, 200, { ok: true, cfg });
      }

      // ---- 主人 QQ（main-qq.txt）----
      if (p === '/api/main-qq') {
        const file = path.join(ROOT, 'main-qq.txt');
        if (req.method === 'GET') {
          let qq = '';
          try { qq = String(fs.readFileSync(file, 'utf8')).replace(/\D/g, ''); } catch (e) {}
          return sendJson(res, 200, { ok: true, qq });
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          const qq = String(b.qq || '').replace(/\D/g, '');
          if (qq && !/^\d{5,12}$/.test(qq)) return sendJson(res, 200, { ok: false, error: 'QQ 号要 5~12 位数字' });
          try {
            fs.writeFileSync(file, qq ? qq + '\n' : '', 'utf8');
          } catch (e) { return sendJson(res, 200, { ok: false, error: '写入失败：' + e.message }); }
          store.audit({ who: user, ip, action: 'main-qq', target: 'main-qq.txt', detail: qq || '(清空)' });
          return sendJson(res, 200, { ok: true, qq });
        }
      }

      // ---- 主人称呼（main-name.txt + persona.json）----
      if (p === '/api/master-name') {
        const nameFile = path.join(ROOT, 'main-name.txt');
        const pjFile = path.join(ROOT, 'panel-data', 'persona.json');
        if (req.method === 'GET') {
          let name = '';
          try { const j = JSON.parse(fs.readFileSync(pjFile, 'utf8')); name = String(j.name || '').trim(); } catch (e) {}
          if (!name) { try { name = String(fs.readFileSync(nameFile, 'utf8')).trim(); } catch (e) {} }
          return sendJson(res, 200, { ok: true, name });
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          const name = String(b.name || '').trim().replace(/\s+/g, ' ');
          if (!name) return sendJson(res, 200, { ok: false, error: '称呼不能为空' });
          if (name.length > 8) return sendJson(res, 200, { ok: false, error: '称呼最多 8 个字' });
          try { fs.writeFileSync(nameFile, name + '\n', 'utf8'); }
          catch (e) { return sendJson(res, 200, { ok: false, error: '写入失败：' + e.message }); }
          let pj = {};
          try { pj = JSON.parse(fs.readFileSync(pjFile, 'utf8')) || {}; } catch (e) {}
          pj.name = name;
          try {
            fs.mkdirSync(path.dirname(pjFile), { recursive: true });
            fs.writeFileSync(pjFile, JSON.stringify(pj, null, 2), 'utf8');
          } catch (e) {}
          store.audit({ who: user, ip, action: 'master-name', target: 'main-name.txt', detail: name });
          return sendJson(res, 200, { ok: true, name });
        }
      }

      // ---- 常用城市（天气页快捷）----
      if (p === '/api/weather/cities') {
        const ov = store.overrides() || {};
        const cur = Array.isArray(ov['weather.cities']) ? ov['weather.cities'] : [];
        if (req.method === 'GET') return sendJson(res, 200, { ok: true, cities: cur });
        if (req.method === 'POST') {
          const b = await readBody(req);
          const list = Array.isArray(b.cities) ? b.cities : [];
          const clean = [];
          for (const x of list) {
            const v = String(x || '').trim();
            if (!v || v.length > 20 || clean.indexOf(v) >= 0) continue;
            clean.push(v);
            if (clean.length >= 12) break;
          }
          ov['weather.cities'] = clean;
          store.setOverrides(ov);
          store.audit({ who: user, ip, action: 'weather.cities', target: 'cities', detail: clean.join('、') });
          return sendJson(res, 200, { ok: true, cities: clean });
        }
      }

      // ---- 天气图卡开关 ----
      if (p === '/api/weather/card') {
        const ov = store.overrides() || {};
        if (req.method === 'GET') return sendJson(res, 200, { ok: true, on: ov['weather.card'] !== false });
        const b = await readBody(req);
        ov['weather.card'] = !!b.on;
        store.setOverrides(ov);
        store.audit({ who: user, ip, action: 'weather.card', target: 'card', detail: b.on ? '开' : '关' });
        return sendJson(res, 200, { ok: true, on: !!b.on });
      }

      // ---- 猫娘模型状态（控制台模型页 ↔ 桌宠）----
      if (p === '/api/nizima/state') {
        const file = path.join(ROOT, 'panel-data', 'nizima-state.json');
        if (req.method === 'GET') {
          let st = { on: [], params: {}, updated: 0 };
          try { st = JSON.parse(fs.readFileSync(file, 'utf8')) || st; } catch (e) {}
          // 猫娘模型是版权素材，分发版不带；没有模型目录时前端要隐藏相关页面
          st.available = fs.existsSync(path.join(ROOT, 'panel', 'pet', 'model_nizima', 'model3.json'));
          return sendJson(res, 200, st);
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          const st = {
            on: Array.isArray(b.on) ? b.on.filter(x => typeof x === 'string').slice(0, 64) : [],
            params: {},
            updated: Date.now(),
          };
          if (b.params && typeof b.params === 'object') {
            for (const k of Object.keys(b.params)) {
              const v = Number(b.params[k]);
              if (isFinite(v)) st.params[k] = v;
            }
          }
          try { fs.writeFileSync(file, JSON.stringify(st), 'utf8'); } catch (e) {}
          return sendJson(res, 200, { ok: true, updated: st.updated });
        }
      }

      // ---- 失败归因（搜索 / 搜歌 / TTS / 模型）----
      if (p === '/api/faults') {
        let fm = null;
        try { fm = require(path.join(__dirname, 'faults.js')); } catch (e) {}
        if (!fm) return sendJson(res, 200, { ok: false, error: '没有归因模块' });
        const u = new URL(req.url, 'http://127.0.0.1');
        const limit = Math.min(200, Number(u.searchParams.get('limit')) || 50);
        return sendJson(res, 200, { ok: true, summary: fm.summary(), list: fm.recent(limit) });
      }

      // ---- 搜索源（API 型优先）----
      if (p === '/api/search/providers') {
        if (req.method === 'GET') {
          const ov = store.overrides() || {};
          const sp = (ov.search && ov.search.providers) || {};
          return sendJson(res, 200, {
            ok: true,
            providers: {
              bocha: !!(sp.bocha && sp.bocha.key),
              serper: !!(sp.serper && sp.serper.key),
              tavily: !!(sp.tavily && sp.tavily.key),
              google: !!(sp.google && sp.google.key && sp.google.cx),
            },
          });
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          const pick = (v) => String(v == null ? '' : v).trim();
          const providers = {};
          if (pick(b.bocha)) providers.bocha = { key: pick(b.bocha) };
          if (pick(b.serper)) providers.serper = { key: pick(b.serper) };
          if (pick(b.tavily)) providers.tavily = { key: pick(b.tavily) };
          if (pick(b.googleKey) || pick(b.googleCx)) providers.google = { key: pick(b.googleKey), cx: pick(b.googleCx) };
          const ov = store.overrides() || {};
          ov.search = Object.assign({}, ov.search || {}, { providers });
          store.setOverrides(ov);
          store.audit({ who: user, ip, action: 'search.providers', target: 'overrides', detail: Object.keys(providers).join(',') });
          return sendJson(res, 200, { ok: true });
        }
      }

      if (p === '/api/search/test') {
        const u = new URL(req.url, 'http://127.0.0.1');
        const q = u.searchParams.get('q') || '杭州今天天气';
        let searchMod = null;
        try { searchMod = require(path.join(__dirname, 'search.js')); } catch (e) {}
        if (!searchMod) return sendJson(res, 200, { ok: false, error: '没有搜索模块' });
        const t0 = Date.now();
        const list = await searchMod.search(q, { limit: 3, log: () => {} });
        return sendJson(res, 200, {
          ok: true, q, ms: Date.now() - t0,
          list: list.map((r) => ({ title: r.title, host: r.host })),
          trace: searchMod.status().trace,
        });
      }

      // ---- 群内多机器人协作 ----
      if (p === '/api/collab') {
        const D = { enabled: false, peers: [], jitterMs: 120, windowMs: 2000, takeoverMs: 2500 };
        if (req.method === 'GET') {
          const ov = store.overrides() || {};
          return sendJson(res, 200, { ok: true, collab: Object.assign({}, D, ov.collab || {}) });
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          const peers = String(b.peers || '').split(/[，,\s]+/).map(s => s.trim()).filter(Boolean);
          for (const q of peers) {
            if (!/^\d{5,12}$/.test(q)) return sendJson(res, 400, { ok: false, error: 'QQ 号格式不对：' + q });
          }
          if (new Set(peers).size !== peers.length) return sendJson(res, 400, { ok: false, error: '有重复的 QQ 号' });
          const uniq = new Set(peers);
          if (uniq.size > 5) return sendJson(res, 400, { ok: false, error: '最多配 5 个对端' });

          const num = (v, min, max, d) => {
            const n = Number(v);
            if (!isFinite(n)) return d;
            return Math.max(min, Math.min(max, Math.round(n)));
          };
          const collab = {
            enabled: !!b.enabled && peers.length > 0,
            peers,
            jitterMs: num(b.jitterMs, 0, 2000, 120),
            windowMs: num(b.windowMs, 300, 8000, 2000),
            takeoverMs: num(b.takeoverMs, 500, 15000, 2500),
          };
          const ov = store.overrides() || {};
          ov.collab = collab;
          store.setOverrides(ov);
          store.audit({ who: user, ip, action: 'collab', target: 'overrides', detail: JSON.stringify(collab) });
          return sendJson(res, 200, { ok: true, collab });
        }
      }

      // ---- 地区表（天气页四级联动）----
      if (p === '/api/region') {
        const u = new URL(req.url, 'http://127.0.0.1');
        const country = u.searchParams.get('country') === 'jp' ? region.COUNTRY_JP : region.COUNTRY_CN;
        const level = u.searchParams.get('level') || 'top';
        const top = u.searchParams.get('top') || '';
        const second = u.searchParams.get('second') || '';
        let list = [];
        try {
          if (level === 'top') list = region.topLevel(country);
          else if (level === 'second') list = region.secondLevel(country, top);
          else list = region.thirdLevel(country, top, second);
        } catch (e) { list = []; }
        return sendJson(res, 200, { ok: true, country, level, list });
      }

      if (p === '/api/region/search') {
        const u = new URL(req.url, 'http://127.0.0.1');
        const q = u.searchParams.get('q') || '';
        const c = u.searchParams.get('country');
        const opts = { limit: 20 };
        if (c === 'jp') opts.country = region.COUNTRY_JP;
        else if (c === 'cn') opts.country = region.COUNTRY_CN;
        let list = [];
        try { list = region.search(q, opts); } catch (e) { list = []; }
        return sendJson(res, 200, { ok: true, result: list });
      }

      // 读当前默认地区（overrides.json 的 weather.region，否则回落 config.yaml weather_city）
      if (p === '/api/weather/default' && req.method === 'GET') {
        const ov = store.overrides() || {};
        let r = ov['weather.region'] || null;
        let source = 'override';
        if (!r) {
          source = 'config';
          let label = '';
          try {
            const txt = fs.readFileSync(path.join(ROOT, 'config.yaml'), 'utf8');
            const m = txt.match(/weather_city:\s*"([^"]*)"/);
            if (m && m[1]) label = m[1].trim();
          } catch (e) { }
          r = { country: '', top: '', second: '', third: '', label };
        }
        return sendJson(res, 200, { ok: true, region: r, label: r.label || '', source });
      }
      // 存默认地区（写 overrides.json，不动 config.yaml）
      if (p === '/api/weather/default' && req.method === 'POST') {
        const b = await readBody(req);
        const r = {
          country: String(b.country || region.COUNTRY_CN).trim(),
          top: String(b.top || '').trim(),
          second: String(b.second || '').trim(),
          third: String(b.third || '').trim(),
          label: String(b.label || '').trim(),
        };
        if (!r.label) return sendJson(res, 400, { ok: false, error: '地区不能为空' });
        const prev = store.overrides() || {};
        prev['weather.region'] = r;
        store.setOverrides(prev);
        store.audit({ who: user, ip, action: 'weather.region', target: r.label, detail: JSON.stringify(r) });
        return sendJson(res, 200, { ok: true, region: r });
      }

      // 预览：当前地区现在的天气（走 Open-Meteo，最多 8 秒）
      if (p === '/api/weather/preview') {
        const u = new URL(req.url, 'http://127.0.0.1');
        const label = u.searchParams.get('label') || '';
        if (!weatherMod || !label) return sendJson(res, 200, { ok: false, error: '没有天气模块或地区为空' });
        try {
          const w = await weatherMod.fetchWeather(label);
          return sendJson(res, 200, { ok: true, weather: w, text: weatherMod.formatForModel(w) });
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: e.message });
        }
      }

      // ---- 抓图（图集下载）----
      if (p === '/api/action/gallery' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          if (typeof actions.galleryFetch !== 'function') throw new Error('当前宿主不支持抓图');
          const r = await actions.galleryFetch(b || {});
          store.audit({ who: user, ip, action: 'gallery-fetch', target: String(b.out || '表情包'), detail: String(b.url || '').slice(0, 80) });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      }
      if (p === '/api/gallery-log' && req.method === 'GET') {
        try {
          if (typeof actions.galleryLog !== 'function') return sendJson(res, 200, { ok: true, lines: [] });
          const r = await actions.galleryLog({ tail: Number(url.searchParams.get('tail') || 200) });
          return sendJson(res, 200, { ok: true, lines: r.lines || [] });
        } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      }

      // ---- 音乐入库（上传 → mp3 + silk → 曲库）----
      if (p === '/api/music/upload' && req.method === 'POST') {
        const name = decodeURIComponent(req.headers['x-filename'] || 'upload.mp3');
        const title = decodeURIComponent(req.headers['x-title'] || '');
        const band = decodeURIComponent(req.headers['x-band'] || '');
        const maxBytes = 80 * 1024 * 1024;
        const tmp = path.join(os.tmpdir(), 'mutsumi-upload-' + Date.now() + (path.extname(name) || '.mp3'));
        let size = 0;
        let tooBig = false;
        const out = fs.createWriteStream(tmp);
        req.on('data', c => {
          size += c.length;
          if (size > maxBytes) { tooBig = true; req.destroy(); }
        });
        await new Promise(resolve => {
          req.pipe(out);
          out.on('finish', resolve);
          out.on('error', resolve);
          req.on('error', resolve);
        });
        if (tooBig) {
          try { fs.unlinkSync(tmp); } catch (e) {}
          return sendJson(res, 413, { ok: false, error: '文件太大（上限 80 MB）' });
        }
        try {
          if (typeof actions.addMusic !== 'function') throw new Error('当前宿主不支持音乐入库');
          const r = await actions.addMusic({ file: tmp, filename: name, title, band });
          store.audit({ who: user, ip, action: 'music-add', target: r.file, detail: r.sec + 's / ' + r.mb + 'MB' + (r.silk ? ' +silk' : '') });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) {
          return sendJson(res, 400, { ok: false, error: e.message });
        } finally {
          try { fs.unlinkSync(tmp); } catch (e) {}
        }
      }

      // ---- 机器人启停 / 整理记忆 ----
      if (p === '/api/action/bot' && req.method === 'POST') {
        const b = await readBody(req);
        const op = b.op === 'stop' ? 'stop' : 'start';
        try {
          const fn = op === 'stop' ? actions.stopBot : actions.startBot;
          if (typeof fn !== 'function') throw new Error('当前面板宿主不支持这个操作');
          const r = await fn();
          store.audit({ who: user, ip, action: 'bot-' + op, target: '机器人', detail: String((r && r.output) || '').slice(0, 60) });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      }
      if (p === '/api/action/ingest' && req.method === 'POST') {
        try {
          if (typeof actions.ingest !== 'function') throw new Error('当前面板宿主不支持这个操作');
          const r = await actions.ingest();
          store.audit({ who: user, ip, action: 'ingest', target: '记忆', detail: '整理记忆' });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      }

      // ---- 访问范围（局域网开关）----
      if (p === '/api/panel/lan' && req.method === 'POST') {
        const body = await readBody(req);
        const allow = !!body.allowLan;
        const addr = server.address() || {};
        const bindTo = allow ? '0.0.0.0' : '127.0.0.1';
        store.audit({ who: user, ip, action: 'panel-lan', target: bindTo, detail: allow ? '允许局域网' : '仅本机' });
        // 先把响应发出去，再延后重绑（重绑会断开包括这次请求在内的所有连接）
        sendJson(res, 200, { ok: true, bind: bindTo, port: addr.port || 0 });
        setTimeout(() => { server.relisten(allow).catch(() => {}); }, 300);
        return;
      }

      if (p === '/api/autostart') {
        try {
          const body = req.method === 'POST' ? await readBody(req) : null;
          const st = await actions.autostart(body && typeof body.enabled === 'boolean' ? { enabled: body.enabled } : null);
          if (body) store.audit({ who: user, ip, action: 'autostart', target: '开机自启', detail: st.enabled ? '开' : '关' });
          return sendJson(res, 200, { ok: true, enabled: st.enabled, target: st.target });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }

      // ---- 记忆库 / 知识 / 提醒 / 对话 / 诊断 / TTS ----
      if (p === '/api/memory/users') {
        try { return sendJson(res, 200, { ok: true, data: await actions.memoryUsers() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/memory/notes') {
        try { return sendJson(res, 200, { ok: true, data: await actions.memoryNotes({ id: url.searchParams.get('id') || '', limit: Number(url.searchParams.get('limit') || 300) }) }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/memory/add' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const r = await actions.memoryAdd({ id: b.id, text: b.text });
          store.audit({ who: user, ip, action: 'memory-add', target: b.id || '', detail: String(b.text || '').slice(0, 40) });
          return sendJson(res, 200, { ok: true, data: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/memory/del' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const r = await actions.memoryDel({ id: b.id, raw: b.raw });
          store.audit({ who: user, ip, action: 'memory-del', target: b.id || '', detail: '删一条' });
          return sendJson(res, 200, { ok: true, data: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/memory/search') {
        try { return sendJson(res, 200, { ok: true, data: await actions.memorySearch({ q: url.searchParams.get('q') || '' }) }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/knowledge/list') {
        try { return sendJson(res, 200, { ok: true, data: await actions.knowledgeList() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/knowledge/file') {
        try { return sendJson(res, 200, { ok: true, data: await actions.knowledgeRead({ name: url.searchParams.get('name') || '' }) }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/knowledge/save' && req.method === 'POST') {
        const b = await readBody(req, 512 * 1024);
        try {
          const r = await actions.knowledgeSave({ name: b.name, content: b.content });
          store.audit({ who: user, ip, action: 'knowledge-save', target: b.name || '', detail: r.changed ? r.kb + 'KB' : '无变化' });
          return sendJson(res, 200, { ok: true, data: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/reminders') {
        try { return sendJson(res, 200, { ok: true, data: await actions.reminders() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/reminders/add' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const r = await actions.reminderAdd(b);
          store.audit({ who: user, ip, action: 'reminder-add', target: (b.kind === 'group' ? '群 ' : '私聊 ') + (b.target || ''), detail: String(b.text || '').slice(0, 40) });
          return sendJson(res, 200, { ok: true, data: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/reminders/del' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const r = await actions.reminderDel({ id: b.id });
          store.audit({ who: user, ip, action: 'reminder-del', target: b.id || '', detail: '删除' });
          return sendJson(res, 200, { ok: true, data: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/chatlog') {
        try {
          const r = await actions.chatlog({ limit: Number(url.searchParams.get('limit') || 200), q: url.searchParams.get('q') || '' });
          return sendJson(res, 200, { ok: true, data: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/diag') {
        try { return sendJson(res, 200, { ok: true, data: await actions.diag() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/latency') {
        try { return sendJson(res, 200, { ok: true, data: await actions.latency() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/diag/restart-napcat' && req.method === 'POST') {
        try {
          const r = await actions.restartNapcat();
          store.audit({ who: user, ip, action: 'napcat-restart', target: 'NapCat', detail: '重启' });
          return sendJson(res, 200, { ok: true, data: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/tts/model') {
        if (req.method === 'GET') {
          try { return sendJson(res, 200, { ok: true, data: await actions.ttsModel() }); }
          catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
        }
        if (req.method === 'POST') {
          const b = await readBody(req);
          try {
            const r = await actions.ttsModelSet({ model: b.model });
            store.audit({ who: user, ip, action: 'tts-model', target: 'TTS', detail: String(b.model || '') });
            return sendJson(res, 200, { ok: true, data: r });
          } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
        }
      }
      if (p === '/api/tts' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const r = await actions.tts({ text: b.text });
          store.audit({ who: user, ip, action: 'tts-test', target: 'TTS', detail: String(b.text || '').slice(0, 30) });
          return sendJson(res, 200, { ok: true, data: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/tts/audio') {
        const f = path.join(ROOT, 'panel-data', 'tts-preview.wav');
        if (!fs.existsSync(f)) return sendJson(res, 404, { ok: false });
        const buf = fs.readFileSync(f);
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store', 'Content-Length': buf.length });
        return res.end(buf);
      }
      if (p === '/api/usage') {
        try { return sendJson(res, 200, { ok: true, data: await actions.usage() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }

      // ---- API 服务 / 搜索记录 ----
      if (p === '/api/providers') {
        try { return sendJson(res, 200, { ok: true, data: await actions.providers() }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }

      // ---- 中转站 / 自定义服务商（OpenAI 兼容）----
      if (p === '/api/providers/custom') {
        const file = path.join(ROOT, 'panel-data', 'providers.json');
        const readAll = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { return {}; } };
        if (req.method === 'GET') {
          const all = readAll();
          const list = Object.keys(all)
            .filter((k) => all[k] && all[k].custom)
            .map((k) => ({ id: k, label: all[k].label || k, base: all[k].base || '', hasKey: !!all[k].key, models: all[k].models || [] }));
          return sendJson(res, 200, { ok: true, list });
        }
        const b = await readBody(req);
        let id = String(b.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
        if (!id) id = 'relay' + Date.now().toString(36).slice(-4);
        const base = String(b.base || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\//i.test(base)) return sendJson(res, 400, { ok: false, error: 'Base URL 要以 http(s):// 开头' });
        const key = String(b.key || '').trim();
        const models = String(b.models || '').split(/[,\uff0c\s]+/).map((s) => s.trim()).filter(Boolean);
        const all = readAll();
        all[id] = { label: String(b.label || b.id || id).trim() || id, base, key, models, custom: true };
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(all, null, 2), 'utf8');
        store.audit({ who: user, ip, action: 'provider-custom', target: id, detail: base.slice(0, 80) });
        return sendJson(res, 200, { ok: true, id, models });
      }
      if (p === '/api/providers/save' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const d = await actions.saveProvider({ id: b.id, base: b.base, key: b.key, models: b.models });
          store.audit({ who: user, ip, action: 'provider-save', target: b.id || '', detail: 'base=' + String(b.base || '').slice(0, 60) });
          return sendJson(res, 200, { ok: true, data: d });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/model/switch' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const d = await actions.setModel({ model: b.model, groupModel: b.groupModel });
          store.audit({ who: user, ip, action: 'model-switch', target: b.model || '', detail: '群聊 ' + (b.groupModel || '同私聊') });
          return sendJson(res, 200, { ok: true, data: d });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/provider/test' && req.method === 'POST') {
        const b = await readBody(req);
        try { return sendJson(res, 200, { ok: true, data: await actions.testProvider({ id: b.id, model: b.model }) }); }
        catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/searchlog') {
        try {
          const limit = Number(url.searchParams.get('limit') || 200);
          return sendJson(res, 200, { ok: true, data: await actions.searchLog({ limit }) });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }

      // ---- QQ 连接 / 扫码登录 / 好友群列表 ----
      if (p === '/api/qq/state') {
        try {
          const st = await actions.qqState();
          try {
            const qf = path.join(ROOT, 'NapCat', 'napcat', 'cache', 'qrcode.png');
            st.qrFileTs = fs.statSync(qf).mtimeMs;
          } catch (e2) { st.qrFileTs = 0; }
          return sendJson(res, 200, { ok: true, state: st });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/qq/refresh' && req.method === 'POST') {
        try {
          const st = await actions.qqRefresh();
          store.audit({ who: user, ip, action: 'qq-refresh-qr', target: 'NapCat', detail: String(st && st.loginPhase || '') });
          return sendJson(res, 200, { ok: true, state: st });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      // 一键修复接入：QQ 已登录但网关 0 连接时，补写 OneBot 客户端并重启 NapCat
      if (p === '/api/qq/fix' && req.method === 'POST') {
        try {
          const r = await actions.fixQQ();
          try { store.audit({ who: user, ip, action: 'qq-fix-onebot', target: 'NapCat', detail: String((r && r.msg) || '') }); } catch (e2) {}
          return sendJson(res, 200, { ok: !!(r && r.ok), data: r, error: (r && !r.ok) ? r.msg : undefined });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/contacts') {
        try {
          const r = await actions.contacts({ force: url.searchParams.get('force') === '1' });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) { return sendJson(res, 200, { ok: false, error: e.message }); }
      }
      if (p === '/api/qq/qr.png') {
        const f = path.join(ROOT, 'NapCat', 'napcat', 'cache', 'qrcode.png');
        if (fs.existsSync(f)) {
          const buf = fs.readFileSync(f);
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store', 'Content-Length': buf.length });
          return res.end(buf);
        }
        return sendJson(res, 404, { ok: false, error: '还没有二维码' });
      }

      if (p === '/api/qq/log') {
        const f = path.join(ROOT, 'logs', 'napcat.out.log');
        let lines = [];
        try {
          const st = fs.statSync(f);
          const start = Math.max(0, st.size - 64 * 1024);
          const fd = fs.openSync(f, 'r');
          const buf = Buffer.alloc(st.size - start);
          fs.readSync(fd, buf, 0, buf.length, start);
          fs.closeSync(fd);
          lines = buf.toString('utf8')
            .replace(/\u001b\[[0-9;]*m/g, '')
            .split(/\r?\n/).filter(Boolean).slice(-60);
        } catch (e) { lines = []; }
        return sendJson(res, 200, { ok: true, lines });
      }

      // ---- 操作台 ----
      if (p === '/api/action/send' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const r = await actions.sendText({ kind: b.kind, target: b.target, text: b.text });
          store.audit({ who: user, ip, action: 'panel-send', target: (b.kind === 'group' ? '群 ' : '私聊 ') + b.target, detail: String(b.text || '').slice(0, 40) });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      }
      if (p === '/api/action/plugin' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const r = await actions.runPlugin({ plugin: b.plugin, kind: b.kind, target: b.target, text: b.text });
          store.audit({ who: user, ip, action: 'panel-plugin', target: (b.plugin || '') + ' → ' + b.target, detail: JSON.stringify(r) });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      }
      if (p === '/api/action/cache' && req.method === 'POST') {
        const b = await readBody(req);
        try {
          const r = await actions.clearCache({ kind: b.kind });
          store.audit({ who: user, ip, action: 'cache-clear', target: b.kind, detail: r.removed + ' 个文件 / ' + r.mb + ' MB' });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      }
      if (p === '/api/action/index' && req.method === 'POST') {
        try {
          const r = await actions.rebuildIndex();
          store.audit({ who: user, ip, action: 'rebuild-index', target: '曲库' });
          return sendJson(res, 200, { ok: true, result: r });
        } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      }

      if (p === '/api/audit') {
        return sendJson(res, 200, { ok: true, items: store.readAudit(200) });
      }

      // ---- 实时日志（SSE）----
      if (p === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          Connection: 'keep-alive',
        });
        let offset = 0;
        try { offset = fs.statSync(LOGFILE).size; } catch (e) {}
        const timer = setInterval(() => {
          try {
            const st = fs.statSync(LOGFILE);
            if (st.size < offset) offset = 0;          // 日志被截断/重建
            if (st.size === offset) return;
            const len = st.size - offset;
            const fd = fs.openSync(LOGFILE, 'r');
            const buf = Buffer.alloc(len);
            fs.readSync(fd, buf, 0, len, offset);
            fs.closeSync(fd);
            offset = st.size;
            const text = buf.toString('utf8');
            res.write('data: ' + JSON.stringify({ lines: text.split('\n').filter(Boolean) }) + '\n\n');
          } catch (e) { /* 忽略 */ }
        }, 1200);
        req.on('close', () => clearInterval(timer));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
    } catch (e) {
      try { sendJson(res, 500, { ok: false, error: e.message }); } catch (e2) {}
    }
  });

  // 记录连接，重绑绑定地址时先断开（SSE 是长连接，否则 server.close 永远等不到）
  const sockets = new Set();
  server.on('connection', s => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  // 端口占用自动顺延
  let port = conf.port;
  let tries = 0;
  server.on('error', err => {
    if (err && err.code === 'EADDRINUSE' && tries < 10) {
      tries++;
      port++;
      setTimeout(() => server.listen(port, conf.bind), 200);
    } else {
      log('控制台启动失败: ' + (err && err.message));
    }
  });
  server.on('listening', () => {
    const actual = server.address().port;
    try { fs.writeFileSync(PORT_FILE, String(actual), 'utf8'); } catch (e) {}
    log(`控制台已启动：http://${conf.bind === '0.0.0.0' ? '127.0.0.1' : conf.bind}:${actual}  （账号 admin，口令见 panel-data\\panel-password.txt）`);
  });
  // 允许局域网访问时热切换绑定（不改端口，不重启网关）
  server.relisten = (allowLan) => new Promise(resolve => {
    const cfgFile = path.join(store.DIR, 'panel-config.json');
    let j = {};
    try { j = JSON.parse(fs.readFileSync(cfgFile, 'utf8')) || {}; } catch (e) {}
    j.panel = Object.assign({}, j.panel, { allowLan: !!allowLan, bind: allowLan ? '0.0.0.0' : '127.0.0.1' });
    try { fs.writeFileSync(cfgFile, JSON.stringify(j, null, 2), 'utf8'); } catch (e) {}
    const oldPort = server.address() ? server.address().port : port;
    for (const s of [...sockets]) { try { s.destroy(); } catch (e) {} }
    server.close(() => {
      server.listen(oldPort, j.panel.bind, () => {
        conf.bind = j.panel.bind;          // 让 /api/status 反映最新绑定
        log('控制台访问范围改为：' + (allowLan ? '局域网可见（0.0.0.0）' : '仅本机（127.0.0.1）'));
        resolve({ bind: j.panel.bind, port: oldPort });
      });
    });
  });

  server.listen(port, conf.bind);
  return server;
}

module.exports = { start };
