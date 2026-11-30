#!/usr/bin/env node
/* ============================================================
 *  gallery-fetch.js —— 网页抓图并归入角色图库
 *
 *  支持两种页面：
 *    1) B 站图文 / 动态（/opus/<id>）——能拿到「图片 + 紧跟其前的文字」，
 *       因此可以按文字自动认角色；图片走原图地址，不带 @1192w 压缩。
 *    2) 普通网页——扫描 <img>，用 alt/title 或图前一段文字当说明。
 *
 *  行为：抓图 -> 按角色建目录 -> 过滤横幅/小图 -> 按内容哈希去重
 *        -> 命名 <角色>_<序号>_<图集>.jpg -> 写 manifest.json / 索引.md
 *
 *  默认落到 Y:\QQ机器人\素材库\（不在 plugins\gallery 下，/img 不会随机发出）
 *  加 --to-gallery 才会额外复制进 plugins\gallery\人物\<角色>\ 参与随机发图
 *
 *  用法示例见 tools\说明.md
 * ============================================================ */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');                       // Y:\QQ机器人
const DEFAULT_OUT = path.join(ROOT, 'plugins', 'gallery', '表情包');   // 默认落表情包，直接当表情用
const LIB_OUT = path.join(ROOT, '素材库');                              // 建角色图库时用 --out 指这里
const INDEX_PATH = path.join(__dirname, '_download-index.json');        // 全局去重索引（跨目录）
const GALLERY = path.join(ROOT, 'plugins', 'gallery');
const MAP_PATH = path.join(__dirname, 'char-map.json');

const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const UA_MOBILE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';

const LOG = [];

// 被管道截断时不要把整个进程带走
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

// ---------------- 基础工具 ----------------
function say(s) {
  const line = String(s);
  LOG.push(line);
  console.log(line);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function safeName(s, max = 30) {
  return String(s || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .replace(/[（(【\[「『《\-_,、。.\s]+$/, '')   // 别把括号截成半个
    .replace(/\s/g, '_') || 'x';
}

function normalizeCaption(s) {
  return String(s || '').toLowerCase()
    .replace(/[\s_·・、，,。.！!？?（）()\[\]【】~～\-—–:：'"“”‘’|/\\]+/g, '');
}

const sha1 = (buf) => crypto.createHash('sha1').update(buf).digest('hex');

// 记事本/PowerShell 存出来的 JSON 可能带 BOM，统一去掉再解析
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

// ---------------- 网络 ----------------
async function request(url, { referer, mobile, binary } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 25000);
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: ac.signal,
        headers: {
          'User-Agent': mobile ? UA_MOBILE : UA_DESKTOP,
          Referer: referer || url,
          'Accept-Language': 'zh-CN,zh;q=0.9',
          Accept: binary ? 'image/avif,image/webp,image/*,*/*;q=0.8' : 'text/html,application/xhtml+xml,*/*;q=0.8'
        }
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
      clearTimeout(timer);
      return { data, type: res.headers.get('content-type') || '' };
    } catch (e) {
      clearTimeout(timer);
      lastErr = e;
      await sleep(500 * (attempt + 1));
    }
  }
  throw lastErr || new Error('请求失败');
}

// ---------------- 图片尺寸（不依赖第三方库） ----------------
function jpegSize(b) {
  let i = 2;
  while (i < b.length - 9) {
    if (b[i] !== 0xFF) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
      return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function webpSize(b) {
  const chunk = b.slice(12, 16).toString();
  if (chunk === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return { w: 1 + (bits & 0x3FFF), h: 1 + ((bits >> 14) & 0x3FFF) };
  }
  if (chunk === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3FFF, h: b.readUInt16LE(28) & 0x3FFF };
  return null;
}

function imageSize(buf) {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504E47) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    if (buf.slice(0, 3).toString() === 'GIF') {
      return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    }
    if (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') {
      return webpSize(buf);
    }
    if (buf[0] === 0xFF && buf[1] === 0xD8) return jpegSize(buf);
  } catch (e) { /* 读不出来就算了 */ }
  return null;
}

function extFrom(type, url) {
  const map = {
    'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png',
    'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp', 'image/avif': '.avif'
  };
  const t = String(type || '').split(';')[0].trim().toLowerCase();
  if (map[t]) return map[t];
  const m = String(url || '').match(/\.(jpe?g|png|webp|gif|bmp|avif)(?:$|\?)/i);
  return m ? '.' + m[1].toLowerCase().replace('jpeg', 'jpg') : '.jpg';
}

// ---------------- 参数 ----------------
function parseArgs(argv) {
  const o = {
    url: '', name: '', out: DEFAULT_OUT, max: 0, minW: 400, minKB: 25,
    concurrency: 4, toGallery: false, dry: false, marks: '', tag: '', char: '', flat: false, noDedupe: false
  };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => argv[++i] || '';
    if (a === '--name' || a === '-n') o.name = val();
    else if (a === '--out') o.out = val();
    else if (a === '--max') o.max = parseInt(val(), 10) || 0;
    else if (a === '--min-w') o.minW = parseInt(val(), 10) || 0;
    else if (a === '--min-kb') o.minKB = parseFloat(val()) || 0;
    else if (a === '--concurrency' || a === '-c') o.concurrency = Math.max(1, parseInt(val(), 10) || 4);
    else if (a === '--to-gallery') o.toGallery = true;
    else if (a === '--dry') o.dry = true;
    else if (a === '--marks') o.marks = val();
    else if (a === '--tag') o.tag = val();     // 本次抓取统一打标：单人 / 合影
    else if (a === '--char') o.char = val();   // 认不出角色时全归到这个角色（单人图集必备）
    else if (a === '--flat') o.flat = true;    // 不建子目录，直接平铺（表情包用）
    else if (a === '--no-dedupe') o.noDedupe = true;
    else if (a === '--help' || a === '-h') { o.help = true; }
    else rest.push(a);
  }
  o.url = rest[0] || '';
  o.extra = rest.slice(1);
  return o;
}

function usage() {
  console.log(`
用法：node tools\\gallery-fetch.js <网址> [选项]

选项：
  -n, --name <名字>     图集名（默认用页面标题）
      --out <目录>      输出根目录（默认 ${DEFAULT_OUT}，即表情包）
      --flat            平铺不建子目录（在 plugins\\gallery 下会自动开启）
      --max <N>         最多下载 N 张，0 = 不限
      --min-w <像素>    跳过宽度小于此值的图（默认 400，挡横幅/图标）
      --min-kb <KB>     跳过小于此值的图（默认 25）
  -c, --concurrency <N> 并发数（默认 4）
      --tag <单人|合影>  给本批图统一打标，直接放进对应子目录
      --char <角色全名>  认不出角色时全部归到这个角色（整本都是同一个人的图集用）
      --to-gallery      额外复制进 plugins\\gallery\\人物\\<角色>\\（会被 /img 随机发出）
      --dry             只列计划，不下载
      --marks <json>    按标记文件把已有文件归到 单人/ 合影/
`);
}

// ---------------- 角色识别 ----------------
function loadMap() {
  try {
    const j = readJson(MAP_PATH);
    return j.aliases || {};
  } catch (e) {
    say('警告：读不到 tools\\char-map.json，所有图都会归到「未识别」。');
    return {};
  }
}

function buildAliasIndex(aliases) {
  const pairs = [];
  for (const [alias, full] of Object.entries(aliases)) {
    const key = normalizeCaption(alias);
    if (key.length >= 1) pairs.push([key, full]);
  }
  pairs.sort((a, b) => b[0].length - a[0].length);   // 长写法优先，避免「亚子」抢了「宇田川亚子」
  return pairs;
}

function matchChar(norm, index) {
  if (!norm) return '';
  for (const [key, full] of index) {
    if (norm.includes(key)) return full;
  }
  return '';
}

const RE_SAME_CHAR = /特训|觉醒|卡面|立绘|突破|皮肤|差分/;
const RE_SECTION = /期|卡池|加成|活动|复刻|限定/;

// ---------------- 页面解析 ----------------
function sliceJsonObject(text, startIdx) {
  let depth = 0, inStr = false, esc = false;
  for (let i = startIdx; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return text.slice(startIdx, i + 1); }
  }
  return null;
}

async function collectOpus(opusId, pageUrl) {
  const url = 'https://m.bilibili.com/opus/' + opusId;
  const { data: html } = await request(url, { mobile: true, referer: pageUrl });

  const mark = '__INITIAL_STATE__=';
  const at = html.indexOf(mark);
  if (at < 0) throw new Error('页面里没找到图文数据（可能被风控拦了，过一会儿再试，或换手机热点）');

  const raw = sliceJsonObject(html, at + mark.length);
  if (!raw) throw new Error('图文数据结构解析失败');

  let state;
  try { state = JSON.parse(raw.replace(/:undefined/g, ':null')); }
  catch (e) { throw new Error('图文数据不是合法 JSON：' + e.message); }

  const detail = state && state.opus && state.opus.detail;
  if (!detail) throw new Error('这个页面没有 opus 正文，可能是纯视频/动态，换一篇试试');

  const mods = detail.modules || [];
  const titleMod = mods.find((m) => m.module_type === 'MODULE_TYPE_TITLE');
  const contentMod = mods.find((m) => m.module_type === 'MODULE_TYPE_CONTENT');
  const title = (titleMod && titleMod.module_title && titleMod.module_title.text) || '网页图集';
  const paras = (contentMod && contentMod.module_content && contentMod.module_content.paragraphs) || [];

  const items = [];
  for (const pa of paras) {
    if (pa.para_type === 2 && pa.pic && Array.isArray(pa.pic.pics)) {
      for (const p of pa.pic.pics) {
        const u = String(p.url || '').replace(/^http:\/\//, 'https://').split('@')[0];
        items.push({ kind: 'pic', url: u, w: p.width || 0, h: p.height || 0 });
      }
    } else if (pa.text && Array.isArray(pa.text.nodes)) {
      const t = pa.text.nodes.map((n) => (n.word && n.word.words) || n.text || '').join('').trim();
      if (t) items.push({ kind: 'text', text: t });
    }
  }
  return { title, items, referer: pageUrl };
}

async function collectGeneric(pageUrl) {
  const { data: html } = await request(pageUrl, { referer: pageUrl });
  const clean = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ');

  const items = [];
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(clean))) {
    const tag = m[0];
    const attr = (name) => {
      const r = new RegExp(name + '\\s*=\\s*["\']([^"\']*)["\']', 'i').exec(tag);
      return r ? r[1] : '';
    };
    let src = attr('data-src') || attr('data-original') || attr('data-lazy-src') || attr('data-actualsrc') || attr('src');
    if (!src || /^(data|blob|javascript):/i.test(src)) continue;
    if (/\.svg(?:$|\?)/i.test(src)) continue;
    try { src = new URL(src, pageUrl).href; } catch (e) { continue; }

    const alt = (attr('alt') || attr('title') || '').trim();
    let caption = alt;
    if (!caption) {
      const before = clean.slice(Math.max(0, m.index - 500), m.index)
        .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      caption = before.slice(-40).trim();
    }
    items.push({ kind: 'pic', url: src, w: 0, h: 0, caption });
  }

  const tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = tm ? tm[1].replace(/\s+/g, ' ').trim().slice(0, 40) : '网页图集';
  return { title, items, referer: pageUrl };
}

async function collect(url) {
  let u;
  try { u = new URL(url); } catch (e) { throw new Error('网址不合法：' + url); }
  const host = u.hostname.replace(/^www\./, '');
  const opus = u.pathname.match(/\/opus\/(\d+)/);
  if (host.endsWith('bilibili.com') && opus) return await collectOpus(opus[1], url);
  return await collectGeneric(url);
}

// 把 文字/图片 的顺序流变成带角色标注的图片列表
function assignChars(items, aliasIndex) {
  const pics = [];
  let lastChar = '';
  let lastCaption = '';
  let section = '';
  let sectionChar = '';

  for (const it of items) {
    if (it.kind === 'text') {
      const cap = String(it.text || '').trim();
      if (!cap) continue;
      const norm = normalizeCaption(cap);
      const char = matchChar(norm, aliasIndex);
      if (char) {
        lastChar = char;
        sectionChar = char;
        lastCaption = cap;
        continue;
      }
      if (RE_SAME_CHAR.test(cap)) {          // 特训前 / 特训后 / 卡面 —— 属于上一个角色
        lastCaption = cap;
        continue;
      }
      if (RE_SECTION.test(cap) && cap.length <= 42) {
        section = cap;
        lastCaption = cap;
        continue;
      }
      lastCaption = cap;
      continue;
    }
    const cap = it.caption !== undefined ? it.caption : lastCaption;
    const charFromCap = it.caption !== undefined ? matchChar(normalizeCaption(cap), aliasIndex) : '';
    pics.push({
      url: it.url,
      w: it.w || 0,
      h: it.h || 0,
      caption: cap,
      char: it.char !== undefined ? it.char : (charFromCap || lastChar || ''),
      section
    });
    lastCaption = '';
    // 一段里多张图时，后续图沿用同一角色
    if (!lastChar && sectionChar) lastChar = sectionChar;
  }
  return pics;
}

// 横幅、图标、长条广告一律不要
function isBanner(p, minW) {
  if (p.h && p.h < 200) return true;              // 太扁
  if (p.w && p.h && p.w / p.h > 6) return true;   // 长条
  if (p.w && p.w < minW) return true;
  return false;
}

// ---------------- 去重索引 ----------------
function loadIndex(file) {
  try { return readJson(file); } catch (e) { return {}; }
}

// ---------------- 主流程 ----------------
async function run() {
  const cfg = parseArgs(process.argv.slice(2));
  if (cfg.help || (!cfg.url && !cfg.marks)) { usage(); return; }
  if (cfg.marks) return applyMarks(cfg);

  say('抓取：' + cfg.url);
  const { title, items, referer } = await collect(cfg.url);

  const aliasIndex = buildAliasIndex(loadMap());
  let pics = assignChars(items, aliasIndex);

  // 认不出角色时的两道兜底：--char 指定 > 页面标题里能认出的角色
  const titleChar = matchChar(normalizeCaption(title), aliasIndex);
  pics = pics.map((p) => ({ ...p, char: p.char || cfg.char || titleChar || '' }));
  const totalPics = pics.length;

  // 先按页面自带的尺寸去掉横幅
  pics = pics.filter((p) => !isBanner(p, cfg.minW));
  say(`页面标题：${title}`);
  say(`图片总数 ${totalPics}，去掉横幅/小图后剩 ${pics.length}`);
  if (cfg.max) pics = pics.slice(0, cfg.max);

  const album = safeName(cfg.name || title, 24);
  // 在 plugins\gallery 下（或加了 --flat）= 表情包模式：平铺、不建子目录
  const inGallery = path.resolve(cfg.out).toLowerCase().startsWith(path.resolve(GALLERY).toLowerCase());
  const FLAT = cfg.flat || inGallery;
  const albumDir = FLAT ? cfg.out : path.join(cfg.out, album);
  if (!fs.existsSync(INDEX_PATH)) {
    const oldIdx = path.join(LIB_OUT, '_sha1-index.json');
    if (fs.existsSync(oldIdx)) { try { fs.copyFileSync(oldIdx, INDEX_PATH); } catch (e) {} }
  }
  const index = cfg.noDedupe ? {} : loadIndex(INDEX_PATH);
  // 自愈：索引里指向已删文件的记录直接丢掉，避免「图没了却一直说重复」
  if (!cfg.noDedupe) {
    let dropped = 0;
    for (const [h, v] of Object.entries(index)) {
      const c = [String(v), path.join(ROOT, String(v)), path.join(ROOT, '素材库', String(v)), path.join(GALLERY, String(v))];
      if (!c.some((p) => { try { return fs.existsSync(p); } catch (e) { return false; } })) { delete index[h]; dropped++; }
    }
    if (dropped) say(`去重索引清理：去掉 ${dropped} 条失效记录`);
  }

  if (cfg.dry) {
    say('\n--- 计划（未下载）---');
    for (const p of pics) {
      say(`${p.char || '未识别'}  ${p.caption || ''}  ${p.url}`);
    }
    say(`\n将保存到 ${albumDir}`);
    return;
  }

  fs.mkdirSync(albumDir, { recursive: true });

  const counters = {};
  // 表情包模式：接着目录里已有的编号往下排，避免同名覆盖
  if (FLAT && fs.existsSync(cfg.out)) {
    for (const f of fs.readdirSync(cfg.out)) {
      const m = String(f).match(/^(.+?)_(\d+)\.[a-z]+$/i);
      if (m) counters[m[1]] = Math.max(counters[m[1]] || 0, parseInt(m[2], 10));
    }
  }
  const saved = [];
  const skipped = { banner: 0, small: 0, dup: 0, fail: 0 };
  const failList = [];
  const tagDir = cfg.tag === '单人' || cfg.tag === '合影' ? cfg.tag : '';

  async function handle(p) {
    let res;
    try {
      res = await request(p.url, { referer, binary: true });
    } catch (e) {
      skipped.fail++;
      failList.push(p.url + ' (' + e.message + ')');
      return;
    }
    const buf = res.data;
    if (!buf || buf.length < 1024) { skipped.small++; return; }
    if (!/^image\//i.test(res.type) && !imageSize(buf)) { skipped.fail++; failList.push(p.url + ' (不是图片)'); return; }

    const size = imageSize(buf) || {};
    const w = size.w || p.w || 0;
    const h = size.h || p.h || 0;
    if (w && w < cfg.minW) { skipped.small++; return; }
    if (buf.length < cfg.minKB * 1024) { skipped.small++; return; }

    const hash = sha1(buf);
    if (!cfg.noDedupe && index[hash]) { skipped.dup++; return; }
    if (!cfg.noDedupe) index[hash] = 'pending';   // 先占位，成功后写真实路径

    const char = p.char || (FLAT ? '表情' : '未识别');
    const n = (counters[char] = (counters[char] || 0) + 1);
    const ext = extFrom(res.type, p.url);
    const fileName = FLAT
      ? `${char}_${String(n).padStart(2, '0')}${ext}`
      : `${char}_${String(n).padStart(2, '0')}_${album}${ext}`;
    const relDir = FLAT ? '' : path.join(album, tagDir, char);
    const absDir = FLAT ? cfg.out : path.join(cfg.out, relDir);
    fs.mkdirSync(absDir, { recursive: true });
    const abs = path.join(absDir, fileName);
    fs.writeFileSync(abs, buf);
    if (!cfg.noDedupe) index[hash] = path.join(relDir, fileName).replace(/\\/g, '/');

    saved.push({
      file: path.join(relDir, fileName).replace(/\\/g, '/'),
      char, tag: tagDir, section: p.section || '', caption: p.caption || '',
      w, h, bytes: buf.length, sha1: hash, src: p.url
    });

    if (cfg.toGallery && char !== '未识别') {
      const gdir = path.join(GALLERY, '人物', char);
      fs.mkdirSync(gdir, { recursive: true });
      fs.copyFileSync(abs, path.join(gdir, fileName));
    }
    process.stdout.write('.');
  }

  say('\n开始下载…');
  for (let i = 0; i < pics.length; i += cfg.concurrency) {
    await Promise.all(pics.slice(i, i + cfg.concurrency).map(handle));
  }
  console.log('');

  if (!cfg.noDedupe) fs.writeFileSync(INDEX_PATH, JSON.stringify(index), 'utf8');
  if (!FLAT) writeAlbumFiles(cfg.out, album, saved);

  say(`\n完成：新存 ${saved.length} 张，跳过 重复 ${skipped.dup} / 小图 ${skipped.small + skipped.banner} / 失败 ${skipped.fail}`);
  if (failList.length) say('失败清单：\n  ' + failList.slice(0, 10).join('\n  '));
  say(`位置：${albumDir}`);
  if (FLAT) say('表情包模式：文件直接平铺在分类目录，/img 与「发张图」立即可用');
  if (cfg.toGallery) say('已同步到 plugins\\gallery\\人物\\ —— 这些图会参与 /img 随机发图');
  if (!tagDir && !FLAT) say('提示：没加 --tag，单人/合影还没标；需要分类可以用 --marks 文件，或让我按图逐张看后归类。');
  const logFile = FLAT ? path.join(__dirname, '_download-log.txt') : path.join(albumDir, '抓取日志.txt');
  fs.appendFileSync(logFile, '\n===== ' + new Date().toLocaleString('zh-CN') + ' =====\n' + LOG.join('\n') + '\n', 'utf8');
}

// 写 manifest.json + 索引.md（同一图集多次抓取会合并）
function writeAlbumFiles(outRoot, album, saved) {
  if (!saved.length) return;
  const albumDir = path.join(outRoot, album);
  const mf = path.join(albumDir, 'manifest.json');
  let base = { source: '', title: album, files: [] };
  try {
    const old = readJson(mf);
    base = { source: old.source || '', title: old.title || album, files: old.files || [] };
  } catch (e) { /* 第一次抓 */ }

  const byFile = new Map(base.files.map((f) => [f.file, f]));
  for (const s of saved) byFile.set(s.file, s);
  const files = [...byFile.values()].sort((a, b) => a.file.localeCompare(b.file, 'zh'));

  const manifest = {
    album, title: base.title,
    note: '单人/合影 见 tag 字段；本图集在素材库内，不在 plugins\\gallery，/img 不会随机发出',
    updated: new Date().toISOString(),
    count: files.length,
    files
  };
  fs.writeFileSync(mf, JSON.stringify(manifest, null, 1), 'utf8');

  let md = `# ${album} 索引\n\n共 ${files.length} 张`;
  const solo = files.filter((f) => f.tag === '单人').length;
  const grp = files.filter((f) => f.tag === '合影').length;
  if (solo || grp) md += `（单人 ${solo}、合影 ${grp}）`;
  md += '\n\n| 文件 | 角色 | 类型 | 说明 |\n|---|---|---|---|\n';
  for (const f of files) {
    md += `| ${f.file} | ${f.char} | ${f.tag || '未标'} | ${(f.caption || '').replace(/\|/g, ' ').slice(0, 30)} |\n`;
  }
  fs.writeFileSync(path.join(albumDir, '索引.md'), md, 'utf8');
}

// ---------------- 事后打标：把文件挪进 单人/ 合影/ ----------------
function applyMarks(cfg) {
  let marks;
  try { marks = readJson(cfg.marks); }
  catch (e) { console.error('标记文件读不了：' + e.message); process.exit(1); }

  // 支持两种写法：
  //   { "文件名.jpg": "合影:3" }
  //   { "文件名.jpg": { "type": "合影", "people": 3 } }
  const wanted = new Map();
  for (const [k, v] of Object.entries(marks)) {
    if (k.startsWith('_')) continue;
    const type = typeof v === 'string' ? v.split(':')[0] : (v && v.type) || '';
    const people = typeof v === 'string' ? (parseInt(v.split(':')[1], 10) || 0) : ((v && v.people) || 0);
    if (type === '单人' || type === '合影') wanted.set(k, { type, people });
  }

  const outRoot = cfg.out;
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== '单人' && e.name !== '合影') walk(p); }
      else if (wanted.has(e.name)) hits.push({ from: p, base: e.name });
    }
  };
  walk(outRoot);

  let moved = 0;
  for (const h of hits) {
    const m = wanted.get(h.base);
    // 找到所在图集根目录（角色目录的上一级，或已被打标目录的上一级）
    let albumDir = path.dirname(path.dirname(h.from));            // …/图集/角色/文件 -> 图集
    if (path.basename(path.dirname(h.from)) === '单人' || path.basename(path.dirname(h.from)) === '合影') {
      albumDir = path.dirname(path.dirname(path.dirname(h.from)));
    }
    const dstDir = path.join(albumDir, m.type);
    fs.mkdirSync(dstDir, { recursive: true });
    const dst = path.join(dstDir, h.base);
    if (path.resolve(dst) === path.resolve(h.from)) continue;
    fs.renameSync(h.from, dst);
    moved++;
  }
  console.log(`打标完成：挪动 ${moved} 张（命中 ${hits.length} 个文件）`);
  console.log('提示：索引.md 里的路径还是旧的，重抓一次同一图集会自动刷新。');
}

run().catch((e) => {
  console.error('出错了：' + (e && e.message ? e.message : e));
  if (e && e.stack) console.error(e.stack.split('\n').slice(1, 4).join('\n'));
  process.exit(1);
});
