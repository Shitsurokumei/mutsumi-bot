// ============================================================
//  知识网关 v2 (knowledge-gateway)
//  替代 qq-multi-model 的轻量机器人主体：按关键词加载知识模块，
//  避免把全部设定塞进系统提示词。
//
//  功能对齐 qq-multi-model：
//    · /model 查看与切换、/model reset、/reset
//    · 冷却时间、并发上限、忙时提示
//    · 长回复按 max_reply_chars 分条发送
//    · 失败重试与降级话术
//    · 群聊需 @ 或前缀触发
//
//  目录：
//    knowledge/core.md      常驻人设（必加载）
//    knowledge/*.md         知识模块（按关键词命中）
//    knowledge/_map.json    关键词映射（可选，缺省用内置）
//    config.yaml            令牌、模型、chat 参数
// ============================================================

'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const BASE = __dirname;
const KNOW_DIR = path.join(BASE, 'knowledge');
const CFG_PATH = path.join(BASE, 'config.yaml');
const LOGFILE = path.join(KNOW_DIR, 'gateway.log');
const { parseKeywords, matchKeyword } = require(path.join(KNOW_DIR, 'keyword-gate.js'));
const Models = require(path.join(KNOW_DIR, 'models.js'));
const Poke = require(path.join(KNOW_DIR, 'poke.js'));
const Collab = require(path.join(KNOW_DIR, 'collab.js'));
const collab = Collab.createCollab({ cfg: {}, log: (s) => { try { log(s); } catch (e) {} } });
// 优先用包内 tools\ffmpeg（九宫格拼图 / 音频转换都靠它）
try { require(path.join(KNOW_DIR, 'bin.js')).ensurePath(); } catch (e) { /* 没带就退回 PATH */ }
const STICKY = Models.createSticky(10 * 60 * 1000);   // 切过去 10 分钟内不回切
const UNAVAILABLE = new Map();                        // 模型 → 冷却到期时间
let LOCAL_MODELS = [];                                // 归一化后的本地模型名
let localModelsAt = 0;
let voiceMod = null;
try { voiceMod = require(path.join(KNOW_DIR, 'voice.js')); } catch (e) { /* 没装 silk-wasm 就不支持语音 */ }
let mediaMod = null, searchMod = null, reminderMod = null, memMod = null, weatherMod = null;
try { weatherMod = require(path.join(KNOW_DIR, 'weather.js')); } catch (e) { /* 无天气模块 */ }
try { memMod = require(path.join(KNOW_DIR, 'memory.js')); } catch (e) { /* 无记忆模块 */ }
try { mediaMod = require(path.join(KNOW_DIR, 'media.js')); } catch (e) { /* 无媒体模块 */ }
try { searchMod = require(path.join(KNOW_DIR, 'search.js')); } catch (e) { /* 无搜索模块 */ }
try { reminderMod = require(path.join(KNOW_DIR, 'reminder.js')); } catch (e) { /* 无提醒模块 */ }

if (!fs.existsSync(KNOW_DIR)) fs.mkdirSync(KNOW_DIR, { recursive: true });

function log(s) {
  const line = `[${new Date().toISOString()}] ${s}`;
  console.log(line);
  try { fs.appendFileSync(LOGFILE, line + '\n', 'utf8'); } catch (e) {}
}

// ---------------- 读取 config.yaml（只取需要的字段） ----------------
function readCfg() {
  let txt = '';
  try { txt = fs.readFileSync(CFG_PATH, 'utf8'); } catch (e) { log('读取 config.yaml 失败'); }
  const pick = (re, def) => {
    const m = txt.match(re);
    return m ? m[1] : def;
  };
  // chat 段单独截出，避免和 qqofficial 的同名键冲突
  const chatIdx = txt.indexOf('\nchat:');
  const chatSec = chatIdx >= 0 ? txt.slice(chatIdx) : '';

  const cfg = {
    port: Number(pick(/^\s*port:\s*(\d+)/m, 6700)),
    wsPath: pick(/path:\s*"([^"]*)"/, '/onebot'),
    token: pick(/access_token:\s*"([^"]*)"/, ''),
    model: pick(/model:\s*"([^"]+)"/, 'ollama/mutsumi-14b'),
    temperature: Number(pick(/^\s*temperature:\s*([\d.]+)/m, 0.55)),
    maxTokens: Number(pick(/^\s*max_tokens:\s*(\d+)/m, 900)),
    timeout: Number(pick(/^\s*timeout:\s*(\d+)/m, 120)),
    retries: Number(pick(/^\s*retries:\s*(\d+)/m, 2)),
    historyTurns: Number((chatSec.match(/history_turns:\s*(\d+)/) || [0, 3])[1]),
    cooldown: Number((chatSec.match(/cooldown_seconds:\s*([\d.]+)/) || [0, 1.5])[1]),
    maxConcurrent: Number((chatSec.match(/max_concurrent:\s*(\d+)/) || [0, 2])[1]),
    maxReplyChars: Number((chatSec.match(/max_reply_chars:\s*(\d+)/) || [0, 600])[1]),
    busyReply: (chatSec.match(/busy_reply:\s*"([^"]*)"/) || [0, '……等一下，人有点多。'])[1],
    cooldownReply: (chatSec.match(/cooldown_reply:\s*"([^"]*)"?/) || [0, '……说这么快做什么。'])[1],
    errorReply: (chatSec.match(/error_reply:\s*"([^"]*)"/) || [0, '……我刚刚走神了，你再说一遍。'])[1],
    groupNeedAt: /group_need_at:\s*true/.test(txt),
    groupPrefix: pick(/group_prefix:\s*"([^"]*)"/, '#'),
    // 第 1 轮：群聊关键词触发（不需 @ 或 #前缀）
    groupKeywordEnable: /group_keywords_enable:\s*true/.test(chatSec),
    groupKeywordCooldownMs: (() => {
      const sec = chatSec.match(/group_keyword_cooldown_seconds:\s*([\d.]+)/);
      if (sec) return Number(sec[1]) * 1000;
      const min = chatSec.match(/group_keyword_cooldown_minutes:\s*([\d.]+)/);
      if (min) return Number(min[1]) * 60000;   // 旧配置兼容
      return 40000;
    })(),
    groupKeywords: parseKeywords((chatSec.match(/group_keywords:\s*"([^"]*)"/) || [0, ''])[1]),
    // 折中方案：群聊换成轻模型（速度优先），私聊仍用默认 14B
    groupModel: ((chatSec.match(/group_model:\s*"([^"]*)"/) || [0, ''])[1]).replace(/^[^/]+\//, ''),
    chatChain: parseYamlChain(txt, 'chat'),
    groupChain: parseYamlChain(txt, 'group'),
    smallModelRules: !/small_model_rules:\s*false/.test(chatSec),
    replyPolish: !/reply_polish:\s*false/.test(chatSec),
    voiceEnable: !/voice_enable:\s*false/.test(chatSec),
    privateEnabled: !/private_enabled:\s*false/.test(txt),
    // 群内多机器人协作（控制台可改）
    collab: { enabled: false, peers: [], jitterMs: 120, windowMs: 2000, takeoverMs: 2500 }
  };
  applyOverrides(cfg);
  return cfg;
}

// 面板的覆盖层（panel-data/overrides.json）：只认这几个白名单键，其余仍以 config.yaml 为准
function applyOverrides(cfg) {
  let o;
  try { o = JSON.parse(fs.readFileSync(path.join(BASE, 'panel-data', 'overrides.json'), 'utf8')); }
  catch (e) { return; }
  if (!o || typeof o !== 'object') return;
  const num = (k, min, max, fn) => {
    if (o[k] === undefined || o[k] === '' || o[k] === null) return;
    const v = Number(o[k]);
    if (!isFinite(v) || v < min || v > max) return;
    fn(v);
  };
  num('chat.max_reply_chars', 30, 2000, v => { cfg.maxReplyChars = Math.round(v); });
  num('chat.cooldown_seconds', 0, 60, v => { cfg.cooldown = v; });
  num('chat.history_turns', 1, 50, v => { cfg.historyTurns = Math.round(v); });
  num('defaults.temperature', 0, 2, v => { cfg.temperature = v; });
  num('defaults.max_tokens', 100, 4000, v => { cfg.maxTokens = Math.round(v); });
  if (typeof o['chat.group_model'] === 'string') cfg.groupModel = o['chat.group_model'].trim();
  // 群内协作：对端机器人白名单与仲裁参数（控制台「协作」页写入）
  if (o.collab && typeof o.collab === 'object') cfg.collab = o.collab;
  // 候选链可被覆盖层整段替换：["local:mutsumi-14b", "api:qwen/qwen-plus"]
  if (Array.isArray(o['models.chat.chain'])) cfg.chatChain = Models.parseChainList(o['models.chat.chain']);
  if (Array.isArray(o['models.group.chain'])) cfg.groupChain = Models.parseChainList(o['models.group.chain']);
  // 切换本地/云端模型：写在这里，config.yaml 不动
  if (typeof o['defaults.model'] === 'string') {
    const m = o['defaults.model'].trim();
    if (/^[a-z0-9_.-]+\/\S+$/i.test(m)) cfg.model = m;
  }
}

// 配置热加载：config.yaml 或覆盖层一改，下一条消息就生效
let cfgStamp = '';
function currentCfgStamp() {
  return [CFG_PATH, path.join(BASE, 'panel-data', 'overrides.json')]
    .map(f => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } })
    .join(':');
}
cfgStamp = currentCfgStamp();
function maybeReloadCfg() {
  const stamp = currentCfgStamp();
  if (stamp === cfgStamp) return;
  cfgStamp = stamp;
  try {
    const oldModel = CFG.model;
    const oldGroup = CFG.groupModel;
    CFG = readCfg();
    defaultModel = CFG.model.replace(/^[^/]+\//, '');
    const changed = oldModel !== CFG.model || oldGroup !== CFG.groupModel;
    log('配置已热加载' + (changed
      ? `：模型 ${CFG.model} / 群聊 ${CFG.groupModel || '同默认'}`
      : '（覆盖层或参数已更新）') + ` ｜ maxReplyChars=${CFG.maxReplyChars} cooldown=${CFG.cooldown} 温度=${CFG.temperature}`);
  } catch (e) { log('配置热加载失败: ' + e.message); }
}

// ---------------- 用量统计（按模型 / token） ----------------
const USAGE_FILE = path.join(BASE, 'panel-data', 'stats', 'usage.json');
const USAGE = { byModel: {}, total: { n: 0, in: 0, out: 0 } };
try { const u = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8')); if (u && u.byModel) { USAGE.byModel = u.byModel; if (u.total) USAGE.total = u.total; } } catch (e) {}
let usageTimer = null;
function saveUsage() {
  try {
    fs.mkdirSync(path.dirname(USAGE_FILE), { recursive: true });
    fs.writeFileSync(USAGE_FILE, JSON.stringify(USAGE, null, 1), 'utf8');
  } catch (e) {}
}
let LAST_USAGE = null;
function bumpUsage(model, usage) {
  const k = String(model || '?');
  const cur = USAGE.byModel[k] || (USAGE.byModel[k] = { n: 0, in: 0, out: 0 });
  cur.n += 1;
  USAGE.total.n += 1;
  if (usage) {
    const i = Number(usage.prompt_tokens) || 0;
    const o = Number(usage.completion_tokens) || 0;
    cur.in += i; cur.out += o;
    USAGE.total.in += i; USAGE.total.out += o;
  }
  if (!usageTimer) usageTimer = setTimeout(() => { usageTimer = null; saveUsage(); }, 3000);
}

let CFG = readCfg();

// ---------------- 运行指标（供控制台展示）----------------
const METRICS = {
  msgs: 0, errors: 0, modelCalls: 0, modelMs: 0,
  lat: { model: [], weather: [], search: [] },
  msgTimes: [], pluginHits: {},
};
let panelStore = null;
try { panelStore = require(path.join(KNOW_DIR, 'panel-store.js')); } catch (e) { /* 没装面板也能跑 */ }
function bumpStat(kind, n = 1) { try { if (panelStore) panelStore.bump(kind, n); } catch (e) {} }

// 兜底：任何未捕获异常 / 未处理的 Promise 拒绝都记日志，进程继续活着
process.on('uncaughtException', e => log('未捕获异常: ' + ((e && e.stack) || e)));
process.on('unhandledRejection', e => log('未处理的 Promise 拒绝: ' + ((e && e.stack) || e)));
let defaultModel = CFG.model.replace(/^[^/]+\//, '');   // 去掉 ollama/ 前缀

// ---------- 云端 API 支持（OpenAI 兼容接口） ----------
const PROVIDER_BASE = {
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  siliconflow: 'https://api.siliconflow.cn/v1',
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  moonshot: 'https://api.moonshot.cn/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  anthropic: 'https://api.anthropic.com/v1',
};

function pickProviderBlock(txt, name) {
  // 面板里填的覆盖层优先（panel-data/providers.json），其次 config.yaml
  const ov = readProviderOverlay()[name];
  if (ov && (ov.key || ov.base)) return { key: ov.key || '', base: ov.base || '' };
  const re = new RegExp('\\n  ' + name + ':\\s*\\r?\\n((?:    .*\\r?\\n)+)');
  const m = txt.match(re);
  if (!m) return {};
  const blk = m[1];
  const key = (blk.match(/api_key:\s*"([^"]*)"/) || [, ''])[1];
  const base = (blk.match(/base_url:\s*"([^"]*)"/) || [, ''])[1];
  return { key, base };
}

// 把 defaults.model 拆成 { provider, model, baseUrl, apiKey }
const PROVIDER_OVERLAY = path.join(BASE, 'panel-data', 'providers.json');
let _provCache = { at: 0, data: {} };
function readProviderOverlay() {
  try {
    const st = fs.statSync(PROVIDER_OVERLAY);
    if (_provCache.at === st.mtimeMs) return _provCache.data;
    const data = JSON.parse(fs.readFileSync(PROVIDER_OVERLAY, 'utf8')) || {};
    _provCache = { at: st.mtimeMs, data };
    return data;
  } catch (e) { return {}; }
}
function writeProviderOverlay(obj) {
  fs.mkdirSync(path.dirname(PROVIDER_OVERLAY), { recursive: true });
  fs.writeFileSync(PROVIDER_OVERLAY, JSON.stringify(obj, null, 2), 'utf8');
  _provCache = { at: 0, data: {} };
}

// 面板用：提供方目录（主流服务商与其常用模型）
const PROVIDER_CATALOG = {
  ollama: {
    label: '本地 Ollama', base: 'http://127.0.0.1:11434/v1', local: true,
    models: [], note: '免费、离线；显存装得下的最大模型就是上限',
  },
  qwen: {
    label: '阿里云百炼（通义千问）', base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen-flash', 'qwen-turbo', 'qwen-plus-character'],
    note: '国内直连、响应快，qwen-plus 性价比最好',
  },
  deepseek: {
    label: 'DeepSeek', base: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    note: '便宜，中文强；reasoner 会先吐思考过程',
  },
  moonshot: {
    label: 'Moonshot（Kimi）', base: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'kimi-k2-0711-preview'],
    note: '长上下文友好',
  },
  zhipu: {
    label: '智谱 GLM', base: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-plus', 'glm-4-air', 'glm-4-flash'],
    note: 'glm-4-flash 有免费额度',
  },
  siliconflow: {
    label: '硅基流动 SiliconFlow', base: 'https://api.siliconflow.cn/v1',
    models: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3', 'THUDM/glm-4-9b-chat'],
    note: '模型很多，部分免费',
  },
  openrouter: {
    label: 'OpenRouter', base: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet', 'google/gemini-2.0-flash-001'],
    note: '一个 Key 调各家模型（含 Claude）',
  },
  openai: {
    label: 'OpenAI', base: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    note: '国内需代理',
  },
  google: {
    label: 'Google Gemini', base: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    note: '官方 OpenAI 兼容接口；新模型（如 gemini-3/4 系列）在右侧手动输入模型名即可',
  },
};

// ---------- 模型候选链（config.yaml → models.chat.chain / models.group.chain） ----------
// 写法：chain: ["local:mutsumi-14b", "local:mutsumi-9b", "api:qwen/qwen-plus"]
function parseYamlChain(txt, section) {
  const i = String(txt || '').indexOf('\nmodels:');
  if (i < 0) return [];
  const sec = txt.slice(i);
  const re = new RegExp('\\n\\s{2}' + section + ':[\\s\\S]{0,400}?chain:\\s*\\[([^\\]]*)\\]');
  const m = sec.match(re);
  return m ? Models.parseChainList(m[1]) : [];
}

function resolveModel(modelStr) {
  let s = String(modelStr || '').trim();
  const cfgProvider = (String(CFG.model || '').match(/^([^/]+)\//) || [, ''])[1];
  const ovAll = readProviderOverlay();
  // 调用层会去掉 provider 前缀，这里按配置补回来
  const known = id => PROVIDER_BASE[id] || (ovAll[id] && ovAll[id].base);
  if (cfgProvider && known(cfgProvider) && !s.startsWith(cfgProvider + '/')) s = cfgProvider + '/' + s;
  const i = s.indexOf('/');
  const provider = i > 0 ? s.slice(0, i) : 'ollama';
  const name = i > 0 ? s.slice(i + 1) : s;
  const ov = ovAll[provider] || {};
  const base = ov.base || PROVIDER_BASE[provider] || '';
  if (provider === 'ollama') {
    return { provider: 'ollama', model: name, baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', local: true };
  }
  // 没注册过的前缀当作本地模型全名（ Ollama 模型名里可以带 / ）
  const knownProvider = !!PROVIDER_BASE[provider] || !!ovAll[provider];
  if (!knownProvider) {
    return { provider: 'ollama', model: s, baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', local: true };
  }
  if (!base) {
    const err = new Error('未配置服务商 ' + provider + ' 的 base_url（面板 → API 服务）');
    err.code = 'PROVIDER_MISCONFIG';
    throw err;
  }
  let txt = '';
  try { txt = fs.readFileSync(CFG_PATH, 'utf8'); } catch {}
  const blk = pickProviderBlock(txt, provider);
  return {
    provider,
    model: name,
    baseUrl: (blk.base || base).replace(/\/+$/, ''),
    apiKey: ov.key || blk.key || '',
    local: false,
  };
}

// 小模型（如 mutsumi-9b）实测：事实题准，但格式散（单段、动作堆叠、爱加引号、吐 JSON）。
// 这段规则只在「本次用的不是默认模型」时追加，不动 14B 的提示词。
const SMALL_MODEL_RULES = [
  '【格式硬要求（这段只给你自己看，绝对不要抄进回复、不要提这些要求）】',
  '- 分 2~4 段，段与段之间空一行，不要一整段写完。',
  '- 总长度 80~150 字，不要短于 60 字。',
  '- 全篇至少两处括号动作；动作单独成段，夹在两句台词之间，不要堆在句首，也不要只剩动作当结尾。',
  '- 一律不加引号：双引号、单引号、「」都不用，台词直接写。',
  '- 不输出代码块、JSON、列表、编号；被要求这些时，用一句角色台词拒掉。',
  '- 女性角色（祥子、初华、海铃、若麦等）一律用「她」，不要用「他」。',
  '- 不要重复同一句话。',
].join('\n');

// ---------------- 知识模块 ----------------
const DEFAULT_MAP = [
  // 世界/关系/易混：泛指邦邦或问到跨团关系时加载
  { file: 'bangdream-world.md', keys: ['bangdream','邦邦','邦多利','crychic','女子乐队','live house','livehouse'], also: ['relations.md'] },
  { file: 'relations.md', keys: ['关系','姐姐','妹妹','双胞胎','青梅竹马','同班','同学','亲戚','亲属','谁和谁','什么关系','是一家人','明日香','户山明日香','小明'], also: ['bangdream-world.md'] },
  { file: 'bands/popipa.md',    keys: ['poppin','香澄','有咲','里美','多惠','沙绫','明日香'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/afterglow.md', keys: ['afterglow','美竹兰','摩卡','绯玛丽','宇田川巴','羽泽鸫'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/pastel.md',    keys: ['pastel','丸山彩','日菜','千圣','麻弥','伊芙'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/roselia.md',   keys: ['roselia','友希那','纱夜','莉莎','宇田川亚子','燐子'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/hhw.md',       keys: ['hello happy','弦卷心','濑田薰','育美','花音','美咲','米歇尔'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/morfonica.md', keys: ['morfonica','仓田真白','透子','七深','筑紫','瑠唯'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/ras.md',       keys: ['raise a suilen','ras','layer','masking','pareo','chu2','lock','和奏瑞依','佐藤益木','鳰原令王那','珠手知由','朝日六花'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/mygo.md',      keys: ['mygo','高松灯','爱音','乐奈','爽世','立希'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/mujica.md',    keys: ['mujica','祥子','若叶睦','初华','海铃','若麦','喵梦','mortis','doloris','timoris','amoris','oblivionis'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/mewtype.md',   keys: ['梦限大','mewtype','阿拉蕾','野乃花','峰月律','藤都子','千石由乃'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/millsage.md',  keys: ['millsage','汐见萤','伊泽枣','琴平凪','滨崎茉幌','和泉朋花'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'bands/dumbrock.md',  keys: ['dumb rock','须贺蕾叶','马桥心玖','矢蓬咲','梅里千樱梨','四宫宁月','蓬咲','心玖','蕾叶','宁月'], also: ['bangdream-world.md', 'relations.md'] },
  { file: 'kon.md',    keys: ['轻音','k-on','樱丘','平泽唯','秋山澪','田井中律','琴吹紬','中野梓','轻音部'] },
  { file: 'bocchi.md', keys: ['孤独摇滚','bocchi','结束乐队','后藤一里','伊地知虹夏','山田凉','喜多郁代','starry','下北泽'] },
  { file: 'gbc.md',    keys: ['哭泣少女','girls band cry','gbc','井芹仁菜','河原木桃香','安和昴','海老塚智','露帕','川崎'] }
];
function loadMap() {
  const p = path.join(KNOW_DIR, '_map.json');
  try {
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) { log('_map.json 解析失败，用内置映射'); }
  return DEFAULT_MAP;
}
// 安装器写入的作品开关：_enabled.json = { franchises: ['bangdream','kon','bocchi','gbc'] }
let ENABLED = null;
try {
  const p = path.join(KNOW_DIR, '_enabled.json');
  if (fs.existsSync(p)) {
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (Array.isArray(j.franchises)) ENABLED = j.franchises;
  }
} catch (e) {}

function franchiseOf(file) {
  if (file === 'bangdream-world.md' || file === 'bangdream-mini.md' || file === 'kon.md' ||
      file === 'bocchi.md' || file === 'gbc.md') {
    return file.replace('.md', '').replace('bangdream-world', 'bangdream').replace('bangdream-mini', 'bangdream');
  }
  if (file.startsWith('bands/')) return 'bangdream';
  return null;
}

function isEnabled(file) {
  if (!ENABLED) return true;
  const f = franchiseOf(file);
  return f === null || ENABLED.includes(f);
}

const MODULES = loadMap().filter(m => isEnabled(m.file));

// ---------------- 语义检索 ----------------
const semantic = require(path.join(KNOW_DIR, 'semantic.js'));

// ---------------- 插件运行开关（面板可热启停） ----------------
let pluginStateCache = { mtime: -1, map: {} };
function pluginOn(file) {
  const id = file.replace(/\.js$/, '');
  try {
    const st = fs.statSync(path.join(BASE, 'panel-data', 'plugin-state.json'));
    if (st.mtimeMs !== pluginStateCache.mtime) {
      pluginStateCache = { mtime: st.mtimeMs, map: JSON.parse(fs.readFileSync(path.join(BASE, 'panel-data', 'plugin-state.json'), 'utf8')) || {} };
    }
  } catch (e) { /* 没这个文件就用插件自己 json */ }
  if (Object.prototype.hasOwnProperty.call(pluginStateCache.map, id)) return !!pluginStateCache.map[id];
  try {
    const j = JSON.parse(fs.readFileSync(path.join(BASE, 'plugins', id + '.json'), 'utf8'));
    return j.enable !== false;
  } catch (e) { return true; }
}

// ---------------- 插件加载（plugins\*.js，每个导出 handle） ----------------
const plugins = [];
try {
  const dir = path.join(BASE, 'plugins');
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.js')) continue;
      try {
        const mod = require(path.join(dir, f));
        if (mod && typeof mod.handle === 'function') {
          const id = f.replace(/\.js$/, '');
          plugins.push({ name: f, id, label: (mod.meta && mod.meta.name) || id, mod });
        }
      } catch (e) { log(`插件 ${f} 加载失败: ${e.message}`); }
    }
    log('已加载插件: ' + (plugins.map(p => p.name).join(', ') || '无'));
  }
} catch (e) { log('插件目录读取失败: ' + e.message); }
const SEMANTIC_ON = !/^(0|off|false)$/i.test(process.env.GW_SEMANTIC || 'on');
const SEM_TOP = Number(process.env.GW_SEM_TOP || 2);
const SEM_TH = Number(process.env.GW_SEM_TH || 0.48);
const MAX_EXTRA_CHARS = Number(process.env.GW_MAX_EXTRA || 2200);

// 关键词命中 + 语义命中取并集，按总字数上限裁剪
async function resolveModules(text) {
  const kw = pickModules(text).filter(isEnabled);   // 关键词（精确）
  let sem = [];
  // 只在关键词没命中时才走语义：避免频繁换模型（12GB 显存装不下两个）
  if (SEMANTIC_ON && kw.length === 0) {
    try {
      const r = await semantic.search(text, { topN: SEM_TOP, threshold: SEM_TH });
      sem = r.map(x => x.file);
    } catch (e) { log('语义检索失败，只用关键词: ' + e.message); }
  }
  const files = [];
  let chars = 0;
  const push = f => {
    if (files.includes(f)) return;
    const len = loadFile(f).length;
    if (chars + len > MAX_EXTRA_CHARS) return;
    files.push(f); chars += len;
  };
  kw.forEach(push);      // 关键词优先
  sem.forEach(push);     // 再用语义补

  const semInfo = sem.length ? sem.join(',') : '无';
  log(`模块解析：关键词=[${kw.join(',') || '无'}] 语义=[${semInfo}] 采用=[${files.join(',') || '无'}] 附加=${chars}字`);
  return files;
}

const cache = new Map();
function loadFile(name) {
  if (cache.has(name)) return cache.get(name);
  let txt = '';
  try {
    const p = path.join(KNOW_DIR, name);
    if (fs.existsSync(p)) txt = fs.readFileSync(p, 'utf8').trim();
  } catch (e) {}
  cache.set(name, txt);
  return txt;
}

// 返回需要加载的文件名数组（自动展开 also）
function pickModules(text) {
  const low = text.toLowerCase();
  const files = [];
  for (const m of MODULES) {
    if (!m.keys.some(k => low.includes(String(k).toLowerCase()))) continue;
    if (!files.includes(m.file)) files.push(m.file);
    for (const extra of (m.also || [])) {
      if (!files.includes(extra)) files.push(extra);
    }
  }
  return files;
}

// 判断两条回复是否高度重复（字符集 Jaccard）
function similarText(a, b) {
  if (!a || !b) return 0;
  const sa = new Set(String(a).replace(/\s/g, ''));
  const sb = new Set(String(b).replace(/\s/g, ''));
  let inter = 0;
  for (const c of sa) if (sb.has(c)) inter++;
  const uni = sa.size + sb.size - inter;
  return uni ? inter / uni : 0;
}

// 输出清洗在 knowledge/text-clean.js
const { sanitize, polish } = require(path.join(BASE, 'knowledge', 'text-clean.js'));

// 统一出口：先剔自评，再做格式兜底（引号、单段、动作堆叠、代码块）
function finalizeReply(t, ctx) {
  const s = sanitize(t || '');
  if (!CFG.replyPolish) return s;
  return polish(s, { fallback: CFG.errorReply, context: ctx || '' });
}

// ---------------- 会话 ----------------
const sessions = new Map();     // key -> { msgs:[], lastReply:0, model:null }

// 长期记忆块：从 config.yaml 的 [[AUTO_MEMORY_START]]…[[AUTO_MEMORY_END]] 里取
// （ingest-memory.ps1 就是写在这里），按 mtime 缓存，避免每条消息都读文件
let memCache = { mtime: 0, text: '', body: '' };
function loadMemoryBlock() {
  try {
    const st = fs.statSync(CFG_PATH);
    if (st.mtimeMs === memCache.mtime) return memCache;
    const txt = fs.readFileSync(CFG_PATH, 'utf8');
    const m = txt.match(/\[\[AUTO_MEMORY_START\]\]([\s\S]*?)\[\[AUTO_MEMORY_END\]\]/);
    let body = m ? m[1] : '';
    body = body.split('\n').map(l => l.replace(/^\s{2,}/, '').trimEnd()).join('\n');
    body = body.replace(/\n{3,}/g, '\n\n').trim();
    const text = body
      ? '【你记得的事（长期记忆 · 共 ' + body.replace(/\s/g, '').length + ' 字）】\n'
        + '下面是你（若叶睦）和对方之间真实发生过的事。\n'
        + '读的时候一律当成你自己的经历，用第一人称回想：里面提到的「他」「对方」就是正在跟你说话的人，\n'
        + '「若叶睦/睦」就是你自己。绝不要把这些当成别人的故事去打听、求证或复述。\n'
        + '被直接问到过去的事时，按这里回答，不要回避；对方没提的往事，不要自己翻出来追问。\n\n' + body
      : '';
    memCache = { mtime: st.mtimeMs, text, body };
    return memCache;
  } catch (e) {
    return memCache;
  }
}

// 从记忆里挑出和当前消息最相关的几条（字符二元组重叠打分，不依赖向量）
function memoryHighlights(body, text, maxChars = 260) {
  const lines = String(body || '').split('\n').filter(l => l.trim().startsWith('- '));
  if (!lines.length) return '';
  const q = String(text || '');
  const score = (l) => {
    let s = 0;
    for (let i = 0; i < q.length - 1; i++) {
      const bg = q.slice(i, i + 2);
      if (bg.trim().length === 2 && l.includes(bg)) s += 2;
    }
    return s;
  };
  const ranked = lines.map(l => ({ l, s: score(l) }))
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

// 按字符预算裁剪历史：中文约 1 字 ≈ 1 token，给输出和 system 留够余量
function pickHistory(msgs, turns, systemLen) {
  const cap = Math.max(2, (turns || 3) * 2);
  const budget = Math.max(400, 8192 - (CFG.maxTokens || 500) - 200 - systemLen);
  const out = [];
  let used = 0;
  for (let i = msgs.length - 1; i >= 0 && out.length < cap; i--) {
    const len = String(msgs[i].content || '').length;
    if (out.length >= 2 && used + len > budget) break;   // 至少保留最近一组问答
    out.unshift(msgs[i]);
    used += len;
  }
  return { msgs: out, used };
}
let running = 0;

function keyOf(ev) {
  return ev.message_type === 'group' ? `g:${ev.group_id}:${ev.user_id}` : `p:${ev.user_id}`;
}
function getSession(k) {
  if (!sessions.has(k)) sessions.set(k, { msgs: [], lastReply: 0, model: null });
  return sessions.get(k);
}

function extractText(ev) {
  if (Array.isArray(ev.message)) {
    const t = ev.message.map(s => {
      if (s.type === 'text') return (s.data && s.data.text) || '';
      if (s.type === 'at') return '';
      if (s.type === 'image') return '[图片]';
      return '';
    }).join('').trim();
    return t;
  }
  return String(ev.raw_message || '').trim();
}

function splitText(text, limit) {
  if (!limit || text.length <= limit) return [text];
  const out = [];
  let rest = text;
  while (rest.length > limit) {
    let cut = -1;
    for (const ch of ['\n', '。', '！', '？', '，', ' ']) {
      const idx = rest.lastIndexOf(ch, limit);
      if (idx > limit / 2) { cut = idx + 1; break; }
    }
    if (cut < 0) cut = limit;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

// ---------------- Ollama ----------------
// 12 GB 显存装不下两个模型，而 Ollama 不会主动预占：
// 14B 占着显存时，9B 的请求会一直排队，直到 14B 的 keep_alive 到期（可能好几分钟）。
// 所以调用前主动把「不是本次要用的」对话模型卸掉（keep_alive 0），用几秒的重加载换不卡住。
const baseName = (s) => String(s || '').replace(/:latest$/, '').trim();
const EMBEDDING_RE = /(bge|nomic|embed)/i;

async function unloadOtherModels(model) {
  if (process.env.GW_MODEL_SWAP === 'off') return;
  if (typeof fetch !== 'function') return;
  try {
    const r = await fetch('http://127.0.0.1:11434/api/ps');
    if (!r.ok) return;
    const j = await r.json();
    for (const m of (j.models || [])) {
      const name = m.name || m.model || '';
      if (!name) continue;
      if (baseName(name) === baseName(model)) continue;
      if (EMBEDDING_RE.test(name)) continue;      // 向量模型很小，留着给语义检索用
      try {
        await fetch('http://127.0.0.1:11434/api/generate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: name, keep_alive: 0 }),
        });
        log(`换模型：先卸载 ${name}`);
      } catch (e) { /* 忽略 */ }
    }
  } catch (e) { /* 老版本 ollama 没有 /api/ps，跳过 */ }
}

function callModelRaw(model, system, messages, maxTokens) {
  return new Promise((resolve, reject) => {
    const mm = resolveModel(model);
    // Kimi K 系列只允许 temperature=1，传 0.55 会被直接拒绝
    const isKimiK = mm.provider === 'moonshot' && /^kimi-k/i.test(String(mm.model || ''));
    const temperature = isKimiK ? 1 : CFG.temperature;
    const body = JSON.stringify({
      model: mm.model, messages: [{ role: 'system', content: system }, ...messages],
      stream: false, max_tokens: maxTokens || CFG.maxTokens, temperature
    });
    const isHttps = mm.baseUrl.startsWith('https://');
    let u;
    try { u = new URL(mm.baseUrl + '/chat/completions'); } catch (e) { return reject(new Error('接口地址不对: ' + mm.baseUrl)); }
    const mod = isHttps ? require('https') : http;
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
    };
    if (mm.apiKey) headers['Authorization'] = 'Bearer ' + mm.apiKey;
    if (mm.provider === 'openrouter') { headers['HTTP-Referer'] = 'https://localhost'; headers['X-Title'] = 'Mutsumi'; }

    const req = mod.request({
      hostname: u.hostname, port: u.port || (isHttps ? 443 : 80),
      path: u.pathname + (u.search || ''), method: 'POST', headers,
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(data);
          const m = j.choices && j.choices[0] && j.choices[0].message;
          const httpErr = (msg) => { const e = new Error(msg); e.status = res.statusCode; return e; };
          if (j.error) return reject(httpErr(mm.provider + ': ' + (j.error.message || JSON.stringify(j.error).slice(0, 120))));
          if (!m) return reject(httpErr(mm.provider + ' HTTP ' + res.statusCode + ': ' + (j.message || data.slice(0, 120))));
          LAST_USAGE = j.usage || null;
          resolve(((m && m.content) || '').trim());
        } catch (e) { reject(new Error('返回解析失败: ' + data.slice(0, 120))); }
      });
    });
    req.on('error', e => reject(e));
    req.setTimeout(CFG.timeout * 1000, () => req.destroy(new Error('超时')));
    req.write(body);
    req.end();
  });
}

// 对外入口：本地模型才需腾显存；失败按错误类型换下一个候选
async function refreshLocalModels(force) {
  if (!force && Date.now() - localModelsAt < 30000) return LOCAL_MODELS;
  try {
    const list = await listModels();
    LOCAL_MODELS = (list || []).map(Models.normalizeName);
    localModelsAt = Date.now();
  } catch (e) { /* 保留旧值 */ }
  return LOCAL_MODELS;
}

function providerConfigured(id) {
  try {
    const ovAll = readProviderOverlay() || {};
    const ov = ovAll[id] || {};
    const base = ov.base || PROVIDER_BASE[id] || '';
    let key = ov.key || ov.api_key || '';
    if (!key) {
      let txt = '';
      try { txt = fs.readFileSync(CFG_PATH, 'utf8'); } catch (e) {}
      const blk = pickProviderBlock(txt, id);
      key = (blk && blk.key) || '';
    }
    return !!(base && key);
  } catch (e) { return false; }
}

function chainCandidates() {
  const chain = [].concat(CFG.chatChain || [], CFG.groupChain || []);
  return Models.buildCandidates(chain, { localSet: new Set(LOCAL_MODELS), providerConfigured });
}

async function modelCandidates(primary) {
  await refreshLocalModels(false);
  const out = [];
  const push = (m) => {
    const n = String(m || '').trim();
    if (!n) return;
    if ((UNAVAILABLE.get(n) || 0) > Date.now()) return;
    if (!out.includes(n)) out.push(n);
  };
  if (primary) push(primary);
  push(STICKY.get('chat'));
  chainCandidates().forEach(push);
  if (!out.length && primary) out.push(primary);
  return out;
}

async function callModel(model, system, messages, maxTokens) {
  const cands = await modelCandidates(model);
  let lastErr = null;
  for (const m of cands) {
    let mm;
    try { mm = resolveModel(m); } catch (e) { lastErr = e; continue; }
    if (mm.local) await unloadOtherModels(m);
    LAST_USAGE = null;
    const run = async () => {
      const out = await callModelRaw(m, system, messages, maxTokens);
      try { bumpUsage(mm.provider + '/' + mm.model, LAST_USAGE); } catch (e) {}
      STICKY.set('chat', m);
      return out;
    };
    try {
      const out = await run();
      if (m !== model) log('模型切换：' + model + ' → ' + m + '（上一个不可用）');
      return out;
    } catch (e) {
      lastErr = e;
      const c = Models.classifyError(e);
      log('模型 ' + m + ' 失败（' + c.kind + '）：' + String(e.message || e).slice(0, 100));
      if (c.disable) UNAVAILABLE.set(m, Date.now() + 24 * 3600 * 1000);
      else if (c.cooldownMs) UNAVAILABLE.set(m, Date.now() + c.cooldownMs);
      if (c.retry) {
        try { return await run(); }
        catch (e2) { lastErr = e2; log('重试仍失败：' + String(e2.message || e2).slice(0, 80)); }
      }
    }
  }
  throw lastErr || new Error('没有可用模型：本地没有对话模型，且未配置可用的 API');
}

function listModels() {
  return new Promise(resolve => {
    http.get('http://127.0.0.1:11434/api/tags', res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve((JSON.parse(d).models || []).map(m => m.name)); }
        catch (e) { resolve([]); }
      });
    }).on('error', () => resolve([]));
  });
}

// ---------------- 发送 ----------------
const conns = new Set();
function sendAction(ws, action, params) {
  return new Promise(resolve => {
    const echo = 'gw-' + Date.now() + '-' + Math.floor(Math.random() * 1000);
    const onMsg = raw => {
      try {
        const m = JSON.parse(raw.toString());
        if (m.echo === echo) { ws.off('message', onMsg); resolve(true); }
      } catch (e) {}
    };
    ws.on('message', onMsg);
    try { ws.send(JSON.stringify({ action, params, echo })); }
    catch (e) { try { ws.off('message', onMsg); } catch (e2) {} resolve(false); return; }
    setTimeout(() => { ws.off('message', onMsg); resolve(false); }, 5000);
  });
}

// 需要回包的调用（取好友/群列表、登录信息这类）
function callAction(ws, action, params, timeoutMs = 8000) {
  return new Promise(resolve => {
    const echo = 'call-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
    let settled = false;
    const onMsg = raw => {
      try {
        const m = JSON.parse(raw.toString());
        if (m.echo !== echo) return;
        done(m);
      } catch (e) {}
    };
    const done = v => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.off('message', onMsg); } catch (e) {}
      resolve(v);
    };
    const timer = setTimeout(() => done({ status: 'failed', retcode: -1, message: 'NapCat 超过 ' + timeoutMs + 'ms 没回应' }), timeoutMs);
    ws.on('message', onMsg);
    try { ws.send(JSON.stringify({ action, params, echo })); }
    catch (e) { done({ status: 'failed', retcode: -1, message: '发送失败: ' + e.message }); }
  });
}

// ---------------- 戳一戳 -------------
let friendCache = null, friendAt = 0;
// 主人 QQ：控制台「互动」页可改，5 秒缓存热读，不用重启
let mainQQCache = { at: 0, qq: '' };
function getMainQQ() {
  if (process.env.QQBOT_MAIN_QQ) return String(process.env.QQBOT_MAIN_QQ).replace(/\D/g, '');
  if (Date.now() - mainQQCache.at < 5000) return mainQQCache.qq;
  let qq = '';
  try { qq = String(fs.readFileSync(path.join(BASE, 'main-qq.txt'), 'utf8')).replace(/\D/g, ''); } catch (e) {}
  mainQQCache = { at: Date.now(), qq };
  return qq;
}

// 主人称呼：控制台「互动」页可改（persona.json / main-name.txt），5 秒热读
let masterNameCache = { at: 0, v: '' };
function getMasterName() {
  if (Date.now() - masterNameCache.at < 5000) return masterNameCache.v;
  let v = '';
  try {
    const j = JSON.parse(fs.readFileSync(path.join(BASE, 'panel-data', 'persona.json'), 'utf8'));
    v = String(j.name || '').trim();
  } catch (e) {}
  if (!v) {
    try { v = String(fs.readFileSync(path.join(BASE, 'main-name.txt'), 'utf8')).trim(); } catch (e) {}
  }
  masterNameCache = { at: Date.now(), v };
  return v;
}

// 天气图卡开关：控制台天气页可关，5 秒热读；overrides 里 weather.card === false 就关
let wxCardCache = { at: 0, on: true };
function weatherCardOn() {
  if (process.env.MUTSUMI_WEATHER_CARD === 'off') return false;
  if (Date.now() - wxCardCache.at < 5000) return wxCardCache.on;
  let on = true;
  try {
    const ov = JSON.parse(fs.readFileSync(path.join(BASE, 'panel-data', 'overrides.json'), 'utf8'));
    if (ov && ov['weather.card'] === false) on = false;
  } catch (e) {}
  wxCardCache = { at: Date.now(), on };
  return on;
}

// 群聊主动回复：控制台可对指定群开启（overrides.chat.active_groups），5 秒热读
let agCache = { at: 0, val: { enabled: false, groups: [], cooldown: 20 } };
function activeGroupsOn() {
  if (Date.now() - agCache.at < 5000) return agCache.val;
  const val = { enabled: false, groups: [], cooldown: 20 };
  try {
    const ov = JSON.parse(fs.readFileSync(path.join(BASE, 'panel-data', 'overrides.json'), 'utf8'));
    const g = ov && ov['chat.active_groups'];
    if (g && typeof g === 'object') {
      val.enabled = !!g.enabled;
      val.groups = Array.isArray(g.groups) ? g.groups.map(String).filter(Boolean).slice(0, 200) : [];
      const cd = Number(g.cooldown);
      val.cooldown = isFinite(cd) && cd >= 0 && cd <= 3600 ? cd : 20;
    }
  } catch (e) {}
  agCache = { at: Date.now(), val };
  return val;
}

async function isFriendQQ(ws, uid) {
  if (!friendCache || Date.now() - friendAt > 10 * 60 * 1000) {
    try {
      const r = await callAction(ws, 'get_friend_list', {});
      const list = Array.isArray(r) ? r : ((r && (r.data || r.friends)) || []);
      if (list && list.length) {
        friendCache = new Set(list.map((x) => String(x.user_id || x.uin || '')));
        friendAt = Date.now();
      } else {
        // 空列表/接口未就绪：不缓存，下次戳再问一次（否则会把所有好友误判成陌生人）
        friendCache = new Set();
        friendAt = 0;
      }
    } catch (e) { friendCache = friendCache || new Set(); }
  }
  return friendCache.has(String(uid));
}

function pushLat(kind, ms) {
  const a = METRICS.lat[kind] || (METRICS.lat[kind] = []);
  a.push(Math.round(ms));
  if (a.length > 200) a.splice(0, a.length - 200);
}
function p95(arr) {
  if (!arr || !arr.length) return 0;
  const a = arr.slice().sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.max(0, Math.ceil(a.length * 0.95) - 1))];
}

const pokeCooldown = new Map();


async function handlePoke(ws, ev) {
  try {
    const cfg = Poke.load();
    if (!cfg.enable) return;
    if (String(ev.target_id || '') !== String(ev.self_id || '')) return;   // 戳的不是我
    const uid = String(ev.user_id || '');
    if (!uid) return;

    const last = pokeCooldown.get(uid) || 0;
    if (Date.now() - last < (cfg.cooldownSec || 0) * 1000) return;
    pokeCooldown.set(uid, Date.now());

    const isGroup = Boolean(ev.group_id);
    const ownerQ = getMainQQ();
    const cat = (ownerQ && uid === ownerQ) ? 'master' : ((await isFriendQQ(ws, uid)) ? 'friend' : 'stranger');

    // 先戳回去
    if (cfg.pokeBack) {
      const params = isGroup ? { group_id: ev.group_id, user_id: uid } : { user_id: uid };
      const ok = await sendAction(ws, isGroup ? 'group_poke' : 'friend_poke', params);
      if (!ok) await sendAction(ws, 'send_poke', params);
    }

    const text = Poke.pick(cat);
    Poke.bump(cat);
    if (text) {
      const params = isGroup
        ? { group_id: ev.group_id, message: [{ type: 'text', data: { text } }] }
        : { user_id: uid, message: [{ type: 'text', data: { text } }] };
      await sendAction(ws, isGroup ? 'send_group_msg' : 'send_private_msg', params);
    }
    log(`戳一戳：${uid}（${cat}）→ ${text}`);
  } catch (e) { log('戳一戳处理失败: ' + e.message); }
}

// 把最新一条消息写到面板，供桌宠轮询显示气泡（限流 4 秒）
// 群名 / 昵称会通过 NapCat 接口查（缓存 10 分钟），查不到就退回号码
let lastPetFeed = 0;
const nameCache = new Map();

async function whoName(ws, ev) {
  const isGroup = ev.message_type === 'group';
  const key = isGroup ? ('g:' + (ev.group_id || '')) : ('u:' + (ev.user_id || ''));
  if (nameCache.has(key)) return nameCache.get(key);
  let name = '';
  try {
    if (isGroup) {
      const r = await callAction(ws, 'get_group_info', { group_id: Number(ev.group_id) }, 4000);
      const d = (r && r.data) || {};
      name = String(d.group_name || '').trim();
    } else {
      const r = await callAction(ws, 'get_stranger_info', { user_id: Number(ev.user_id) }, 4000);
      const d = (r && r.data) || {};
      name = String(d.nickname || d.card || '').trim();
    }
  } catch (e) {}
  if (name) nameCache.set(key, name);
  return name;
}

async function feedPet(ws, ev, text) {
  try {
    const now = Date.now();
    if (now - lastPetFeed < 4000) return;
    const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!t) return;
    lastPetFeed = now;

    const isGroup = ev.message_type === 'group';
    const name = await whoName(ws, ev);
    const from = isGroup
      ? (name || ('群 ' + (ev.group_id || '')))
      : (name || String(ev.user_id || '私聊'));

    const rec = { t: now, from, text: t, type: ev.message_type };
    fs.mkdirSync(path.join(BASE, 'panel-data'), { recursive: true });
    fs.writeFileSync(path.join(BASE, 'panel-data', 'pet-feed.json'), JSON.stringify(rec), 'utf8');
  } catch (e) {}
}

async function reply(ws, ev, text, limit) {
  const chunks = splitText(String(text || '').trim(), limit || CFG.maxReplyChars);
  for (let i = 0; i < chunks.length; i++) {
    const params = ev.message_type === 'group'
      ? { group_id: ev.group_id, message: [{ type: 'text', data: { text: chunks[i] } }] }
      : { user_id: ev.user_id, message: [{ type: 'text', data: { text: chunks[i] } }] };
    await sendAction(ws, ev.message_type === 'group' ? 'send_group_msg' : 'send_private_msg', params);
    if (chunks.length > 1) await new Promise(r => setTimeout(r, 400));
  }
}

// ---------------- 命令 ----------------
async function handleCommand(ws, ev, text, s) {
  const t = text.trim();

  if (t === '/reset') {
    s.msgs = [];
    await reply(ws, ev, '……好。');
    log('指令 /reset');
    return true;
  }

  if (t.startsWith('/model')) {
    const arg = t.slice(6).trim();
    if (!arg) {
      const cur = s.model || defaultModel;
      const all = await listModels();
      const lines = [`当前模型：${cur}`, '', `本机可用（${all.length} 个）：`];
      all.slice(0, 20).forEach(n => lines.push('  ' + n));
      lines.push('', '/model <名字> 切换，/model reset 回默认');
      await reply(ws, ev, lines.join('\n'));
      return true;
    }
    if (arg === 'reset') {
      s.model = null;
      await reply(ws, ev, `切回默认：${defaultModel}`);
      log('指令 /model reset');
      return true;
    }
    const name = arg.replace(/^ollama\//, '');
    const all = await listModels();
    if (!all.includes(name)) {
      await reply(ws, ev, `本机没有 ${name}。可用：${all.slice(0, 8).join('、') || '（查询失败）'}`);
      return true;
    }
    s.model = name;
    await reply(ws, ev, `切到 ${name}。上下文保留。`);
    log('指令 /model -> ' + name);
    return true;
  }
  return false;
}

// ---------------- WebSocket 服务 ----------------
// ws 依赖解析（回退链）：安装目录\node_modules\ws  >  NapCat\napcat\node_modules\ws  >  NapCat\node_modules\ws  >  node.exe 同目录  >  常规解析
// 旧版安装包没有 NapCat，2.0.3 起随包附带；两边布局都要兼容
function loadWs() {
  const cands = [
    path.join(BASE, 'node_modules', 'ws'),
    path.join(BASE, 'NapCat', 'napcat', 'node_modules', 'ws'),
    path.join(BASE, 'NapCat', 'node_modules', 'ws'),
    path.join(path.dirname(process.execPath), 'node_modules', 'ws'),
    'ws',
  ];
  const tried = [];
  for (const c of cands) {
    try { return require(c); } catch (e) { tried.push(c); }
  }
  throw new Error('缺少 ws 模块，已尝试：' + tried.join(' | ') + '；请把 ws 放到安装目录的 node_modules 下');
}
const WS = loadWs();
const wss = new WS.Server({ port: CFG.port, host: '127.0.0.1' });
log(`知识网关已启动 ws://127.0.0.1:${CFG.port}${CFG.wsPath}  模型=${defaultModel}  模块=${MODULES.length}组`);

// 启动即探测：本地装了哪些模型、候选链能走到哪一步（缺 14B 时这里会直接显示落到 9B）
refreshLocalModels(true).then(() => {
  const chain = chainCandidates();
  log('模型可用性：本地 ' + (LOCAL_MODELS.length ? LOCAL_MODELS.join(', ') : '无对话模型') +
      ' ｜候选链 ' + (chain.length ? chain.join(' → ') : '空（没有本地模型，也没配 API）'));
}).catch(() => {});

// 天气预热：启动后先悄悄查一次默认地区，把 DNS/TLS 和缓存热起来，
// 第一条天气指令就不用等 8~12 秒
if (weatherMod) {
  setTimeout(() => { try { Promise.resolve(weatherMod.fetchWeather('')).catch(() => {}); } catch (e) {} }, 4000);
}

wss.on('error', e => {
  if (e && e.code === 'EADDRINUSE') {
    log('端口 ' + CFG.port + ' 已被另一个网关占用：本进程直接退出，避免两个网关同时在线（会重复回复/重复提醒）');
    setTimeout(() => process.exit(1), 300);
  } else log('WS 服务异常: ' + (e && e.message));
});

wss.on('connection', (ws, req) => {
  const auth = (req.headers && req.headers['authorization']) || '';
  if (CFG.token && auth !== `Bearer ${CFG.token}`) {
    log('鉴权失败，断开连接');
    try { ws.close(); } catch (e) {}
    return;
  }
  conns.add(ws);
  cancelOfflineNotice();
  log('QQ 端已连入');

  ws.on('message', async raw => {
    let ev;
    try { ev = JSON.parse(raw.toString()); } catch { return; }
    if (ev.post_type === 'notice' && ev.notice_type === 'notify' && ev.sub_type === 'poke') {
      handlePoke(ws, ev);
      return;
    }
    if (ev.post_type !== 'message') return;

    maybeReloadCfg();      // 面板改过配置/覆盖层的话，这一条就用新值
    let text = extractText(ev);
    // 多机协作：先记下这条群消息是谁说的（仲裁只认白名单里的对端）
    const msgAt = Date.now();
    if (ev.message_type === 'group' && ev.group_id) {
      try { collab.note(String(ev.group_id), ev.user_id, String(ev.user_id) === String(ev.self_id), msgAt); } catch (e) {}
    }
    feedPet(ws, ev, text);
    const media = mediaMod ? mediaMod.collectMedia(ev) : { images: [], records: [] };
    if (!text && !media.images.length && !media.records.length) return;
    METRICS.msgs++;
    METRICS.msgTimes.push(Date.now());
    if (METRICS.msgTimes.length > 600) METRICS.msgTimes.splice(0, METRICS.msgTimes.length - 600);
    bumpStat('msg');

    // 会话（关键词冷却需要用到，所以提到门槛前面）
    const key = keyOf(ev);
    const s = getSession(key);
    let addressed = false;   // 群里是否被明确叫到（@ 或 #），语音指令允许省略括号

    // 群聊门槛：@我 / # 前缀 / 关键词 三者任一即可
    let pluginPending = false;   // 插件正在等用户回数字（发歌/发图候选列表）

    // 图片：先记住最近一张（群里没被 @ 也算，只是不回复）——
    // 以前放在群门槛之后，导致群里不 @ 的图直接被丢掉，「看看这张」永远没图可看
    if (mediaMod && media.images.length) {
      try {
        const imf = await mediaMod.resolveMediaFile(media.images[0], 'img');
        if (imf) { s.lastImage = imf; log('收到图片，已记住路径：' + path.basename(imf)); }
      } catch (e) { log('图片保存失败: ' + e.message); }
      text = String(text || '').replace(/\[图片\]/g, '').trim();   // 别把「[图片]」当正文
      if (!text) return;                                           // 纯图片 → 静默，等「看看这张」
    }
    if (ev.message_type === 'group') {
      const atMe = Array.isArray(ev.message) && ev.message.some(
        seg => seg.type === 'at' && String((seg.data && seg.data.qq) || '') === String(ev.self_id)
      );
      const prefixed = CFG.groupPrefix && text.startsWith(CFG.groupPrefix);
      addressed = Boolean(atMe || prefixed);
      const hit = CFG.groupKeywordEnable ? matchKeyword(text, CFG.groupKeywords) : '';
      const voiceMarked = /^[（(]\s*语音\s*[）)]/.test(text);   // 带括号的语音指令不需要 @/#
      try { pluginPending = plugins.some(p => typeof p.mod.isPending === 'function' && p.mod.isPending(key)); } catch (e) {}
      // 群聊主动回复：控制台按群开启后，这些群不用 @ / # / 关键词也会回（带冷却）
      const ag = activeGroupsOn();
      const activeHere = !!(ag.enabled && ag.groups.indexOf(String(ev.group_id)) >= 0);
      if (activeHere) {
        const cdMs = Math.max(0, Number(ag.cooldown) || 0) * 1000;
        const lastAct = s.lastActiveReply || 0;
        if (cdMs > 0 && Date.now() - lastAct < cdMs) {
          log(`主动回复冷却中（群 ${ev.group_id}，剩 ${Math.ceil((cdMs - (Date.now() - lastAct)) / 1000)}s）`);
          return;
        }
        s.lastActiveReply = Date.now();
        addressed = true;
        log(`主动回复（群 ${ev.group_id}）：${String(text).slice(0, 24)}`);
      }
      if (CFG.groupNeedAt && !atMe && !prefixed && !hit && !voiceMarked && !pluginPending && !activeHere) return;
      if (!activeHere && hit && !atMe && !prefixed) {
        const waitMs = Math.max(0, CFG.groupKeywordCooldownMs || 0);
        const last = s.lastKeywordReply || 0;
        if (waitMs > 0 && Date.now() - last < waitMs) {
          log(`关键词「${hit}」冷却中，静默忽略（剩 ${Math.ceil((waitMs - (Date.now() - last)) / 1000)}s）`);
          return;
        }
        s.lastKeywordReply = Date.now();
        log(`关键词触发：「${hit}」`);
      }
      if (prefixed) {
        // 去掉前缀再交给模型和插件
        text = text.slice(CFG.groupPrefix.length).trim();
      }
      // 只 @ 了一下 / 只发了图（去掉前缀后没字）→ 静默，等「看看这张」
      if (!text) return;
    } else if (!CFG.privateEnabled) {
      return;
    }

    // 带括号的「（语音）xxx」：先把前缀剥掉再往下走，这样「（语音）天气」「（语音）提醒我…」
    // 「（语音）搜索…」这些指令在群里也能正常命中；以前前缀要等到后面才剥，
    // 群里带语音的天气会被当成普通聊天，天气不出图。
    let voiceAfterEarly = false;
    if (CFG.voiceEnable && voiceMod && !s.voiceBusy) {
      const vm0 = text.match(/^[（(]\s*语音\s*[）)]\s*[:：]?[，,、\s]*([\s\S]*)$/);
      if (vm0) {
        const content0 = (vm0[1] || '').trim();
        if (!content0) {
          await reply(ws, ev, '……要我说什么？');
          return;
        }
        text = content0;
        voiceAfterEarly = true;
        addressed = true;          // 带括号的语音指令不需要 @ / # / 关键词
        log(`语音请求（内容）：${content0.slice(0, 30)}`);
      }
    }

    // 群内多机器人仲裁：必须在任何取数/模型之前先分胜负
    // （放到天气/搜索取数之后，两边取数期间都以为对方没回，会两台一起发）
    const cmdText = text;
    const senderIsOwner = ev.message_type !== 'group'
      ? true
      : (Boolean(getMainQQ()) && String(ev.user_id) === getMainQQ());
    if (ev.message_type === 'group' && CFG.collab && CFG.collab.enabled && Collab.isCommand(cmdText)) {
      collab.setCfg(CFG.collab);
      const decision = await collab.gate(String(ev.group_id), msgAt);
      if (decision === 'yield') { log('仲裁：指令让给对端（群 ' + ev.group_id + '）'); return; }
    }

    // 语音消息 → 文字
    if (mediaMod && media.records.length) {
      const tm = Date.now();
      const rf = await mediaMod.resolveMediaFile(media.records[0], 'rec');
      const stt = rf ? await mediaMod.transcribeFile(rf, 'zh', log) : '';
      if (!stt) {
        await reply(ws, ev, '……没听清，再说一遍？');
        log('语音转文字失败' + (rf ? '' : '（拿不到语音文件）'));
        return;
      }
      text = (text ? text + ' ' : '') + stt;
      log(`语音转文字（${Date.now() - tm}ms）：${stt.slice(0, 40)}`);
    }

    // 图片：只记住「最近一张」，等用户明确提到图/照片时再调视觉模型
    let visionHit = false;
    let visionAsk = '';
    {
      const vm = text.match(/^(?:看看(?:这张|这个|这张图|一下|图)|识图|识一下图|认一下|这是什么|图里(?:是|有)什么|看看图片?)\s*[：:，,、]?\s*([\s\S]{0,40})$/);
      if (vm) { visionHit = true; visionAsk = (vm[1] || '').trim(); }
      // 宽口径：只要这句话是在问图（短句 + 带图/照片/图片字样），就当成识图
      if (!visionHit && s.lastImage && text.length <= 40 && /(图|照片|图片|画面|截图)/.test(text)) {
        visionHit = true;
        visionAsk = text.replace(/[（(].*?[）)]/g, '').trim();
      }
    }
    if (visionHit) {
      if (!mediaMod) { await reply(ws, ev, '……现在看不了图。'); return; }
      if (!s.lastImage) { await reply(ws, ev, '……先发张图给我？'); return; }
      const tmv = Date.now();
      await unloadOtherModels(process.env.MUTSUMI_VL_MODEL || 'minicpm-v');
      const ans = await mediaMod.describeImage(s.lastImage, visionAsk ? {
        prompt: '看这张图回答问题：' + visionAsk + '（只回答这个问题，别客套，看不清就说看不清）',
      } : {}, log);
      if (!ans) {
        await reply(ws, ev, '……这张我有点看不清。');
        return;
      }
      log(`按需识图（${Date.now() - tmv}ms）：${ans.slice(0, 60)}`);
      text = `（对方发来一张图，画面内容：${ans}）` + (visionAsk ? '\n他问：' + visionAsk : '');
    }

    // 提醒 / 日程
    if (reminderMod) {
      const rem = reminderMod.parseReminder(text);
      if (rem) {
        reminderMod.add({ userId: ev.user_id, groupId: ev.message_type === 'group' ? ev.group_id : '', at: rem.at, text: rem.text });
        const when = reminderMod.fmt(rem.at);
        await reply(ws, ev, `……好，${when} 提醒你${rem.text && rem.text !== '时间到了' ? '「' + rem.text + '」' : ''}。`);
        log(`提醒已登记：${when} ${rem.text}`);
        return;
      }
    }

    // 天气（独立指令：#天气，地区 ／ 天气，地区；群里「#」是前缀，会在上面先被剥掉，所以两种写法都认）
    let searchBlock = '';
    let weatherVoice = false;
    let isWeather = false;
    let weatherAdvice = '';
    let weatherSource = '';
    let weatherData = null;
    if (weatherMod && (ev.message_type !== 'group' || addressed)) {
      const wm = text.match(/^[#＃]?\s*天气(?:\s*[，,、：:]\s*([\s\S]{1,30})|\s+([\s\S]{1,30}))?$/);
      const wq = wm ? String(wm[1] || wm[2] || '').trim() : '';
      // 「天气不错啊」这类是在聊天。只对空格写法判断；逗号写法一律当地名，
      // 否则「太原」「那曲」这种以「太」「那」开头的城市会被误伤
      const chatty = !!(wm && !wm[1] && /^(不错|真好|很好|挺好|好热|好冷|太热|太冷|有点热|有点冷|真热|真冷|还行|一般|舒服|热死|冷死)/.test(wq));
      if (wm && !chatty) {
        const q = wq;
        const t0s = Date.now();
        try {
          const w = await weatherMod.fetchWeather(q);
          weatherData = w;
          searchBlock = weatherMod.formatForModel(w);
          if (w.jma) {
            // 日本气象厅：没有 PM2.5/日落，只让它写两段数据；建议和来源在本地补
            searchBlock += '\n\n【回答要求】（总长 90 字以内，分两段，段间空一行）\n' +
              '第 1 段·现在：今天的天气与气温（一句话说完，用数据块里的数）；\n' +
              '第 2 段·明天：天气、气温、降水概率（照抄数据，不要自己编）。\n' +
              '不要写穿衣/出行建议，不要在末尾写来源——这两部分会另外补上。';
          } else {
            const hasAir = !!(w.air && w.air.pm25 !== undefined);
            if (hasAir) {
              searchBlock += '\n\n【回答要求】（总长 110 字以内，分三段，段间空一行）\n' +
                '第 1 段·现在：天气、气温、体感、湿度、风（一句话说完）；\n' +
                '第 2 段·明天：最高/最低温、降水概率、日出日落；\n' +
                '第 3 段·空气：照抄数据块里的 PM2.5 数值与等级，不要自己判断。\n' +
                '不要写穿衣/出行建议，不要在末尾写来源——这两部分会另外补上。';
            } else {
              // 空气质量没取到：不能让它编，也不能让它提
              searchBlock += '\n\n【回答要求】（总长 90 字以内，分两段，段间空一行）\n' +
                '第 1 段·现在：天气、气温、体感、湿度、风（一句话说完）；\n' +
                '第 2 段·明天：最高/最低温、降水概率、日出日落。\n' +
                '本次没有空气质量数据：不要提空气质量，也不许编数字。不要写穿衣/出行建议和来源。';
            }
          }
          isWeather = true;
          weatherVoice = true;
          weatherAdvice = weatherMod.adviceOf(w);
          weatherSource = w.jma
            ? '（来源：日本气象厅 JMA）'
            : '（来源：Open-Meteo 天气预报、Open-Meteo 空气质量）';
          text = (q || '当地') + '现在的天气';
          log(`天气检索「${q || '默认地区'}」→ ${w.city} / ${Date.now() - t0s}ms${w.timings ? ' ' + JSON.stringify(w.timings) : ''}`);
          appendSearchLog({ kind: 'weather', q: q || w.city, n: 1, ms: Date.now() - t0s, mode: ev.message_type, target: ev.message_type === 'group' ? ev.group_id : ev.user_id });
          pushLat('weather', Date.now() - t0s);
          if (w.jma) {
            log('天气事实：' + w.city + ' 今日 ' + ((w.days && w.days[0] && w.days[0].sky) || '—') + '，来源 JMA');
          } else {
            log('天气事实：' + w.city + ' 现在 ' + w.now.temp + '°C，最高 ' + w.today.max + '，最低 ' + w.today.min + '，PM2.5 ' + w.air.pm25);
          }
        } catch (e) {
          log('天气查询失败: ' + e.message);
          // 区分「名字查不到」和「服务没响应」，别都回一句查不到
          const failText = /没返回|超时|timeout|HTTP 5/i.test(String(e.message || ''))
            ? '……天气服务刚才没响应，等会儿再问我一次？'
            : (q ? `……查不到「${q}」的天气。` : '……这会儿查不到天气。');
          await reply(ws, ev, failText);
          return;
        }
      }
    }

    // 联网查资料（显式指令：搜索 xxx / 查一下 xxx / 帮我查 xxx）
    if (!isWeather && searchMod && (ev.message_type !== 'group' || addressed)) {
      const sm = text.match(/^(?:搜索|搜一下|搜下|查一下|查查|网上搜|帮我查(?:一下)?|查个)\s*[:：]?\s*([\s\S]{1,60})$/);
      if (sm) {
        const q = sm[1].trim();
        const t0s = Date.now();
        let list = [];
        try { list = await searchMod.search(q, { limit: 5 }); } catch (e) { log('联网搜索失败: ' + e.message); }
        log(`联网搜索「${q}」→ ${list.length} 条 / ${Date.now() - t0s}ms`);
        appendSearchLog({ kind: 'web', q, n: list.length, ms: Date.now() - t0s, mode: ev.message_type, target: ev.message_type === 'group' ? ev.group_id : ev.user_id });
        pushLat('search', Date.now() - t0s);
        if (!list.length) {
          await reply(ws, ev, '……没搜到。');
          return;
        }
        searchBlock = searchMod.formatForModel(list, q);
        text = q;
      }
    }

    // 记下这个人说的原话（每人一份，供以后回忆）
    if (memMod) { try { memMod.addUserNote(ev.user_id, text); } catch (e) {} }

    // 命令优先
    try {
      if (await handleCommand(ws, ev, text, s)) return;
    } catch (e) { log('命令处理出错: ' + e.message); }

    // 插件链（先命中的接管本轮）
    for (const pl of plugins) {
      if (!pluginOn(pl.name)) continue;      // 面板里关掉的插件直接跳过
      try {
        const handled = await pl.mod.handle({
          text,
          sessionKey: key,
          log,
          reply: (msg) => reply(ws, ev, msg),
          sendImage: async (file) => {
            const b64 = require('fs').readFileSync(file).toString('base64');
            const params = ev.message_type === 'group'
              ? { group_id: ev.group_id, message: [{ type: 'image', data: { file: 'base64://' + b64 } }] }
              : { user_id: ev.user_id, message: [{ type: 'image', data: { file: 'base64://' + b64 } }] };
            await sendAction(ws, ev.message_type === 'group' ? 'send_group_msg' : 'send_private_msg', params);
          },
          sendFile: async (file, name) => {
            const displayName = name || path.basename(file);
            const action = ev.message_type === 'group' ? 'upload_group_file' : 'upload_private_file';
            const params = ev.message_type === 'group'
              ? { group_id: ev.group_id, file, name: displayName }
              : { user_id: ev.user_id, file, name: displayName };
            await sendAction(ws, action, params);
          },
          sendRecord: async (file) => {
            // 语音条：silk 文件路径直接交给 NapCat
            const params = ev.message_type === 'group'
              ? { group_id: ev.group_id, message: [{ type: 'record', data: { file } }] }
              : { user_id: ev.user_id, message: [{ type: 'record', data: { file } }] };
            await sendAction(ws, ev.message_type === 'group' ? 'send_group_msg' : 'send_private_msg', params);
          }
        });
        if (handled) {
          const key2 = pl.name.replace(/\.js$/, '');
          METRICS.pluginHits[key2] = (METRICS.pluginHits[key2] || 0) + 1;
          bumpStat('plugin');
          return;
        }
      } catch (e) {
        log(`插件 ${pl.name} 异常: ${e.message}`);
      }
    }

    // 群里只回了个数字、插件又没接住：别丢给模型闲聊
    if (pluginPending && !addressed) return;

    // 语音请求（不带括号的「语音 xxx」）：群里被 @ / # 叫到（addressed）才算指令；带括号的已在前面处理
    let voiceAfter = voiceAfterEarly;
    if (!voiceAfter && CFG.voiceEnable && voiceMod && !s.voiceBusy) {
      const bare = addressed ? text.match(/^(?:语音|用语音(?:说|回复|回答)?|读音)\s*[:：]?[，,、]?\s*([\s\S]*)$/) : null;
      if (bare) {
        const content = (bare[1] || '').trim();
        if (!content) {
          await reply(ws, ev, '……要我说什么？');
          return;
        }
        text = content;          // 去掉指令前缀，内容当正文去回复
        voiceAfter = true;
        log(`语音请求（内容）：${content.slice(0, 30)}`);
      }
    }

    // 冷却
    const now = Date.now();
    if (CFG.cooldown > 0 && now - s.lastReply < CFG.cooldown * 1000) {
      await reply(ws, ev, CFG.cooldownReply);
      return;
    }

    // 并发
    if (running >= CFG.maxConcurrent) {
      await reply(ws, ev, CFG.busyReply);
      return;
    }

    const mods = await resolveModules(text);
    let core = loadFile('core.md') || '你是一个通过 QQ 聊天的助手。';
    // 称呼不再写死：把「柒鹿鸣/鸣子」换成控制台里的称呼（默认还是 鸣子）
    try {
      const mn = getMasterName();
      if (mn && mn !== '鸣子') core = core.replace(/柒鹿鸣/g, mn).replace(/鸣子/g, mn);
    } catch (e) {}
    // 长期记忆：优先用 config.yaml 里的最新块（ingest 写在这里）；
    // 有更新的就把 core.md 里那份旧的整段剔除，避免重复注入
    const mem = loadMemoryBlock();
    const memFresh = mem.text;
    if (memFresh) core = core.replace(/【后续记忆[^】]*】[\s\S]*?\[\[AUTO_MEMORY_END\]\]/g, '')
                          .replace(/\[\[AUTO_MEMORY_START\]\][\s\S]*?\[\[AUTO_MEMORY_END\]\]/g, '')
                          .replace(/\n{3,}/g, '\n\n').trim();
    // 常驻的关系卡片：放在最靠前，利用位置显著性压住易错事实
    const mini = isEnabled('bangdream-mini.md') ? loadFile('bangdream-mini.md') : '';
    let system = core + (mini ? '\n\n' + mini : '');
    if (mods.length) {
      const extra = mods.map(f => loadFile(f)).filter(Boolean).join('\n\n');
      if (extra) system += '\n\n【参考资料（用来确认人名、乐队与关系；与上面的记忆冲突时以记忆为准）】\n' + extra;
    }
    if (memFresh) system += '\n\n' + memFresh;
    // 最相关的记忆放最后：离用户消息最近，位置显著性最高
    let highlight = '';
    try { highlight = (mem.body && memMod) ? await memMod.highlights(mem.body, text, log) : (mem.body ? memoryHighlights(mem.body, text) : ''); }
    catch (e) { highlight = mem.body ? memoryHighlights(mem.body, text) : ''; }
    if (highlight) system += '\n\n【和这条消息最相关的记忆（优先按这里回答）】\n' + highlight;
    // 这个人自己说过的话（只在本会话生效，不会串给别人）
    try {
      const notes = memMod ? memMod.recallNotes(ev.user_id, text) : '';
      if (notes) system += '\n\n【这个人以前跟你说过的事（只对他提，别对别人说）】\n' + notes;
    } catch (e) {}
    if (searchBlock) {
      system += '\n\n' + searchBlock;
      if (!isWeather) {
        system += '\n\n【回答要求】只依据上面的搜索结果回答，不要编造细节；最后另起一行用「（来源：站点1、站点2）」写出来源，最多 3 个站点；结果里没有就说没查到。';
      }
    }

    // 发送者身份：当作确定事实写进 system，避免模型在群里把陌生人猜成鸣子
    if (ev.message_type === 'group') {
      system += senderIsOwner
        ? '\n\n【本条消息的发送者】是鸣子本人（主人）。可以放松一点，但外人在场时仍不要展开你们的私事。他若问「我是谁」这类问题，就正常回答；不要用「……不告诉你。」这类拒绝。'
        : '\n\n【本条消息的发送者】不是鸣子，是群里的其他人。不要叫他鸣子，不要把他当成鸣子；如果他把话题引向鸣子，按「不否认也不承认」处理（例如：……不告诉你。），绝不透露你和鸣子的关系或任何私事。';
    } else {
      system += '\n\n【本条消息的发送者】是鸣子本人（私聊）。';
    }

    s.msgs.push({ role: 'user', content: text });
    // 按字符预算裁剪历史：num_ctx 是硬限制，system 越长能带的历史越少
    const hist = pickHistory(s.msgs, CFG.historyTurns, system.length);
    const msgs = hist.msgs;

    // 要念出来时：回答短一点（两三句、60 字内），不要写括号动作
    if (voiceAfter) system += '\n\n【这次回答会被念成语音】照平常长度回复就行，不要写括号里的动作，只写要念出来的台词。';

    const model = s.model || (ev.message_type === 'group' && CFG.groupModel ? CFG.groupModel : defaultModel);
    // 换成非默认模型时，追加一段格式硬要求（实测小模型不追加会写成一大段）
    if (CFG.smallModelRules && Models.isSmallModel(model)) system += '\n\n' + SMALL_MODEL_RULES;
    log(`收到[${ev.message_type}] ${ev.user_id}: ${text.slice(0, 30)}｜模型=${model}｜模块=${mods.map(m => m.file).join(',') || '无'}｜提示词=${system.length}｜历史=${msgs.length}条/${hist.used}字`);

    running++;
    const t0 = Date.now();
    let answer = '';
    try {
      for (let attempt = 0; attempt <= CFG.retries; attempt++) {
        const tm = Date.now();
        try {
          answer = await callModel(model, system, msgs, weatherVoice ? 900 : 0);
          METRICS.modelCalls++;
          METRICS.modelMs += Date.now() - tm;
          pushLat('model', Date.now() - tm);
          bumpStat('model');
          if (answer) break;
        } catch (e) {
          METRICS.errors++;
          log(`第 ${attempt + 1} 次调用失败: ${e.message}`);
        }
      }
    } finally {
      running--;
    }

    if (!answer) {
      answer = CFG.errorReply;
      log('全部重试失败，返回降级话术');
    } else {
      const before = answer.length;
      answer = finalizeReply(answer, text);
      if (answer.length !== before) log(`清洗整理：${before} -> ${answer.length} 字`);
      if (!answer) { answer = CFG.errorReply; }
    }

    // 防复读：与上一句高度相同时，带提醒重试一次
    const prevAssistant = [...s.msgs].reverse().find(m => m.role === 'assistant');
    if (prevAssistant && similarText(answer, prevAssistant.content) > 0.85) {
      log('检测到复读，带提醒重试一次');
      try {
        const nudged = system + '\n\n【重要】不要重复你上一句说过的话，换个角度、换种说法回答。';
        const again = finalizeReply(await callModel(model, nudged, msgs), text);
        if (again && similarText(again, prevAssistant.content) <= 0.85) {
          answer = again;
          log('重试成功，已替换');
        } else {
          log('重试仍相似，保留原回复');
        }
      } catch (e) { log('重试失败: ' + e.message); }
    }

    // 小模型容易只回一句：太短就带着要求重试一次（9B 一次不到 1 秒，代价很小）
    if (CFG.smallModelRules && Models.isSmallModel(model) && answer.replace(/\s/g, '').length < 45
        && (ev.message_type !== 'group' || senderIsOwner)) {
      try {
        const longer = finalizeReply(await callModel(model,
          system + '\n\n【这次太短了】重新回答：写满 80 字以上，2~4 段，动作夹在台词之间。', msgs), text);
        if (longer.replace(/\s/g, '').length > answer.replace(/\s/g, '').length + 10) {
          answer = longer;
          log(`短回复重试：${longer.replace(/\s/g, '').length} 字`);
        }
      } catch (e) { log('短回复重试失败: ' + e.message); }
    }

    // 天气：建议与来源在本地补，模型只负责数据段（模型常整段漏掉建议，不能靠它）
    if (isWeather) {
      let body = String(answer || '')
        .split(/\n{2,}/).map(x => x.trim())
        .filter(x => x && !/^建议/.test(x) && !/^（?来源[:：]/.test(x))
        .join('\n\n');
      if (body === CFG.errorReply) body = '';
      answer = [body, weatherAdvice, weatherSource].filter(Boolean).join('\n\n') || CFG.errorReply;
    }

    // 天气图卡（文字发出后再发一张图；失败不影响文字）
    const sendWeatherCard = async () => {
      if (!isWeather || !weatherData || !weatherMod || !weatherMod.renderCard) return;
      if (!weatherCardOn()) return;
      try {
        const png = await weatherMod.renderCard(weatherData, weatherAdvice);
        if (!png) { log('天气图卡未生成（可能缺字体或模板，文字已发）'); return; }
        const b64 = fs.readFileSync(png).toString('base64');
        const params = ev.message_type === 'group'
          ? { group_id: ev.group_id, message: [{ type: 'image', data: { file: 'base64://' + b64 } }] }
          : { user_id: ev.user_id, message: [{ type: 'image', data: { file: 'base64://' + b64 } }] };
        await sendAction(ws, ev.message_type === 'group' ? 'send_group_msg' : 'send_private_msg', params);
        log('天气图卡已发送');
      } catch (e) { log('天气图卡失败: ' + e.message); }
    };

    s.msgs.push({ role: 'assistant', content: answer });
    s.msgs = s.msgs.slice(-CFG.historyTurns * 4);
    s.lastReply = Date.now();

    log(`回复 ${answer.length} 字 / ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    // 语音请求：先合成语音，再把文字和语音一起发（以前文字先发，语音要等半分钟，体验割裂）
    if (!voiceAfter) await reply(ws, ev, answer, isWeather ? 600 : 0);
    if (!voiceAfter) await sendWeatherCard();

    // 天气建议单独发语音：只念最后一段（建议），数据部分只发文字
    if (weatherVoice && !voiceAfter && voiceMod) {
      try {
        let advice = String(weatherAdvice || '')
          .replace(/^建议[:：]\s*/, '')
          .replace(/（来源[^）]*）/g, '').trim();
        // 语音只念「穿衣 + 关心 + 收尾」，不把整段数据建议都念完（太长会很慢）
        try {
          const sents = advice.split(/(?<=[。！？])/).map(s => s.trim()).filter(Boolean);
          if (sents.length > 3) advice = sents[0] + sents[sents.length - 2] + sents[sents.length - 1];
        } catch (e) {}
        if (advice.length > 90) advice = advice.slice(0, 90);
        if (log) log('天气建议：' + advice.slice(0, 40));
        if (!/来源/.test(advice) && advice.length >= 10) {
          if (advice.length > 170) advice = advice.slice(0, 170);
          const v = await voiceMod.buildVoice(advice, log);
          const list = Array.isArray(v.ja) ? v.ja : [v.ja];
          for (let i = 0; i < list.length; i++) {
            const params = ev.message_type === 'group'
              ? { group_id: ev.group_id, message: [{ type: 'record', data: { file: list[i] } }] }
              : { user_id: ev.user_id, message: [{ type: 'record', data: { file: list[i] } }] };
            await sendAction(ws, ev.message_type === 'group' ? 'send_group_msg' : 'send_private_msg', params);
            if (i < list.length - 1) await new Promise(r => setTimeout(r, 500));
          }
          log('天气建议语音已发送：' + advice.length + ' 字');
        }
      } catch (e) { log('天气语音失败: ' + e.message); }
    }

    // 语音请求：逐句流式发送（第一句合成好就发文字+第一句语音，后面的句子边合成边发，前一句在播时就合成下一句）
    if (voiceAfter) {
      s.voiceBusy = true;
      const tv = Date.now();
      let sentText = false, sentCount = 0;
      const sendVoiceMsg = async (silk) => {
        const params = ev.message_type === 'group'
          ? { group_id: ev.group_id, message: [{ type: 'record', data: { file: silk } }] }
          : { user_id: ev.user_id, message: [{ type: 'record', data: { file: silk } }] };
        await sendAction(ws, ev.message_type === 'group' ? 'send_group_msg' : 'send_private_msg', params);
        sentCount++;
      };
      try {
        const v = await voiceMod.buildVoice(answer, log, 80, async (silk, idx) => {
          if (idx === 0) {
            await reply(ws, ev, answer, isWeather ? 600 : 0);
            sentText = true;
            await sendWeatherCard();
          }
          await sendVoiceMsg(silk);
        });
        if (v && v.skipped && !sentText) {
          await reply(ws, ev, answer, isWeather ? 600 : 0);
          sentText = true;
          await sendWeatherCard();
        }
        log(`语音发送完成：${sentCount} 条 / ${((Date.now() - tv) / 1000).toFixed(1)}s`);
      } catch (e) {
        log('语音失败: ' + e.message);
        if (!sentText) await reply(ws, ev, answer, isWeather ? 600 : 0);          // 语音没做出来，至少把文字发出去
        await reply(ws, ev, '……嗓子不太好。');
      } finally {
        s.voiceBusy = false;
      }
    }
  });

  ws.on('close', () => {
    conns.delete(ws);
    log('QQ 端断开');
    if (conns.size === 0) scheduleOfflineNotice();
  });
  ws.on('error', e => log('WS 错误: ' + e.message));
});

// ---------------- 掉线通知 ----------------
// QQ 端掉线（可能是小号被挤下线 / 登录凭证失效）时，90 秒内没连回来就弹桌面通知
let offlineTimer = null;
function scheduleOfflineNotice() {
  if (offlineTimer) return;
  offlineTimer = setTimeout(() => {
    offlineTimer = null;
    if (conns.size > 0) return;
    log('QQ 端断线超过 90 秒，可能是登录失效，已发桌面通知');
    try {
      const { execFile } = require('child_process');
      execFile('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(BASE, 'tools', 'notify.ps1'),
        '-Title', '睦子米 · QQ 掉线',
        '-Text', 'QQ 端已断线 90 秒，可能是登录失效（被挤下线或凭证过期）。打开 NapCat 重新扫码即可。',
      ], { windowsHide: true }, (err) => { if (err) log('桌面通知失败: ' + err.message); });
    } catch (e) { log('桌面通知失败: ' + e.message); }
  }, 90000);
}
function cancelOfflineNotice() {
  if (offlineTimer) { clearTimeout(offlineTimer); offlineTimer = null; }
}

// ---------------- 提醒到点 ----------------
if (reminderMod) {
  setInterval(async () => {
    let due = [];
    try { due = reminderMod.takeDue(); } catch (e) { return; }
    if (!due.length) return;
    const conn = [...conns][0];
    if (!conn) { log('提醒到点但没有连接，20 秒后再试'); return; }
    for (const d of due) {
      const msg = '……到点了。' + (d.text && d.text !== '时间到了' ? '「' + d.text + '」' : '');
      try {
        if (d.groupId) {
          await sendAction(conn, 'send_group_msg', {
            group_id: Number(d.groupId),
            message: [{ type: 'text', data: { text: msg } }],
          });
          log(`提醒已发出 → 群 ${d.groupId}: ${d.text}`);
        } else {
          await sendAction(conn, 'send_private_msg', {
            user_id: Number(d.userId),
            message: [{ type: 'text', data: { text: msg } }],
          });
          log(`提醒已发出 → 私聊 ${d.userId}: ${d.text}`);
        }
      } catch (e) { log('提醒发送失败: ' + e.message); }
    }
  }, 20000);
  try { reminderMod.prune(); } catch (e) {}
  log('提醒调度已启动（20 秒一轮）');
}

// ---------------- 控制台（面板）----------------
function pluginEnabledOf(file) {
  try {
    const j = path.join(BASE, 'plugins', file.replace(/\.js$/, '.json'));
    const c = JSON.parse(fs.readFileSync(j, 'utf8'));
    return c.enable !== false;
  } catch (e) { return true; }
}
function panelStatus() {
  const now = Date.now();
  const recent = METRICS.msgTimes.filter(t => now - t < 60000);
  let modelName = defaultModel;
  try { modelName = resolveModel(defaultModel).model || defaultModel; } catch (e) {}
  return {
    online: conns.size > 0,
    conns: conns.size,
    model: modelName,
    groupModel: CFG.groupModel || '',
    uptimeSec: Math.round(process.uptime()),
    msgs: METRICS.msgs,
    msgsPerMin: recent.length,
    errors: METRICS.errors,
    modelCalls: METRICS.modelCalls,
    modelAvgMs: METRICS.modelCalls ? Math.round(METRICS.modelMs / METRICS.modelCalls) : 0,
    cfg: {
      maxReplyChars: CFG.maxReplyChars,
      cooldown: CFG.cooldown,
      historyTurns: CFG.historyTurns,
      temperature: CFG.temperature,
      maxTokens: CFG.maxTokens,
      groupModel: CFG.groupModel || '',
    },
    plugins: plugins.map(pl => ({
      id: pl.id,
      name: pl.name.replace(/\.js$/, ''),
      label: pl.label || pl.id,
      enabled: pluginOn(pl.name),
      hits: METRICS.pluginHits[pl.name.replace(/\.js$/, '')] || 0,
    })),
  };
}
// ---------------- 控制台操作台 ----------------
function activeConn() {
  const c = [...conns][0];
  if (!c) throw new Error('QQ 端未连接（NapCat 没登录？）');
  return c;
}
function targetParams(kind, target, message) {
  const id = Number(target);
  if (!id) throw new Error('目标 QQ / 群号不合法');
  return kind === 'group'
    ? { group_id: id, message }
    : { user_id: id, message };
}
function panelCtx(kind, target, text, logFn) {
  const send = async (message) => {
    await sendAction(activeConn(), kind === 'group' ? 'send_group_msg' : 'send_private_msg', targetParams(kind, target, message));
  };
  return {
    text: String(text || ''),
    sessionKey: 'panel:' + kind + ':' + target,
    log: logFn,
    reply: async (msg) => send([{ type: 'text', data: { text: String(msg) } }]),
    sendImage: async (file) => send([{ type: 'image', data: { file: 'base64://' + fs.readFileSync(file).toString('base64') } }]),
    sendRecord: async (file) => send([{ type: 'record', data: { file } }]),
    sendFile: async (file, name) => {
      const id = Number(target);
      await sendAction(activeConn(), kind === 'group' ? 'upload_group_file' : 'upload_private_file',
        kind === 'group' ? { group_id: id, file, name: name || path.basename(file) } : { user_id: id, file, name: name || path.basename(file) });
    },
  };
}
// ---------------- NapCat 控制（走它自带的 WebUI 127.0.0.1:6099） ----------------
function webuiCfg() {
  try {
    const p = path.join(BASE, 'NapCat', 'napcat', 'config', 'webui.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { port: Number(j.port) || 6099, token: String(j.token || '') };
  } catch (e) { return null; }
}

function postJson(url, headers, obj, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(obj || {}), 'utf8');
    const u = new URL(url);
    const req = http.request({
      host: u.hostname, port: u.port, path: u.pathname, method: 'POST', timeout: timeoutMs,
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': body.length }, headers || {}),
    }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('返回不是 JSON')); } });
    });
    req.on('error', e => reject(new Error(e.code === 'ECONNREFUSED' ? 'NapCat 没在运行（6099 端口不通）' : e.message)));
    req.on('timeout', () => req.destroy(new Error('连接 NapCat WebUI 超时')));
    req.write(body);
    req.end();
  });
}

let ncCred = { cred: '', exp: 0 };
async function napcatApi(pathname) {
  const w = webuiCfg();
  if (!w || !w.token) throw new Error('读不到 NapCat 的 webui.json（NapCat 未安装或被改过）');
  const base = 'http://127.0.0.1:' + w.port;
  if (!ncCred.cred || Date.now() > ncCred.exp) {
    const hash = require('crypto').createHash('sha256').update(w.token + '.napcat').digest('hex');
    const j = await postJson(base + '/api/auth/login', {}, { hash });
    const c = j && j.data && j.data.Credential;
    if (!c) throw new Error('NapCat WebUI 登录失败：' + ((j && j.message) || '未知原因'));
    ncCred = { cred: c, exp: Date.now() + 50 * 60000 };
  }
  const r = await postJson(base + pathname, { Authorization: 'Bearer ' + ncCred.cred }, {});
  if (!r || r.code !== 0) { ncCred.cred = ''; throw new Error('NapCat 返回异常：' + ((r && r.message) || '无响应')); }
  return r.data;
}

// 好友 / 群列表（缓存 60 秒，避免每次刷面板都去问 NapCat）
let contactsCache = { at: 0, friends: [], groups: [] };
async function loadContacts(force) {
  if (!force && Date.now() - contactsCache.at < 60000 && (contactsCache.friends.length || contactsCache.groups.length)) return contactsCache;
  const c = activeConn();
  const [f, g] = await Promise.all([
    callAction(c, 'get_friend_list', {}),
    callAction(c, 'get_group_list', {}),
  ]);
  const friends = (f && Array.isArray(f.data) ? f.data : []).map(x => ({
    id: x.user_id, name: x.remark || x.nickname || String(x.user_id), nick: x.nickname || '',
  })).sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
  const groups = (g && Array.isArray(g.data) ? g.data : []).map(x => ({
    id: x.group_id, name: x.group_name || String(x.group_id), count: x.member_count || 0,
  })).sort((a, b) => String(a.name).localeCompare(String(b.name), 'zh-CN'));
  contactsCache = { at: Date.now(), friends, groups };
  return contactsCache;
}

async function getQQState() {
  const out = {
    online: conns.size > 0, conns: conns.size,
    napcat: false, isLogin: false, loginPhase: '', qrUrl: '', coreReady: false,
    qq: 0, nick: '', error: '',
  };
  try {
    const st = await napcatApi('/api/QQLogin/CheckLoginStatus');
    out.napcat = true;
    out.isLogin = !!st.isLogin;
    out.loginPhase = String(st.loginPhase || '');
    out.qrUrl = String(st.qrcodeurl || '');
    out.coreReady = !!st.coreReady;
  } catch (e) { out.error = e.message; }
  if (out.online) {
    try {
      const me = await callAction(activeConn(), 'get_login_info', {}, 3000);
      if (me && me.data) { out.qq = me.data.user_id || 0; out.nick = me.data.nickname || ''; }
      out.online = true;
    } catch (e) { out.online = false; }
  }
  return out;
}

// ---------------- 搜索记录（供面板监测） ----------------
function appendSearchLog(rec) {
  try {
    const f = path.join(BASE, 'panel-data', 'search-log.jsonl');
    const line = JSON.stringify({
      ts: Date.now(),
      kind: rec.kind || 'web',
      q: String(rec.q || '').slice(0, 200),
      n: rec.n || 0,
      ms: rec.ms || 0,
      mode: rec.mode || '',
      target: rec.target || '',
    }) + '\n';
    fs.appendFileSync(f, line, 'utf8');
  } catch (e) { /* 记录失败不影响主流程 */ }
}

// ---------------- 提供方状态（供面板 API 服务页） ----------------
async function getProviderState() {
  const local = await listModels();
  const ov = readProviderOverlay();
  let txt = '';
  try { txt = fs.readFileSync(CFG_PATH, 'utf8'); } catch (e) {}
  const ids = Array.from(new Set(Object.keys(PROVIDER_CATALOG).concat(Object.keys(ov))));
  const providers = ids.map(id => {
    const cat = PROVIDER_CATALOG[id] || { label: id, base: '', models: [], note: '自定义' };
    const o = ov[id] || {};
    const blk = pickProviderBlock(txt, id);
    const key = blk.key || o.key || '';
    let models = id === 'ollama' ? local : (cat.models || []);
    // 面板里手动加过的模型也列出来
    if (Array.isArray(o.models)) models = Array.from(new Set(models.concat(o.models)));
    return {
      id,
      label: cat.label || id,
      note: cat.note || '',
      base: o.base || cat.base || blk.base || '',
      hasKey: !!key,
      keyTail: key ? (key.length > 8 ? '…' + key.slice(-4) : '已设置') : '',
      models,
      local: id === 'ollama',
    };
  });
  return {
    current: CFG.model,
    currentName: defaultModel,
    groupModel: CFG.groupModel || '',
    providers,
  };
}

const PANEL_ACTIONS = {
  async qqState() { return getQQState(); },
  async providers() { return getProviderState(); },
  async saveProvider({ id, base, key, models }) {
    const name = String(id || '').trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,24}$/.test(name)) throw new Error('提供方 id 只能用字母、数字、下划线');
    const b = String(base || '').trim().replace(/\/+$/, '');
    if (b && !/^https?:\/\//i.test(b)) throw new Error('Base URL 要以 http:// 或 https:// 开头');
    if (!b && name !== 'ollama' && !PROVIDER_BASE[name]) throw new Error('需要填 Base URL');
    const ov = readProviderOverlay();
    const prev = ov[name] || {};
    const k = String(key || '').trim();
    let extra = Array.isArray(prev.models) ? prev.models.slice() : [];
    if (Array.isArray(models)) {
      for (const m of models) {
        const v = String(m || '').trim();
        if (v && extra.indexOf(v) < 0) extra.push(v);
      }
    }
    ov[name] = { base: b, key: k || prev.key || '', models: extra };
    writeProviderOverlay(ov);
    log('API 配置已保存：' + name + (ov[name].key ? '（有 Key）' : '（未填 Key）'));
    return getProviderState();
  },
  async setModel({ model, groupModel }) {
    const ovPath = path.join(BASE, 'panel-data', 'overrides.json');
    let o = {};
    try { o = JSON.parse(fs.readFileSync(ovPath, 'utf8')) || {}; } catch (e) {}
    if (model) {
      const m = String(model).trim();
      if (!/^[a-z0-9_.-]+\/\S+$/i.test(m)) throw new Error('模型要写成「提供方/模型名」，例如 qwen/qwen-plus');
      o['defaults.model'] = m;
    }
    if (groupModel !== undefined && groupModel !== null) o['chat.group_model'] = String(groupModel).trim();
    fs.mkdirSync(path.dirname(ovPath), { recursive: true });
    fs.writeFileSync(ovPath, JSON.stringify(o, null, 2), 'utf8');
    maybeReloadCfg();
    log(`模型切换 → 私聊 ${CFG.model} / 群聊 ${CFG.groupModel || '同私聊'}`);
    return getProviderState();
  },
  async testProvider({ id, model }) {
    const name = String(id || '').trim().toLowerCase();
    const st = await getProviderState();
    const p = st.providers.find(x => x.id === name);
    if (!p) throw new Error('没有这个提供方');
    const m = String(model || (p.models && p.models[0]) || '').trim();
    if (!m) throw new Error('先选一个模型');
    let cfgTxt = '';
    try { cfgTxt = fs.readFileSync(CFG_PATH, 'utf8'); } catch (e) {}
    const key = pickProviderBlock(cfgTxt, name).key || '';
    if (name !== 'ollama' && !key) throw new Error('这个提供方还没填 Key');
    const t0 = Date.now();
    const r = await fetch(p.base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, key ? { Authorization: 'Bearer ' + key } : {}),
      body: JSON.stringify({ model: m, messages: [{ role: 'user', content: '只回复两个字：在线' }], max_tokens: 16, stream: false }),
      signal: AbortSignal.timeout(25000),
    });
    const raw = await r.text();
    let j = null;
    try { j = JSON.parse(raw); } catch (e) { throw new Error('返回不是 JSON（HTTP ' + r.status + '）：' + raw.slice(0, 120)); }
    if (!r.ok && !(j && j.choices)) {
      throw new Error('HTTP ' + r.status + '：' + ((j.error && j.error.message) || raw.slice(0, 120)));
    }
    const msg = j && j.choices && j.choices[0] && j.choices[0].message;
    if (!msg) throw new Error('返回异常：' + JSON.stringify(j).slice(0, 180));
    return { ok: true, ms: Date.now() - t0, sample: String(msg.content || '').replace(/\s+/g, ' ').slice(0, 40), model: m };
  },
  async usage() {
    return { byModel: USAGE.byModel, total: USAGE.total };
  },
  async latency() {
    const L = METRICS.lat || {};
    return {
      model: p95(L.model), weather: p95(L.weather), search: p95(L.search),
      n: { model: (L.model || []).length, weather: (L.weather || []).length, search: (L.search || []).length },
    };
  },
  async searchLog({ limit }) {
    const f = path.join(BASE, 'panel-data', 'search-log.jsonl');
    let lines = [];
    try { lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch (e) {}
    const n = Math.min(Math.max(Number(limit) || 200, 1), 2000);
    const items = [];
    for (let i = lines.length - 1; i >= 0 && items.length < n; i--) {
      try { items.push(JSON.parse(lines[i])); } catch (e) {}
    }
    return { items, total: lines.length };
  },
  async qqRefresh() {
    try { await napcatApi('/api/QQLogin/RefreshQRcode'); }
    catch (e) { log('刷新二维码失败: ' + e.message); }
    return getQQState();
  },
  async contacts({ force }) {
    const c = await loadContacts(!!force);
    return { friends: c.friends, groups: c.groups, at: c.at };
  },
  async sendText({ kind, target, text }) {
    const t = String(text || '').trim();
    if (!t) throw new Error('内容为空');
    await sendAction(activeConn(), kind === 'group' ? 'send_group_msg' : 'send_private_msg',
      targetParams(kind, target, [{ type: 'text', data: { text: t } }]));
    return { sent: t.length + ' 字' };
  },
  async runPlugin({ plugin, kind, target, text }) {
    const pl = plugins.find(x => x.name === plugin || x.name === plugin + '.js');
    if (!pl) throw new Error('没有这个插件：' + plugin);
    if (!pluginOn(pl.name)) throw new Error('插件当前是停用状态');
    const handled = await pl.mod.handle(panelCtx(kind, target, text, log));
    return { handled: !!handled };
  },
  clearCache({ kind }) {
    const map = {
      tts: path.join(BASE, '_voice'),
      'search-img': path.join(BASE, '联网下载', '图片'),
      'music-silk': path.join(BASE, '联网下载', '音乐', '_silk'),
    };
    const dir = map[kind];
    if (!dir) throw new Error('未知缓存类型');
    let n = 0;
    let bytes = 0;
    try {
      for (const f of fs.readdirSync(dir)) {
        if (kind === 'search-img' && !/^(搜索_|preview-)/.test(f)) continue;   // 只清搜索缓存，不动自己存的图
        const fp = path.join(dir, f);
        try {
          const st = fs.statSync(fp);
          if (!st.isFile()) continue;
          bytes += st.size;
          fs.unlinkSync(fp);
          n++;
        } catch (e) { /* 跳过 */ }
      }
    } catch (e) { throw new Error('清理失败: ' + e.message); }
    return { removed: n, mb: +(bytes / 1048576).toFixed(1) };
  },
  async rebuildIndex() {
    const out = require('child_process').execFileSync(process.execPath,
      [path.join(BASE, 'tools', 'make-music-index.js')],
      { cwd: BASE, timeout: 180000, encoding: 'utf8' });
    return { output: String(out || '').trim().slice(-300) };
  },
};

// 控制台不再跑在网关进程里——由 tools\panel-host.js 独立进程提供，
// 这样「停止机器人」不会把面板一起关掉。网关只暴露本机内部接口供面板读取。

// ---------------- 内部接口（6703，只给本机的控制台进程用） ----------------
const INTERNAL_PORT = Number(process.env.MUTSUMI_INTERNAL_PORT || 6799);
let internalToken = '';
try {
  const tf = path.join(BASE, 'panel-data', 'internal-token.txt');
  if (fs.existsSync(tf)) internalToken = fs.readFileSync(tf, 'utf8').trim();
  if (!internalToken) {
    internalToken = require('crypto').randomBytes(24).toString('hex');
    fs.mkdirSync(path.dirname(tf), { recursive: true });
    fs.writeFileSync(tf, internalToken, 'utf8');
  }
} catch (e) { log('内部接口令牌读写失败: ' + e.message); }

http.createServer((req, res) => {
  const send = (code, obj) => {
    const b = Buffer.from(JSON.stringify(obj));
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(b);
  };
  if (!internalToken || req.headers['x-panel-token'] !== internalToken) return send(401, { ok: false });
  // 自检：控制台诊断页直接读这个，命令行也能跑 node tools/doctor.js
  if (req.url.startsWith('/doctor')) {
    let doc;
    try { doc = require(path.join(BASE, 'tools', 'doctor.js')); }
    catch (e) { return send(500, { ok: false, error: '自检模块缺失：' + e.message }); }
    doc.runAll({ offline: /[?&]offline=1/.test(req.url) })
      .then(r => send(200, { ok: true, result: r }))
      .catch(e => send(500, { ok: false, error: e.message }));
    return;
  }
  if (req.url.startsWith('/status')) {
    try { return send(200, { ok: true, status: panelStatus() }); }
    catch (e) { return send(500, { ok: false, error: e.message }); }
  }
  if (req.url === '/qq' || req.url.startsWith('/qq?')) {
    getQQState().then(st => send(200, { ok: true, state: st }))
      .catch(e => send(500, { ok: false, error: e.message }));
    return;
  }
  if (req.url.startsWith('/qq/refresh') && req.method === 'POST') {
    const fn = PANEL_ACTIONS.qqRefresh;
    fn({}).then(st => send(200, { ok: true, state: st }))
      .catch(e => send(500, { ok: false, error: e.message }));
    return;
  }
  if (req.url.startsWith('/contacts')) {
    const force = /[?&]force=1/.test(req.url);
    loadContacts(force).then(c => send(200, { ok: true, result: { friends: c.friends, groups: c.groups, at: c.at } }))
      .catch(e => send(500, { ok: false, error: e.message }));
    return;
  }
  if (req.url.startsWith('/action') && req.method === 'POST') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      try {
        const j = JSON.parse(body || '{}');
        const fn = PANEL_ACTIONS[j.op];
        if (!fn) return send(400, { ok: false, error: '未知动作: ' + j.op });
        const r = await fn(j.args || {});
        send(200, { ok: true, result: r });
      } catch (e) { send(400, { ok: false, error: e.message }); }
    });
    return;
  }
  send(404, { ok: false });
}).listen(INTERNAL_PORT, '127.0.0.1', () => log('内部接口已启动 127.0.0.1:' + INTERNAL_PORT));

setTimeout(() => {}, 1 << 30);
