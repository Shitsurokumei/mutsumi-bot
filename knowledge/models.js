'use strict';
/**
 * 模型候选链 / 可用性 / 错误分类 / 粘性切换
 * 纯逻辑，不碰网络、不读配置文件 —— 便于单测，也供 tools/doctor.js 复用。
 *
 * 链写法（config.yaml 或 panel-data/overrides.json）：
 *   models:
 *     chat:
 *       chain: ["local:mutsumi-14b", "local:mutsumi-9b", "api:qwen/qwen-plus"]
 *     group:
 *       chain: ["local:mutsumi-9b", "api:qwen/qwen-turbo"]
 */

const SMALL_RE = /(?:^|[^a-z0-9])(7b|8b|9b|mini|small|tiny)(?:[^a-z0-9]|$)/i;
const EMBED_RE = /(bge|nomic|embed)/i;

/** 去掉引号、:latest、多余空格 */
function normalizeName(s) {
  return String(s == null ? '' : s)
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/^["']|["']$/g, '')
    .replace(/:latest$/i, '')
    .trim();
}

function isEmbeddingModel(name) { return EMBED_RE.test(String(name || '')); }

/** 9B 这类小模型要额外套格式规则（见网关 SMALL_MODEL_RULES） */
function isSmallModel(name) {
  // 允许传 "ollama/mutsumi-9b"、"mutsumi-9b:latest" 这类完整串
  const n = normalizeName(name).toLowerCase().split('/').pop();
  if (!n) return false;
  if (/^(mutsumi|qqbot)-9b$/.test(n)) return true;
  return SMALL_RE.test(' ' + n + ' ');
}

/** ["a","b"] 或 'a,b' → 清洗后的数组 */
function parseChainList(raw) {
  if (Array.isArray(raw)) return raw.map(normalizeName).filter(Boolean);
  const s = String(raw == null ? '' : raw).trim();
  if (!s) return [];
  const body = s.replace(/^\[/, '').replace(/\]$/, '');
  return body.split(',').map(x => normalizeName(x)).filter(Boolean);
}

/**
 * 把一项拆开：local:xxx / api:provider/model / provider/model / 裸名字（本地）
 * 返回 null 表示这项无效
 */
function parseChainItem(item) {
  const s = normalizeName(item);
  if (!s) return null;
  if (/^local:/i.test(s)) {
    const name = normalizeName(s.slice(6));
    return name ? { kind: 'local', name } : null;
  }
  if (/^api:/i.test(s)) {
    const rest = s.slice(4).trim();
    const i = rest.indexOf('/');
    if (i <= 0 || i === rest.length - 1) return null;
    return { kind: 'api', provider: rest.slice(0, i).toLowerCase(), model: rest.slice(i + 1) };
  }
  const i = s.indexOf('/');
  if (i > 0) return { kind: 'api', provider: s.slice(0, i).toLowerCase(), model: s.slice(i + 1) };
  return { kind: 'local', name: s };
}

/** 把一项还原成网关认识的模型串（ollama/xxx 或 provider/model） */
function chainItemToModel(item) {
  const p = parseChainItem(item);
  if (!p) return '';
  return p.kind === 'local' ? 'ollama/' + p.name : p.provider + '/' + p.model;
}

/**
 * 按可用性过滤出真正可以尝试的顺序
 * ctx = { localSet: Set|Array, providerConfigured: (id) => bool }
 */
function buildCandidates(chain, ctx) {
  const c = ctx || {};
  const localSet = c.localSet instanceof Set
    ? c.localSet
    : new Set((c.localSet || []).map(normalizeName));
  const out = [];
  const seen = new Set();
  for (const item of (chain || [])) {
    const p = parseChainItem(item);
    if (!p) continue;
    let model;
    if (p.kind === 'local') {
      if (!localSet.has(normalizeName(p.name))) continue;
      model = 'ollama/' + normalizeName(p.name);
    } else {
      if (typeof c.providerConfigured === 'function' && !c.providerConfigured(p.provider)) continue;
      model = p.provider + '/' + p.model;
    }
    if (seen.has(model)) continue;
    seen.add(model);
    out.push(model);
  }
  return out;
}

/**
 * 错误分类 → 处置建议
 * err.status 由 callModelRaw 挂上（HTTP 状态码）
 */
function classifyError(err) {
  const status = err && typeof err.status === 'number' ? err.status : 0;
  const msg = String((err && (err.message || err.code)) || '');

  if (status === 401 || status === 403) {
    return { kind: 'auth', cooldownMs: 0, retry: false, disable: true, hint: 'Key 无效或已过期（面板 → API 服务）' };
  }
  if (status === 429) {
    return { kind: 'quota', cooldownMs: 300000, retry: false, disable: false, hint: '额度或频率受限，5 分钟后重试' };
  }
  if (status === 404) {
    return { kind: 'missing', cooldownMs: 0, retry: false, disable: true, hint: '模型不存在或名字写错' };
  }
  if (status >= 500) {
    return { kind: 'server', cooldownMs: 30000, retry: true, disable: false, hint: '服务端错误，重试一次' };
  }
  if (err && err.code === 'PROVIDER_MISCONFIG') {
    return { kind: 'config', cooldownMs: 0, retry: false, disable: true, hint: msg };
  }
  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|socket hang up|EPIPE/i.test(msg)) {
    return { kind: 'network', cooldownMs: 60000, retry: false, disable: false, hint: '连不上（本地模型没起 / 网络不通）' };
  }
  if (/超时|timeout|ETIMEDOUT/i.test(msg)) {
    return { kind: 'network', cooldownMs: 60000, retry: false, disable: false, hint: '请求超时' };
  }
  return { kind: 'unknown', cooldownMs: 15000, retry: false, disable: false, hint: msg.slice(0, 80) };
}

/**
 * 粘性：切换成功后一段时间内不回切，避免抖动
 * get(kind) → 模型串或 ''
 */
function createSticky(ttlMs) {
  const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : 10 * 60 * 1000;
  const map = new Map();
  return {
    get(kind) {
      const v = map.get(kind);
      if (!v) return '';
      if (Date.now() - v.at > ttl) { map.delete(kind); return ''; }
      return v.model;
    },
    set(kind, model) { map.set(kind, { model: normalizeName(model) === model ? model : model, at: Date.now() }); },
    clear(kind) { if (kind) map.delete(kind); else map.clear(); },
    ttl,
  };
}

/** 判断某模型串是本地还是远程（用于是否要腾显存） */
function isLocalModel(model) {
  const p = parseChainItem(model);
  return !p || p.kind === 'local';
}

module.exports = {
  normalizeName,
  isEmbeddingModel,
  isSmallModel,
  parseChainList,
  parseChainItem,
  chainItemToModel,
  buildCandidates,
  classifyError,
  createSticky,
  isLocalModel,
};

// ---------------- 自测：node knowledge/models.js ----------------
if (require.main === module) {
  const assert = require('assert');
  const log = (...a) => console.log('[models]', ...a);

  assert.deepStrictEqual(parseChainList('["local:mutsumi-14b", " api:qwen/qwen-plus "]'),
    ['local:mutsumi-14b', 'api:qwen/qwen-plus']);
  assert.deepStrictEqual(parseChainList(['local:a', '']), ['local:a']);

  assert.deepStrictEqual(parseChainItem('local:mutsumi-9b'), { kind: 'local', name: 'mutsumi-9b' });
  assert.deepStrictEqual(parseChainItem('api:qwen/qwen-plus'), { kind: 'api', provider: 'qwen', model: 'qwen-plus' });
  assert.deepStrictEqual(parseChainItem('mutsumi-14b:latest'), { kind: 'local', name: 'mutsumi-14b' });
  assert.strictEqual(parseChainItem('api:qwen/'), null);
  assert.strictEqual(chainItemToModel('local:mutsumi-9b'), 'ollama/mutsumi-9b');

  assert.strictEqual(isSmallModel('mutsumi-9b'), true);
  assert.strictEqual(isSmallModel('ollama/mutsumi-9b:latest'), true, '带前缀/后缀的串也要认出来');
  assert.strictEqual(isSmallModel('mutsumi-14b'), false);
  assert.strictEqual(isSmallModel('qwen2.5-7b'), true);

  const cands = buildCandidates(
    ['local:mutsumi-14b', 'local:mutsumi-9b', 'api:qwen/qwen-plus', 'api:openrouter/x'],
    { localSet: ['mutsumi-9b'], providerConfigured: p => p === 'qwen' }
  );
  assert.deepStrictEqual(cands, ['ollama/mutsumi-9b', 'qwen/qwen-plus']);
  log('candidates ok:', cands.join(' → '));

  const c1 = classifyError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
  assert.strictEqual(c1.kind, 'network');
  assert.strictEqual(classifyError(Object.assign(new Error('x'), { status: 401 })).kind, 'auth');
  assert.strictEqual(classifyError(Object.assign(new Error('x'), { status: 429 })).kind, 'quota');
  assert.strictEqual(classifyError(Object.assign(new Error('x'), { status: 500 })).retry, true);

  const st = createSticky(50);
  st.set('chat', 'ollama/mutsumi-9b');
  assert.strictEqual(st.get('chat'), 'ollama/mutsumi-9b');
  setTimeout(() => {
    assert.strictEqual(st.get('chat'), '');
    log('全部通过');
  }, 80);
}
