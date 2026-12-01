// 联网兜底：本地库里没有时去网上找
//   · 图片：百度图片接口，能搜到也能下载（实测可用）
//   · 音乐：网易云/Meting 能搜到曲目信息，但直链被版权墙挡住，多数歌下不到文件
//     → 能下就下，下不了就把「网上有这首」的信息回给用户
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const CACHE = path.join(ROOT, '联网下载');   // 联网下载的图和歌单独放这里（图片/ 音乐/）
const CACHE_IMG = path.join(CACHE, '图片');
const CACHE_MUSIC = path.join(CACHE, '音乐');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

async function httpGet(url, { headers = {}, timeout = 15000, retries = 2 } = {}) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      return await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      last = e;
      await new Promise(r => setTimeout(r, 600));
    }
  }
  throw last;
}

// ---------- 图片 ----------
async function baiduImages(keyword, count = 8, pn = 0) {
  const u = 'https://image.baidu.com/search/acjson?tn=resultjson_com&ipn=rj&word=' +
    encodeURIComponent(keyword) + '&pn=' + Number(pn || 0) + '&rn=' + count;
  const r = await httpGet(u, { headers: { Referer: 'https://image.baidu.com/' } });
  const txt = await r.text();
  let j;
  try { j = JSON.parse(txt.replace(/\\(?!["\\/bfnrtu])/g, '\\\\')); } catch { return []; }
  return (j.data || [])
    .filter(x => x && (x.middleURL || x.thumbURL || x.hoverURL))
    .map(x => 'https://' + String(x.middleURL || x.thumbURL || x.hoverURL).replace(/^https?:\/\//, ''))
    .filter(Boolean);
}

// 必应图片：百度反爬后的主力源（从异步结果 HTML 里提 murl）
async function bingImages(keyword, count = 8, pn = 0) {
  const q = encodeURIComponent(keyword);
  const first = pn > 0 ? Number(pn) + 1 : 1;   // 必应的 first 是“从第几条开始”，不是页码
  const u = 'https://www.bing.com/images/async?q=' + q + '&first=' + first +
    '&count=' + Math.max(35, count) + '&mmasync=1&adlt=off';
  const r = await httpGet(u, { headers: { Referer: 'https://www.bing.com/images/search?q=' + q }, timeout: 15000 });
  const html = await r.text();
  const out = [];
  let m;
  const re1 = /murl&quot;:&quot;(https?:[^&]+?)&quot;/g;
  while ((m = re1.exec(html))) out.push(m[1].replace(/\\\//g, '/'));
  const re2 = /"murl":"(https?:[^"]+?)"/g;
  while ((m = re2.exec(html))) out.push(m[1].replace(/\\\//g, '/'));
  return Array.from(new Set(out)).slice(0, Math.max(count, 8));
}

async function searchImage(keyword, count = 8, pn = 0) {
  try {
    const list = await baiduImages(keyword, count, pn);
    if (list.length) return list;
  } catch (e) { /* 换下一个源 */ }
  try {
    const list = await bingImages(keyword, count, pn);
    if (list.length) return list;
  } catch (e) { /* 两个源都不行就返回空 */ }
  return [];
}

async function downloadImage(url, tag = 'img', opts = {}) {
  const timeout = opts.timeout || 20000;
  let referer = 'https://image.baidu.com/';
  try { referer = new URL(url).origin + '/'; } catch (e) {}
  let r = null, lastErr = null;
  for (const h of [{ Referer: referer }, {}, { Referer: 'https://www.bing.com/' }]) {
    try {
      const resp = await httpGet(url, { headers: h, timeout, retries: 0 });
      if (resp.ok) { r = resp; break; }
      lastErr = new Error('HTTP ' + resp.status);
    } catch (e) { lastErr = e; }
  }
  if (!r) throw lastErr || new Error('下载失败');
  const ct = (r.headers.get('content-type') || '').toLowerCase();
  if (!ct.startsWith('image/')) throw new Error('不是图片: ' + ct);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 8 * 1024) throw new Error('太小: ' + buf.length);
  if (buf.length > 8 * 1024 * 1024) throw new Error('太大: ' + buf.length);
  const ext = ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : ct.includes('gif') ? '.gif' : '.jpg';
  fs.mkdirSync(CACHE_IMG, { recursive: true });
  const out = path.join(CACHE_IMG, `${tag}-${Date.now()}${ext}`);
  fs.writeFileSync(out, buf);
  return out;
}

// 搜索图越攒越多，只留最近的：搜索图 120 张、预览图 40 张
function pruneSearchCache() {
  try {
    const all = fs.readdirSync(CACHE_IMG)
      .filter(f => /^(搜索_|preview-)/.test(f))
      .map(f => {
        const p = path.join(CACHE_IMG, f);
        return { p, t: fs.statSync(p).mtimeMs, preview: f.startsWith('preview-') };
      })
      .sort((a, b) => b.t - a.t);
    const keep = { normal: 120, preview: 40 };
    const seen = { normal: 0, preview: 0 };
    for (const f of all) {
      const k = f.preview ? 'preview' : 'normal';
      seen[k]++;
      if (seen[k] > keep[k]) { try { fs.unlinkSync(f.p); } catch (e) {} }
    }
  } catch (e) { /* 清不掉就算了 */ }
}

// 搜图并下载多张，返回 [{ file, url }]（给"列候选"用）
async function searchImageMany(keyword, want = 10, log, pn = 0) {
  const urls = await searchImage(keyword, Math.max(want * 3, 20), pn);
  const out = [];
  const tag = '搜索_' + String(keyword || '').replace(/[^\u4e00-\u9fa5a-z0-9]/gi, '').slice(0, 8);
  // 并发下载：单张 8 秒超时，整体不超过 45 秒（有的图床很慢，不能一张张死等）
  const deadline = Date.now() + 45000;
  let idx = 0;
  async function worker() {
    while (out.length < want && Date.now() < deadline) {
      const i = idx++;
      if (i >= urls.length) return;
      try {
        const p = await downloadImage(urls[i], tag, { timeout: 8000 });
        if (out.length >= want) return;
        out.push({ file: p, url: urls[i] });
        if (log) log('联网找图 ' + out.length + '/' + want + ' ← ' + urls[i].slice(0, 60));
      } catch (e) { /* 这张不行就继续 */ }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  pruneSearchCache();
  return out;
}

// 搜图并下载第一张能下的
async function fetchImage(keyword, log) {
  const urls = await searchImage(keyword, 8);
  if (!urls.length) return null;
  const shuffled = urls.slice(0, 5).sort(() => Math.random() - 0.5);
  for (const u of shuffled) {
    try {
      const p = await downloadImage(u, keyword.replace(/\s+/g, '_').slice(0, 12));
      if (log) log(`联网找图：${keyword} ← ${u.slice(0, 60)}`);
      return p;
    } catch (e) { /* 换下一张 */ }
  }
  return null;
}

// ---------- 音乐 ----------
// 返回 [{ title, author, url }]，url 是 Meting 代理出的地址（可能下载不到）
async function searchSong(keyword, server = 'netease') {
  const u = `https://api.i-meto.com/meting/api?server=${server}&type=search&id=${encodeURIComponent(keyword)}`;
  const r = await httpGet(u, { timeout: 8000, retries: 0 });
  const t = await r.text();
  let j;
  try { j = JSON.parse(t); } catch { return []; }
  if (!Array.isArray(j)) return [];
  return j.slice(0, 6).map(x => ({
    title: x.title || '',
    author: x.author || '',
    url: x.url ? (x.url.startsWith('http') ? x.url : 'https://api.i-meto.com' + x.url) : '',
  })).filter(x => x.title);
}

// ---------------- 搜歌（多源 + 归因） ----------------
const faults = require(path.join(__dirname, 'faults.js'));
const SONG_SERVERS = ['netease', 'tencent', 'kugou', 'kuwo'];

function classifyErr(e) {
  const msg = String((e && e.message) || e || '');
  if (e && (e.status === 401 || e.status === 403)) return 'key 无效/被封';
  if (e && e.status === 429) return '频率受限';
  if (e && e.status >= 500) return '服务端错误';
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|fetch failed/i.test(msg)) return '连不上（DNS/网络）';
  if (/timeout|超时/i.test(msg)) return '超时';
  if (/HTTP (\d{3})/.test(msg)) return 'HTTP ' + msg.match(/HTTP (\d{3})/)[1];
  return msg.slice(0, 60) || '未知';
}

/**
 * 多源搜歌：meting 的四个服务端轮流试，全失败则退回网易官方元数据（只有歌名，没直链）
 * 返回 { list, trace, server, noLink }
 */
async function searchSongEx(keyword, opts = {}) {
  const limit = opts.limit || 6;
  const servers = opts.servers || SONG_SERVERS;
  const trace = [];
  for (const srv of servers) {
    const t0 = Date.now();
    try {
      const u = `https://api.i-meto.com/meting/api?server=${srv}&type=search&id=${encodeURIComponent(keyword)}`;
      const r = await httpGet(u, { timeout: 8000, retries: 0 });
      if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
      const t = await r.text();
      let j = null;
      try { j = JSON.parse(t); } catch (e) { throw new Error('返回不是 JSON（接口可能改了）'); }
      if (!Array.isArray(j)) throw new Error('返回格式不对');
      const list = j.slice(0, limit).map(x => ({
        title: x.title || '',
        author: x.author || '',
        url: x.url ? (x.url.startsWith('http') ? x.url : 'https://api.i-meto.com' + x.url) : '',
      })).filter(x => x.title && x.url);
      if (!list.length) {
        trace.push({ provider: srv, ok: false, ms: Date.now() - t0, n: 0, error: '0 条' });
        faults.fail('song', srv, '0 条', { detail: keyword });
        continue;
      }
      trace.push({ provider: srv, ok: true, ms: Date.now() - t0, n: list.length });
      return { list, trace, server: srv };
    } catch (e) {
      const why = classifyErr(e);
      trace.push({ provider: srv, ok: false, ms: Date.now() - t0, n: 0, error: why });
      faults.fail('song', srv, why, { detail: keyword });
    }
  }
  try {
    const meta = await searchSongMeta(keyword);
    if (meta.length) {
      trace.push({ provider: 'netease-meta', ok: true, n: meta.length, error: '' });
      return { list: meta, trace, server: 'meta', noLink: true };
    }
  } catch (e) { /* 忽略 */ }
  return { list: [], trace, server: '' };
}

async function downloadSong(url, name = 'song') {
  if (!url) throw new Error('没有直链');
  const r = await httpGet(url, { timeout: 20000, retries: 0 });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const ct = (r.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('audio') && !ct.includes('octet-stream')) throw new Error('不是音频: ' + ct);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 100 * 1024) throw new Error('文件太小: ' + buf.length);
  fs.mkdirSync(CACHE_MUSIC, { recursive: true });
  const out = path.join(CACHE_MUSIC, name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) + '-' + Date.now() + '.mp3');
  fs.writeFileSync(out, buf);
  return out;
}

// 网易云官方搜索（快、稳，但拿不到直链）：作为 Meting 超时时的信息兜底
async function searchSongMeta(keyword) {
  try {
    const u = 'https://music.163.com/api/search/get/web?s=' + encodeURIComponent(keyword) + '&type=1&limit=5';
    const r = await httpGet(u, { timeout: 8000, retries: 1 });
    const j = await r.json();
    const songs = (j.result && j.result.songs) || [];
    return songs.slice(0, 3).map(x => ({
      title: x.name || '',
      author: (x.artists || []).map(a => a.name).join('/'),
      url: '',
    })).filter(x => x.title);
  } catch { return []; }
}

// 搜歌 + 尝试下载；下载不到时返回找到的曲目信息
async function fetchSong(keyword, log) {
  let list = [];
  try { list = await searchSong(keyword); } catch (e) { if (log) log('Meting 搜索失败: ' + e.message); }
  if (!list.length) list = await searchSongMeta(keyword);
  if (!list.length) return { ok: false, candidates: [] };
  for (const c of list.slice(0, 2)) {
    if (!c.url) continue;
    try {
      const p = await downloadSong(c.url, c.title);
      if (log) log(`联网下歌：${c.title} - ${c.author}`);
      return { ok: true, file: p, song: c, candidates: list };
    } catch (e) { /* 换下一首 */ }
  }
  return { ok: false, candidates: list };
}

// ---------- B 站音频（实测可用：匿名 Cookie 就能搜到并下到音频流） ----------
let biliCookie = { value: '', ts: 0 };

async function biliCookieGet() {
  if (biliCookie.value && Date.now() - biliCookie.ts < 30 * 60 * 1000) return biliCookie.value;
  try {
    const r = await httpGet('https://www.bilibili.com/', { timeout: 10000, retries: 0 });
    const list = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    const ck = list.map(c => c.split(';')[0]).join('; ');
    biliCookie = { value: ck, ts: Date.now() };
    return ck;
  } catch { return ''; }
}

async function biliGet(url, { referer = 'https://www.bilibili.com/', timeout = 15000 } = {}) {
  const cookie = await biliCookieGet();
  const headers = { 'User-Agent': UA, Referer: referer };
  if (cookie) headers.Cookie = cookie;
  return fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
}

// 搜视频，返回 [{ bvid, title, sec }]
async function searchBili(keyword, limit = 10, page = 1) {
  const r = await biliGet('https://api.bilibili.com/x/web-interface/search/type?search_type=video&page=' + page + '&keyword=' + encodeURIComponent(keyword));
  const j = await r.json();
  if (j.code !== 0) return [];
  const list = (j.data && j.data.result) || [];
  return list.slice(0, limit).map(v => {
    const d = String(v.duration || '0:00').split(':').map(Number);
    const sec = d.length === 2 ? d[0] * 60 + d[1] : (d.length === 3 ? d[0] * 3600 + d[1] * 60 + d[2] : 0);
    return { bvid: v.bvid, title: String(v.title || '').replace(/<[^>]+>/g, '').trim(), sec };
  }).filter(x => x.bvid);
}

// 下载视频的音频流并转成 mp3
async function downloadBiliAudio(bvid, destDir, log, niceName) {
  const pj = await (await biliGet('https://api.bilibili.com/x/player/pagelist?bvid=' + bvid)).json();
  const cid = pj.data && pj.data[0] && pj.data[0].cid;
  if (!cid) throw new Error('拿不到 cid');
  const uj = await (await biliGet(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&fnval=16&fourk=1`)).json();
  const dash = uj.data && uj.data.dash;
  const audio = dash && (dash.audio || []).slice().sort((a, b) => b.bandwidth - a.bandwidth)[0];
  if (!audio) throw new Error('没有音频流');

  const ar = await biliGet(audio.baseUrl || audio.base_url, { referer: 'https://www.bilibili.com/video/' + bvid, timeout: 60000 });
  if (!ar.ok) throw new Error('音频 HTTP ' + ar.status);
  const buf = Buffer.from(await ar.arrayBuffer());
  if (buf.length < 200 * 1024) throw new Error('音频太小: ' + buf.length);

  fs.mkdirSync(destDir, { recursive: true });
  const safe = String(niceName || ('bili-' + bvid)).replace(/[\\/:*?"<>|【】\[\]]/g, '').trim().slice(0, 50) || ('bili-' + bvid);
  const raw = path.join(destDir, safe + '.m4s');
  fs.writeFileSync(raw, buf);
  const mp3 = path.join(destDir, safe + '.mp3');
  const { execFileSync } = require('child_process');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-vn', '-ac', '2', '-b:a', '128k', mp3], { timeout: 120000 });
  try { fs.unlinkSync(raw); } catch {}
  if (log) log(`B站下歌：${bvid}  ${Math.round(buf.length / 1024)}KB → mp3 ${Math.round(fs.statSync(mp3).size / 1024)}KB`);
  return mp3;
}

module.exports = {
  searchImageMany, searchImage, downloadImage, fetchImage, searchSong, searchSongEx, searchSongMeta, downloadSong, fetchSong, searchBili, downloadBiliAudio, CACHE, CACHE_IMG, CACHE_MUSIC };
