// ============================================================
//  联网搜索：Bing（首选）→ DuckDuckGo HTML（兜底）
//  只取标题 / 链接 / 摘要，交给主模型组织语言，不直接回给用户
// ============================================================
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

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

async function getHtml(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.text();
}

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

function clean(list) {
  const seen = new Set();
  const out = [];
  for (const it of list) {
    if (!it.title || !it.url) continue;
    let host = '';
    try { host = new URL(it.url).hostname.replace(/^www\./, ''); } catch { continue; }
    const key = host + '|' + it.title.slice(0, 24);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...it, host });
  }
  return out;
}

async function search(query, opts = {}) {
  const limit = opts.limit || 5;
  const q = String(query || '').trim();
  if (!q) return [];

  // 1) Bing
  try {
    const html = await getHtml('https://cn.bing.com/search?q=' + encodeURIComponent(q) + '&setlang=zh-CN&ensearch=0');
    const list = clean(parseBing(html, limit + 2)).slice(0, limit);
    if (list.length) return list;
  } catch (e) { /* 换下一个 */ }

  // 2) DuckDuckGo HTML
  try {
    const html = await getHtml('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q));
    const list = clean(parseDdg(html, limit + 2)).slice(0, limit);
    if (list.length) return list;
  } catch (e) { /* 放弃 */ }

  return [];
}

// 把结果拼成给模型看的上下文
function formatForModel(list, query) {
  if (!list.length) return '';
  const lines = list.map((r, i) => `[${i + 1}] ${r.title}\n${r.snippet}\n来源：${r.host}`).join('\n\n');
  return '【联网搜索结果 · ' + new Date().toLocaleString('zh-CN') + '】\n查询：' + query + '\n\n' + lines;
}

module.exports = { search, formatForModel, parseBing, parseDdg };
