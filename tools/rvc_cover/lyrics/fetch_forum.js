// 论坛/专栏/视频简介 提取歌词（补歌用）  node tools\rvc_cover\lyrics\fetch_forum.js [--band X] [--limit N]
'use strict';
const fs = require('fs');
const path = require('path');
const OUT_DIR = __dirname;
const CATALOG = path.join(__dirname, '..', 'whitelist', '原创曲目录.json');
const cover = require(path.join(__dirname, '..', 'run-cover.js'));
const norm = cover.norm;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const safeFile = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let ck = '';
async function biliInit() {
  try {
    const r = await fetch('https://www.bilibili.com/', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
    ck = (typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []).map(c => c.split(';')[0]).join('; ');
  } catch (e) { }
}
async function bget(url, ref) {
  const h = { 'User-Agent': UA, Referer: ref || 'https://www.bilibili.com/' };
  if (ck) h.Cookie = ck;
  const r = await fetch(url, { headers: h, signal: AbortSignal.timeout(15000) });
  return await r.text();
}
async function bjson(url, ref) { try { return JSON.parse(await bget(url, ref)); } catch (e) { return null; } }

const KANA_RE = /[\u3040-\u30ff]/;
const CREDIT_RE = /^\s*(作词|作曲|编曲|作詞|作曲|編曲|词|曲|词曲|编|混音|母带|母帶|制作人|监制|監製|Lyricist|Lyrics|Composer|Music|Arranger|Mix|Mastering|Producer|Produced|Vocals?|演唱|歌|翻译|翻訳|时轴|時軸|校对|校對|润色|字幕|压制|压制|原曲|本家|来源|出処|出处|演唱者|歌手|Vocal)\s*[:：]/i;

function stripHtml(h) {
  return String(h || '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<\/(div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => { try { return String.fromCharCode(Number(n)); } catch (e) { return m; } });
}

// 从自由文本里抽取日文歌词行
function extractLyrics(txt) {
  const lines = String(txt || '').split(/\r?\n/).map(s => s.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const out = [];
  let kanaCount = 0;
  for (const l of lines) {
    if (l.length > 80) continue;
    if (CREDIT_RE.test(l)) continue;
    if (/^https?:|www\.|bilibili\.com|sm\d{5,}|av\d{5,}|BV[0-9A-Za-z]{8,}/i.test(l)) continue;
    if (/^(投稿|关注|点赞|收藏|分享|评论|弹幕|展开|收起|翻译|校对|时轴|字幕组|本视频|原视频|相关推荐)/.test(l)) continue;
    if (!KANA_RE.test(l)) continue; // 只要含假名的行（日文歌词）
    const kanaInLine = (l.match(/[\u3040-\u30ff]/g) || []).length;
    if (kanaInLine < 1) continue;
    out.push(l); kanaCount += kanaInLine;
  }
  // 去相邻重复
  const ded = []; for (const l of out) if (!ded.length || ded[ded.length - 1] !== l) ded.push(l);
  if (ded.length < 8 || kanaCount < 60) return null;
  return ded.join('\n');
}

// 1) B站专栏
async function fromArticles(title, band) {
  for (const kw of [title + ' ' + band + ' 歌词', title + ' 歌词']) {
    const j = await bjson('https://api.bilibili.com/x/web-interface/search/type?search_type=article&keyword=' + encodeURIComponent(kw));
    const list = (((j || {}).data || {}).result) || [];
    for (const a of list.slice(0, 8)) {
      const at = stripHtml(a.title || '');
      const ad = String(a.desc || '');
      if (!/歌词|歌詞|lyric/i.test(at + ' ' + ad)) continue;          // 必须是歌词/翻译向的文章
      if (!norm(at + ' ' + ad).includes(norm(title))) continue;      // 标题/摘要必须提到这首曲名
      const cj = await bjson('https://api.bilibili.com/x/article/view?id=' + a.id);
      const html = (((cj || {}).data) || {}).content || '';
      if (!html) continue;
      const text = stripHtml(html);
      if (!norm(text).includes(norm(title))) continue;               // 正文必须含曲名
      if (!/歌词|歌詞|lyric/i.test(text)) continue;
      const ly = extractLyrics(text);
      if (ly) return { lyrics: ly, source: 'bili-article', id: String(a.id), songTitle: at, author: band };
      await sleep(200);
    }
  }
  return null;
}

// 2) B站视频简介
async function fromVideoDesc(title, band) {
  for (const kw of [title + ' ' + band, title + ' 歌词']) {
    const j = await bjson('https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=' + encodeURIComponent(kw));
    const list = (((j || {}).data || {}).result) || [];
    for (const v of list.slice(0, 8)) {
      const bv = v.bvid; if (!bv) continue;
      const vt = stripHtml(v.title || '');
      if (!(norm(vt).includes(norm(title)) || norm(vt).includes(norm(band)))) continue;
      const vj = await bjson('https://api.bilibili.com/x/web-interface/view?bvid=' + bv);
      const desc = String((((vj || {}).data) || {}).desc || '');
      if (desc.length < 60) continue;
      if (!norm(desc).includes(norm(title))) continue;
      const ly = extractLyrics(desc);
      if (ly) return { lyrics: ly, source: 'bili-desc', id: bv, songTitle: vt, author: band };
      await sleep(150);
    }
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  let onlyBand = '', limit = 0;
  for (let i = 0; i < args.length; i++) { if (args[i] === '--band') onlyBand = args[++i] || ''; if (args[i] === '--limit') limit = Number(args[++i]) || 0; }
  await biliInit();
  const cat = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const bands = cat.bands || {};
  const tasks = [];
  for (const b of Object.keys(bands)) {
    if (onlyBand && b !== onlyBand) continue;
    const f = path.join(OUT_DIR, safeFile(b) + '.json');
    let st = { band: b, songs: {} };
    try { st = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { }
    st.songs = st.songs || {};
    for (const t of (bands[b] || [])) {
      if (st.songs[t] && st.songs[t].lyrics) continue;
      tasks.push({ band: b, title: t, file: f, store: st });
    }
  }
  if (limit > 0) tasks.splice(limit);
  console.log('[forum] 待补 ' + tasks.length + ' 首');
  let ok = 0, done = 0;
  for (const t of tasks) {
    done++;
    let r = null;
    try { r = await fromArticles(t.title, t.band); } catch (e) { }
    if (!r) { try { r = await fromVideoDesc(t.title, t.band); } catch (e) { } }
    if (r) {
      t.store.songs[t.title] = { lyrics: r.lyrics, source: r.source, id: r.id, songTitle: r.songTitle, author: r.author, fetchedAt: new Date().toISOString().slice(0, 10) };
      ok++;
      console.log('[forum] ' + done + '/' + tasks.length + ' ✓ ' + t.band + ' - ' + t.title + ' [' + r.source + '] len=' + r.lyrics.length);
    } else {
      console.log('[forum] ' + done + '/' + tasks.length + ' ✗ ' + t.band + ' - ' + t.title);
    }
    try { fs.writeFileSync(t.file, JSON.stringify(t.store, null, 1), 'utf8'); } catch (e) { }
    await sleep(250);
  }
  console.log('[forum] DONE 新增 ' + ok + ' 首');
}
main().catch(e => { console.error(e); process.exit(1); });
