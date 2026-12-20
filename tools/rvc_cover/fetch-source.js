// ============================================================
//  翻唱·原曲获取器 (tools/rvc_cover/fetch-source.js)
//  给翻唱插件用：当曲库/本地没有歌时，联网找「可靠的原曲音频」
//    1) 审核目录匹配：用户说的是哪首原创曲（乐队 + 正式曲名）
//    2) 本地已下载（联网下载\音乐）里找同名文件
//    3) Meting 多源（网易云 / QQ / 酷狗 / 酷我）搜索：标题 + 歌手(乐队)双重校验，拒绝翻唱/伴奏版
//    4) B 站官方投稿兜底：标题必须含 曲名+乐队，严格排除 翻唱/伴奏/纯音乐/现场/试听/教学 等
//    5) 下载后用 ffprobe 校验时长（75~480s），不合格删除换下一个
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const cover = require('./run-cover.js');
let web = null;
try { web = require(path.join(ROOT, 'knowledge', 'web.js')); } catch (e) { web = null; }
try { require(path.join(ROOT, 'knowledge', 'bin.js')).ensurePath(); } catch (e) { }

const FFMPEG = path.join(ROOT, 'tools', 'ffmpeg', 'ffmpeg.exe');
const FFPROBE = path.join(ROOT, 'tools', 'ffmpeg', 'ffprobe.exe');
const DOWNLOAD_DIR = path.join(ROOT, '联网下载', '音乐');
const CATALOG_PATH = path.join(__dirname, 'whitelist', '原创曲目录.json');

function norm(s) { return cover.norm(s); }
function normBand(s) { return cover.normBand(s); }

// 各乐队常见写法（用于歌手/标题校验）
const BAND_ALIASES = {
  "poppinparty": ["Poppin'Party", "Poppin’Party", "ポッピン・パーティ", "Poppin Party"],
  "afterglow": ["Afterglow"],
  "roselia": ["Roselia"],
  "pastelpalettes": ["Pastel*Palettes", "Pastel＊Palettes", "パステル＊パレット"],
  "hellohappyworld": ["Hello, Happy World!", "ハロー、ハッピーワールド", "Hello Happy World"],
  "morfonica": ["Morfonica", "モルフォニカ"],
  "raiseasuilen": ["RAISE A SUILEN", "RAS"],
  "mygo": ["MyGO!!!!!", "MyGO"],
  "avemujica": ["Ave Mujica", "アヴェムジカ"],
  "millsage": ["millsage", "ミルサージュ"],
  "梦限大": ["梦限大", "夢限大", "Mugendai MewType", "MewType", "夢限大みゅーたいぷ"],
  "一家dumbrock": ["一家Dumb Rock", "一家DumbRock", "Ikka Dumb Rock", "いっかだんらん"],
  "crychic": ["CRYCHIC", "クライシック"],
  "sumimi": ["sumimi", "すみみ"]
};
function aliasesOf(band) {
  const k = normBand(band);
  return (BAND_ALIASES[k] || [band]).map(norm);
}

// 标题里常见「非原曲」词（翻唱/伴奏/纯音乐/现场/试听/教学…）
const BAD_TITLE_RE = /(?:翻唱|翻弹|翻奏|翻调|翻跳|指弹|弹唱|钢琴|piano|吉他|guitar|贝斯|bass|架子鼓|drum|纯音乐|伴奏|カラオケ|karaoke|off\s*vocal|instrumental|inst\.|inst版|ktv|remix|mashup|8bit|nightcore|slowed|reverb|loop|循环|1小时|一小时|作业|助眠|试听|片段|预览|preview|cut|short|mad|amv|鬼畜|手书|教学|教程|tab|谱|练习|react|reaction|排行|合集|collection|playlist|歌单|盘点|live|现场|演唱会|ライブ|舞蹈|踊って|mmd|壁纸|混剪|二创|剪辑|音源|ai翻唱|ai翻|虚拟主播|utau|synthv|vocaloid|声库|调教|人力)/i;

function isBadTitle(t) { return BAD_TITLE_RE.test(String(t || '')); }

function titleMatch(candTitle, wantTitle) {
  const a = norm(candTitle), b = norm(wantTitle);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b)) return 0.95;
  if (b.includes(a) && a.length >= b.length * 0.6) return 0.85;
  return cover.similarity(a, b);
}

function authorMatchesBand(author, band) {
  const na = norm(author);
  if (!na) return false;
  for (const al of aliasesOf(band)) { if (al && na.includes(al)) return true; }
  if (/bangdream|bandori|bushiroad|バンドリ/.test(na)) return true;
  return false;
}

function probeDuration(file) {
  try {
    const out = execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 15000, encoding: 'utf8' }).trim();
    const d = parseFloat(out);
    return isFinite(d) ? d : 0;
  } catch (e) { return 0; }
}

function validAudio(file) {
  try {
    if (!file || !fs.existsSync(file)) return 0;
    const st = fs.statSync(file);
    if (st.size < 300 * 1024) return 0;
    const d = probeDuration(file);
    if (!(d >= 75 && d <= 480)) return 0;
    return d;
  } catch (e) { return 0; }
}

// ---------- 审核目录匹配 ----------
let _cat = null, _catM = 0;
function catalog() {
  try {
    const st = fs.statSync(CATALOG_PATH);
    if (_cat && _catM === st.mtimeMs) return _cat;
    _cat = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
    _catM = st.mtimeMs;
    return _cat;
  } catch (e) { return null; }
}

// 用用户输入匹配审核目录里的原创曲：返回 { band, title, score } 或 null
function catalogMatch(query) {
  const cat = catalog();
  if (!cat || !cat.bands) return null;
  const q = norm(query);
  if (!q) return null;
  let best = null;
  for (const band of Object.keys(cat.bands)) {
    for (const t of (cat.bands[band] || [])) {
      const nt = norm(t);
      if (!nt) continue;
      let s = 0;
      if (nt === q) s = 1;
      else if (nt.includes(q)) s = 0.95 - Math.min(0.25, Math.abs(nt.length - q.length) * 0.01);
      else if (q.includes(nt) && nt.length >= Math.max(2, q.length * 0.5)) s = 0.85;
      else s = cover.similarity(nt, q) * 0.8;
      if (s > 0 && (!best || s > best.score)) best = { band, title: t, score: s };
    }
  }
  return best && best.score >= 0.6 ? best : null;
}

// ---------- 已下载文件夹里找 ----------
function findDownloaded(band, title) {
  try {
    if (!fs.existsSync(DOWNLOAD_DIR)) return null;
    const tt = norm(title);
    for (const f of fs.readdirSync(DOWNLOAD_DIR)) {
      if (!/\.(mp3|m4a|flac|wav)$/i.test(f)) continue;
      if (!norm(f).includes(tt)) continue;
      const p = path.join(DOWNLOAD_DIR, f);
      const d = validAudio(p);
      if (d) return { file: p, duration: d };
    }
  } catch (e) { }
  return null;
}

// ---------- 主入口 ----------
async function fetchOriginal(opts) {
  const band = opts.band, title = opts.title;
  const log = typeof opts.log === 'function' ? opts.log : () => { };
  // 1) 下载夹里已有
  const dl = findDownloaded(band, title);
  if (dl) { log('原曲已在下载夹: ' + dl.file); return { ok: true, file: dl.file, source: 'downloads', duration: dl.duration }; }

  // 2) Meting 多源（网易云/QQ/酷狗/酷我）
  if (web && web.searchSongEx) {
    try {
      const kw = title + ' ' + band;
      const r = await web.searchSongEx(kw, { limit: 10 });
      const list = (r && r.list) || [];
      const cands = [];
      for (const it of list) {
        if (!it.url) continue;
        const ts = titleMatch(it.title, title);
        const am = authorMatchesBand(it.author, band);
        const bad = isBadTitle(it.title);
        let sc = 0;
        if (ts >= 0.85) sc += 2; else if (ts >= 0.6) sc += 1;
        if (am) sc += 2;
        if (bad) sc -= 3;
        if (sc >= 3) cands.push({ it, sc, ts, am });
      }
      cands.sort((a, b) => b.sc - a.sc);
      log('Meting 候选 ' + cands.length + ' 个（源: ' + (r && r.server || '?') + '）');
      for (const c of cands.slice(0, 4)) {
        try {
          const file = await web.downloadSong(c.it.url, (band + ' - ' + c.it.title).slice(0, 60));
          const d = validAudio(file);
          if (d) { log('Meting 下载成功: ' + c.it.title + ' - ' + c.it.author + ' (' + Math.round(d) + 's)'); return { ok: true, file, source: 'meting', meta: { title: c.it.title, author: c.it.author, duration: d } }; }
          log('时长/文件不合格，丢弃: ' + c.it.title + ' (' + Math.round(d) + 's)');
          try { fs.unlinkSync(file); } catch (e) { }
        } catch (e) { log('下载失败: ' + e.message); }
      }
    } catch (e) { log('Meting 搜索失败: ' + e.message); }
  }

  // 3) B 站官方投稿兜底
  if (web && web.searchBili) {
    try {
      const vids = [];
      for (let pg = 1; pg <= 2; pg++) {
        let part = [];
        try { part = await web.searchBili(title + ' ' + band, 20, pg); } catch (e) { log('B站搜索失败: ' + e.message); break; }
        if (!part.length) break;
        vids.push(...part);
      }
      const bandAl = aliasesOf(band);
      const cands = [];
      for (const v of vids) {
        const raw = String(v.title || '');
        const clean = raw.replace(/<[^>]+>/g, '');
        if (isBadTitle(clean)) continue;
        if (!(v.sec >= 75 && v.sec <= 480)) continue;
        const ts = titleMatch(clean, title);
        const hasBand = bandAl.some(al => al && norm(clean).includes(al)) || /バンドリ|bangdream/i.test(norm(clean));
        if (ts < 0.6) continue;
        let sc = ts * 2 + (hasBand ? 2 : 0) + (/official|公式|mv|music\s*video/i.test(clean) ? 0.5 : 0);
        cands.push({ v, clean, sc });
      }
      cands.sort((a, b) => b.sc - a.sc);
      log('B站候选 ' + cands.length + ' 个');
      for (const c of cands.slice(0, 3)) {
        try {
          const nice = (band + ' - ' + title).replace(/[\\/:*?"<>|]/g, '_').slice(0, 50);
          const file = await web.downloadBiliAudio(c.v.bvid, DOWNLOAD_DIR, log, nice);
          const d = validAudio(file);
          if (d) { log('B站下载成功: ' + c.v.bvid + ' ' + c.clean + ' (' + Math.round(d) + 's)'); return { ok: true, file, source: 'bilibili', meta: { bvid: c.v.bvid, title: c.clean, duration: d } }; }
          log('B站音频不合格，丢弃: ' + c.clean + ' (' + Math.round(d) + 's)');
          try { fs.unlinkSync(file); } catch (e) { }
        } catch (e) { log('B站下载失败: ' + e.message); }
      }
    } catch (e) { log('B站流程失败: ' + e.message); }
  }
  return { ok: false, reason: '没有找到可靠的原曲音频' };
}

module.exports = { catalogMatch, fetchOriginal, BAND_ALIASES, _internal: { titleMatch, authorMatchesBand, isBadTitle, validAudio, probeDuration, findDownloaded } };

// 命令行测试：node tools/rvc_cover/fetch-source.js "歌名"
if (require.main === module) {
  const q = process.argv[2] || '';
  const m = catalogMatch(q);
  console.log('catalogMatch:', JSON.stringify(m));
  if (m) fetchOriginal({ band: m.band, title: m.title, log: (s) => console.log('[fetch] ' + s) }).then(r => { console.log(JSON.stringify(r)); });
}
