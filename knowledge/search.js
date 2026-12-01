// ============================================================
//  联网搜索：API 型（Bocha / Serper / Tavily / Google CSE）→ 抓取型（Bing → DuckDuckGo）
//  只取标题 / 链接 / 摘要，交给主模型组织语言，不直接回给用户
//  · 配了 key 的 API 源优先用，抓取型保底
//  · 每次搜索留下 lastTrace，面板与日志能看到「谁失败了、为什么」
// ============================================================
'use strict';

const fs = require('fs');
const path = require('path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const OVERRIDES = path.join(__dirname, '..', 'panel-data', 'overrides.json');

// ---------------- 工具 ----------------
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&ensp;/g, ' ')
    .replace(/&emsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function textOf(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

function readProviders() {
  try {
    const ov = JSON.parse(fs.readFileSync(OVERRIDES, 'utf8'));
    return (ov && ov.search && ov.search.providers) || {};
  } catch (e) { return {}; }
}

function timed(promise, ms) { return Promise.race([promise, new Promise((_, r) => setTimeout(() => r(new Error('timeout')), ms))]); }

async function getHtml(url, ms) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    signal: AbortSignal.timeout(ms || 15000),
  });
  if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
  return r.text();
}

async function postJson(url, body, headers, ms) {
  const r = await fetch(url, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(ms || 15000),
  });
  const txt = await r.text();
  if (!r.ok) { const e = new Error('HTTP ' + r.status + ' ' + txt.slice(0, 80)); e.status = r.status; throw e; }
  return JSON.parse(txt);
}

// ---------------- 抓取型 ----------------
function parseBing(html, limit) {
  const out = [];
  const re = /<li class="b_algo"[\s\S]*?<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)<\/li>/g;
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const head = m[3] || '';
    const pm = head.match(/<p[^>]*>([\s\S]*?)<\/p>/);
    out.push({ url: m[1], title: textOf(m[2]), snippet: textOf(pm ? pm[1] : '') });
  }
  return out;
}

function parseDdg(html, limit) {
  const out = [];
  const re = /<a rel="nofollow" class="result__a" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    out.push({ url: m[1], title: textOf(m[2]), snippet: textOf(m[3]) });
  }
  return out;
}

async function viaBing(q, limit) {
  const html = await getHtml('https://cn.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=zh-CN&ensearch=0', 12000);
  return parseBing(html, limit);
}

async function viaDdg(q, limit) {
  const html = await getHtml('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), 12000);
  return parseDdg(html, limit);
}

// ---------------- API 型 ----------------
async function viaBocha(q, limit, key) {
  const j = await postJson('https://api.bochaai.com/v1/web-search',
    { query: q, summary: true, count: Math.min(limit, 10) },
    { Authorization: 'Bearer ' + key });
  const arr = (((j || {}).data || {}).webPages || {}).value || [];
  return arr.map((x) => ({ url: x.url, title: x.name, snippet: x.snippet || x.summary || '' }));
}

async function viaSerper(q, limit, key) {
  const j = await postJson('https://google.serper.dev/search', { q, num: Math.min(limit, 10) }, { 'X-API-KEY': key });
  return ((j || {}).organic || []).map((x) => ({ url: x.link, title: x.title, snippet: x.snippet || '' }));
}

async function viaTavily(q, limit, key) {
  const j = await postJson('https://api.tavily.com/search', { api_key: key, query: q, max_results: Math.min(limit, 10) }, {});
  return ((j || {}).results || []).map((x) => ({ url: x.url, title: x.title, snippet: x.content || '' }));
}

async function viaGoogle(q, limit, key, cx) {
  const url = 'https://www.googleapis.com/customsearch/v1?key=' + encodeURIComponent(key) +
    '&cx=' + encodeURIComponent(cx) + '&num=' + Math.min(limit, 10) + '&q=' + encodeURIComponent(q);
  const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
  const txt = await r.text();
  if (!r.ok) { const e = new Error('HTTP ' + r.status + ' ' + txt.slice(0, 80)); e.status = r.status; throw e; }
  const j = JSON.parse(txt);
  return ((j || {}).items || []).map((x) => ({ url: x.link, title: x.title, snippet: x.snippet || '' }));
}

// ---------------- 清洗 ----------------
function clean(list) {
  const seen = new Set();
  const out = [];
  for (const it of list) {
    if (!it || !it.title || !it.url) continue;
    let host = '';
    try { host = new URL(it.url).hostname.replace(/^www\./, ''); } catch (e) { continue; }
    const key = host + '|' + String(it.title).slice(0, 24);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: it.url, title: it.title, snippet: String(it.snippet || '').slice(0, 400), host });
  }
  return out;
}

function classify(err) {
  const msg = String((err && err.message) || err || '');
  if (err && err.status === 401 || err && err.status === 403) return 'key 无效/被封';
  if (err && err.status === 429) return '额度或频率受限';
  if (err && err.status >= 500) return '服务端错误';
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|fetch failed/i.test(msg)) return '连不上（DNS/网络）';
  if (/timeout|超时/i.test(msg)) return '超时';
  if (/HTTP (\d{3})/.test(msg)) return 'HTTP ' + msg.match(/HTTP (\d{3})/)[1];
  return msg.slice(0, 80) || '未知';
}

const lastTrace = [];
function trace(name, ok, ms, n, err) {
  lastTrace.push({ provider: name, ok, ms, n: n || 0, error: ok ? '' : classify(err) });
  if (lastTrace.length > 20) lastTrace.splice(0, lastTrace.length - 20);
}

/**
 * 搜索：按 API 源 → 抓取源 的顺序尝试，第一个有结果的赢
 * opts: { limit, log }
 */
async function search(query, opts = {}) {
  const limit = opts.limit || 5;
  const q = String(query || '').trim();
  const log = opts.log || function () {};
  if (!q) return [];

  const p = readProviders();
  const api = [];
  if (p.bocha && p.bocha.key) api.push(['Bocha', () => viaBocha(q, limit, p.bocha.key)]);
  if (p.serper && p.serper.key) api.push(['Serper', () => viaSerper(q, limit, p.serper.key)]);
  if (p.tavily && p.tavily.key) api.push(['Tavily', () => viaTavily(q, limit, p.tavily.key)]);
  if (p.google && p.google.key && p.google.cx) api.push(['GoogleCSE', () => viaGoogle(q, limit, p.google.key, p.google.cx)]);

  const chain = []
    .concat(api)
    .concat([
      ['Bing', () => viaBing(q, limit + 2)],
      ['DuckDuckGo', () => viaDdg(q, limit + 2)],
    ]);

  lastTrace.length = 0;
  for (const [name, fn] of chain) {
    const t0 = Date.now();
    try {
      const raw = await fn();
      const list = clean(raw).slice(0, limit);
      if (list.length) {
        trace(name, true, Date.now() - t0, list.length);
        log(`搜索[${name}] ${q} → ${list.length} 条 / ${Date.now() - t0}ms`);
        return list;
      }
      trace(name, false, Date.now() - t0, 0, new Error('解析 0 条（页面结构变了或被反爬）'));
      log(`搜索[${name}] 0 条（${Date.now() - t0}ms），换下一个`);
    } catch (e) {
      trace(name, false, Date.now() - t0, 0, e);
      log(`搜索[${name}] 失败：${classify(e)}`);
    }
  }
  return [];
}

// 把结果拼成给模型看的上下文
function formatForModel(list, query) {
  if (!list.length) return '';
  const lines = list.map((r, i) => `[${i + 1}] ${r.title}\n${r.snippet}\n来源：${r.host}`).join('\n\n');
  return '【联网搜索结果 · ' + new Date().toLocaleString('zh-CN') + '】\n查询：' + query + '\n\n' + lines;
}

/** 面板用：现在配了哪些源、最近一次搜索各源的表现 */
function status() {
  const p = readProviders();
  return {
    providers: {
      bocha: !!(p.bocha && p.bocha.key),
      serper: !!(p.serper && p.serper.key),
      tavily: !!(p.tavily && p.tavily.key),
      google: !!(p.google && p.google.key && p.google.cx),
    },
    trace: lastTrace.slice(),
  };
}

module.exports = { search, formatForModel, parseBing, parseDdg, status, classify, readProviders };
