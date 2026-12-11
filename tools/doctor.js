'use strict';
/**
 * 睦子米 自检 doctor —— 不再只报「未响应」，而是给出「为什么 + 点哪个按钮」
 *
 * 用法：
 *   node tools/doctor.js            人类可读
 *   node tools/doctor.js --json     机器可读（面板 6799 /doctor 也走这个）
 *   node tools/doctor.js --offline  跳过出网探测
 *
 * 返回结构：[{ id, level, title, detail, action, data }]
 *   level: blocker 装完也跑不起来 / error 功能坏了 / warn 能用但有隐患 / ok 正常
 */

const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const MODELS = (() => { try { return require(path.join(ROOT, 'knowledge', 'models.js')); } catch (e) { return null; } })();

const P = (rel) => path.join(ROOT, rel);
const exists = (rel) => { try { return fs.existsSync(P(rel)); } catch (e) { return false; } };
const read = (rel, max) => {
  try { const s = fs.readFileSync(P(rel), 'utf8'); return max ? s.slice(0, max) : s; } catch (e) { return ''; }
};
const tail = (rel, lines) => {
  const s = read(rel);
  if (!s) return '';
  return s.split(/\r?\n/).filter(Boolean).slice(-(lines || 20)).join('\n');
};

function probePort(port, host, timeoutMs) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const finish = (ok) => { if (done) return; done = true; try { s.destroy(); } catch (e) {} resolve(ok); };
    s.setTimeout(timeoutMs || 700);
    s.once('connect', () => finish(true));
    s.once('timeout', () => finish(false));
    s.once('error', () => finish(false));
    try { s.connect(port, host || '127.0.0.1'); } catch (e) { finish(false); }
  });
}

function probeHttp(url, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let req;
    let mod = http;
    try {
      const u = new URL(url);
      mod = u.protocol === 'https:' ? require('https') : http;
    } catch (e) { return resolve({ ok: false, status: 0, ms: 0, error: 'URL 不合法' }); }
    try {
      req = mod.get(url, (res) => {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { d += c; if (d.length > 200000) req.destroy(); });
        res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 400, status: res.statusCode, ms: Date.now() - t0, body: d }));
      });
    } catch (e) { return resolve({ ok: false, status: 0, ms: 0, error: e.message }); }
    req.on('error', (e) => resolve({ ok: false, status: 0, ms: Date.now() - t0, error: e.code || e.message }));
    req.setTimeout(timeoutMs || 3000, () => { try { req.destroy(); } catch (e) {} resolve({ ok: false, status: 0, ms: Date.now() - t0, error: 'timeout' }); });
  });
}

/** 读注册表环境变量（User / System）—— Ollama 读哪个取决于它怎么启动 */
function regEnv(name, hive) {
  try {
    const out = execFileSync('reg', ['query', hive, '/v', name], { encoding: 'utf8', windowsHide: true });
    const m = out.match(/REG_(?:EXPAND_)?SZ\s+(.+)/);
    return m ? m[1].trim() : '';
  } catch (e) { return ''; }
}

function readCfgText() { return read('config.yaml'); }

function cfgVal(re) {
  const m = readCfgText().match(re);
  return m ? m[1].trim() : '';
}

/** 有没有任一服务商配了 key（config.yaml 或 panel-data/providers.json） */
function configuredProviders() {
  const ids = new Set();
  const txt = readCfgText();
  const blockRe = /(\w+):\s*\n(?:[ \t]+.*\n)*?[ \t]+api_key:\s*"([^"]+)"/g;
  let m;
  while ((m = blockRe.exec(txt))) if (m[2] && m[2].trim()) ids.add(m[1]);
  try {
    const ov = JSON.parse(read('panel-data/providers.json') || '{}');
    for (const [id, v] of Object.entries(ov || {})) {
      const key = v && (v.key || v.api_key || '');
      if (key && String(key).trim()) ids.add(id);
    }
  } catch (e) { /* 没配 */ }
  return ids;
}

function listLocalModels() {
  return probeHttp('http://127.0.0.1:11434/api/tags', 1500).then((r) => {
    if (!r.ok) return { ok: false, models: [], error: r.error || ('HTTP ' + r.status) };
    try {
      const models = (JSON.parse(r.body).models || []).map((x) => x.name || x.model).filter(Boolean);
      return { ok: true, models };
    } catch (e) { return { ok: false, models: [], error: '解析失败' }; }
  });
}

// ---------------- 单项检查 ----------------

async function checkGateway() {
  const up = await probePort(6700);
  const logTxt = tail('logs/gateway.log', 40);
  const badLine = logTxt.split('\n').reverse().find((l) => /未捕获异常|Error:|MODULE_NOT_FOUND/.test(l)) || '';
  if (up) return { level: 'ok', title: '网关 6700', detail: '已监听' };
  if (badLine) return {
    level: 'error', title: '网关 6700', detail: '没起来，日志最后一条异常：' + badLine.slice(0, 120),
    action: '看 logs/gateway.log（已复制最后 40 行到诊断报告）',
  };
  return { level: 'error', title: '网关 6700', detail: '未监听，进程可能没启动或启动即退出', action: '点『启动机器人』，仍失败看 logs/gateway.log' };
}

async function checkLogger() {
  const up = await probePort(6701);
  if (up) return { level: 'ok', title: '记录器 6701', detail: '已监听' };
  const err = tail('logs/logger.err.log', 40) || tail('memory/logger.log', 40);
  if (/EADDRINUSE/.test(err)) {
    return { level: 'error', title: '记录器 6701', detail: '端口被占用（EADDRINUSE），记录器已退出', action: '点『结束占用 6701 的进程』再重启记录器' };
  }
  if (/Cannot find module/.test(err)) {
    return { level: 'error', title: '记录器 6701', detail: '缺依赖：' + (err.match(/Cannot find module[^\n]*/) || [''])[0], action: '装补丁包或执行 npm install' };
  }
  return { level: 'warn', title: '记录器 6701', detail: '未监听' + (err ? '，最近日志：' + err.split('\n').pop().slice(0, 100) : '，且没有错误日志'), action: '重启机器人' };
}

async function checkPanel() {
  const up = await probePort(6702);
  if (up) return { level: 'ok', title: '控制台 6702', detail: '已监听' };
  if (!exists('app/睦子米.exe')) return { level: 'error', title: '控制台 6702', detail: '控制台程序缺失（app\\睦子米.exe 不在）', action: '重装或从安装包恢复 app 目录' };
  return { level: 'warn', title: '控制台 6702', detail: '未监听，可能没打开窗口', action: '双击 app\\睦子米.exe 或桌面快捷方式' };
}

async function checkInternal() { const up = await probePort(6799); return { level: up ? 'ok' : 'warn', title: '内部接口 6799', detail: up ? '已监听' : '未监听（随网关启动，网关没起它就没有）' }; }

async function checkNapCat() {
  const up = await probePort(6099);
  const hasDir = exists('NapCat');
  const hasNode = exists('NapCat/node.exe');
  const hasWs = exists('NapCat/napcat/node_modules/ws');
  if (!hasDir) return { level: 'error', title: 'NapCat 6099', detail: '安装目录里没有 NapCat（未安装或被安全软件删了）', action: '重装时勾选 NapCat 组件；或从别的安装复制 NapCat 目录' };
  if (!hasNode) return { level: 'error', title: 'NapCat 6099', detail: 'NapCat 目录在，但 node.exe 不在（多半被杀软隔离）', action: '给安装目录加白名单后重装 NapCat' };
  if (up) return { level: 'ok', title: 'NapCat 6099', detail: '已监听' + (hasWs ? '' : '（注意：napcat/node_modules/ws 缺失）') };
  return { level: 'warn', title: 'NapCat 6099', detail: '未监听', action: '点『重启 NapCat』，或检查 QQ 是否已登录' };
}

async function checkOnebotClients() {
  const dir = P('NapCat/napcat/config');
  let files = [];
  try {
    files = fs.readdirSync(dir)
      .filter((f) => /^onebot11_\d+\.json$/i.test(f))
      .map((f) => { const p2 = path.join(dir, f); let t = 0; try { t = fs.statSync(p2).mtimeMs; } catch (e) {} return { f, p: p2, t }; })
      .sort((a, b) => b.t - a.t);
  } catch (e) {
    return { level: 'warn', title: 'OneBot 接入配置', detail: 'NapCat 的 config 目录不存在（NapCat 没装或被删）', action: '重装 NapCat 组件' };
  }
  if (!files.length) {
    return { level: 'warn', title: 'OneBot 接入配置', detail: '还没有 onebot11_<QQ号>.json：NapCat 尚未扫码登录成功', action: '面板 → QQ 连接 → 扫码登录，登录成功后点「修复接入」' };
  }
  const txt = readCfgText();
  const port = (txt.match(/onebot:[\s\S]{0,400}?\n\s*port:\s*(\d+)/) || [])[1] || '6700';
  const token = (txt.match(/access_token:\s*"([^"]*)"/) || [])[1] || '';
  const want = 'ws://127.0.0.1:' + port + '/onebot';
  const bad = [];
  for (const it of files) {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(it.p, 'utf8')); } catch (e) { bad.push(it.f + '（不是合法 JSON）'); continue; }
    const clients = (j && j.network && Array.isArray(j.network.websocketClients)) ? j.network.websocketClients : [];
    const c = clients.find((x) => x && String(x.url || '').trim() === want);
    if (!c) { bad.push(it.f + '（缺 ' + want + '）'); continue; }
    if (c.enable === false) { bad.push(it.f + '（' + want + ' 被禁用）'); continue; }
    if (token && String(c.token || '') !== token) { bad.push(it.f + '（token 与 config.yaml 不一致）'); continue; }
    return { level: 'ok', title: 'OneBot 接入配置', detail: it.f + ' 里有 ' + want + '，token 已对齐' };
  }
  return {
    level: 'error', title: 'OneBot 接入配置',
    detail: 'QQ 能登录，但 NapCat 不会往网关拨号，所以面板显示「已登录 / 未连上」、账号是 —。问题：' + bad.slice(0, 3).join('；'),
    action: '面板 → QQ 连接 →「修复接入」（补写客户端并重启 NapCat）；仍不行看 logs\\gateway.log 有没有「鉴权失败」',
  };
}

async function checkOllama(modelsInfo) {
  const up = await probePort(11434);
  if (!up) return { level: 'error', title: 'Ollama 11434', detail: '未监听（没装或没启动）', action: '点『启动 Ollama』；若用 API，可忽略这条' };
  const ms = modelsInfo.models || [];
  const chat = ms.filter((m) => !(MODELS && MODELS.isEmbeddingModel(m)));
  if (!chat.length) {
    const envNow = process.env.OLLAMA_MODELS || '';
    const userEnv = regEnv('OLLAMA_MODELS', 'HKCU\\Environment');
    const sysEnv = regEnv('OLLAMA_MODELS', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment');
    const want = P('models');
    const detail = [
      '在跑，但一个对话模型都没有。',
      '占用中的模型目录：' + (envNow || '（未设置）'),
      '用户变量：' + (userEnv || '（空）'),
      '系统变量：' + (sysEnv || '（空）'),
      '期望目录：' + want,
    ].join(' ');
    const mismatch = [userEnv, sysEnv, envNow].filter(Boolean).every((v) => v && path.resolve(v) !== path.resolve(want));
    return { level: 'error', title: 'Ollama 11434', detail, action: mismatch ? '点『同步模型目录到系统变量』并重启 Ollama' : '安装模型组件（9B 最小可用）' };
  }
  return { level: 'ok', title: 'Ollama 11434', detail: '对话模型 ' + chat.length + ' 个：' + chat.slice(0, 4).join(', ') };
}

// TTS 参考音频：换机安装最容易坏的一项（打包时路径可能是开发机的绝对路径）
function checkTTSRefs() {
  const txt = read('tools/tts-refs.json');
  if (!txt) return { level: 'error', title: 'TTS 参考音频', detail: 'tools\\tts-refs.json 不存在，语音合成必然失败', action: '恢复 tools\\tts-refs.json（或重装语音包）' };
  let refs;
  try { refs = JSON.parse(txt); } catch (e) { return { level: 'error', title: 'TTS 参考音频', detail: 'tts-refs.json 不是合法 JSON', action: '恢复 tools\\tts-refs.json' }; }
  const abs = (p) => (path.isAbsolute(p) ? p : P(p));
  const bad = [];
  for (const k of Object.keys(refs || {})) {
    const raw = String((refs[k] && refs[k].audio) || '');
    const cands = [];
    if (raw) cands.push(raw);
    const m = raw.match(/(?:^|[\\/])(tts[\\/].*)$/i);
    if (m) cands.push(path.join(ROOT, m[1]));
    cands.push(path.join(ROOT, raw.replace(/^[A-Za-z]:[\\/]/, '')));
    let ok = false;
    for (const c of cands) { try { if (c && fs.existsSync(abs(c))) { ok = true; break; } } catch (e) {} }
    if (!ok) bad.push(k + '(' + (raw || '空') + ')');
  }
  if (!bad.length) return { level: 'ok', title: 'TTS 参考音频', detail: '4 条情绪的参考音频都能找到' };
  return {
    level: 'error', title: 'TTS 参考音频',
    detail: '找不到：' + bad.join('、') + '。语音服务端口是通的，但每次合成都会返回 400 tts failed，所以只发文字没语音条。',
    action: '把 tools\\tts-refs.json 里的 audio 改成相对路径（tts/ai Mutsumi-Sound/...），或确认语音包已解压',
  };
}

async function checkTTS() {
  const up = await probePort(9880);
  if (up) return { level: 'ok', title: 'TTS 9880', detail: '已监听' };
  if (!exists('tts/runtime/python.exe')) return { level: 'warn', title: 'TTS 9880', detail: '语音包未安装（tts\\runtime\\python.exe 不存在）', action: '控制台 → 诊断 → 『安装语音包』' };
  return { level: 'warn', title: 'TTS 9880', detail: '运行时在，但服务没起', action: '点『启动 TTS』；失败看 logs/tts.log' };
}

async function checkASR() {
  const up = await probePort(9881);
  if (up) return { level: 'ok', title: 'ASR 9881', detail: '已监听' };
  if (!exists('tts/runtime/python.exe') && !exists('asr/runtime/python.exe')) return { level: 'warn', title: 'ASR 9881', detail: '语音识别运行时未安装', action: '控制台 → 诊断 → 『安装语音包』' };
  return { level: 'warn', title: 'ASR 9881', detail: '运行时在，但服务没起', action: '点『启动 ASR』' };
}

function checkAssets() {
  const items = [];
  if (!exists('tools/ffmpeg/ffmpeg.exe')) {
    let sys = false;
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true }); sys = true; } catch (e) { sys = false; }
    items.push(sys
      ? { level: 'warn', title: 'ffmpeg', detail: '包内没有，靠系统 PATH 的 ffmpeg（换机器会失效）', action: '装完整组件包以固定版本' }
      : { level: 'error', title: 'ffmpeg', detail: '找不到 ffmpeg，九宫格拼图与音频转换会失败', action: '装核心组件包（tools\\ffmpeg）' });
  } else items.push({ level: 'ok', title: 'ffmpeg', detail: '包内自带' });

  const musicDir = exists('素材库/音乐');
  if (!musicDir) items.push({ level: 'warn', title: '音乐库', detail: '素材库\\音乐 不存在，点歌只剩联网源', action: '装音乐组件包' });
  else items.push({ level: 'ok', title: '音乐库', detail: '素材库\\音乐 存在' });

  if (!exists('node_modules/ws')) items.push({ level: 'error', title: 'ws 依赖', detail: 'node_modules\\ws 缺失，网关起不来', action: '装补丁包 / npm install' });
  return items;
}

async function checkNetwork(offline) {
  if (offline) return [{ level: 'warn', title: '出网', detail: '已跳过（--offline）' }];
  const targets = [
    { name: 'GitHub API', url: 'https://api.github.com/' },
    { name: '必应（搜图/搜索）', url: 'https://cn.bing.com/' },
    { name: 'open-meteo（天气）', url: 'https://api.open-meteo.com/v1/forecast?latitude=30&longitude=120&current=temperature_2m' },
    { name: '硅基流动（API）', url: 'https://api.siliconflow.cn/v1/models' },
  ];
  const rs = await Promise.all(targets.map((t) => probeHttp(t.url, 3000)));
  return rs.map((r, i) => ({
    level: r.ok ? 'ok' : (r.status === 401 || r.status === 403 ? 'ok' : 'warn'),
    title: '出网 · ' + targets[i].name,
    detail: r.ok ? ('通（' + r.ms + 'ms）') : (r.status ? ('HTTP ' + r.status) : ('失败：' + (r.error || '未知'))),
  }));
}

function checkModels() {
  const local = listLocalModels();
  return local;
}

/** 能力总闸：有没有一条能对话的路 */
function capability(localChat, providers) {
  if (localChat.length) return { ok: true, detail: '本地模型 ' + localChat.length + ' 个可用' };
  if (providers.size) return { ok: true, detail: '本地无模型，但有 ' + providers.size + ' 个 API 服务商可用' };
  return { ok: false, detail: '既没有本地对话模型，也没有可用的 API Key —— 机器人无法说话' };
}

async function runAll(opts) {
  const o = opts || {};
  const modelsInfo = await listLocalModels();
  const localChat = (modelsInfo.models || []).filter((m) => !(MODELS && MODELS.isEmbeddingModel(m)));
  const providers = configuredProviders();

  const groups = await Promise.all([
    checkGateway(), checkLogger(), checkPanel(), checkInternal(), checkNapCat(), checkOnebotClients(),
    checkOllama(modelsInfo), checkTTS(), checkTTSRefs(), checkASR(), checkNetwork(o.offline),
  ]);

  const items = [];
  const cap = capability(localChat, providers);
  items.push({
    id: 'capability', level: cap.ok ? 'ok' : 'blocker', title: '对话能力',
    detail: cap.detail,
    action: cap.ok ? '' : '在控制台配置一个 API（如通义千问/DeepSeek），或安装 9B 模型',
    data: { localChat, providers: [...providers] },
  });
  groups.forEach((g) => { (Array.isArray(g) ? g : [g]).forEach((x) => items.push(x)); });
  checkAssets().forEach((x) => items.push(x));

  const summary = { blocker: 0, error: 0, warn: 0, ok: 0 };
  items.forEach((x) => { summary[x.level] = (summary[x.level] || 0) + 1; });
  return {
    at: new Date().toISOString(),
    host: os.hostname(),
    version: (() => { try { return JSON.parse(read('version.json')).version || ''; } catch (e) { return ''; } })(),
    root: ROOT,
    summary,
    items,
  };
}

function printHuman(r) {
  const icon = { blocker: '✗✗', error: '✗', warn: '!', ok: '✓' };
  console.log('睦子米 自检 · v' + (r.version || '?') + ' · ' + r.root);
  console.log('结论：' + (r.summary.blocker ? '跑不起来（有致命项）' : r.summary.error ? '能跑，但部分功能坏了' : '正常') +
    `  （致命 ${r.summary.blocker} / 错误 ${r.summary.error} / 提醒 ${r.summary.warn} / 正常 ${r.summary.ok}）`);
  console.log('');
  for (const it of r.items) {
    console.log(`${icon[it.level] || '?'} ${it.title}`);
    console.log('   ' + it.detail);
    if (it.action) console.log('   → ' + it.action);
  }
}

module.exports = { runAll, probePort, probeHttp };

if (require.main === module) {
  const argv = process.argv.slice(2);
  runAll({ offline: argv.includes('--offline') }).then((r) => {
    if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
    else printHuman(r);
    process.exitCode = r.summary.blocker ? 2 : 0;
  }).catch((e) => { console.error('自检失败：' + e.message); process.exitCode = 1; });
}
