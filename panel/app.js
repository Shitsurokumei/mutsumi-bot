// 睦子米控制台 · M1 + M2（原生 JS，无依赖）
'use strict';

const $ = s => document.querySelector(s);
const state = { status: null, es: null, logs: [], timer: null, editing: null, pluginSig: '' };

// ---------------- 交互反馈：Toast / 按钮加载态 ----------------
function toast(msg, type) {
  try {
    const box = document.getElementById('toastBox');
    if (!box) { console.log(msg); return; }
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = String(msg == null ? '' : msg);
    box.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => { try { box.removeChild(el); } catch (e) {} }, 220);
    }, 2600);
  } catch (e) { console.warn(msg); }
}

// 包一层：按钮进加载态，函数结束自动恢复
async function withBusy(btn, fn) {
  const el = typeof btn === 'string' ? $(btn) : btn;
  if (el) { el.classList.add('is-busy'); el.disabled = true; }
  try { return await fn(); }
  finally {
    if (el) { el.classList.remove('is-busy'); el.disabled = false; }
  }
}

// ---------------- 导航 / 分页 ----------------
const NAV_KEY = 'mp_nav_order';
const PAGE_KEY = 'mp_page';

function navItems() { return Array.from(document.querySelectorAll('#nav .nav-item')); }
function saveOrder() {
  try { localStorage.setItem(NAV_KEY, JSON.stringify(navItems().map(b => b.dataset.page))); } catch (e) {}
}
function applyStoredOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(NAV_KEY) || '[]');
    if (!Array.isArray(saved) || !saved.length) return;
    const nav = $('#nav');
    const rank = {};
    saved.forEach((p, i) => { rank[p] = i; });
    const key = b => (rank[b.dataset.page] === undefined ? 999 : rank[b.dataset.page]);

    // 顶层项（概览 / QQ 连接）：排回第一个分组标题之前
    const top = Array.from(nav.querySelectorAll('.nav-item:not([data-group])'));
    top.sort((a, b) => key(a) - key(b));
    if (top.length) {
      const frag = document.createDocumentFragment();
      top.forEach(b => frag.appendChild(b));
      const firstHeader = nav.querySelector('.nav-group');
      if (firstHeader) nav.insertBefore(frag, firstHeader); else nav.appendChild(frag);
    }

    // 组内项：按保存顺序重排在各自标题之后
    nav.querySelectorAll('.nav-group').forEach(g => {
      const k = g.dataset.group;
      const items = Array.from(nav.querySelectorAll('.nav-item[data-group="' + k + '"]'));
      items.sort((a, b) => key(a) - key(b));
      let anchor = g;
      items.forEach(b => { nav.insertBefore(b, anchor.nextSibling); anchor = b; });
    });
  } catch (e) {}
}
function showPage(id) {
  const items = navItems();
  if (!items.length) return;
  if (!items.some(b => b.dataset.page === id)) id = items[0].dataset.page;
  document.querySelectorAll('.page').forEach(s => s.classList.toggle('active', s.id === 'page-' + id));
  items.forEach(b => b.classList.toggle('active', b.dataset.page === id));
  const cur = items.find(b => b.dataset.page === id);
  if (cur) {
    $('#pageTitle').textContent = cur.dataset.title || cur.textContent.trim();
    // 窄屏下导航是横向滚动条：把当前项滑到可见位置
    const bar = cur.parentElement;
    if (bar && getComputedStyle(bar).flexDirection === 'row' && bar.scrollWidth > bar.clientWidth) {
      const left = cur.offsetLeft - bar.clientWidth / 2 + cur.offsetWidth / 2;
      bar.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
    }
  }
  try { localStorage.setItem(PAGE_KEY, id); } catch (e) {}
  if (!$('#app').classList.contains('hidden')) document.body.dataset.page = id;
  if (location.hash.slice(1) !== id) history.replaceState(null, '', '#' + id);
  if (id === 'logs') { const box = $('#log'); if (box) box.scrollTop = box.scrollHeight; }
  if (id === 'qq') qqTick();
  if (id === 'api' && !$('#app').classList.contains('hidden')) loadApi();
  if (id === 'search' && !$('#app').classList.contains('hidden')) { loadSearch(); loadSearchProviders(); }
  if (!$('#app').classList.contains('hidden')) {
    if (id === 'memory') loadMemUsers();
    if (id === 'know') loadKnowFiles();
    if (id === 'remind') { loadReminders(); loadRmContacts(); }
    if (id === 'chat') loadChat();
    if (id === 'diag') { loadDiag(); loadFaults(); }
    if (id === 'weather') { initWeather(); loadWeatherPage(); }
    if (id === 'collab') loadCollab();
    if (id === 'pet') loadPetStatus();
    if (id === 'interact') loadInteraction();
    if (id === 'stats') loadUsage();
    if (id === 'tts') loadTtsModel();
    if (id === 'version') loadVersion();
  }
}
function initNav() {
  applyStoredOrder();
  const nav = $('#nav');
  // 分组折叠
  document.querySelectorAll('.nav-group').forEach(g => {
    const key = g.dataset.group;
    const items = () => Array.from(document.querySelectorAll('.nav-item[data-group="' + key + '"]'));
    const set = collapsed => {
      g.classList.toggle('collapsed', collapsed);
      items().forEach(b => b.classList.toggle('hidden', collapsed));
      try { localStorage.setItem('mp_nav_col_' + key, collapsed ? '1' : ''); } catch (e) {}
    };
    g.addEventListener('click', () => set(!g.classList.contains('collapsed')));
    try { if (localStorage.getItem('mp_nav_col_' + key)) set(true); } catch (e) {}
  });
  nav.addEventListener('click', e => {
    const b = e.target.closest('.nav-item');
    if (b) showPage(b.dataset.page);
  });
  let dragEl = null;
  navItems().forEach(b => {
    b.draggable = true;
    b.addEventListener('dragstart', e => { dragEl = b; b.classList.add('dragging'); try { e.dataTransfer.effectAllowed = 'move'; } catch (x) {} });
    b.addEventListener('dragend', () => {
      b.classList.remove('dragging');
      navItems().forEach(x => x.classList.remove('drop-target'));
      saveOrder();
    });
    b.addEventListener('dragover', e => { e.preventDefault(); if (dragEl && dragEl !== b) b.classList.add('drop-target'); });
    b.addEventListener('dragleave', () => b.classList.remove('drop-target'));
    b.addEventListener('drop', e => {
      e.preventDefault();
      b.classList.remove('drop-target');
      if (!dragEl || dragEl === b) return;
      const items = navItems();
      const from = items.indexOf(dragEl), to = items.indexOf(b);
      if (from < to) b.after(dragEl); else b.before(dragEl);
    });
  });
  const initial = (location.hash || '').slice(1) || localStorage.getItem(PAGE_KEY) || 'overview';
  showPage(initial);
  window.addEventListener('hashchange', () => showPage(location.hash.slice(1)));
}

function fmtDuration(sec) {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}天${h}小时`;
  if (h) return `${h}小时${m}分`;
  return `${m}分钟`;
}
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
async function api(url, opt) {
  const r = await fetch(url, opt);
  if (r.status === 401) { showLogin(); throw new Error('未登录'); }
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}

// ---------------- 登录 ----------------
async function login() {
  const pw = $('#pw').value.trim();
  if (!pw) return;
  $('#loginErr').textContent = '';
  try {
    const r = await fetch('/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pw }),
    });
    const j = await r.json();
    if (j.ok) showApp();
    else $('#loginErr').textContent = j.error || '登录失败';
  } catch (e) { $('#loginErr').textContent = '连不上控制台：' + e.message; }
}
async function logout() {
  try { await fetch('/api/logout', { method: 'POST' }); } catch (e) {}
  location.reload();
}
function showLogin() {
  $('#login').classList.remove('hidden');
  $('#app').classList.add('hidden');
  delete document.body.dataset.page;
  $('#pw').focus();
}
function showApp() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  const act = document.querySelector('.nav-item.active');
  document.body.dataset.page = act ? act.dataset.page : 'overview';
  state.timer = setInterval(refresh, 3000);
  refresh();
  startStream();
  loadAudit();
  loadOverrides();
  loadGroupActive();
  loadAutoStart();
  qqTick();
  setInterval(qqTick, 3000);
  setInterval(qqLogTick, 4000);
  loadContacts(false);
  setInterval(() => { $('#clock').textContent = new Date().toLocaleTimeString('zh-CN'); }, 1000);
}

// ---------------- 状态 ----------------
async function refresh() {
  try {
    const j = await api('/api/status');
    state.status = j.status;
    render();
  } catch (e) { /* 下次再试 */ }
}

function render() {
  const s = state.status || {};
  const cards = [];
  const online = !!s.online;
  cards.push(s.gatewayDown
    ? { k: 'QQ 机器人', v: '已停止', cls: 'bad', sub: '点下方「启动机器人」' }
    : { k: 'QQ 机器人', v: '运行中', cls: 'ok', sub: online ? 'QQ 已在线' : 'QQ 离线（未登录）' });
  cards.push({ k: 'QQ 在线', v: online ? '在线' : '离线', cls: online ? 'ok' : 'bad', sub: `${s.conns || 0} 个连接` });
  cards.push({ k: '当前模型', v: s.model || '-', sub: s.groupModel ? `群聊 ${s.groupModel}` : '' });
  const vram = (s.models || []).reduce((a, m) => a + (m.vramMB || 0), 0);
  cards.push({ k: '显存占用', v: vram ? (vram / 1024).toFixed(1) : '0', sub: 'GB / 12 GB' });
  cards.push({ k: '消息吞吐', v: String(s.msgsPerMin || 0), sub: '条/分钟' });
  cards.push({ k: '累计消息', v: String(s.msgs || 0), sub: `错误 ${s.errors || 0}` });
  cards.push({ k: '模型调用', v: String(s.modelCalls || 0), sub: s.modelAvgMs ? `平均 ${(s.modelAvgMs / 1000).toFixed(1)}s` : '' });
  cards.push({ k: '运行时长', v: fmtDuration(s.uptimeSec || 0) });
  cards.push({ k: '日志大小', v: ((s.logSize || 0) / 1024).toFixed(0), sub: 'KB' });

  const wrap = $('#cards');
  wrap.innerHTML = '';
  for (const c of cards) {
    const box = el('div', 'card');
    box.appendChild(el('div', 'k', c.k));
    const v = el('div', 'v ' + (c.cls || ''), c.v);
    if (c.sub) v.appendChild(el('small', '', c.sub));
    box.appendChild(v);
    wrap.appendChild(box);
  }

  // 插件表（带启停与配置按钮）——只在数据变化时重建，避免每 3 秒打断点击
  const plugins = s.plugins || [];
  const sig = JSON.stringify(plugins);
  const dlgOpen = !!document.querySelector('#jsonDlg[open]');
  if (sig === state.pluginSig || dlgOpen) {
    renderStats(s);
    return;
  }
  state.pluginSig = sig;
  const tb = $('#plugins tbody');
  tb.innerHTML = '';
  for (const p of plugins) {
    const tr = el('tr');
    const nameCell = el('td');
    nameCell.appendChild(el('div', '', p.label || p.name));
    const sub = el('div', 'muted small', p.name);
    nameCell.appendChild(sub);
    tr.appendChild(nameCell);
    const st = el('td');
    st.appendChild(el('span', 'badge ' + (p.enabled ? 'on' : 'off'), p.enabled ? '启用' : '停用'));
    tr.appendChild(st);
    tr.appendChild(el('td', '', String(p.hits || 0)));
    const ops = el('td', 'ops');
    const btn = el('button', p.enabled ? 'ghost' : 'primary', p.enabled ? '停用' : '启用');
    btn.addEventListener('click', () => togglePlugin(p.name, !p.enabled));
    ops.appendChild(btn);
    const cfgBtn = el('button', 'ghost', '配置');
    cfgBtn.addEventListener('click', () => openJson(p.name));
    ops.appendChild(cfgBtn);
    tr.appendChild(ops);
    tb.appendChild(tr);
  }

  opFillPlugins(s);
  renderStats(s);
  if (s.panel) {
    const lan = !!s.panel.allowLan;
    const cb = $('#lanToggle');
    if (cb && document.activeElement !== cb) cb.checked = lan;
    const info = $('#lanInfo');
    if (info) info.textContent = '当前：' + (lan ? '局域网可见（' + s.panel.bind + ':' + s.panel.port + '）' : '仅本机 127.0.0.1:' + s.panel.port);
  }
}

// 统计表（数据量小，每次重画无妨）
function renderStats(s) {
  const sb = $('#stats tbody');
  sb.innerHTML = '';
  for (const row of (s.stats7 || [])) {
    const tr = el('tr');
    tr.appendChild(el('td', '', row.day));
    tr.appendChild(el('td', '', String(row.msg || 0)));
    tr.appendChild(el('td', '', String(row.model || 0)));
    tr.appendChild(el('td', '', String(row.plugin || 0)));
    sb.appendChild(tr);
  }
}

// ---------------- 插件启停 / 配置 ----------------
async function togglePlugin(id, enabled) {
  try {
    await api('/api/plugins/' + id + '/toggle', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    await refresh();
    loadAudit();
  } catch (e) { toast('操作失败：' + e.message); }
}

async function openJson(id) {
  try {
    const j = await api('/api/plugin-json/' + id);
    state.editing = id;
    $('#jsonTitle').textContent = id + '.json';
    $('#jsonText').value = j.text;
    $('#jsonMsg').textContent = '';
    $('#jsonDlg').showModal();
  } catch (e) { toast('读不到配置：' + e.message); }
}

async function saveJson() {
  const id = state.editing;
  if (!id) return;
  const text = $('#jsonText').value;
  try {
    const j = await api('/api/plugin-json/' + id, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    $('#jsonMsg').textContent = '已保存（备份 ' + (j.backup || '') + '）';
    loadAudit();
    setTimeout(() => $('#jsonDlg').close(), 900);
  } catch (e) { $('#jsonMsg').textContent = '保存失败：' + e.message; }
}

// ---------------- 运行参数 ----------------
const OV_FIELDS = {
  'chat.max_reply_chars': '#ov_max_chars',
  'chat.cooldown_seconds': '#ov_cooldown',
  'chat.history_turns': '#ov_history',
  'defaults.temperature': '#ov_temp',
  'defaults.max_tokens': '#ov_tokens',
  'chat.group_model': '#ov_group_model',
};

async function loadOverrides() {
  try {
    const j = await api('/api/overrides');
    for (const [k, sel] of Object.entries(OV_FIELDS)) {
      const v = j.overrides ? j.overrides[k] : '';
      $(sel).value = (v === undefined || v === null) ? '' : v;
      $(sel).placeholder = '';
    }
    $('#ovMsg').textContent = '';
  } catch (e) { /* 忽略 */ }
}

async function saveOverrides() {
  const out = {};
  for (const [k, sel] of Object.entries(OV_FIELDS)) {
    const v = $(sel).value.trim();
    if (v !== '') out[k] = v;
  }
  try {
    await api('/api/overrides', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ overrides: out }),
    });
    $('#ovMsg').textContent = '已保存，并发消息下一条即生效';
    loadAudit();
  } catch (e) { $('#ovMsg').textContent = '保存失败：' + e.message; }
}

// ---------------- 开机自启 ----------------
async function loadAutoStart() {
  try {
    const j = await fetch('/api/autostart').then(r => r.json());
    if (!j.ok) return;
    $('#autoStart').checked = !!j.enabled;
    $('#autoStartInfo').textContent = j.enabled ? '已开启' : '未开启';
  } catch (e) {}
}

// ---------------- API 服务 ----------------
let apiData = null;

function apiMsg(text) { $('#apiMsg').textContent = text || ''; }

function renderApi(d) {
  apiData = d;
  $('#apiCurModel').textContent = d.current || '—';
  $('#apiCurGroup').textContent = d.groupModel ? d.groupModel : '（同私聊）';
  const box = $('#apiList');
  box.innerHTML = '';
  (d.providers || []).forEach(p => {
    const cur = (d.current || '').split('/')[0] === p.id;
    const badge = p.local
      ? '<span class="badge on">本地</span>'
      : (p.hasKey ? '<span class="badge on">已填 Key</span>' : '<span class="badge off">未填 Key</span>');
    const models = (p.models || []).map(m => '<option value="' + escapeHtml(m) + '">' + escapeHtml(m) + '</option>').join('') || '<option value="">（无可用模型）</option>';
    const keyInput = p.local
      ? '<input class="api-key" type="password" placeholder="本地模型不需要 Key" disabled>'
      : '<input class="api-key" type="password" placeholder="' + (p.hasKey ? '已保存 ' + escapeHtml(p.keyTail) + '，留空不改' : '粘贴 API Key') + '">';
    const row = document.createElement('div');
    row.className = 'api-row';
    row.dataset.id = p.id;
    row.innerHTML =
      '<div class="api-head"><b>' + escapeHtml(p.label) + '</b>' + badge +
      (cur ? '<span class="badge on">正在使用</span>' : '') +
      '<span class="muted small">' + escapeHtml(p.note || '') + '</span></div>' +
      '<div class="api-body">' +
      '<input class="api-base" value="' + escapeHtml(p.base) + '" placeholder="Base URL"' + (p.id === 'ollama' ? ' readonly' : '') + '>' +
      keyInput +
      '<div class="api-model-cell"><select class="api-model">' + models + '</select>' +
      '<input class="api-model-custom" placeholder="或手动输模型名（如 gemini-4-pro）"></div>' +
      '<button class="ghost api-save">保存</button>' +
      '<button class="ghost api-test">测试</button>' +
      '<button class="primary api-use">切换</button>' +
      '</div>';
    box.appendChild(row);
  });
}

async function loadApi() {
  apiMsg('读取中…');
  try {
    const j = await fetch('/api/providers').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    renderApi(j.data);
    apiMsg('');
  } catch (e) { apiMsg('读取失败：' + e.message); }
  loadRelays();
}

// ---------------- 中转站 ----------------
async function loadRelays() {
  const box = $('#relayList');
  if (!box) return;
  try {
    const j = await fetch('/api/providers/custom').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    const list = j.list || [];
    box.innerHTML = list.length ? list.map(r =>
      '<div class="api-item"><b>' + escapeHtml(r.label) + '</b>' + (r.hasKey ? '' : ' <span class="muted small">（未填 Key）</span>') +
      '<div class="muted small">' + escapeHtml(r.base) + '</div>' +
      '<div class="muted small">模型：' + escapeHtml((r.models || []).join('、') || '（未填）') + '</div></div>'
    ).join('') : '<p class="muted small">还没有中转站。下面填一下就能加。</p>';
  } catch (e) { box.innerHTML = '<p class="muted small">读取失败：' + escapeHtml(e.message) + '</p>'; }
}

async function addRelay() {
  const body = {
    label: $('#relayLabel').value.trim(),
    base: $('#relayBase').value.trim(),
    key: $('#relayKey').value.trim(),
    models: $('#relayModels').value.trim(),
  };
  if (!body.base) { $('#relayMsg').textContent = 'Base URL 必填'; return; }
  $('#relayMsg').textContent = '保存中…';
  try {
    const j = await fetch('/api/providers/custom', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#relayMsg').textContent = '已保存：' + j.id + '（模型 ' + (j.models || []).join('、') + '）'; toast('中转站已保存：' + j.id, 'ok');
    $('#relayLabel').value = ''; $('#relayBase').value = ''; $('#relayKey').value = ''; $('#relayModels').value = '';
    loadRelays();
    setTimeout(loadApi, 600);
  } catch (e) { $('#relayMsg').textContent = '保存失败：' + e.message; }
}

if ($('#relayAdd')) $('#relayAdd').addEventListener('click', (e) => withBusy(e.currentTarget, addRelay));

async function apiSwitch(id, model) {
  if (!model) { apiMsg('先选一个模型'); return; }
  const body = { model: id + '/' + model, groupModel: id === 'ollama' ? 'mutsumi-9b' : model };
  apiMsg('切换中…');
  try {
    const j = await fetch('/api/model/switch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '切换失败');
    renderApi(j.data);
    apiMsg('已切换到 ' + body.model + (id === 'ollama' ? '（群聊 mutsumi-9b）' : '（私聊/群聊同步）'));
    loadAudit();
  } catch (e) { apiMsg('切换失败：' + e.message); }
}

// ---------------- 搜索记录 ----------------
let searchItems = [];

function fmtTime(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

function renderSearch() {
  const kw = ($('#searchFilter').value || '').trim().toLowerCase();
  const list = searchItems.filter(x => !kw || String(x.q || '').toLowerCase().indexOf(kw) >= 0);
  const tb = $('#searchTable tbody');
  tb.innerHTML = list.length ? list.map(x => {
    const src = x.mode === 'group' ? ('群 ' + x.target) : (x.mode === 'private' ? ('私聊 ' + x.target) : '—');
    const kind = x.kind === 'weather' ? '天气' : '联网';
    return '<tr><td>' + fmtTime(x.ts) + '</td><td>' + kind + '</td><td>' + escapeHtml(src) + '</td><td>' + escapeHtml(x.q) +
      '</td><td>' + (x.n || 0) + '</td><td>' + (x.ms || 0) + 'ms</td></tr>';
  }).join('') : '<tr><td colspan="6" class="muted small">还没有搜索记录</td></tr>';
}

async function loadSearch() {
  $('#searchMsg').textContent = '读取中…';
  try {
    const j = await fetch('/api/searchlog?limit=300').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    searchItems = (j.data && j.data.items) || [];
    renderSearch();
    $('#searchCount').textContent = '共 ' + ((j.data && j.data.total) || 0) + ' 条，显示最近 ' + searchItems.length + ' 条';
    $('#searchMsg').textContent = '';
  } catch (e) { $('#searchMsg').textContent = '读取失败：' + e.message; }
}

// ---------------- 记忆库 ----------------
let memId = '';

function fmtStamp(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

async function loadMemUsers() {
  const box = $('#memUsers');
  box.innerHTML = '<p class="muted small">读取中…</p>';
  try {
    const j = await fetch('/api/memory/users').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    const users = j.data.users || [];
    if (!users.length) { box.innerHTML = '<p class="muted small">还没有记忆</p>'; return; }
    box.innerHTML = users.map(u => '<button class="mem-user" data-id="' + u.id + '"><b>' + u.id +
      '</b><span class="muted small">' + u.count + ' 条</span></button>').join('');
    if (!users.some(u => u.id === memId)) memId = users[0].id;
    markMemUser();
    loadMemNotes(memId);
  } catch (e) { box.innerHTML = '<p class="muted small">读取失败：' + escapeHtml(e.message) + '</p>'; }
}

function markMemUser() {
  document.querySelectorAll('.mem-user').forEach(b => b.classList.toggle('active', b.dataset.id === memId));
}

async function loadMemNotes(id) {
  memId = id;
  markMemUser();
  const box = $('#memList');
  box.innerHTML = '<p class="muted small">读取中…</p>';
  try {
    const j = await fetch('/api/memory/notes?id=' + encodeURIComponent(id)).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    renderMem((j.data.items || []), false);
  } catch (e) { box.innerHTML = '<p class="muted small">读取失败：' + escapeHtml(e.message) + '</p>'; }
}

function renderMem(items, withOwner) {
  const box = $('#memList');
  if (!items.length) { box.innerHTML = '<p class="muted small">没有匹配的记忆</p>'; return; }
  box.innerHTML = items.map(x =>
    '<div class="mem-item">' +
    (withOwner ? '<span class="badge off">' + escapeHtml(x.id) + '</span>' : '') +
    '<span class="mem-text">' + escapeHtml(x.text) + '</span>' +
    '<span class="muted small">' + fmtStamp(x.t) + '</span>' +
    '<button class="ghost mem-del" data-id="' + escapeHtml(x.id) + '" data-raw="' + escapeHtml(x.raw) + '">删</button>' +
    '</div>').join('');
}

async function memSearchNow() {
  const q = $('#memSearch').value.trim();
  if (!q) { loadMemNotes(memId); return; }
  $('#memMsg').textContent = '搜索中…';
  try {
    const j = await fetch('/api/memory/search?q=' + encodeURIComponent(q)).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '搜索失败');
    const items = j.data.items || [];
    renderMem(items, true);
    $('#memMsg').textContent = '找到 ' + items.length + ' 条';
  } catch (e) { $('#memMsg').textContent = '搜索失败：' + e.message; }
}

async function memAddNow() {
  const text = $('#memNew').value.trim();
  if (!memId) { toast('先选一个人'); return; }
  if (text.length < 3) { toast('内容太短'); return; }
  try {
    const j = await fetch('/api/memory/add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: memId, text }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '添加失败');
    $('#memNew').value = '';
    $('#memMsg').textContent = '已添加';
    loadMemUsers();
  } catch (e) { $('#memMsg').textContent = '添加失败：' + e.message; }
}

// ---------------- 人格与知识 ----------------
let knowFile = '';

async function loadKnowFiles() {
  const box = $('#knowFiles');
  box.innerHTML = '<p class="muted small">读取中…</p>';
  try {
    const j = await fetch('/api/knowledge/list').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    const files = j.data.files || [];
    if ($('#knowCount')) $('#knowCount').textContent = '共 ' + files.length + ' 个文件';
    box.innerHTML = files.map(f => '<button class="know-file" data-name="' + f.name + '">' +
      '<span>' + f.name + '</span><span class="muted small">' + f.kb + ' KB</span></button>').join('') || '<p class="muted small">没有文件</p>';
    if (!knowFile && files[0]) loadKnowFile(files[0].name);
    else markKnowFile();
  } catch (e) { box.innerHTML = '<p class="muted small">读取失败：' + escapeHtml(e.message) + '</p>'; }
}

function markKnowFile() {
  document.querySelectorAll('.know-file').forEach(b => b.classList.toggle('active', b.dataset.name === knowFile));
}

async function loadKnowFile(name) {
  knowFile = name;
  markKnowFile();
  $('#knowName').textContent = name;
  $('#knowMsg').textContent = '读取中…';
  try {
    const j = await fetch('/api/knowledge/file?name=' + encodeURIComponent(name)).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    $('#knowText').value = j.data.text || '';
    const txt = j.data.text || '';
    $('#knowMsg').textContent = j.data.kb + ' KB · ' + txt.length + ' 字 / ' + (txt.split('\n').length) + ' 行';
  } catch (e) { $('#knowMsg').textContent = '读取失败：' + e.message; }
}

async function saveKnow() {
  if (!knowFile) return;
  $('#knowMsg').textContent = '保存中…';
  try {
    const j = await fetch('/api/knowledge/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: knowFile, content: $('#knowText').value }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#knowMsg').textContent = j.data.changed ? ('已保存 ' + j.data.kb + ' KB，下一条消息生效') : '内容没变';
    loadAudit();
  } catch (e) { $('#knowMsg').textContent = '保存失败：' + e.message; }
}

// ---------------- 提醒 ----------------
function fmtAt(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return (d.getMonth() + 1) + '/' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

async function loadReminders() {
  // 时间输入默认给个「5 分钟后」，省得每次手动填
  try {
    const at = $('#rmAt');
    if (at && !at.value) {
      const d = new Date(Date.now() + 5 * 60000 - new Date().getTimezoneOffset() * 60000);
      at.value = d.toISOString().slice(0, 16);
    }
  } catch (e) {}
  const tb = $('#rmTable tbody');
  tb.innerHTML = '<tr><td colspan="5" class="muted small">读取中…</td></tr>';
  try {
    const j = await fetch('/api/reminders').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    const items = (j.data.items || []).slice().sort((a, b) => a.at - b.at);
    if (!items.length) { tb.innerHTML = '<tr><td colspan="5" class="muted small">还没有提醒</td></tr>'; return; }
    tb.innerHTML = items.map(x => '<tr>' +
      '<td>' + fmtAt(x.at) + '</td>' +
      '<td>' + (x.groupId ? '群 ' + x.groupId : '私聊 ' + x.userId) + '</td>' +
      '<td>' + escapeHtml(x.text) + '</td>' +
      '<td>' + (x.fired ? '<span class="badge off">已发</span>' : '<span class="badge on">待发</span>') + '</td>' +
      '<td><button class="ghost rm-del" data-id="' + x.id + '">删</button></td></tr>').join('');
  } catch (e) { tb.innerHTML = '<tr><td colspan="5" class="muted small">读取失败：' + escapeHtml(e.message) + '</td></tr>'; }
}

// 提醒的「目标」：好友/群下拉（与操作台共用 contacts 缓存）
function rmToggleManual() {
  const sel = $('#rmTargetSel');
  const real = Array.from(sel.options).filter(o => o.value && o.value !== '__manual').length;
  const isManual = sel.value === '__manual' || real === 0;
  $('#rmManualWrap').classList.toggle('hidden', !isManual);
}

function rmFillTargets() {
  const kind = $('#rmKind').value;
  const sel = $('#rmTargetSel');
  const cur = sel.value;
  const list = kind === 'group' ? contacts.groups : contacts.friends;
  let html = '<option value="">（请选择）</option>';
  for (const x of list) {
    const extra = (x.nick && x.nick !== x.name ? '（' + x.nick + '）' : '') + (kind === 'group' ? ' · ' + (x.count || 0) + '人' : '');
    html += '<option value="' + x.id + '">' + escapeHtml(x.name + extra + ' — ' + x.id) + '</option>';
  }
  html += '<option value="__manual">手动输入…</option>';
  sel.innerHTML = html;
  if (cur && Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
  $('#rmCount').textContent = list.length ? '（' + list.length + '）' : '';
  rmToggleManual();
}

async function loadRmContacts() {
  $('#rmCount').textContent = '读取中…';
  try {
    const j = await fetch('/api/contacts?force=1').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    contacts = j.result || { friends: [], groups: [] };
    rmFillTargets();
    $('#rmMsg').textContent = '联系人：好友 ' + contacts.friends.length + ' / 群 ' + contacts.groups.length;
  } catch (e) {
    rmFillTargets();
    $('#rmMsg').textContent = '读不到列表：' + e.message + '（可选「手动输入」）';
  }
}

async function addReminderNow() {
  const kind = $('#rmKind').value;
  const sel = $('#rmTargetSel').value;
  const target = sel === '__manual' ? $('#rmTarget').value.trim() : sel;
  const at = $('#rmAt').value;
  const text = $('#rmText').value.trim();
  if (!/^\d{5,12}$/.test(target)) { toast('目标 QQ / 群号不合法'); return; }
  if (!at) { toast('选个时间'); return; }
  if (!text) { toast('写点内容'); return; }
  const ms = new Date(at).getTime();
  if (!ms || ms < Date.now()) { toast('时间要选在将来'); return; }
  try {
    const j = await fetch('/api/reminders/add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, target, at: ms, text }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '添加失败');
    $('#rmMsg').textContent = '已添加，到点会发';
    $('#rmText').value = '';
    loadReminders(); loadAudit();
  } catch (e) { $('#rmMsg').textContent = '添加失败：' + e.message; }
}

// ---------------- 对话存档 ----------------
let chatItems = [];

async function loadChat() {
  const tb = $('#chatTable tbody');
  tb.innerHTML = '<tr><td colspan="3" class="muted small">读取中…</td></tr>';
  try {
    const j = await fetch('/api/chatlog?limit=500').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    chatItems = j.data.items || [];
    renderChat();
    $('#chatCount').textContent = '共 ' + (j.data.total || 0) + ' 条，显示最近 ' + chatItems.length + ' 条';
  } catch (e) { tb.innerHTML = '<tr><td colspan="3" class="muted small">读取失败：' + escapeHtml(e.message) + '</td></tr>'; }
}

function renderChat() {
  const kw = ($('#chatFilter').value || '').trim();
  const list = chatItems.filter(x => !kw || String(x.text).indexOf(kw) >= 0);
  $('#chatTable tbody').innerHTML = list.length ? list.map(x =>
    '<tr><td>' + (x.t ? String(x.t).replace('T', ' ').slice(0, 16) : '') + '</td>' +
    '<td>' + (x.role === 'user' ? '对方' : '睦子米') + '</td>' +
    '<td>' + escapeHtml(x.text) + '</td></tr>').join('')
    : '<tr><td colspan="3" class="muted small">没有匹配的对话</td></tr>';
}

// ---------------- 诊断 ----------------
const PORT_LABEL = { gateway: '网关 6700', logger: '记录器 6701', panel: '面板 6702', internal: '内部 6799', tts: 'TTS 9880', asr: 'ASR 9881', napcat: 'NapCat 6099', ollama: 'Ollama 11434' };

async function loadDiag() {
  $('#diagMsg').textContent = '检查中…';
  try {
    const j = await fetch('/api/diag').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '检查失败');
    const d = j.data;
    const box = $('#diagPorts');
    box.innerHTML = Object.keys(d.ports || {}).map(k =>
      '<div class="diag-item ' + (d.ports[k] ? 'ok' : 'bad') + '"><b>' + (PORT_LABEL[k] || k) +
      '</b><span>' + (d.ports[k] ? '在线' : '未响应') + '</span></div>').join('');

    // 自检明细：每条都有「为什么」和「怎么办」
    const doc = d.doctor;
    const cards = $('#diagCards');
    if (cards) {
      if (doc && Array.isArray(doc.items) && doc.items.length) {
        const order = { blocker: 0, error: 1, warn: 2, ok: 3 };
        const items = doc.items.slice().sort((a, b) => (order[a.level] ?? 9) - (order[b.level] ?? 9));
        cards.innerHTML = items.map(it =>
          '<div class="diag-card ' + escapeHtml(it.level || 'warn') + '">' +
            '<h4><i class="dot"></i>' + escapeHtml(it.title || '') + '</h4>' +
            '<p>' + escapeHtml(it.detail || '') + '</p>' +
            (it.action ? '<div class="act">→ ' + escapeHtml(it.action) + '</div>' : '') +
          '</div>').join('');
        const s = doc.summary || {};
        $('#diagMsg').textContent = (s.blocker ? '✗ 跑不起来' : s.error ? '✗ 有功能坏了' : '✓ 正常') +
          '（致命 ' + (s.blocker || 0) + ' / 错误 ' + (s.error || 0) + ' / 提醒 ' + (s.warn || 0) + ' / 正常 ' + (s.ok || 0) + '）' +
          ' · ' + new Date().toLocaleTimeString('zh-CN');
        window.__diagReport = buildDiagReport(doc, d);
      } else {
        cards.innerHTML = '';
        $('#diagMsg').textContent = '检查完成（网关未启动，没有自检明细）';
      }
    }

    const bits = [];
    if (d.gateway) bits.push('QQ ' + (d.gateway.online ? '已连接（' + d.gateway.conns + '）' : '未连接') + '，模型 ' + d.gateway.model + '，错误 ' + d.gateway.errors);
    if (d.models && d.models.length) bits.push('显存中的模型：' + d.models.map(m => m.name + ' ' + m.vramMB + 'MB').join('、'));
    else bits.push('显存里没有模型（下一条消息会冷加载）');
    if (d.disk) bits.push('磁盘剩余 ' + d.disk.freeGB + ' / ' + d.disk.totalGB + ' GB');
    bits.push('面板进程 ' + d.panelMemMB + ' MB，Node ' + d.node);
    try {
      const la = await fetch('/api/latency').then(r => r.json());
      if (la && la.ok && la.data) {
        const L = la.data;
        bits.push('P95 模型 ' + L.model + 'ms / 天气 ' + L.weather + 'ms / 搜索 ' + L.search + 'ms');
      }
    } catch (e) {}
    $('#diagInfo').textContent = bits.join('｜');
  } catch (e) { $('#diagMsg').textContent = '检查失败：' + e.message; }
}

// 把自检结果拼成一段可复制的文字（脱敏：不带 key）
function buildDiagReport(doc, d) {
  const lines = ['睦子米 诊断报告 ' + new Date().toLocaleString('zh-CN'),
    '版本 ' + (doc.version || '?') + '  目录 ' + (doc.root || ''),
    '结论 ' + JSON.stringify(doc.summary || {}), ''];
  for (const it of (doc.items || [])) {
    lines.push('[' + it.level + '] ' + it.title);
    lines.push('  ' + (it.detail || ''));
    if (it.action) lines.push('  → ' + it.action);
  }
  if (d && d.ports) lines.push('', '端口：' + Object.keys(d.ports).map(k => (PORT_LABEL[k] || k) + (d.ports[k] ? '✓' : '✗')).join(' '));
  return lines.join('\n');
}

async function loadTtsModel() {
  try {
    const j = await fetch('/api/tts/model').then(r => r.json());
    if (!j.ok) return;
    const d = j.data || {};
    const sel = $('#ttsModel');
    if (sel && d.current) sel.value = d.current;
    if ($('#ttsModelMsg')) $('#ttsModelMsg').textContent = d.msg || '';
  } catch (e) { }
}

async function ttsModelApply() {
  const model = ($('#ttsModel') && $('#ttsModel').value) || 'mutsumi';
  const msg = $('#ttsModelMsg');
  if (msg) msg.textContent = '正在切换模型（加载权重，约 5~15 秒）…';
  try {
    const j = await fetch('/api/tts/model', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '切换失败');
    const d = j.data || {};
    if (msg) msg.textContent = d.msg || ('已切换到 ' + (d.name || model));
    toast('语音模型：' + (d.name || model), 'ok');
    loadAudit();
  } catch (e) {
    if (msg) msg.textContent = '切换失败：' + e.message;
    toast('切换失败：' + e.message);
  }
}

async function ttsPlay() {
  const text = $('#ttsText').value.trim();
  if (!text) { toast('先写一句要合成的话'); return; }
  $('#ttsMsg').textContent = '合成中（CPU 推理，可能要 10~30 秒）…';
  try {
    const j = await fetch('/api/tts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '合成失败');
    const a = $('#ttsAudio');
    a.src = '/api/tts/audio?t=' + Date.now();
    a.classList.remove('hidden');
    a.play().catch(() => {});
    $('#ttsMsg').textContent = '已合成 ' + j.data.kb + ' KB' + (j.data.modelName ? '（' + j.data.modelName + '）' : '');
    loadAudit();
  } catch (e) { $('#ttsMsg').textContent = '合成失败：' + e.message; }
}

// ---------------- 用量与花费 ----------------
const PRICE_CNY = {
  'qwen-plus': [0.8, 2], 'qwen-max': [20, 60], 'qwen-flash': [0.15, 1.5], 'qwen-turbo': [0.3, 0.6],
  'deepseek-chat': [2, 8], 'deepseek-reasoner': [4, 16],
  'glm-4-flash': [0, 0], 'glm-4-air': [0.5, 0.5], 'glm-4-plus': [5, 5],
  'gpt-4o-mini': [1, 4], 'gpt-4o': [18, 72], 'moonshot-v1-8k': [12, 12],
};

async function loadUsage() {
  const tb = $('#usageTable tbody');
  tb.innerHTML = '<tr><td colspan="5" class="muted small">读取中…</td></tr>';
  try {
    const j = await fetch('/api/usage').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    const by = (j.data && j.data.byModel) || {};
    const total = (j.data && j.data.total) || { n: 0, in: 0, out: 0 };
    const cards = [
      { k: '总调用', v: String(total.n || 0) },
      { k: '输入 token', v: String(total.in || 0) },
      { k: '输出 token', v: String(total.out || 0) },
    ];
    $('#usageCards').innerHTML = cards.map(c => '<div class="card"><div class="k">' + c.k + '</div><div class="v">' + c.v + '</div></div>').join('');
    const rows = Object.keys(by).sort((a, b) => by[b].n - by[a].n).map(name => {
      const u = by[name];
      const base = name.split('/').pop();
      const price = PRICE_CNY[base];
      let cost = '—';
      if (name.indexOf('ollama/') === 0) cost = '本地 0';
      else if (price && (u.in || u.out)) cost = '¥' + ((u.in / 1e6) * price[0] + (u.out / 1e6) * price[1]).toFixed(3);
      return '<tr><td>' + escapeHtml(name) + '</td><td>' + u.n + '</td><td>' + (u.in || 0) + '</td><td>' + (u.out || 0) + '</td><td>' + cost + '</td></tr>';
    });
    tb.innerHTML = rows.join('') || '<tr><td colspan="5" class="muted small">还没有调用记录</td></tr>';
    $('#usageNote').textContent = '统计累计值，重启不丢';
  } catch (e) { tb.innerHTML = '<tr><td colspan="5" class="muted small">读取失败：' + escapeHtml(e.message) + '</td></tr>'; }
}

// ---------------- QQ 连接 / 扫码登录 ----------------
const qqState = { url: '', busy: false, wasLogin: null };

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 用 qrcode.js 按整数像素重绘，避免原图 147px 被拉伸发糊
function qrDraw(url) {
  const img = $('#qrImg');
  if (typeof qrcode !== 'function') { img.src = '/api/qq/qr.png?t=' + Date.now(); return; }
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  const scale = Math.max(6, Math.floor(660 / (n + quiet * 2)));
  const size = (n + quiet * 2) * scale;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
    }
  }
  const dataUrl = cv.toDataURL('image/png');
  img.src = dataUrl;
  const a = $('#qrDownload');
  a.href = dataUrl;
  a.classList.remove('hidden');
}

function qqShowQR(show, note) {
  const img = $('#qrImg'), ph = $('#qrPlaceholder'), a = $('#qrDownload');
  img.classList.toggle('hidden', !show);
  a.classList.toggle('hidden', !show);
  ph.classList.toggle('hidden', show);
  const box = document.querySelector('.qr-box');
  if (box) box.classList.toggle('empty', !show);
  if (!show) { ph.textContent = note || '—'; a.removeAttribute('href'); }
}

function renderQQ(st, err) {
  const nap = $('#qqNapcat'), lg = $('#qqLogin'), acc = $('#qqAccount'), cn = $('#qqConns'), hint = $('#qqHint');
  if (!st) {
    nap.textContent = '看不到'; nap.className = 'bad';
    lg.textContent = '—'; acc.textContent = '—'; cn.textContent = '—';
    hint.textContent = err || '网关没运行，拿不到 QQ 状态。点「启动机器人」即可。';
    qqShowQR(false, '网关未运行');
    return;
  }
  nap.textContent = st.napcat ? '运行中' : '没运行';
  nap.className = st.napcat ? 'ok' : 'bad';
  lg.textContent = st.isLogin ? '已登录' : (st.napcat ? '未登录（等扫码）' : '—');
  lg.className = st.isLogin ? 'ok' : 'bad';
  acc.textContent = st.qq ? st.qq + (st.nick ? '（' + st.nick + '）' : '') : '—';
  cn.textContent = st.online ? st.conns + ' 个连接' : '未连上';
  cn.className = st.online ? 'ok' : 'bad';
  // 已登录但 0 连接：把「修复接入」按钮高亮，并把原因写在提示里
  const fixBtn = $('#qqFix');
  if (fixBtn) fixBtn.classList.toggle('attn', !!st.isLogin && !st.online);

  if (st.isLogin && qqState.wasLogin !== true) { qqState.wasLogin = true; loadContacts(true); }
  if (!st.isLogin) qqState.wasLogin = false;

  const phaseText = {
    waiting_qrcode: '用手机 QQ 扫上面的码。二维码约 2 分钟失效，失效后会自动换新的。',
    qrcode_scanned: '已扫码，请在手机上点「确认登录」。',
    initializing: '正在初始化，马上就好…',
  };

  if (st.isLogin && !st.online) {
    // 登录了但网关一条连接都没有：NapCat 的 onebot11 配置里缺 6700 客户端（新装机常见）
    hint.textContent = st.autoFixing
      ? 'QQ 已登录，但机器人还没接上（0 个连接）。正在自动修复…'
      : 'QQ 已登录，但网关还没接到 NapCat（0 个连接）。点「修复接入」补写配置并重启 NapCat。' +
        (st.repairMsg ? '（上次：' + st.repairMsg + '）' : '');
    qqShowQR(false, '已登录，无需扫码');
    qqState.url = '';
    return;
  }
  if (st.isLogin) {
    hint.textContent = 'QQ 已登录，机器人可正常收发。';
    qqShowQR(false, '已登录，无需扫码');
    qqState.url = '';
    return;
  }
  if (!st.napcat) {
    // WebUI 读不到（比如 NapCat 正在重启），如果缓存里还有新鲜二维码就先显示它
    if (st.qrFileTs && Date.now() - st.qrFileTs < 180000) {
      const img = $('#qrImg');
      const src = '/api/qq/qr.png?t=' + Math.floor(st.qrFileTs);
      if (img.getAttribute('src') !== src) img.src = src;
      qqShowQR(true);
      hint.textContent = 'NapCat 接口暂时读不到，先显示缓存里的二维码（可能已失效，扫不动就点「刷新二维码」）。';
      return;
    }
    hint.textContent = st.error || 'NapCat 没运行。点下方「启动」或「刷新二维码」试试；如果刚启动请等十几秒。';
    qqShowQR(false, 'NapCat 没运行');
    qqState.url = '';
    return;
  }
  if (st.qrUrl) {
    if (qqState.url !== st.qrUrl) { qrDraw(st.qrUrl); qqState.url = st.qrUrl; qqState.since = Date.now(); qqState.autoed = false; }
    qqShowQR(true);
    hint.textContent = phaseText[st.loginPhase] || '用手机 QQ 扫码登录。';
    // 二维码约 2 分钟失效：同一个码超过 150 秒还没登上就自动换一张
    if (!qqState.since) qqState.since = Date.now();
    if (!qqState.autoed && Date.now() - qqState.since > 150000) {
      qqState.autoed = true;
      qqRefresh(true);
    }
  } else {
    // WebUI 没给出链接时，退回 NapCat 自己生成的二维码图片（CSS 按整数像素放大，不糊）
    const img = $('#qrImg');
    const src = '/api/qq/qr.png?t=' + Math.floor(Date.now() / 20000);
    if (img.getAttribute('src') !== src) img.src = src;
    qqShowQR(true);
    hint.textContent = '二维码来自 NapCat 缓存（清度略低）。如果扫不出来，点「刷新二维码」。';
  }
}

async function qqTick() {
  if (qqState.busy) return;
  qqState.busy = true;
  try {
    const j = await fetch('/api/qq/state').then(r => r.json());
    if (j && j.ok) renderQQ(j.state);
    else renderQQ(null, j && j.error);
  } catch (e) {
    renderQQ(null, e.message);
  } finally {
    qqState.busy = false;
  }
}

async function qqRefresh(silent) {
  const box = $('#qqResult');
  if (!silent) { box.classList.remove('hidden'); box.textContent = '正在让 NapCat 换一张新码…'; }
  try {
    const j = await fetch('/api/qq/refresh', { method: 'POST' }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '失败');
    qqState.url = '';
    qqState.since = Date.now();
    qqState.autoed = false;
    if (j.state) renderQQ(j.state);
    if (!silent) {
      box.textContent = (j.state && j.state.qrUrl)
        ? '已换新二维码（旧码作废）。'
        : 'NapCat 现在没有二维码：可能已登录，或者 NapCat 还没起来。';
    }
  } catch (e) { if (!silent) box.textContent = '刷新失败：' + e.message; }
}

// NapCat 窗口输出（logs\napcat.out.log）搬到网页
let qqLogOn = false;
async function qqLogTick() {
  if (!qqLogOn) return;
  const box = $('#qqLog');
  try {
    const j = await fetch('/api/qq/log').then(r => r.json());
    const lines = j.lines || [];
    box.textContent = lines.length ? lines.join('\n') : '（还没有输出。从控制台点「启动机器人」重启一次 NapCat 后，这里就能看到它的日志。）';
    box.scrollTop = box.scrollHeight;
  } catch (e) { box.textContent = '读取失败：' + e.message; }
}

// ---------------- 好友 / 群 列表 ----------------
let contacts = { friends: [], groups: [] };

function toggleManual() {
  const sel = $('#opTargetSel');
  const isManual = !sel.options.length || sel.value === '__manual';
  $('#opManualWrap').classList.toggle('hidden', !isManual);
}

function fillTargets() {
  const kind = $('#opKind').value;
  const sel = $('#opTargetSel');
  const cur = sel.value;
  const list = kind === 'group' ? contacts.groups : contacts.friends;
  let html = '<option value="">（请选择）</option>';
  if (list.length) {
    html += '<optgroup label="' + (kind === 'group' ? '群' : '好友') + '">';
    for (const x of list) {
      const extra = (x.nick && x.nick !== x.name ? '（' + x.nick + '）' : '') + (kind === 'group' ? ' · ' + (x.count || 0) + '人' : '');
      html += '<option value="' + x.id + '">' + escapeHtml(x.name + extra + ' — ' + x.id) + '</option>';
    }
    html += '</optgroup>';
  }
  html += '<option value="__manual">手动输入…</option>';
  sel.innerHTML = html;
  if (cur && Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
  $('#opCount').textContent = list.length ? '（' + list.length + '）' : '';
  toggleManual();
}

async function loadContacts(force) {
  const info = $('#opListInfo');
  info.textContent = '读取好友/群…';
  try {
    const j = await fetch('/api/contacts' + (force ? '?force=1' : '')).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    contacts = j.result || { friends: [], groups: [] };
    fillTargets();
    info.textContent = '好友 ' + contacts.friends.length + ' 个 / 群 ' + contacts.groups.length + ' 个';
  } catch (e) {
    fillTargets();
    info.textContent = '读不到列表：' + e.message + '（可手动输入）';
  }
}

// ---------------- 操作台 ----------------
function opOut(text) {
  const box = $('#opResult');
  box.textContent = text;
  box.scrollTop = box.scrollHeight;
}
function opTarget() {
  const kind = $('#opKind').value;
  const sel = $('#opTargetSel').value;
  const target = sel === '__manual' ? $('#opTargetManual').value.trim() : sel;
  const text = $('#opText').value;
  if (!/^\d{4,12}$/.test(target)) { toast('先选一个好友/群，或者选「手动输入…」填 QQ 号'); return null; }
  if (!text.trim()) { toast('内容不能为空'); return null; }
  return { kind, target, text };
}
async function opSend() {
  const b = opTarget();
  if (!b) return;
  if (!confirm('确定要直接发送到 ' + (b.kind === 'group' ? '群 ' : '私聊 ') + b.target + ' 吗？')) return;
  try {
    const j = await api('/api/action/send', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    opOut('已发送：' + JSON.stringify(j.result));
    loadAudit();
  } catch (e) { opOut('发送失败：' + e.message); }
}
async function opRun() {
  const plugin = $('#opPlugin').value;
  if (!plugin) { toast('先选一个插件'); return; }
  const b = opTarget();
  if (!b) return;
  b.plugin = plugin;
  if (!confirm('把「' + b.text.slice(0, 30) + '」交给 ' + plugin + ' 处理，并发送到 ' + b.target + '？')) return;
  try {
    const j = await api('/api/action/plugin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    opOut(plugin + ' 处理结果：' + JSON.stringify(j.result));
    loadAudit();
  } catch (e) { opOut(plugin + ' 执行失败：' + e.message); }
}
async function opCache(kind, label) {
  if (!confirm('确定清理「' + label + '」？清理后需要时会自动重新生成。')) return;
  try {
    const j = await api('/api/action/cache', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }) });
    opOut(label + '：删除 ' + j.result.removed + ' 个文件，释放 ' + j.result.mb + ' MB');
    loadAudit();
  } catch (e) { opOut(label + ' 失败：' + e.message); }
}
async function opIndex() {
  if (!confirm('重建曲库索引（扫描曲库目录）？大约几秒。')) return;
  opOut('正在重建…');
  try {
    const j = await api('/api/action/index', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    opOut('重建完成：\n' + (j.result.output || ''));
    loadAudit();
  } catch (e) { opOut('重建失败：' + e.message); }
}
function opFillPlugins(s) {
  const sel = $('#opPlugin');
  const cur = sel.value;
  const list = (s && s.plugins) ? s.plugins : [];
  sel.innerHTML = '<option value="">（不选）</option>' + list.map(p => `<option value="${p.name}">${p.label || p.name}${p.enabled ? '' : '（停用）'}</option>`).join('');
  if (cur) sel.value = cur;
}

// ---------------- 抓图 ----------------
async function glRefresh() {
  try {
    const j = await api('/api/gallery-log?tail=200');
    $('#glLog').textContent = (j.lines || []).join('\n');
    $('#glLog').scrollTop = $('#glLog').scrollHeight;
  } catch (e) {}
}
async function glStart() {
  const url = $('#glUrl').value.trim();
  if (!/^https?:\/\//i.test(url)) { toast('请填 http(s) 开头的网页链接'); return; }
  const b = {
    url,
    out: $('#glOut').value,
    name: $('#glName').value.trim(),
    dry: $('#glDry').checked,
  };
  try {
    const j = await api('/api/action/gallery', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    $('#glMsg').textContent = '已开始，日志会自动刷新（pid ' + (j.result.pid || '') + '）';
    loadAudit();
    setTimeout(glRefresh, 1200);
    if (window.__glTimer) clearInterval(window.__glTimer);
    let n = 0;
    window.__glTimer = setInterval(async () => {
      n++;
      await glRefresh();
      if (n > 60) { clearInterval(window.__glTimer); window.__glTimer = null; }
    }, 2500);
  } catch (e) { $('#glMsg').textContent = '启动失败：' + e.message; }
}

// ---------------- 音乐入库 ----------------
async function muUpload() {
  const f = $('#muFile').files[0];
  if (!f) { toast('先选一个音频文件'); return; }
  if (f.size > 80 * 1024 * 1024) { toast('文件超过 80 MB'); return; }
  const title = $('#muTitle').value.trim();
  const band = $('#muBand').value.trim();
  if (!confirm('上传「' + f.name + '」并转成 mp3 + silk 存进曲库？')) return;
  $('#muMsg').textContent = '上传中…（大文件要等一会儿）';
  try {
    const r = await fetch('/api/music/upload', {
      method: 'POST',
      headers: {
        'X-Filename': encodeURIComponent(f.name),
        'X-Title': encodeURIComponent(title),
        'X-Band': encodeURIComponent(band),
      },
      body: f,
    });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || ('HTTP ' + r.status));
    $('#muMsg').textContent = '已入库：' + j.result.file + '（' + j.result.sec + ' 秒 / ' + j.result.mb + ' MB）' + (j.result.silk ? ' + silk 已生成' : '（silk 生成失败，会按需现转）');
    loadAudit();
  } catch (e) { $('#muMsg').textContent = '失败：' + e.message; }
}

// ---------------- 日志流 ----------------
function logLine(line) {
  const q = $('#logFilter').value.trim();
  if (q && !line.includes(q)) return;
  const box = $('#log');
  const div = el('div', /错误|失败|异常/.test(line) ? 'bad' : (/警告|注意/.test(line) ? 'warn' : ''), line);
  box.appendChild(div);
  state.logs.push(line);
  if (state.logs.length > 2000) { state.logs.shift(); if (box.firstChild) box.removeChild(box.firstChild); }
  $('#logCount').textContent = `（${state.logs.length} 行）`;
  if ($('#autoScroll').checked) box.scrollTop = box.scrollHeight;
}

async function startStream() {
  try {
    const r = await fetch('/api/logs?tail=200');
    if (r.ok) { const j = await r.json(); for (const l of (j.lines || [])) logLine(l); }
  } catch (e) {}
  if (state.es) state.es.close();
  const es = new EventSource('/api/stream');
  es.onmessage = ev => {
    try { const d = JSON.parse(ev.data); for (const l of (d.lines || [])) logLine(l); } catch (e) {}
  };
  state.es = es;
}

// ---------------- 审计 ----------------
async function loadAudit() {
  try {
    const j = await api('/api/audit');
    const tb = $('#audit tbody');
    tb.innerHTML = '';
    for (const it of (j.items || [])) {
      const tr = el('tr');
      tr.appendChild(el('td', '', new Date(it.t).toLocaleString('zh-CN')));
      tr.appendChild(el('td', '', `${it.action}${it.target ? ' · ' + it.target : ''}${it.detail ? '（' + it.detail + '）' : ''}`));
      tr.appendChild(el('td', '', it.result || '-'));
      tr.appendChild(el('td', 'muted', it.ip || ''));
      tb.appendChild(tr);
    }
  } catch (e) {}
}

// ---------------- 事件 ----------------
$('#loginBtn').addEventListener('click', login);
$('#pw').addEventListener('keydown', e => { if (e.key === 'Enter') login(); });
$('#logoutBtn').addEventListener('click', logout);
$('#clearLog').addEventListener('click', () => { $('#log').innerHTML = ''; state.logs = []; $('#logCount').textContent = ''; });
$('#logFilter').addEventListener('input', () => {
  const q = $('#logFilter').value.trim();
  const box = $('#log');
  box.innerHTML = '';
  const list = q ? state.logs.filter(l => l.includes(q)) : state.logs.slice(-400);
  for (const l of list) box.appendChild(el('div', /错误|失败|异常/.test(l) ? 'bad' : '', l));
  box.scrollTop = box.scrollHeight;
});
$('#ovSave').addEventListener('click', saveOverrides);

// ---- 群聊主动回复 ----
let agGroups = [];
async function loadGroupActive(force) {
  try {
    const j = await api('/api/group-active');
    if ($('#agEnable')) $('#agEnable').checked = !!j.enabled;
    if ($('#agCooldown')) $('#agCooldown').value = (j.cooldown === undefined ? 20 : j.cooldown);
    const sel = new Set((j.groups || []).map(String));
    const r = await api('/api/groups' + (force ? '?force=1' : ''));
    if (r && r.ok) agGroups = r.groups || [];
    renderAgGroups(sel);
  } catch (e) {
    renderAgGroups(new Set());
  }
}
function renderAgGroups(sel) {
  const box = $('#agGroupList');
  if (!box) return;
  if (!agGroups.length) {
    box.innerHTML = '<span class="muted small">还没有群列表：等机器人进群并收到过消息，或点「刷新群列表」</span>';
    return;
  }
  box.innerHTML = agGroups.slice()
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'))
    .map(g => '<label class="chk" style="display:block;margin:4px 0"><input type="checkbox" data-gid="' +
      escapeHtml(String(g.id)) + '"' + (sel.has(String(g.id)) ? ' checked' : '') + '><span>' +
      escapeHtml(g.name || '') + '（' + escapeHtml(String(g.id)) + '）</span></label>')
    .join('');
}
async function saveGroupActive() {
  const groups = [];
  document.querySelectorAll('#agGroupList input[data-gid]').forEach(c => { if (c.checked) groups.push(c.dataset.gid); });
  try {
    const j = await api('/api/group-active', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: $('#agEnable').checked, groups, cooldown: Number($('#agCooldown').value || 20) }),
    });
    $('#agMsg').textContent = j.ok
      ? ('已保存：' + (j.enabled ? '开启' : '关闭') + '，' + groups.length + ' 个群')
      : ('保存失败：' + (j.error || ''));
  } catch (e) { $('#agMsg').textContent = '保存失败：' + e.message; }
}
if ($('#agSave')) $('#agSave').addEventListener('click', saveGroupActive);
if ($('#agRefresh')) $('#agRefresh').addEventListener('click', () => loadGroupActive(true));
async function botAction(op) {
  const text = op === 'start' ? '启动机器人（可能要等 10~30 秒）' : (op === 'stop' ? '停止机器人（控制台会保留）' : '现在整理记忆');
  if (!confirm(text + '？')) return;
  $('#botMsg').textContent = '正在执行…';
  try {
    const url = op === 'ingest' ? '/api/action/ingest' : '/api/action/bot';
    const body = op === 'ingest' ? '{}' : JSON.stringify({ op });
    const j = await api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    $('#botMsg').textContent = (j.result && j.result.output) ? j.result.output.replace(/\n/g, ' ') : '已执行';
    setTimeout(refresh, 1500);
    loadAudit();
  } catch (e) { $('#botMsg').textContent = '失败：' + e.message; }
}
$('#glStart').addEventListener('click', glStart);
$('#glLogBtn').addEventListener('click', glRefresh);
$('#muUpload').addEventListener('click', muUpload);
$('#muFile').addEventListener('change', () => {
  const f = document.querySelector('#muFile').files[0];
  if (f && !document.querySelector('#muTitle').value) {
    document.querySelector('#muTitle').value = f.name.replace(/\.[^.]+$/, '');
  }
});
$('#botStart').addEventListener('click', () => botAction('start'));
$('#botStop').addEventListener('click', () => botAction('stop'));
$('#botIngest').addEventListener('click', () => botAction('ingest'));
$('#autoStart').addEventListener('change', async (e) => {
  const on = e.target.checked;
  try {
    const j = await fetch('/api/autostart', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: on }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '设置失败');
    $('#autoStart').checked = !!j.enabled;
    $('#autoStartInfo').textContent = j.enabled ? '已开启' : '未开启';
    loadAudit();
  } catch (err) { toast('设置失败：' + err.message); e.target.checked = !on; }
});

$('#lanToggle').addEventListener('change', async (e) => {
  const on = e.target.checked;
  if (on && !confirm('打开后，同一局域网内的设备都能访问控制台。确定吗？')) { e.target.checked = false; return; }
  try {
    const j = await api('/api/panel/lan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowLan: on }),
    });
    $('#lanInfo').textContent = '当前：' + (on ? '局域网可见（' + j.bind + ':' + j.port + '）' : '仅本机 127.0.0.1:' + j.port);
    loadAudit();
  } catch (err) { toast('切换失败：' + err.message); e.target.checked = !on; }
});
$('#opSend').addEventListener('click', opSend);
$('#opRun').addEventListener('click', opRun);
$('#opKind').addEventListener('change', fillTargets);
$('#opTargetSel').addEventListener('change', toggleManual);
$('#opReload').addEventListener('click', () => loadContacts(true));
$('#qqRefreshQr').addEventListener('click', () => qqRefresh());
$('#qqFix').addEventListener('click', async () => {
  const box = $('#qqResult');
  box.classList.remove('hidden');
  box.textContent = '正在补写 OneBot 配置并重启 NapCat，等 15~20 秒…';
  try {
    const j = await fetch('/api/qq/fix', { method: 'POST' }).then(r => r.json());
    box.textContent = (j.data && j.data.msg) || j.error || (j.ok ? '已修复' : '修复失败');
    qqTick();
  } catch (e) { box.textContent = '修复失败：' + e.message; }
});

$('#apiReload').addEventListener('click', loadApi);
$('#apiBackLocal').addEventListener('click', () => apiSwitch('ollama', 'mutsumi-14b'));
$('#apiList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const row = btn.closest('.api-row');
  if (!row) return;
  const id = row.dataset.id;
  const base = row.querySelector('.api-base').value.trim();
  const key = row.querySelector('.api-key') ? row.querySelector('.api-key').value.trim() : '';
  const custom = row.querySelector('.api-model-custom') ? row.querySelector('.api-model-custom').value.trim() : '';
  const model = custom || row.querySelector('.api-model').value;
  if (btn.classList.contains('api-use')) { apiSwitch(id, model); return; }
  if (btn.classList.contains('api-test')) {
    apiMsg('测试 ' + id + ' / ' + model + ' …');
    try {
      const j = await fetch('/api/provider/test', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, model }),
      }).then(r => r.json());
      if (!j.ok) throw new Error(j.error || '测试失败');
      apiMsg('连通 ✓ ' + j.data.ms + 'ms，返回：' + j.data.sample);
    } catch (err) { apiMsg('测试失败：' + err.message); }
    return;
  }
  if (btn.classList.contains('api-save')) {
    apiMsg('保存中…');
    try {
      const j = await fetch('/api/providers/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, base, key, models: custom ? [custom] : [] }),
      }).then(r => r.json());
      if (!j.ok) throw new Error(j.error || '保存失败');
      renderApi(j.data);
      apiMsg('已保存 ' + id + (key ? '（含新 Key）' : ''));
      loadAudit();
    } catch (err) { apiMsg('保存失败：' + err.message); }
  }
});

$('#searchReload').addEventListener('click', loadSearch);
$('#searchFilter').addEventListener('input', renderSearch);

// 记忆库 / 知识 / 提醒 / 对话 / 诊断 绑定
$('#memSearchBtn').addEventListener('click', memSearchNow);
$('#memSearch').addEventListener('keydown', e => { if (e.key === 'Enter') memSearchNow(); });
$('#memAdd').addEventListener('click', memAddNow);
$('#memUsers').addEventListener('click', e => {
  const b = e.target.closest('.mem-user');
  if (b) loadMemNotes(b.dataset.id);
});
$('#memList').addEventListener('click', async e => {
  const b = e.target.closest('.mem-del');
  if (!b) return;
  if (!confirm('删掉这条记忆？')) return;
  try {
    const j = await fetch('/api/memory/del', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: b.dataset.id, raw: b.dataset.raw }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '删除失败');
    $('#memMsg').textContent = '已删除';
    loadMemNotes(b.dataset.id);
    loadAudit();
  } catch (err) { $('#memMsg').textContent = '删除失败：' + err.message; }
});

$('#knowFiles').addEventListener('click', e => {
  const b = e.target.closest('.know-file');
  if (b) loadKnowFile(b.dataset.name);
});
$('#knowSave').addEventListener('click', saveKnow);
$('#knowReload').addEventListener('click', () => { if (knowFile) loadKnowFile(knowFile); });

$('#rmAdd').addEventListener('click', addReminderNow);
$('#rmKind').addEventListener('change', rmFillTargets);
$('#rmTargetSel').addEventListener('change', rmToggleManual);
$('#rmReloadContacts').addEventListener('click', loadRmContacts);
$('#rmReload').addEventListener('click', loadReminders);
$('#rmTable').addEventListener('click', async e => {
  const b = e.target.closest('.rm-del');
  if (!b) return;
  if (!confirm('删除这条提醒？')) return;
  try {
    await fetch('/api/reminders/del', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: b.dataset.id }),
    });
    loadReminders();
    loadAudit();
  } catch (err) { $('#rmMsg').textContent = '删除失败：' + err.message; }
});

$('#chatReload').addEventListener('click', loadChat);
$('#chatFilter').addEventListener('input', renderChat);

// ---------------- 天气：地区四级联动 ----------------
const wxState = { country: 'cn', top: '', second: '', third: '' };
let wxBound = false;

async function wxList(country, level, top, second) {
  const q = new URLSearchParams({ country, level });
  if (top) q.set('top', top);
  if (second) q.set('second', second);
  const j = await fetch('/api/region?' + q.toString()).then(r => r.json());
  return (j && j.list) || [];
}

function wxFill(sel, items, ph, keep) {
  if (!sel) return;
  sel.innerHTML = '<option value="">' + ph + '</option>' +
    items.map(x => '<option' + (x === keep ? ' selected' : '') + '>' + escapeHtml(x) + '</option>').join('');
}

function wxLabel() {
  const s = wxState;
  if (s.country === 'jp') return s.third || s.top || '';
  const parts = [s.top, s.second, s.third].filter(Boolean);
  const out = [];
  parts.forEach(p => { if (out[out.length - 1] !== p) out.push(p); });
  return out.join('');
}

async function loadWeatherDefaultToState(applySelection) {
  try {
    const j = await fetch('/api/weather/default').then(r => r.json());
    if (!j || !j.ok) return null;
    const r = j.region || {};
    const label = r.label || j.label || '';
    const cur = $('#wxCurrent');
    if (cur) {
      if (!label) {
        cur.textContent = '未设置';
      } else {
        const parts = [];
        const cn = r.country === '日本' || r.country === 'jp' ? '日本' : r.country;
        if (cn) parts.push(cn);
        if (r.top) parts.push(r.top);
        if (r.second && r.second !== r.top && r.second !== r.third) parts.push(r.second);
        cur.textContent = label + (parts.length ? '（' + parts.join(' / ') + '）' : '') + (j.source === 'config' ? ' · 来自 config.yaml weather_city' : '');
      }
    }
    if (applySelection && label && r.top) {
      const isJp = r.country === '日本' || r.country === 'jp';
      wxState.country = isJp ? 'jp' : 'cn';
      wxState.top = r.top || ''; wxState.second = r.second || ''; wxState.third = r.third || '';
      if ($('#wxCountry')) $('#wxCountry').value = wxState.country;
    }
    return j;
  } catch (e) { return null; }
}

async function loadWeatherPage(useDefault) {
  try {
    if (useDefault !== false) await loadWeatherDefaultToState(true);
    const c = ($('#wxCountry') && $('#wxCountry').value) || 'cn';
    wxState.country = c;
    $('#wxMsg').textContent = '加载中…';
    const tops = await wxList(c, 'top');
    if (!tops.length) {
      $('#wxMsg').textContent = '没拿到地区数据（控制台可能还是旧进程，重启控制台或看诊断页）';
      return;
    }
    wxFill($('#wxTop'), tops, '省 / 都道府县', wxState.top);
    if (!wxState.top || tops.indexOf(wxState.top) < 0) wxState.top = tops[0] || '';
    wxFill($('#wxTop'), tops, '省 / 都道府县', wxState.top);
    await wxLoadSecond();
    $('#wxMsg').textContent = '共 ' + tops.length + ' 个一级地区，已选：' + (wxLabel() || '（未选）');
  } catch (e) {
    $('#wxMsg').textContent = '加载失败：' + e.message;
  }
}

async function wxLoadSecond() {
  const list = await wxList(wxState.country, 'second', wxState.top);
  if (!wxState.second || list.indexOf(wxState.second) < 0) wxState.second = list[0] || '';
  wxFill($('#wxSecond'), list, '市 / 区域', wxState.second);
  await wxLoadThird();
}

async function wxLoadThird() {
  const list = await wxList(wxState.country, 'third', wxState.top, wxState.second);
  if (list.indexOf(wxState.third) < 0) wxState.third = list[0] || '';
  wxFill($('#wxThird'), list, '区 / 市区町村', wxState.third);
}

function initWeather() {
  if (wxBound) return;
  wxBound = true;
  $('#wxCountry').addEventListener('change', () => {
    wxState.country = $('#wxCountry').value;
    wxState.top = ''; wxState.second = ''; wxState.third = '';
    loadWeatherPage(false);
  });
  $('#wxTop').addEventListener('change', () => {
    wxState.top = $('#wxTop').value; wxState.second = ''; wxState.third = '';
    wxLoadSecond();
  });
  $('#wxSecond').addEventListener('change', () => {
    wxState.second = $('#wxSecond').value; wxState.third = '';
    wxLoadThird();
  });
  $('#wxThird').addEventListener('change', () => { wxState.third = $('#wxThird').value; });
  $('#wxSave').addEventListener('click', (e) => withBusy(e.currentTarget, wxSave));
  $('#wxPreview').addEventListener('click', wxPreview);
  $('#wxSearchGo').addEventListener('click', wxSearch);
  $('#wxSearch').addEventListener('keydown', e => { if (e.key === 'Enter') wxSearch(); });
  if ($('#wxCityAdd')) $('#wxCityAdd').addEventListener('click', addWxCity);
  if ($('#wxCity')) $('#wxCity').addEventListener('keydown', e => { if (e.key === 'Enter') addWxCity(); });
  if ($('#wxCard')) $('#wxCard').addEventListener('change', (e) => setWeatherCard(e.currentTarget.checked));
  loadWxCities();
  loadWeatherCard();
}

async function loadWeatherCard() {
  try {
    const j = await fetch('/api/weather/card').then(r => r.json());
    if (j && j.ok && $('#wxCard')) $('#wxCard').checked = !!j.on;
  } catch (e) {}
}

async function setWeatherCard(on) {
  try {
    const j = await fetch('/api/weather/card', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#wxMsg').textContent = on ? '天气图卡：开' : '天气图卡：关';
    toast('天气图卡：' + (on ? '开' : '关'), 'ok');
  } catch (e) {
    $('#wxMsg').textContent = '保存失败：' + e.message;
    if ($('#wxCard')) $('#wxCard').checked = !on;
  }
}

async function wxSave() {
  const label = wxLabel();
  if (!label) { $('#wxMsg').textContent = '先把地区选完整'; return; }
  try {
    const body = {
      country: wxState.country === 'jp' ? '日本' : '中国',
      top: wxState.top, second: wxState.second, third: wxState.third, label,
    };
    const j = await fetch('/api/weather/default', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#wxMsg').textContent = '已保存为默认：' + label; toast('默认地区：' + label, 'ok');
    await loadWeatherDefaultToState(false);
  } catch (e) { $('#wxMsg').textContent = '保存失败：' + e.message; }
}

// ---------------- 常用城市 ----------------
let wxCities = [];

async function loadWxCities() {
  try {
    const j = await fetch('/api/weather/cities').then(r => r.json());
    if (j && j.ok) wxCities = j.cities || [];
  } catch (e) { wxCities = []; }
  renderWxCities();
}

function renderWxCities() {
  const box = $('#wxCities');
  if (!box) return;
  box.innerHTML = '';
  if (!wxCities.length) {
    box.innerHTML = '<span class="muted small">还没有常用城市，上面输入后添加</span>';
    return;
  }
  wxCities.forEach(function (city) {
    const chip = document.createElement('span');
    chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border:1px solid #c9ced6;border-radius:16px;margin:2px;cursor:pointer';
    chip.textContent = city;
    chip.title = '点击设为默认城市';
    chip.addEventListener('click', function () { setDefaultCity(city); });
    const x = document.createElement('b');
    x.textContent = '×';
    x.style.cssText = 'cursor:pointer;font-weight:normal;opacity:.55';
    x.addEventListener('click', function (ev) {
      ev.stopPropagation();
      wxCities = wxCities.filter(function (c) { return c !== city; });
      saveWxCities();
    });
    chip.appendChild(x);
    box.appendChild(chip);
  });
}

async function saveWxCities() {
  try {
    const j = await fetch('/api/weather/cities', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cities: wxCities }),
    }).then(r => r.json());
    if (j.ok) { wxCities = j.cities || wxCities; renderWxCities(); }
  } catch (e) {}
}

async function addWxCity() {
  const v = ($('#wxCity').value || '').trim();
  if (!v) return;
  if (wxCities.indexOf(v) < 0) wxCities.push(v);
  $('#wxCity').value = '';
  await saveWxCities();
  $('#wxCityMsg').textContent = '已添加：' + v;
}

async function setDefaultCity(city) {
  try {
    // 先在地区表里找一下，拿到正确国家/省市区（日本城市才能走 JMA）
    let hit = null;
    try {
      const r = await fetch('/api/region/search?q=' + encodeURIComponent(city)).then(x => x.json());
      const list = (r && r.result) || [];
      hit = list[0] || null;
    } catch (e) {}
    const body = hit
      ? { country: hit.country, top: hit.top, second: hit.second, third: hit.third, label: hit.label }
      : { country: '中国', label: city };
    const j = await fetch('/api/weather/default', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '设置失败');
    $('#wxCityMsg').textContent = '默认城市已设为：' + body.label;
    toast('默认城市：' + body.label, 'ok');
    await loadWeatherDefaultToState(true);
    await loadWeatherPage(false);
  } catch (e) { $('#wxCityMsg').textContent = '设置失败：' + e.message; }
}

async function wxPreview() {
  const label = wxLabel();
  if (!label) return;
  $('#wxResult').textContent = '查询中（最多 8 秒）…';
  try {
    const j = await fetch('/api/weather/preview?label=' + encodeURIComponent(label)).then(r => r.json());
    $('#wxResult').textContent = j.ok ? j.text : ('查不到：' + (j.error || '未知原因'));
  } catch (e) { $('#wxResult').textContent = '出错了：' + e.message; }
}

async function wxSearch() {
  const q = $('#wxSearch').value.trim();
  if (!q) return;
  $('#wxSearchResult').innerHTML = '<p class="muted small">搜索中…</p>';
  try {
    const j = await fetch('/api/region/search?q=' + encodeURIComponent(q)).then(r => r.json());
    const list = (j && j.result) || [];
    if (!list.length) { $('#wxSearchResult').innerHTML = '<p class="muted small">没找到，试试只写区名</p>'; return; }
    $('#wxSearchResult').innerHTML = list.map((x, i) =>
      '<button class="ghost" data-i="' + i + '" style="text-align:left">' + escapeHtml(x.label) + ' · ' + escapeHtml(x.country) + '</button>').join('');
    $('#wxSearchResult').querySelectorAll('button').forEach(b => {
      b.addEventListener('click', async () => {
        const x = list[Number(b.dataset.i)];
        wxState.country = x.country === '日本' ? 'jp' : 'cn';
        wxState.top = x.top; wxState.second = x.second; wxState.third = x.third;
        $('#wxCountry').value = wxState.country;
        await loadWeatherPage(false);
        $('#wxMsg').textContent = '已定位到：' + x.label + '（点「保存为默认」生效）';
      });
    });
  } catch (e) { $('#wxSearchResult').innerHTML = '<p class="muted small">搜索失败：' + escapeHtml(e.message) + '</p>'; }
}

// ---------------- 搜索源 ----------------
async function loadSearchProviders() {
  try {
    const j = await fetch('/api/search/providers').then(r => r.json());
    const p = (j && j.providers) || {};
    const on = ['bocha', 'serper', 'tavily', 'google'].filter(k => p[k]);
    $('#spStatus').textContent = on.length ? ('已配置 API 源：' + on.join('、')) : '未配 API 源，当前只用抓取源（Bing → DuckDuckGo）';
  } catch (e) { $('#spStatus').textContent = '读取失败：' + e.message; }
}

async function saveSearchProviders() {
  const body = {
    bocha: $('#spBocha').value.trim(),
    serper: $('#spSerper').value.trim(),
    tavily: $('#spTavily').value.trim(),
    googleKey: $('#spGoogleKey').value.trim(),
    googleCx: $('#spGoogleCx').value.trim(),
  };
  try {
    const j = await fetch('/api/search/providers', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#spMsg').textContent = '已保存（下一条消息生效）'; toast('搜索源已保存', 'ok');
    loadSearchProviders();
  } catch (e) { $('#spMsg').textContent = '保存失败：' + e.message; }
}

async function testSearchProviders() {
  $('#spMsg').textContent = '测试中…';
  try {
    const j = await fetch('/api/search/test?q=' + encodeURIComponent('杭州今天天气')).then(r => r.json());
    const trace = (j.trace || []).map(t => t.provider + (t.ok ? '✓' + t.n : '✗' + t.error)).join(' → ');
    $('#spMsg').textContent = '结果 ' + (j.list || []).length + ' 条 / ' + (j.ms || 0) + 'ms；' + (trace || '无记录');
  } catch (e) { $('#spMsg').textContent = '测试失败：' + e.message; }
}

if ($('#spSave')) $('#spSave').addEventListener('click', (e) => withBusy(e.currentTarget, saveSearchProviders));
if ($('#spTest')) $('#spTest').addEventListener('click', testSearchProviders);

// ---------------- 协作（多机仲裁） ----------------
async function loadCollab() {
  try {
    const j = await fetch('/api/collab').then(r => r.json());
    const c = (j && j.collab) || {};
    $('#clEnabled').checked = !!c.enabled;
    $('#clPeers').value = (c.peers || []).join(', ');
    if (c.jitterMs !== undefined) $('#clJitter').value = c.jitterMs;
    if (c.windowMs !== undefined) $('#clWindow').value = c.windowMs;
    if (c.takeoverMs !== undefined) $('#clTakeover').value = c.takeoverMs;
    $('#clMsg').textContent = c.enabled ? '已启用' : '未启用';
  } catch (e) { $('#clMsg').textContent = '读取失败：' + e.message; }
}

async function saveCollab() {
  const body = {
    enabled: $('#clEnabled').checked,
    peers: $('#clPeers').value.trim(),
    jitterMs: $('#clJitter').value,
    windowMs: $('#clWindow').value,
    takeoverMs: $('#clTakeover').value,
  };
  try {
    const j = await fetch('/api/collab', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#clMsg').textContent = '已保存' + (j.collab.enabled ? '（仲裁已开启）' : '（未启用）'); toast('协作设置已保存', 'ok');
  } catch (e) { $('#clMsg').textContent = '保存失败：' + e.message; }
}

if ($('#clSave')) $('#clSave').addEventListener('click', (e) => withBusy(e.currentTarget, saveCollab));

// ---------------- 桌宠 ----------------
async function loadPetStatus() {
  try {
    const j = await fetch('/api/pet/status').then(r => r.json());
    const d = (j && j.data) || {};
    $('#petState').textContent = d.running ? ('运行中（睦子米，PID ' + d.pid + '）') : '未启动';
  } catch (e) { $('#petState').textContent = '读取失败：' + e.message; }
  try {
    const a = await fetch('/api/pet/autostart').then(r => r.json());
    if (a.ok && $('#petAuto')) $('#petAuto').checked = !!(a.data && a.data.on);
  } catch (e) {}
  try {
    const b = await fetch('/api/pet/passthrough').then(r => r.json());
    if (b.ok && $('#petPass')) $('#petPass').checked = !!(b.data && b.data.clickThrough);
  } catch (e) {}
}

async function petStart(model) {
  try {
    const j = await fetch('/api/pet/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: model || 'mutsumi' }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '启动失败');
    toast(j.data && j.data.msg ? j.data.msg : '桌宠已启动（睦子米）', 'ok');
    setTimeout(loadPetStatus, 1200);
  } catch (e) { toast('启动失败：' + e.message, 'bad'); }
}

async function petStop() {
  try {
    const j = await fetch('/api/pet/stop', { method: 'POST' }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '停止失败');
    toast(j.data && j.data.msg ? j.data.msg : '桌宠已停止', 'ok');
    setTimeout(loadPetStatus, 900);
  } catch (e) { toast('停止失败：' + e.message, 'bad'); }
}

async function setPetAuto(on) {
  try {
    const j = await fetch('/api/pet/autostart', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '设置失败');
    $('#petOptMsg').textContent = on ? '已开启开机自启' : '已关闭开机自启';
    toast('桌宠自启：' + (on ? '开' : '关'), 'ok');
  } catch (e) {
    $('#petOptMsg').textContent = '设置失败：' + e.message;
    if ($('#petAuto')) $('#petAuto').checked = !on;
  }
}

async function setPetPass(on) {
  try {
    $('#petOptMsg').textContent = '正在应用…';
    const j = await fetch('/api/pet/passthrough', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ on }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '设置失败');
    $('#petOptMsg').textContent = on ? '已开启点击穿透（运行中的桌宠会重启一次）' : '已关闭点击穿透';
    toast('点击穿透：' + (on ? '开' : '关'), 'ok');
    setTimeout(loadPetStatus, 1200);
  } catch (e) {
    $('#petOptMsg').textContent = '设置失败：' + e.message;
    if ($('#petPass')) $('#petPass').checked = !on;
  }
}

async function savePassword() {
  const oldPw = $('#pwOld').value;
  const a = $('#pwNew').value, b = $('#pwNew2').value;
  if (!oldPw) { $('#pwMsg').textContent = '先填原口令'; return; }
  if (a.length < 6) { $('#pwMsg').textContent = '新口令至少 6 位'; return; }
  if (a !== b) { $('#pwMsg').textContent = '两次输入不一致'; return; }
  $('#pwMsg').textContent = '提交中…';
  try {
    const j = await fetch('/api/password', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ old: oldPw, new: a }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '修改失败');
    $('#pwOld').value = ''; $('#pwNew').value = ''; $('#pwNew2').value = '';
    $('#pwMsg').textContent = '已修改，下次用新口令登录';
    toast('口令已修改', 'ok');
  } catch (e) { $('#pwMsg').textContent = '修改失败：' + e.message; }
}

if ($('#petStart')) $('#petStart').addEventListener('click', (e) => withBusy(e.currentTarget, () => petStart('mutsumi')));
if ($('#petStop')) $('#petStop').addEventListener('click', (e) => withBusy(e.currentTarget, petStop));
if ($('#petReload')) $('#petReload').addEventListener('click', (e) => withBusy(e.currentTarget, loadPetStatus));
if ($('#petAuto')) $('#petAuto').addEventListener('change', (e) => setPetAuto(e.currentTarget.checked));
if ($('#petPass')) $('#petPass').addEventListener('change', (e) => setPetPass(e.currentTarget.checked));
if ($('#pwSave')) $('#pwSave').addEventListener('click', (e) => withBusy(e.currentTarget, savePassword));

// ---------------- 戳一戳互动 ----------------
async function loadInteraction() {
  try {
    const j = await fetch('/api/interaction').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    const c = j.cfg || {};
    $('#pkEnable').checked = c.enable !== false;
    $('#pkBack').checked = c.pokeBack !== false;
    $('#pkCool').value = (c.cooldownSec == null ? 3 : c.cooldownSec);
    const L = c.lines || {};
    $('#pkStranger').value = (L.stranger || []).join('\n');
    $('#pkFriend').value = (L.friend || []).join('\n');
    $('#pkMaster').value = (L.master || []).join('\n');
    const s = c.stats || {};
    $('#pkStats').textContent = '被戳次数：陌生人 ' + (s.stranger || 0) + '｜好友 ' + (s.friend || 0) + '｜主人 ' + (s.master || 0);
  } catch (e) { $('#pkMsg').textContent = '读取失败：' + e.message; }
  loadMainQQ();
  loadMainName();
}

async function saveInteraction() {
  const body = {
    enable: $('#pkEnable').checked,
    pokeBack: $('#pkBack').checked,
    cooldownSec: $('#pkCool').value,
    stranger: $('#pkStranger').value,
    friend: $('#pkFriend').value,
    master: $('#pkMaster').value,
  };
  try {
    const j = await fetch('/api/interaction', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#pkMsg').textContent = '已保存（下一条生效）'; toast('互动设置已保存', 'ok');
    const s = (j.cfg && j.cfg.stats) || {};
    $('#pkStats').textContent = '被戳次数：陌生人 ' + (s.stranger || 0) + '｜好友 ' + (s.friend || 0) + '｜主人 ' + (s.master || 0);
  } catch (e) { $('#pkMsg').textContent = '保存失败：' + e.message; }
}

if ($('#pkSave')) $('#pkSave').addEventListener('click', (e) => withBusy(e.currentTarget, saveInteraction));

// 主人 QQ（互动页）
async function loadMainQQ() {
  try {
    const j = await fetch('/api/main-qq').then(r => r.json());
    if (j && j.ok && $('#mqQq')) $('#mqQq').value = j.qq || '';
  } catch (e) {
    if ($('#mqMsg')) $('#mqMsg').textContent = '读取失败：' + e.message;
  }
}

async function saveMainQQ() {
  const qq = ($('#mqQq').value || '').trim();
  try {
    const j = await fetch('/api/main-qq', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ qq }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#mqQq').value = j.qq || '';
    $('#mqMsg').textContent = j.qq ? '已保存：' + j.qq : '已清空（没有主人）';
    toast('主人 QQ 已保存', 'ok');
  } catch (e) { $('#mqMsg').textContent = '保存失败：' + e.message; }
}

if ($('#mqSave')) $('#mqSave').addEventListener('click', (e) => withBusy(e.currentTarget, saveMainQQ));

// 主人称呼
async function loadMainName() {
  try {
    const j = await fetch('/api/master-name').then(r => r.json());
    if (j && j.ok && $('#mnName')) $('#mnName').value = j.name || '';
  } catch (e) {}
}

async function saveMainName() {
  const name = ($('#mnName').value || '').trim();
  try {
    const j = await fetch('/api/master-name', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '保存失败');
    $('#mnName').value = j.name || '';
    $('#mnMsg').textContent = '已保存：' + j.name;
    toast('称呼已保存', 'ok');
  } catch (e) { $('#mnMsg').textContent = '保存失败：' + e.message; }
}

if ($('#mnSave')) $('#mnSave').addEventListener('click', (e) => withBusy(e.currentTarget, saveMainName));

async function loadFaults() {
  try {
    const j = await fetch('/api/faults?limit=50').then(r => r.json());
    const list = (j && j.list) || [];
    const tb = $('#faultTable').querySelector('tbody');
    tb.innerHTML = list.length ? list.map(r =>
      '<tr><td>' + new Date(r.t).toLocaleString('zh-CN') + '</td><td>' + escapeHtml(r.kind) +
      '</td><td>' + escapeHtml(r.name) + '</td><td>' + escapeHtml(r.error || (r.ok ? '正常' : '')) +
      '</td><td>' + (r.ms ? r.ms + 'ms' : '') + '</td></tr>').join('')
      : '<tr><td colspan="5" class="muted small">还没有失败记录</td></tr>';
    const s = (j && j.summary) || {};
    const bad = Object.keys(s).filter(k => s[k].fail).map(k => k + ' ✗' + s[k].fail + '/' + (s[k].ok + s[k].fail));
    $('#faultMsg').textContent = bad.length ? bad.join('　') : '暂无失败';
  } catch (e) { $('#faultMsg').textContent = '读取失败：' + e.message; }
}

if ($('#faultReload')) $('#faultReload').addEventListener('click', loadFaults);

$('#diagReload').addEventListener('click', (e) => withBusy(e.currentTarget, loadDiag));
$('#diagCopy') && $('#diagCopy').addEventListener('click', async () => {
  const text = window.__diagReport || '';
  if (!text) { toast('先点『重新检查』'); return; }
  try { await navigator.clipboard.writeText(text); toast('诊断报告已复制'); }
  catch (e) { window.prompt('复制下面这段：', text); }
});
$('#diagRestartNapcat').addEventListener('click', async () => {
  if (!confirm('重启 NapCat？会先断开当前连接；如果需要扫码，二维码在「QQ 连接」页。')) return;
  $('#diagMsg').textContent = '正在重启…';
  try {
    const j = await fetch('/api/diag/restart-napcat', { method: 'POST' }).then(r => r.json());
    if (!j.ok) throw new Error(j.error || '重启失败');
    $('#diagMsg').textContent = '已重启，6 秒后自动复查';
    setTimeout(loadDiag, 6000);
    loadAudit();
  } catch (err) { $('#diagMsg').textContent = '重启失败：' + err.message; }
});
$('#ttsGo').addEventListener('click', ttsPlay);
$('#ttsText').addEventListener('keydown', e => { if (e.key === 'Enter') ttsPlay(); });
if ($('#ttsModelApply')) $('#ttsModelApply').addEventListener('click', ttsModelApply);
$('#qqLogBtn').addEventListener('click', () => {
  qqLogOn = !qqLogOn;
  $('#qqLog').classList.toggle('hidden', !qqLogOn);
  $('#qqLogBtn').textContent = qqLogOn ? '收起 NapCat 输出' : '查看 NapCat 输出';
  if (qqLogOn) qqLogTick();
});
$('#qqAskScan').addEventListener('click', () => {
  toast('扫码说明：\n\n1. 手机打开 QQ → 右上角「+」→ 扫一扫\n2. 对准上面的二维码\n3. 手机上点「确认登录」\n\n如果手机就是登录这台电脑 QQ 的那台，也可以在网页上点「下载二维码」保存到相册，再用另一台设备扫。\n二维码约 2 分钟失效，过期会自动换新码。');
});
$('#opCacheTts').addEventListener('click', () => opCache('tts', 'TTS 缓存'));
$('#opCacheImg').addEventListener('click', () => opCache('search-img', '搜索图缓存'));
$('#opCacheSilk').addEventListener('click', () => opCache('music-silk', '歌曲 silk 缓存'));
$('#opIndex').addEventListener('click', opIndex);
$('#jsonSave').addEventListener('click', saveJson);
$('#jsonCancel').addEventListener('click', () => $('#jsonDlg').close());

// ---------------- 检测版本 ----------------
const VER_LABELS = { desktop: '桌面端', mobile: '手机端', installer: '安装包', gateway: '知识网关', napcat: 'NapCat（QQ 协议端）', 'qq-multi-model': '旧版机器人' };
function verRow(local, latest) {
  const st = latest.state;
  let badge = '—';
  if (st === 'latest') badge = '<span class="v ok">已是最新</span>';
  else if (st === 'newer') badge = '<span class="v warn">有新版本</span>';
  else if (st === 'none') badge = '仓库无记录';
  else if (st === 'unknown') badge = '—';
  const time = latest.publishedAt ? new Date(latest.publishedAt).toLocaleString() : '—';
  const link = latest.url ? `<a href="${escapeHtml(latest.url)}" target="_blank" rel="noopener">打开发布页</a>` : '—';
  return `<tr><td>${escapeHtml(local)}</td><td>${escapeHtml(latest.current || '—')}</td><td>${escapeHtml(latest.latest || '—')}</td><td>${badge}</td><td>${escapeHtml(time)}</td><td>${link}</td></tr>`;
}
async function loadVersion() {
  const msg = $('#verMsg');
  try {
    const j = await fetch('/api/version').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '读取失败');
    const d = j.data || {};
    $('#verBuild').textContent = (d.product || '睦子米') + ' · 构建于 ' + (d.build || '—');
    const comp = d.components || {};
    const rows = [['程序版本', d.version || '—']];
    for (const k of ['desktop', 'mobile', 'installer', 'gateway', 'napcat', 'qq-multi-model']) {
      if (comp[k]) rows.push([VER_LABELS[k] || k, String(comp[k])]);
    }
    if (Array.isArray(comp.plugins)) rows.push(['插件', comp.plugins.join('、')]);
    $('#verLocal').querySelector('tbody').innerHTML = rows.map(([a, b]) => `<tr><td>${escapeHtml(a)}</td><td>${escapeHtml(b)}</td></tr>`).join('');
    try { localStorage.setItem('mutsumi_ver_cache', JSON.stringify({ items: rows })); } catch (e) {}
  } catch (e) {
    if (msg) msg.textContent = '读取当前版本失败：' + e.message;
  }
}
async function checkVersion() {
  const msg = $('#verMsg');
  const tbody = $('#verLatest').querySelector('tbody');
  if (msg) msg.textContent = '正在查询 GitHub Releases…';
  try {
    const j = await fetch('/api/version/check').then(r => r.json());
    if (!j.ok) throw new Error(j.error || '检查失败');
    const d = j.data || {};
    const items = d.items || [];
    tbody.innerHTML = items.map(it => verRow(it.label, it)).join('');
    const newer = items.filter(it => it.state === 'newer');
    if (msg) msg.textContent = newer.length ? ('发现 ' + newer.length + ' 项有新版本') : ('检查完成：全部已是最新（' + new Date(d.checkedAt).toLocaleTimeString() + '）');
    if (msg) msg.className = 'muted small';
  } catch (e) {
    if (msg) msg.textContent = '检查失败：' + e.message;
    if (tbody && !tbody.innerHTML) tbody.innerHTML = '';
  }
}
if ($('#verCheck')) $('#verCheck').addEventListener('click', (e) => withBusy(e.currentTarget, checkVersion));

(async () => {
  initNav();
  try {
    const r = await fetch('/api/status');
    if (r.ok) { showApp(); loadTtsModel(); } else showLogin();
  } catch (e) { showLogin(); }
})();


