// ============================================================
//  白名单原创曲 · 歌词表生成器 (tools/rvc_cover/lyrics/build_lyrics.js)
//  数据源：QQ音乐（c.y.qq.com 网页接口：搜索 song + 歌词 lyric），LRC 清理后按乐队存 JSON
//  （网易云 music.163.com 对高频请求会 405/406 封 IP，故不用）
//  输出：tools/rvc_cover/lyrics/<乐队>.json + _index.json + 歌词表.txt
//  用法：
//    node tools\rvc_cover\lyrics\build_lyrics.js            # 增量（已有歌词的跳过，缺的补抓）
//    node tools\rvc_cover\lyrics\build_lyrics.js --force    # 全部重抓
//    node tools\rvc_cover\lyrics\build_lyrics.js --band "MyGO!!!!!" [--limit 5]
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..', '..');
const cover = require(path.join(__dirname, '..', 'run-cover.js'));
let fetchSrc = null;
try { fetchSrc = require(path.join(__dirname, '..', 'fetch-source.js')); } catch (e) { fetchSrc = null; }
const CATALOG = path.join(__dirname, '..', 'whitelist', '原创曲目录.json');
const OUT_DIR = __dirname;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

const norm = cover.norm;
function normBand(s) { return cover.normBand(s); }
function safeFile(s) { return String(s).replace(/[\\/:*?"<>|]/g, '_'); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function aliasesOf(band) {
  const k = normBand(band);
  const base = (fetchSrc && fetchSrc.BAND_ALIASES && fetchSrc.BAND_ALIASES[k]) || [band];
  return Array.from(new Set([band, ...base])).map(norm).filter(Boolean);
}
function authorMatches(author, band) {
  const na = norm(author);
  if (!na) return false;
  for (const al of aliasesOf(band)) if (al && na.includes(al)) return true;
  if (/bangdream|bandori|bushiroad|バンドリ/.test(na)) return true;
  return false;
}
function titleScore(cand, want) {
  const a = norm(cand), b = norm(want);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b)) return 0.95;
  if (b.includes(a) && a.length >= b.length * 0.6) return 0.85;
  return cover.similarity(a, b);
}

// 候选标题里不想要的版本（伴奏/纯音乐/翻唱/改版…）
const BAD_CAND_RE = /(?:instrumental|inst\.|伴奏|纯音乐|カラオケ|karaoke|off\s*vocal|翻唱|cover|remix|dj|钢琴|piano|fingerstyle|guitar|8bit|nightcore|slowed|reverb|loop|live|现场|演唱会|live\s*ver|tv\s*size|short|片段|试听|preview)/i;

// ---------- QQ音乐接口 ----------
async function qqJson(url, tries = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' }, signal: AbortSignal.timeout(12000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      let t = await r.text();
      let j = null;
      try { j = JSON.parse(t); } catch (e) { throw new Error('not json'); }
      return j;
    } catch (e) { lastErr = e; await sleep(700 * attempt); }
  }
  throw lastErr || new Error('qq fail');
}

function decodeEntities(s) {
  return String(s || '')
    .replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (m, n) => { try { return String.fromCharCode(Number(n)); } catch (e) { return m; } })
    .replace(/&amp;/g, '&');
}

async function searchQQ(keyword, limit = 8) {
  const j = await qqJson('https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=' + encodeURIComponent(keyword) + '&format=json&p=1&n=' + limit + '&cr=1&new_json=1');
  const list = (((j.data || {}).song || {}).list) || [];
  return list.map(s => ({
    mid: s.songmid || (s.file && s.file.media_mid) || '',
    name: s.title || s.songname || '',
    author: (s.singer || []).map(x => x.name).filter(Boolean).join('/'),
    interval: s.interval || 0,
  })).filter(x => x.mid && x.name);
}

async function fetchLyricQQ(mid) {
  const j = await qqJson('https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' + mid + '&format=json&nobase64=1&g_tk=5381');
  let lrc = j && j.lyric ? decodeEntities(j.lyric) : '';
  return cleanLrc(lrc);
}

// ---------- 酷狗音乐（第二备源） ----------
async function kgGet(url, tries = 3) {
  let lastErr = null;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.kugou.com/' }, signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } catch (e) { lastErr = e; await sleep(600 * attempt); }
  }
  throw lastErr || new Error('kg fail');
}
async function searchKugou(keyword, limit = 10) {
  const t = await kgGet('https://songsearch.kugou.com/song_search_v2?keyword=' + encodeURIComponent(keyword) + '&page=1&pagesize=' + limit + '&platform=WebFilter&userid=-1&clientver=2000&iscorrection=1&privilege_filter=0&filter=10');
  let j = null; try { j = JSON.parse(t); } catch (e) { return []; }
  const lists = ((j.data || {}).lists) || [];
  return lists.map(s => ({ hash: s.FileHash || '', name: s.SongName || '', author: s.SingerName || '', dur: s.Duration || 0 })).filter(x => x.hash && x.name);
}
async function fetchLyricKugou(hash, wantTitle, band) {
  try {
    const t = await kgGet('https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&hash=' + hash);
    const j = JSON.parse(t);
    const cands = (j.candidates || []).filter(c => c && c.id && c.accesskey);
    // 优先歌手/曲名都对得上的候选
    cands.sort((a, b) => {
      const sa = (authorMatches(a.singer || '', band) ? 2 : 0) + titleScore(a.song || '', wantTitle) * 2;
      const sb = (authorMatches(b.singer || '', band) ? 2 : 0) + titleScore(b.song || '', wantTitle) * 2;
      return sb - sa;
    });
    for (const c of cands.slice(0, 3)) {
      try {
        const dt = await kgGet('https://lyrics.kugou.com/download?ver=1&client=pc&id=' + c.id + '&accesskey=' + c.accesskey + '&fmt=lrc&charset=utf8');
        const dj = JSON.parse(dt);
        if (!dj.content) continue;
        const lrc = Buffer.from(dj.content, 'base64').toString('utf8').replace(/^\uFEFF/, '');
        const lyrics = cleanLrc(lrc);
        if (lyrics && lyrics.length >= 20 && !PLACEHOLDER_RE.test(lyrics)) return { lyrics, id: String(c.id), songTitle: c.song || wantTitle, author: c.singer || '' };
      } catch (e) { }
    }
  } catch (e) { }
  return null;
}

const CREDIT_RE = /^\s*(作词|作曲|编曲|作詞|作曲|編曲|词|曲|词曲|编|混音|母带|母帶|制作人|監製|监制|プロデュース|Lyricist|Lyrics|Composer|Music|Arranger|Mix|Mastering|Producer|Produced|Vocals?|演唱|歌|OP|ED|劇伴|剧伴)\s*[:：]/i;
const META_RE = /^\[(ti|ar|al|by|offset|re|ve|length|kana)\s*:/i;
function cleanLrc(lrc) {
  const out = [];
  for (let line of String(lrc || '').split(/\r?\n/)) {
    if (META_RE.test(line.trim())) continue;
    line = line.replace(/^(\s*\[[^\]]+\])+/g, '').trim();
    if (!line) continue;
    if (CREDIT_RE.test(line)) continue;
    // 开头「曲名 - 歌手」行
    if (out.length < 1 && /\s-\s|\s–\s/.test(line)) continue;
    out.push(line);
  }
  const ded = [];
  for (const l of out) if (!ded.length || ded[ded.length - 1] !== l) ded.push(l);
  return ded.join('\n');
}

// 硬排除的版本（伴奏/纯音乐/翻唱/改版…）
const HARD_BAD_RE = /(?:instrumental|inst\.|インスト|インストゥルメンタル|伴奏|纯音乐|纯音樂|カラオケ|karaoke|off\s*vocal|翻唱|cover|remix|mashup|dj版|8bit|nightcore|slowed|reverb|loop|钢琴|piano|fingerstyle|guitar|笛|八音盒)/i;
// 软排除：能唱但有差异的版本，降优先级
const WEAK_VAR_RE = /(?:acoustic|アコースティック|tv\s*size|テレビサイズ|short|片段|live|现场|演唱会|パラレル|parallel|ver\.?|remix)/i;
const PLACEHOLDER_RE = /(?:没有填词|纯音乐|請欣賞|请欣赏|暂无歌词|歌词正在|此歌曲为|该歌曲为)/; 

// ---------- utaten.com（第三备源，日文歌词站） ----------
async function httpText(url, opts = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= (opts.tries || 1); attempt++) {
    try {
      const r = await fetch(url, { headers: Object.assign({ 'User-Agent': UA }, opts.headers || {}), signal: AbortSignal.timeout(opts.timeout || 8000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.text();
    } catch (e) { lastErr = e; await sleep(500 * attempt); }
  }
  throw lastErr || new Error('http fail');
}
function stripHtmlText(s) {
  return decodeEntities(String(s || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}
async function searchUtaten(title, band) {
  const out = [];
  const variants = Array.from(new Set([
    title,
    title.replace(/[‘’'"″]/g, '').replace(/\s+/g, ' ').trim(),
    title.replace(/[（(][^）)]*[）)]/g, '').trim(),
    title.replace(/[‘’'"″]/g, '').replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, ' ').trim(),
  ].filter(Boolean)));
  const tryOne = async (qt, withBand) => {
    const u = 'https://utaten.com/lyric/search?sort=popular_sort_asc&artist_name=' + encodeURIComponent(withBand ? band : '') + '&title=' + encodeURIComponent(qt);
    let h = '';
    try { h = await httpText(u, { headers: { Referer: 'https://utaten.com/' } }); } catch (e) { return; }
    const links = [...h.matchAll(/href="(\/lyric\/[^"]+\/?)"[^>]*>([\s\S]{0,100}?)<\/a>/g)];
    const seen = new Set();
    for (const m of links) {
      const path = m[1], txt = stripHtmlText(m[2]);
      if (!txt || seen.has(path)) continue;
      seen.add(path);
      out.push({ path, name: txt });
    }
  };
  for (const v of variants.slice(0, 2)) {
    await tryOne(v, true);
    if (out.some(x => titleScore(x.name, title) >= 0.85)) break;
  }
  if (!out.some(x => titleScore(x.name, title) >= 0.85)) await tryOne(variants[0], false);
  return out.filter(x => titleScore(x.name, title) >= 0.85 && !HARD_BAD_RE.test(x.name));
}
async function fetchLyricUtaten(path) {
  try {
    const h = await httpText('https://utaten.com' + path, { headers: { Referer: 'https://utaten.com/' } });
    const start = h.indexOf('class="hiragana"');
    if (start < 0) return '';
    const gt = h.indexOf('>', start);
    const end = h.indexOf('</div>', gt);
    let seg = h.slice(gt + 1, end > gt ? end : gt + 8000);
    seg = seg.replace(/<span class="rt"[^>]*>[\s\S]*?<\/span>/g, '');
    seg = seg.replace(/<br\s*\/?>/gi, '\n');
    seg = decodeEntities(seg.replace(/<[^>]+>/g, ''));
    const lines = [];
    for (let l of seg.split(/\r?\n/)) {
      l = l.trim();
      if (!l) continue;
      if (CREDIT_RE.test(l)) continue;
      lines.push(l);
    }
    const ded = []; for (const l of lines) if (!ded.length || ded[ded.length - 1] !== l) ded.push(l);
    return ded.join('\n');
  } catch (e) { return ''; }
}

async function findLyricsFor(band, title) {
  const cands = [];
  const addList = (list) => {
    for (const s of list) {
      if (!s || !s.mid || !s.name) continue;
      if (HARD_BAD_RE.test(s.name)) continue;
      const ts = titleScore(s.name, title);
      if (ts < 0.85) continue;
      const am = authorMatches(s.author, band);
      if (!am && ts < 0.98) continue;
      let sc = ts * 3 + (am ? 2 : 0) + (ts === 1 ? 1.5 : 0);
      if (WEAK_VAR_RE.test(s.name)) sc -= 1.2;
      cands.push({ s, sc });
    }
  };
  try { addList(await searchQQ(title + ' ' + band, 12)); } catch (e) { }
  if (!cands.length || cands[0].sc < 3) {
    try { addList(await searchQQ(title, 10)); } catch (e) { }
  }
  // 去重（按 mid）并按分排序
  const seen = new Set(); const uniq = [];
  cands.sort((a, b) => b.sc - a.sc);
  for (const c of cands) {
    if (seen.has(c.s.mid)) continue;
    seen.add(c.s.mid); uniq.push(c);
  }
  for (const c of uniq.slice(0, 3)) {
    try {
      const lyrics = await fetchLyricQQ(c.s.mid);
      if (lyrics && lyrics.length >= 20 && !PLACEHOLDER_RE.test(lyrics)) {
        return { lyrics, source: 'qqmusic', id: c.s.mid, songTitle: c.s.name, author: c.s.author };
      }
    } catch (e) { }
  }
  // 2) 酷狗音乐备源（先 曲名+乐队，不行再仅曲名）
  try {
    let list = [];
    try { list = await searchKugou(title + ' ' + band, 10); } catch (e) { }
    let kc = [];
    const collect = (arr) => {
      for (const s of arr) {
        if (HARD_BAD_RE.test(s.name)) continue;
        const ts = titleScore(s.name, title);
        if (ts < 0.85) continue;
        const am = authorMatches(s.author, band);
        if (!am && ts < 0.98) continue;
        let sc = ts * 3 + (am ? 2 : 0) + (ts === 1 ? 1.5 : 0);
        if (WEAK_VAR_RE.test(s.name)) sc -= 1.2;
        kc.push({ s, sc });
      }
    };
    collect(list);
    if (!kc.some(x => x.sc >= 3)) {
      try { collect(await searchKugou(title, 10)); } catch (e) { }
    }
    const seen = new Set(); kc.sort((a, b) => b.sc - a.sc);
    const uniqK = kc.filter(x => { if (seen.has(x.s.hash)) return false; seen.add(x.s.hash); return true; });
    for (const c of uniqK.slice(0, 2)) {
      const r = await fetchLyricKugou(c.s.hash, title, band);
      if (r) return { lyrics: r.lyrics, source: 'kugou', id: r.id, songTitle: r.songTitle, author: r.author };
    }
  } catch (e) { }
  // 3) utaten.com 日文歌词站（第三备源）
  try {
    const us = await searchUtaten(title, band);
    for (const c of us.slice(0, 2)) {
      const lyrics = await fetchLyricUtaten(c.path);
      if (lyrics && lyrics.length >= 20 && !PLACEHOLDER_RE.test(lyrics)) return { lyrics, source: 'utaten', id: c.path, songTitle: c.name, author: band };
    }
  } catch (e) { }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  let onlyBand = '', limit = 0;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--band') onlyBand = args[++i] || '';
    if (args[i] === '--limit') limit = Number(args[++i]) || 0;
  }
  const cat = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const bands = cat.bands || {};
  const bandNames = Object.keys(bands).filter(b => !onlyBand || normBand(b) === normBand(onlyBand) || b === onlyBand);
  const store = {};
  for (const b of bandNames) {
    const f = path.join(OUT_DIR, safeFile(b) + '.json');
    try { store[b] = JSON.parse(fs.readFileSync(f, 'utf8')); if (!store[b].songs) store[b].songs = {}; }
    catch (e) { store[b] = { band: b, updated: '', songs: {} }; }
  }
  const tasks = [];
  for (const b of bandNames) {
    const seen = new Set();
    for (const t of (bands[b] || [])) {
      const k = norm(t);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const cur = store[b].songs[t];
      if (!force && cur && cur.lyrics) continue;
      tasks.push({ band: b, title: t });
    }
  }
  if (limit > 0) tasks.splice(limit);
  console.log('[lyrics] 待抓 ' + tasks.length + ' 首（乐队 ' + bandNames.length + '，源=QQ音乐）');
  let ok = 0, miss = 0, done = 0;
  const WORKERS = 1;
  let idx = 0;
  async function worker() {
    while (true) {
      const my = idx++;
      if (my >= tasks.length) return;
      const t = tasks[my];
      let r = null;
      try { r = await findLyricsFor(t.band, t.title); } catch (e) { r = null; }
      store[t.band].songs[t.title] = r
        ? { lyrics: r.lyrics, source: r.source, id: r.id, songTitle: r.songTitle, author: r.author, fetchedAt: new Date().toISOString().slice(0, 10) }
        : { lyrics: '', source: 'none', fetchedAt: new Date().toISOString().slice(0, 10) };
      if (r) ok++; else miss++;
      done++;
      try { fs.writeFileSync(path.join(OUT_DIR, safeFile(t.band) + '.json'), JSON.stringify(store[t.band], null, 1), 'utf8'); } catch (e) { }
      if (done % 10 === 0 || done === tasks.length) console.log('[lyrics] ' + done + '/' + tasks.length + ' 有=' + ok + ' 无=' + miss + ' | ' + t.band + ' - ' + t.title);
      await sleep(120);
    }
  }
  await Promise.all(Array.from({ length: WORKERS }, worker));

  // 写盘
  const index = { generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '), source: 'QQ音乐 (c.y.qq.com)', bands: {} };
  let txt = '# 睦子米翻唱 · 歌词表（白名单 14 队原创曲）\n# 生成时间: ' + index.generatedAt + '\n\n';
  for (const b of Object.keys(bands)) {
    const bf = safeFile(b) + '.json';
    let st;
    const f = path.join(OUT_DIR, bf);
    if (store[b]) {
      store[b].updated = index.generatedAt;
      fs.writeFileSync(f, JSON.stringify(store[b], null, 1), 'utf8');
      st = store[b];
    } else if (fs.existsSync(f)) {
      st = JSON.parse(fs.readFileSync(f, 'utf8'));
    } else { st = { band: b, songs: {} }; }
    const songs = st.songs || {};
    const titles = Array.from(new Set((bands[b] || [])));
    const have = titles.filter(t => songs[t] && songs[t].lyrics);
    const missing = titles.filter(t => !(songs[t] && songs[t].lyrics));
    index.bands[b] = { file: bf, total: titles.length, have: have.length, missing };
    txt += '===== ' + b + '（' + have.length + '/' + titles.length + '）=====\n';
    for (const t of titles) {
      const s = songs[t];
      if (s && s.lyrics) { txt += '\n--- ' + t + ' ---\n' + s.lyrics + '\n'; }
    }
    txt += '\n';
  }
  fs.writeFileSync(path.join(OUT_DIR, '_index.json'), JSON.stringify(index, null, 1), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, '歌词表.txt'), txt, 'utf8');
  const tot = Object.values(index.bands).reduce((a, x) => a + x.total, 0);
  const hav = Object.values(index.bands).reduce((a, x) => a + x.have, 0);
  console.log('[lyrics] DONE 总计 ' + hav + '/' + tot);
  for (const b of Object.keys(index.bands)) console.log('  ' + b + ': ' + index.bands[b].have + '/' + index.bands[b].total + (index.bands[b].missing.length ? '  缺: ' + index.bands[b].missing.slice(0, 6).join('、') + (index.bands[b].missing.length > 6 ? '…' : '') : ''));
}

if (require.main === module) {
  main().catch(e => { console.error(e); process.exit(1); });
}
module.exports = { findLyricsFor, cleanLrc, titleScore, authorMatches, safeFile, searchQQ, fetchLyricQQ, OUT_DIR };
