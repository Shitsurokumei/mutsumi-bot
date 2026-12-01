// ============================================================
//  插件：发图 (plugins/image-send.js)
//  从本地图库随机或指定发送图片。
//
//  触发：
//    /img              从任意分类随机一张
//    /img 表情包        指定分类随机一张
//    /img 睦.jpg        指定文件名
//    发张图 / 来张表情包 / 给我一张照片    （自然语言）
//    /img 白金燐子      （指定角色，文件名以「角色名_」开头）
//    发张白金燐子的图     （自然语言指定角色）
//    发图，泳装 / 发张泳装图  （按文件名关键字发：素材库里的泳装图都叫「角色_泳装_01」）
//
//  注意：「发图 / 来张图」随机时不会挑到表情包（randomExcludeCategories），
//        要表情包必须明说「发张表情包」。
//
//  图库：plugins\gallery\<分类>\*.jpg|png|gif|webp
//       可在 image-send.json 里用 extraRoots 追加目录（不改动文件），
//       用 excludePatterns 按文件名屏蔽，例如 ["*_泳装*"]
//  配置：plugins/image-send.json
// ============================================================

'use strict';
const fs = require('fs');
const path = require('path');

const CFG_PATH = path.join(__dirname, 'image-send.json');
const GALLERY = path.join(__dirname, 'gallery');
const DOWNLOAD_IMG = path.join(__dirname, '..', '联网下载', '图片');
let web = null;
try { web = require(path.join(__dirname, '..', 'knowledge', 'web.js')); } catch (e) { /* 无联网模块 */ }

// 文件内容哈希（用于去重：下载夹里已有的图，联网补的时候别重复下）
function hashFile(fp) {
  try {
    const crypto = require('crypto');
    return crypto.createHash('md5').update(fs.readFileSync(fp)).digest('hex');
  } catch (e) { return 'x' + Math.random(); }
}

// 第二个本地来源：联网下载的图片（可能有多张，交给九宫格挑）
function findDownloadedMany(name, limit = 9) {
  const key = String(name || '').trim();
  if (!key) return [];
  try {
    const list = fs.readdirSync(DOWNLOAD_IMG)
      .filter(f => /\.(jpe?g|png|webp|gif)$/i.test(f) && f.includes(key))
      .map(f => path.join(DOWNLOAD_IMG, f));
    return list.slice(0, limit);
  } catch { return []; }
}

const DEFAULTS = {
  enable: true,
  cooldownSeconds: 5,
  maxBytes: 8 * 1024 * 1024,   // 超过 8 MB 不发，避免 base64 过大
  extraRoots: [],              // 额外图库：[{ category: '个人', path: '../素材库/个人' }]
  excludePatterns: [],         // 文件名黑名单，支持 * 通配，例如 ["*_泳装*"]
  charExcludeCategories: ['表情包'],   // 这些分类不参与「/img 角色名」
  randomExcludeCategories: ['表情包'], // 这些分类不参与「/img」「发张图」的随机抽
  randomPrefix: ['发张图', '来张图', '发张照片', '来张表情包', '发个表情包', '给我一张图']
};

const IMG_EXT = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp']);

function loadCfg() {
  let cfg = Object.assign({}, DEFAULTS);
  try {
    if (fs.existsSync(CFG_PATH)) Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')));
  } catch (e) { /* 配置坏了用默认 */ }
  return cfg;
}

// 分类 -> 文件列表（gallery 目录 + 配置里的 extraRoots）
function scanGallery() {
  const out = {};
  const cfg = loadCfg();

  // 文件名黑名单
  const ex = cfg.excludePatterns || [];
  const blocked = (name) => ex.some((p) => {
    if (p.startsWith('*') && p.endsWith('*')) return name.includes(p.slice(1, -1));
    if (p.startsWith('*')) return name.endsWith(p.slice(1));
    if (p.endsWith('*')) return name.startsWith(p.slice(0, -1));
    return name === p;
  });

  const addDir = (category, dir) => {
    if (!fs.existsSync(dir)) return;
    const files = fs.readdirSync(dir)
      .filter(f => IMG_EXT.has(path.extname(f).toLowerCase()) && !blocked(f))
      .map(f => path.join(dir, f));
    if (files.length) out[category] = (out[category] || []).concat(files);
  };

  if (fs.existsSync(GALLERY)) {
    for (const e of fs.readdirSync(GALLERY, { withFileTypes: true })) {
      if (e.isDirectory()) {
        addDir(e.name, path.join(GALLERY, e.name));
      } else if (IMG_EXT.has(path.extname(e.name).toLowerCase()) && !blocked(e.name)) {
        (out['根目录'] = out['根目录'] || []).push(path.join(GALLERY, e.name));
      }
    }
  }

  // 额外图库（不搬文件，直接读素材库）
  for (const r of cfg.extraRoots || []) {
    if (!r || !r.path) continue;
    const dir = path.isAbsolute(r.path) ? r.path : path.join(__dirname, r.path);
    addDir(r.category || path.basename(dir), dir);
  }

  return out;
}

function allFiles(g) {
  const all = [];
  for (const k of Object.keys(g)) all.push(...g[k]);
  return all;
}

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// 「发图」「来张图」的随机池：默认跳过表情包（表情包只在明说时发）
function randomPool(gallery) {
  const skip = loadCfg().randomExcludeCategories || [];
  const out = [];
  for (const [cat, files] of Object.entries(gallery)) {
    if (skip.includes(cat)) continue;
    out.push(...files);
  }
  return out.length ? out : allFiles(gallery);   // 图库只剩表情包时，别一张都发不出
}

// 专题图组：按文件名关键字挑（素材库里的泳装图叫「角色_泳装_01.jpg」）
const KEYWORD_POOLS = [{ word: '泳装', keys: ['泳装', '泳衣', '水着', '比基尼', 'swimsuit'] }];

function poolFiles(gallery, word) {
  const out = [];
  for (const files of Object.values(gallery)) {
    for (const f of files) if (path.basename(f).toLowerCase().includes(word.toLowerCase())) out.push(f);
  }
  return out;
}

// 把「发张泳装图」「来几张泳装的图」「泳装」剥成关键字再判断
function matchKeywordPool(t) {
  const norm = (x) => String(x || '')
    .replace(/^[#＃\s]+/, '')
    .replace(/^(?:请|帮我|给我来|给我|给我整|能不能|可以|来|发|整|要|看)+/, '')
    .replace(/^(?:一|几)?(?:张|个|份|点|些)?/, '')
    .replace(/的?(?:图|图片|照片|表情包)[吧呀啊。！!～~]*$/, '')
    .replace(/[吧呀啊哦。！!～~]+$/, '')
    .trim();
  const tries = [norm(t)];
  String(t || '').split(/[，,、:：\s]+/).forEach(p => tries.push(norm(p)));
  for (const cand of tries) {
    for (const p of KEYWORD_POOLS) if (p.keys.includes(cand)) return p.word;
  }
  return null;
}

// 从文件名里收集已知角色名（「丰川祥子_泳装_01.jpg」→ 丰川祥子）
// 只认「角色_xxx」这种带下划线的命名，避免睦.jpg / 邀请函 / 雨窗.png 混进来
function knownNames(gallery) {
  const skipCats = loadCfg().charExcludeCategories || [];
  const names = new Set();
  for (const [cat, files] of Object.entries(gallery)) {
    if (skipCats.includes(cat)) continue;
    for (const f of files) {
      const base = path.basename(f, path.extname(f));
      if (!base.includes('_')) continue;
      const n = base.split('_')[0].trim();
      if (n && n.length >= 1 && n.length <= 12 && !/[0-9.]/.test(n)) names.add(n);
    }
  }
  return [...names];
}

// 把用户写的名字解析成真实角色名：
//   全名（丰川祥子）→ 后缀（祥子 → 丰川祥子）→ 包含（雾 → 最多 3 个名字内）
// 命中多个名字时只取包含关系最明确的，避免「子」这种单字把所有人拉出来
function resolveNames(gallery, q) {
  const s = String(q || '').trim();
  if (!s) return [];
  const names = knownNames(gallery);
  const exact = names.filter(n => n === s);
  if (exact.length) return exact;
  // 后缀：祥子 → 丰川祥子；单字（灯）只在唯一命中时才认
  const suffix = names.filter(n => n.length > s.length && n.endsWith(s));
  if (suffix.length === 1) return suffix;
  if (suffix.length > 1 && s.length >= 2) return suffix;
  // 包含：至少两个字，且命中的名字不超过 3 个
  if (s.length >= 2) {
    const inc = names.filter(n => n.includes(s));
    if (inc.length && inc.length <= 3) return inc;
  }
  return [];
}

// 按角色名找图：文件名以「角色名_」开头；有单人图时优先单人
// 表情包等分类默认不参与（配置 charExcludeCategories）
function charFiles(gallery, name) {
  const targets = resolveNames(gallery, name);
  if (!targets.length) return [];
  const prefixes = targets.map(n => n + '_');
  const skipCats = loadCfg().charExcludeCategories || [];
  const all = [];
  for (const [cat, files] of Object.entries(gallery)) {
    if (skipCats.includes(cat)) continue;
    for (const f of files) if (prefixes.some(p => path.basename(f).startsWith(p))) all.push(f);
  }
  const solo = all.filter(f => !path.basename(f).includes('_合影_'));
  return solo.length ? solo : all;
}

// 识别意图，返回 { mode:'random'|'category'|'char'|'filter'|'file'|'char-miss', target, files? }
function parseIntent(raw, gallery) {
  let t = String(raw || '').trim();
  t = t.replace(/^[#＃]+/, '').trim();          // 容错：带 # 群前缀
  if (!t || t.length > 120) return null;

  // /img /图 /发图，也接受不带斜杠的「发图」
  let m = t.match(/^(?:[/／]\s*)?(?:img|图|发图)\s*([\s\S]{0,40})$/i);
  if (m) {
    const arg = (m[1] || '').replace(/^[\s,，、:：]+/, '').trim();
    if (!arg) return { mode: 'random' };
    if (gallery[arg]) return { mode: 'category', target: arg };
    // 专题图组：/img 泳装、发图，泳装
    const kw = matchKeywordPool(arg);
    if (kw) {
      const files = poolFiles(gallery, kw);
      if (files.length) return { mode: 'filter', target: kw, files };
    }
    // 人物名：/img 白金燐子
    const byChar = charFiles(gallery, arg);
    if (byChar.length) return { mode: 'char', target: arg, files: byChar };
    // 当作文件名
    const hit = allFiles(gallery).find(f => path.basename(f).toLowerCase() === arg.toLowerCase());
    if (hit) return { mode: 'file', target: hit };
    // 看起来像人名却没找到：直接回一句，别乱发
    if (/^[\u3040-\u30ff\u4e00-\u9fa5]{2,8}$/.test(arg)) return { mode: 'char-miss', target: arg };
    return { mode: 'random', unknown: arg };
  }

  // 「发张表情包」→ 只在表情包里抽
  const stickerKeys = ['发张表情包', '来张表情包', '发个表情包', '来张表情', '发张表情', '给我来张表情包', '给我一张表情包'];
  for (const k of stickerKeys) {
    if (t === k || t === k + '吧' || t === k + '呀' || t === k + '。' || t === k + '！' || t === k + '!') {
      if (gallery['表情包']) return { mode: 'category', target: '表情包' };
      return { mode: 'random' };
    }
  }

  // 自然语言
  const keys = ['发张图', '来张图', '发张照片', '来张照片', '发个图', '来张表情包', '发张表情包', '发个表情包', '给我一张图', '给我来张图'];
  for (const k of keys) {
    if (t === k || t === k + '吧' || t === k + '呀' || t === k + '。') return { mode: 'random' };
  }
  // 「泳装」「发张泳装图」这类专题图组
  const kw2 = matchKeywordPool(t);
  if (kw2) {
    const files = poolFiles(gallery, kw2);
    if (files.length) return { mode: 'filter', target: kw2, files };
  }
  // 「来张<分类>的图」 / 「发张<角色>的图」
  m = t.match(/^(?:发|来|给我来?)(?:一)?(?:张|个)?\s*([^\s，。的]{1,8})\s*的?(?:图|图片|照片|表情包)$/);
  if (m && gallery[m[1]]) return { mode: 'category', target: m[1] };
  if (m) {
    const byChar = charFiles(gallery, m[1]);
    if (byChar.length) return { mode: 'char', target: m[1], files: byChar };
  }

  return null;
}

// 统一的九宫格候选：拼 3x3 预览图 + 记下待选，回数字再发原图
async function offerGrid(ctx, files, text, meta) {
  const picks = sample(files, 9);
  if (!picks.length) return false;
  if (picks.length === 1) {
    try {
      await ctx.sendImage(picks[0]);
      await ctx.reply(text || '……这张。');
      return true;
    } catch (e) { await ctx.reply('……图发不出去。'); return true; }
  }
  // 记住本批，供「换一批」（即使回数字的 3 分钟窗口过了也能用）
  lastBatch.set(ctx.sessionKey, {
    at: Date.now(),
    pool: (meta && meta.files && meta.files.length) ? meta.files.slice() : files.slice(),
    meta: Object.assign({ source: 'local' }, meta || {}),
    shown: picks.slice(),
  });
  pending.set(ctx.sessionKey, {
    at: Date.now(),
    items: picks.map(f => ({ file: f, label: path.basename(f, path.extname(f)) })),
    meta: Object.assign({ source: 'local' }, meta || {}),
  });
  let sheet = null;
  try {
    const { buildSheet } = require(path.join(__dirname, '..', 'knowledge', 'montage.js'));
    sheet = buildSheet(picks, path.join(require('os').tmpdir(), 'mutsumi-sheet-' + Date.now() + '.jpg'), { cols: 3 }).file;
  } catch (e) { if (ctx.log) ctx.log('拼预览图失败: ' + e.message); }
  if (sheet) {
    await ctx.sendImage(sheet);
    await ctx.reply(text || '……这些，回数字挑一张。');
  } else {
    // 拼不了图（没有 ffmpeg / 图片格式怪）时：直接把候选逐张发出去，编号照样可用
    let sent = 0;
    for (const f of picks.slice(0, 6)) {
      try { await ctx.sendImage(f); sent++; } catch (e) { /* 单张失败不影响后面 */ }
      await new Promise(r => setTimeout(r, 350));
    }
    if (sent) await ctx.reply(text || ('……这些，回数字挑一张（上面按顺序 1–' + sent + '，共 ' + picks.length + ' 张）。'));
    else await ctx.reply(fmtList(text || '候选', picks));
  }
  return true;
}

const lastUsed = new Map();
const pending = new Map();   // sessionKey -> { at, files }
const lastBatch = new Map(); // sessionKey -> { at, pool, meta, shown }：3 分钟后也能“换一批”

// 回数字挑选（支持多选：1 / 1 3 / 第1、第3 / 1-3）
function parsePicks(raw) {
  const t = String(raw || '').trim().replace(/^[#＃]+/g, '').trim();
  if (!t || t.length > 24) return null;
  const out = new Set();
  const range = t.match(/(\d{1,2})\s*[-~到至]\s*(\d{1,2})/);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    for (let i = Math.min(a, b); i <= Math.max(a, b) && i <= 9; i++) if (i >= 1) out.add(i);
  }
  for (const m of (t.match(/\d{1,2}/g) || [])) {
    const n = Number(m);
    if (n >= 1 && n <= 9) out.add(n);
  }
  if (!out.size) return null;
  return [...out].sort((x, y) => x - y).slice(0, 6);
}

// 单选用（保留兼容）
function parsePick(raw) {
  const a = parsePicks(raw);
  return a && a.length === 1 ? a[0] : null;
}

// 「换一批」
function isShuffle(raw) {
  const t = String(raw || '').trim().replace(/^[#＃]+/g, '').trim();
  return /^(?:换一批|换一组|再来一批|再换一批|换几张|换一张|还有吗|其他的)$/.test(t);
}

// 从候选里随机抽 n 张（不打乱原顺序，避免每次列表一样）
function sample(arr, n) {
  if (!Array.isArray(arr)) return [];
  if (arr.length <= n) return arr.slice();
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

function fmtList(label, files) {
  const lines = ['……这些，回数字挑：'];
  files.forEach((f, i) => {
    const name = path.basename(f, path.extname(f));
    lines.push((i + 1) + '. ' + (name.length > 22 ? name.slice(0, 22) + '…' : name));
  });
  lines.push('（' + (label || ('共 ' + files.length + ' 张')) + '）');
  lines.push('群里记得带 #（如 #2）。');
  return lines.join('\n');
}

function isPending(sessionKey) {
  const pd = pending.get(sessionKey);
  if (!pd) return false;
  if (Date.now() - pd.at > 180000) { pending.delete(sessionKey); return false; }
  return true;
}

// 换一批：本地库从没展过的里取；联网则翻下一页（必应 35 条一页）
async function shuffleBatch(lb, ctx) {
  const meta = (lb && lb.meta) || {};
  const shown = new Set(((lb && lb.shown) || []).map(x => x.file));

  if (meta.source === 'web' && web && typeof web.searchImageMany === 'function' && meta.target) {
    const page = Number(meta.page || 0) + 35;
    const seenUrls = new Set(meta.seenUrls || []);
    const fresh = [];
    for (const pg of [page, page + 35]) {
      try {
        const list = await web.searchImageMany(meta.target, 18, ctx.log, pg);
        for (const x of list) {
          if (seenUrls.has(x.url)) continue;
          seenUrls.add(x.url);
          fresh.push(x);
          if (fresh.length >= 9) break;
        }
      } catch (e) { if (ctx.log) ctx.log('换一批失败: ' + e.message); }
      if (fresh.length >= 2) break;
    }
    if (fresh.length < 2) { await ctx.reply('……网上没更多了。'); return true; }
    const files = fresh.slice(0, 9).map(x => x.file);
    return await offerGrid(ctx, files, '……换了一批，回数字挑一张（可多选）。',
      { source: 'web', target: meta.target, page: page + 35, seenUrls: Array.from(seenUrls) });
  }

  const pool = (lb && lb.pool && lb.pool.length) ? lb.pool : [];
  const rest = pool.filter(f => !shown.has(f));
  if (rest.length >= 2) {
    return await offerGrid(ctx, rest, '……换了一批，回数字挑一张（可多选）。',
      { source: 'local', target: meta.target, files: pool });
  }
  if (rest.length === 1) {
    return await offerGrid(ctx, rest, '……就剩这一张了。', { source: 'local', target: meta.target, files: pool });
  }

  // 本地/下载夹已经看遍了：再去网上找一批新的（按文件哈希去重）
  if (meta.target && web && typeof web.searchImageMany === 'function') {
    try {
      const list = await web.searchImageMany(meta.target, 18, ctx.log, 0);
      const hashes = new Set(pool.map(hashFile));
      const freshFiles = [];
      for (const x of list) {
        if (freshFiles.length >= 9) break;
        const h = hashFile(x.file);
        if (hashes.has(h)) continue;
        hashes.add(h);
        freshFiles.push(x);
      }
      if (freshFiles.length >= 2) {
        return await offerGrid(ctx, freshFiles.map(x => x.file),
          '……本地这批看完了，又上网找了一批（见上图），回数字挑一张（可多选）。',
          { source: 'web', target: meta.target, page: 0, seenUrls: list.map(x => x.url) });
      }
    } catch (e) { if (ctx.log) ctx.log('换一批补图失败: ' + e.message); }
  }

  await ctx.reply('……这批就这些了，换个说法我再找找。');
  return true;
}

async function handle({ text, sessionKey, reply, sendImage, log }) {
  const cfg = loadCfg();
  if (!cfg.enable) return false;

  // 没有待选但说了「换一批」：用上一批再换（30 分钟内有效）
  if (!isPending(sessionKey) && isShuffle(text)) {
    const lb = lastBatch.get(sessionKey);
    if (lb && Date.now() - lb.at < 1800000) {
      return await shuffleBatch(lb, { reply, sendImage, sessionKey, log });
    }
  }

  // 0) 上一轮给了图片候选：换一批 / 回数字（可多选）
  if (isPending(sessionKey)) {
    const pd = pending.get(sessionKey);

    if (isShuffle(text)) {
      return await shuffleBatch(
        { meta: (pd && pd.meta) || {}, pool: (pd && pd.meta && pd.meta.files) || [], shown: (pd && pd.items) || [] },
        { reply, sendImage, sessionKey, log });
    }

    const picks = parsePicks(text);
    if (picks) {
      pending.delete(sessionKey);
      if (picks.some(n => n > pd.items.length)) { await reply('……只列了 ' + pd.items.length + ' 张。'); return true; }
      lastUsed.set(sessionKey, Date.now());
      for (const n of picks) {
        const it = pd.items[n - 1];
        try {
          await sendImage(it.file);
          log('发图（列表选）: ' + it.label);
          if (picks.length > 1) await new Promise(r => setTimeout(r, 400));
        } catch (e) {
          log('发图失败: ' + e.message);
          await reply('……有一张发不出去。');
        }
      }
      await reply('给。（' + picks.map(n => pd.items[n - 1].label).join('、') + '）');
      return true;
    }
    if (parseIntent(text, scanGallery())) pending.delete(sessionKey);   // 又发新指令，旧列表作废
  }

  const gallery = scanGallery();
  if (Object.keys(gallery).length === 0) {
    // 图库为空时只处理 /img 命令，给一句提示
    const m = String(text || '').trim().match(/^[/／](?:img|图)\s*$/i);
    if (m) {
      await reply('……图库是空的。把图片放进 plugins\\gallery\\分类名\\ 就行。');
      return true;
    }
    return false;
  }

  const intent = parseIntent(text, gallery);
  if (!intent) return false;

  if (intent.mode === 'char-miss') {
    // 第二个本地来源：联网下载文件夹；不足 9 张就用联网结果补足
    const dls = findDownloadedMany(intent.target, 9);
    if (dls.length) {
      if (log) log(`下载夹命中 ${dls.length} 张：${intent.target}`);
      const files = dls.slice();
      let added = 0;
      if (files.length < 9 && cfg.webSearch !== false && web && typeof web.searchImageMany === 'function') {
        try {
          const extra = await web.searchImageMany(intent.target, (9 - files.length) + 3, log);
          const hashes = new Set(files.map(hashFile));
          for (const x of extra) {
            if (files.length >= 9) break;
            const h = hashFile(x.file);
            if (hashes.has(h)) continue;      // 和已有的是同一张，跳过
            hashes.add(h);
            files.push(x.file);
            added++;
          }
        } catch (e) { if (log) log('联网补图失败: ' + e.message); }
      }
      if (log) log(`下载夹 ${dls.length} 张 + 联网补 ${added} 张 = ${files.length} 张`);
      return await offerGrid(
        { reply, sendImage, sessionKey, log },
        files,
        (added > 0
          ? `……库里没有，之前存了 ${dls.length} 张，又从网上补了 ${added} 张（九宫格见上图），回数字挑一张（可多选）。`
          : `……库里没有，之前从网上存了 ${dls.length} 张（见上图），回数字挑一张（可多选）。`),
        { source: 'local', target: intent.target, files }
      );
    }
    // 最后才上网找：多下几张，拼成带编号的预览图让用户挑
    if (cfg.webSearch !== false && web && typeof web.searchImageMany === 'function') {
      try {
        const many = await web.searchImageMany(intent.target, 9, log);
        if (many.length > 1) {
          if (log) log('联网找图列表：' + many.length + ' 张');
          return await offerGrid({ reply, sendImage, sessionKey, log }, many.map(x => x.file),
            `……库里没有，网上搜到 ${many.length} 张（九宫格见上图），回数字挑一张（可多选，也可以说「换一批」）。`,
            { source: 'web', target: intent.target, page: 0, seenUrls: many.map(x => x.url) });
        }
        if (many.length === 1) {
          await reply(`……库里没有，这张是从网上找的。（${intent.target}）`);
          await sendImage(many[0].file);
          return true;
        }
      } catch (e) {
        if (log) log('联网找图失败: ' + e.message);
      }
    }
    await reply(`……我这儿没有「${intent.target}」的图。`);
    return true;
  }

  // 冷却
  const now = Date.now();
  const last = lastUsed.get(sessionKey) || 0;
  if (now - last < (cfg.cooldownSeconds || 5) * 1000) {
    await reply('……刚发过，等一下。');
    return true;
  }

  // 指定了角色 / 关键字 / 分类：拼一张 3x3 九宫格预览（9 张），回数字挑
  if (intent.mode === 'char' || intent.mode === 'filter' || intent.mode === 'category') {
    const list = intent.mode === 'category' ? gallery[intent.target] : intent.files;
    if (Array.isArray(list) && list.length > 1) {
      if (log) log(`发图列表：${intent.target || ''} ${list.length} 张里挑 9 张`);
      return await offerGrid(
        { reply, sendImage, sessionKey, log },
        list,
        `……${intent.target || ''}，${list.length} 张里挑了 ${Math.min(9, list.length)} 张（九宫格见上图），回数字挑一张（可多选，如 1 3）。`,
        { source: 'local', target: intent.target, files: list }
      );
    }
  }

  let file = null;
  if (intent.mode === 'file') file = intent.target;
  else if (intent.mode === 'category') file = pick(gallery[intent.target]);
  else if (intent.mode === 'char' || intent.mode === 'filter') file = pick(intent.files);
  else file = pick(randomPool(gallery));

  if (!file || !fs.existsSync(file)) {
    await reply('……没找到那张图。');
    return true;
  }

  const size = fs.statSync(file).size;
  if (size > (cfg.maxBytes || 8 * 1024 * 1024)) {
    await reply('……那张太大了，发不出去。');
    return true;
  }

  lastUsed.set(sessionKey, now);
  const cat = path.basename(path.dirname(file));
  log(`发图插件：${cat}\\${path.basename(file)}（${Math.round(size / 1024)} KB）`);

  try {
    await sendImage(file);
    if (intent.mode !== 'random') {
      await reply(`给。（${path.basename(file, path.extname(file))}）`);
    }
  } catch (e) {
    log('发图失败: ' + e.message);
    await reply('……图发不出去。');
  }
  return true;
}

const meta = { id: 'image-send', name: '发图', version: '1.3' };

module.exports = { meta, handle, parseIntent, scanGallery, charFiles, resolveNames, knownNames, isPending, parsePick, parsePicks };
