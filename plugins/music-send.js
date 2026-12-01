// ============================================================
//  插件：发歌 (plugins/music-send.js)
//  第 3 轮：默认发「语音条」（silk，前 N 秒），只有明确要文件时才发原 mp3。
//
//  触发（群里用 # 前缀或 @ 我，私聊直接说）：
//    #音乐              随机一首（语音条）
//    #音乐 春日影        按曲名模糊匹配（语音条）
//    #音乐 mygo         按乐队随机（语音条）
//    #音乐 春日影 文件    要原文件（mp3，群文件/私聊文件）
//    #发文件 春日影      同上
//    来首歌 / 放首歌 堕天
//
//  联网下载\音乐 里的歌默认也转 silk 发语音条，缓存写到 联网下载\音乐\_silk；
//  只有明说「文件 / 原曲」才发 mp3。B 站现下、Meting 兜底的歌同样走这条。
//
//  曲库：music-send.json 的 libDir（支持相对机器人根目录的路径）
//       索引 <libDir>\_index.json      由 tools\make-music-index.js 生成
//       语音 <libDir>\_silk\*.silk     由 tools\make-silk-cache.js 预转，缺了会按需转
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
let web = null;
try { web = require(path.join(__dirname, '..', 'knowledge', 'web.js')); } catch (e) { /* 无联网模块 */ }
let faults = null;
try { faults = require(path.join(__dirname, '..', 'knowledge', 'faults.js')); } catch (e) { /* 无归因模块 */ }

let silkLib = null;
function getSilkLib() {
  if (silkLib !== null) return silkLib;
  try {
    silkLib = require(path.join(__dirname, '..', 'node_modules', 'silk-wasm'));
  } catch { silkLib = false; }
  return silkLib;
}

const CFG_PATH = path.join(__dirname, 'music-send.json');
const DEFAULTS = {
  enable: true,
  libDir: 'M:\\MYGO！！！！！',
  indexFile: '_index.json',
  silkDir: '_silk',
  recordSeconds: 60,
  cooldownSeconds: 8,
  maxBytes: 200 * 1024 * 1024,
  repliesVoice: ['……给。', '……听吧。', '这首。'],
  repliesFile: ['……整首给你。', '……拿去。'],
};

function loadCfg() {
  const cfg = Object.assign({}, DEFAULTS);
  try {
    if (fs.existsSync(CFG_PATH)) Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_PATH, 'utf8')));
  } catch (e) { /* 配置坏了用默认 */ }
  return cfg;
}

function resolveLib(cfg) {
  const raw = String(cfg.libDir || '').trim();
  if (!raw) return '';
  return path.isAbsolute(raw) ? raw : path.resolve(__dirname, '..', raw);
}

// 第二个本地来源：联网下载的曲子（单独文件夹）
const DOWNLOAD_DIR = path.join(__dirname, '..', '联网下载', '音乐');
function scanDownloaded() {
  try {
    return fs.readdirSync(DOWNLOAD_DIR)
      .filter(f => /\.(mp3|m4a|flac)$/i.test(f))
      .map(f => ({ file: path.join(DOWNLOAD_DIR, f), title: f.replace(/\.[^.]+$/, ''), band: '联网下载', cover: false, sec: 0 }));
  } catch { return []; }
}

let indexCache = { mtime: 0, data: null };
function loadIndex(cfg) {
  const p = path.join(resolveLib(cfg), cfg.indexFile || '_index.json');
  try {
    const st = fs.statSync(p);
    if (indexCache.data && st.mtimeMs === indexCache.mtime) return indexCache.data;
    const data = JSON.parse(fs.readFileSync(p, 'utf8'));
    indexCache = { mtime: st.mtimeMs, data };
    return data;
  } catch { return null; }
}

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s！!？?。、，,．.・·'’"“”「」『』\-—_~～:：;；()（）\[\]【】]/g, '')
    .replace(/[隱隠]/g, '隐')     // 异体字归一：日文「夜隠染」= 中文「夜隐染」
    .replace(/[桜櫻]/g, '樱')     // 日文「千本桜」= 中文「千本樱」
    .replace(/[氣]/g, '气')
    .replace(/[聲]/g, '声');
}

function bigrams(s) {
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const x of A) if (B.has(x)) hit++;
  return hit / Math.min(A.size, B.size);
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// 指令解析：支持「音乐 X」「/音乐 X」「发文件 X」「来首歌」
// 返回 { query, wantFile } 或 null
function parseIntent(raw) {
  let t = String(raw || '').trim().replace(/^[#＃]+/, '').trim();
  if (!t) return null;

  let wantFile = false;
  const fileReq = t.match(/^(?:发文件|要文件|原文件|发原曲|原曲)\s*([\s\S]{0,40})$/i);
  if (fileReq) return { query: (fileReq[1] || '').trim(), wantFile: true };

  let m = t.match(/^[/／]?\s*音乐\s*([\s\S]{0,40})$/i);
  if (!m) m = t.match(/^(?:来|放|发)(?:一)?(?:首歌|个歌|首)\s*([\s\S]{0,40})$/i);
  if (!m) return null;

  let query = (m[1] || '').trim();
  if (/(?:原文件|原曲|mp3|文件)$/i.test(query)) {
    wantFile = true;
    query = query.replace(/(?:原文件|原曲|mp3|文件)$/i, '').trim();
  }
  if (/^(?:语音|语音条)$/i.test(query)) query = '';
  return { query, wantFile };
}

function choose(items, query) {
  if (!items.length) return null;
  const q = norm(query);
  if (!q) return { item: pick(items), how: '随机' };

  const bandHits = items.filter(it => norm(it.band).includes(q) || q.includes(norm(it.band)));
  if (bandHits.length) return { item: pick(bandHits), how: '乐队「' + bandHits[0].band + '」' };

  let best = null;
  let bestScore = 0;
  for (const it of items) {
    const nt = norm(it.title);
    const nf = norm(it.file);
    let s = 0;
    if (nt === q) s = 1;
    else if (nt.includes(q)) s = 0.95 - Math.min(0.3, (nt.length - q.length) * 0.02);
    else if (nf.includes(q)) s = 0.9;
    else s = Math.max(similarity(nt, q), similarity(nf, q)) * 0.85;
    if (s > bestScore) { bestScore = s; best = it; }
  }
  if (best && bestScore >= 0.45) return { item: best, how: '匹配 ' + bestScore.toFixed(2) };
  return null;
}

function silkNameFor(rel, sec) {
  const tag = sec > 0 ? sec + 's' : 'full';
  const name = path.isAbsolute(rel) ? path.basename(rel) : rel.replace(/[\\/]/g, '__');
  return name.replace(/\.[^.]+$/, '') + '_' + tag + '.silk';
}

// 语音条：有缓存用缓存，没有就现转（recordSeconds > 0 截前 N 秒，否则整首）
async function ensureSilk(cfg, item, log) {
  const lib = resolveLib(cfg);
  const sec = Number(cfg.recordSeconds) > 0 ? Number(cfg.recordSeconds) : 0;
  const src = path.isAbsolute(item.file) ? item.file : path.join(lib, item.file);
  // 缓存跟着歌走：曲库的歌放曲库 _silk，联网下载的歌放 联网下载\音乐\_silk
  const baseDir = path.isAbsolute(item.file) ? path.dirname(item.file) : lib;
  const dir = path.join(baseDir, cfg.silkDir || '_silk');
  const dst = path.join(dir, silkNameFor(item.file, sec));

  try {
    if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= fs.statSync(src).mtimeMs) return dst;
  } catch { }

  const lib2 = getSilkLib();
  if (!lib2) throw new Error('没有 silk-wasm');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(os.tmpdir(), 'mutsumi-silk-' + process.pid + '.pcm');
  const args = ['-v', 'error', '-y', '-i', src];
  if (sec > 0) args.push('-t', String(sec));
  args.push('-f', 's16le', '-ar', '24000', '-ac', '1', '-acodec', 'pcm_s16le', tmp);
  execFileSync('ffmpeg', args, { timeout: 300000 });
  const pcm = new Uint8Array(fs.readFileSync(tmp));
  try { fs.unlinkSync(tmp); } catch { }
  const res = await lib2.encode(pcm, 24000);
  fs.writeFileSync(dst, Buffer.from(res.data));
  if (log) log('现转语音：' + item.file);
  return dst;
}

const lastSent = new Map();

// ---------------- 候选列表（本地曲库 + 联网下载夹 + B 站） ----------------
const pending = new Map();   // sessionKey -> { at, items }

// 多选解析：「1」「1 3」「第1、第3」「1-3 文件」
function parsePicks(raw) {
  const t = String(raw || '').trim().replace(/^[#＃]+/g, '').trim();
  if (!t || t.length > 24) return null;
  const wantFile = /(?:文件|原曲|mp3)\s*$/i.test(t);
  const body = t.replace(/(?:文件|原曲|mp3)\s*$/i, '').trim();
  if (body.replace(/[\s,，、第个首号\d\-~到至]+/g, '')) return null;   // 除了数字量词还有别的字 → 不是选择
  const nums = new Set();
  const range = body.match(/(\d{1,2})\s*[-~到至]\s*(\d{1,2})/);
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    for (let i = Math.min(a, b); i <= Math.max(a, b) && i <= 10; i++) if (i >= 1) nums.add(i);
  }
  for (const m of (body.match(/\d{1,2}/g) || [])) {
    const n = Number(m);
    if (n >= 1 && n <= 10) nums.add(n);
  }
  if (!nums.size) return null;
  return { nums: [...nums].sort((x, y) => x - y).slice(0, 4), wantFile };
}

// 「换一批」
function isShuffle(raw) {
  const t = String(raw || '').trim().replace(/^[#＃]+/g, '').trim();
  return /^(?:换一批|换一组|再来一批|再换一批|换几首|换一首|还有吗|其他的|下一批)$/.test(t);
}

// 数字回复（单选，兼容旧逻辑）
function parsePick(raw) {
  const t = String(raw || '').trim().replace(/^[#＃]+/, '').trim();
  const m = t.match(/^第?\s*(\d{1,2})\s*(?:个|首|号)?\s*([\s\S]{0,8})$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!n || n > 20) return null;
  const rest = (m[2] || '').trim();
  if (rest && !/^(?:文件|原曲|mp3)$/i.test(rest)) return null;
  return { n, wantFile: /文件|原曲|mp3/i.test(rest) };
}

// 本地打分排序（和 choose 同一套相似度，只是返回前 N 个）
function rankLocal(items, query, limit) {
  const q = norm(query);
  if (!q) return items.slice(0, limit);
  const scored = [];
  for (const it of items) {
    const nt = norm(it.title);
    const nf = norm(it.file);
    let s = 0;
    if (nt === q) s = 1;
    else if (nt.includes(q)) s = 0.95 - Math.min(0.3, (nt.length - q.length) * 0.02);
    else if (nf.includes(q)) s = 0.9;
    else s = Math.max(similarity(nt, q), similarity(nf, q)) * 0.85;
    if (norm(it.band).includes(q)) s = Math.max(s, 0.8);
    if (s >= 0.45) scored.push({ it, s });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, limit).map(x => x.it);
}

// 组候选：本地曲库 ≤6、下载夹 ≤4，不够 10 个再去 B 站补
async function buildCandidates(cfg, idx, query, log, opts = {}) {
  const startPage = Number(opts.startPage || 1);
  const exclude = opts.exclude || new Set();
  const out = [];
  for (const it of rankLocal(idx.items || [], query, 8)) {
    if (out.length >= 10) break;
    if (exclude.has(norm(it.title))) continue;
    out.push({ source: 'lib', file: it.file, title: it.title, band: it.band || '', sec: it.sec || 0 });
  }
  for (const it of rankLocal(scanDownloaded(), query, 4)) {
    if (out.length >= 10) break;
    if (exclude.has(norm(it.title))) continue;
    out.push({ source: 'dl', file: it.file, title: it.title, band: '下载过', sec: 0 });
  }
  // 联网结果继续补，直到满 10 条（去重后再算）
  let webCount = 0;
  if (out.length < 10 && cfg.webSearch !== false && web) {
    try {
      // 翻页取素材：一页 10 条，最多取 3 页，保证能凑满 10 个候选
      const vids = [];
      for (let pg = startPage; pg < startPage + 3; pg++) {
        let part = [];
        try { part = await web.searchBili(query, 10, pg); } catch (e) {
          if (log) log('B站第' + pg + '页搜索失败: ' + e.message);
          if (faults) faults.fail('bili', 'searchBili', e.message, { detail: query });
          break;
        }
        if (!part.length) break;
        vids.push(...part);
        if (vids.length >= 20) break;
      }
      // 去重键：去掉括号内容 + 版本词，本地/下载夹的条目也一并登记
      // 注意：norm 会先把括号删掉，所以「去括号内容」必须在 norm 之前做
      const coarse = (t) => norm(
        String(t || '')
          .replace(/[（(【\[].*?[）)】\]]/g, ' ')
          .replace(/(?:完整版|完整重制版|高清|无损|4k|hi-?res|mv|ver\.?|live|正式版|原版)/gi, ' ')
      ).replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
      const seen = new Set(out.map(x => coarse(x.title)).filter(Boolean));
      // 两轮补齐：先列不同版本，凑不满 10 条再用同名投稿补
      const exactSeen = new Set(out.map(x => norm(x.title)));
      const coarseSeen = new Set(out.map(x => coarse(x.title)).filter(Boolean));
      const usable = [];
      for (const v of vids) {
        if (!(v.sec >= 45 && v.sec <= 600)) continue;
        const nice = String(v.title || '').replace(/\s*[【\[].*?[】\]]\s*/g, ' ').replace(/\s+/g, ' ').trim();
        if (!nice) continue;
        const ek = norm(nice);
        if (exactSeen.has(ek) || exclude.has(ek)) continue;
        // 换批（第 2 页起）时只保留标题里还带着关键词的，别混进无关视频
        if (startPage > 1) {
          const qk = norm(query).slice(0, 3);
          if (qk && !ek.includes(qk) && !norm(nice).includes(qk)) continue;
        }
        usable.push({ v, nice, ek, ck: coarse(nice) || ek });
      }
      for (const u of usable) {
        if (out.length >= 10) break;
        if (coarseSeen.has(u.ck)) continue;
        coarseSeen.add(u.ck); exactSeen.add(u.ek);
        out.push({ source: 'web', bvid: u.v.bvid, title: u.nice, band: 'B站', sec: u.v.sec || 0 });
        webCount++;
      }
      for (const u of usable) {
        if (out.length >= 10) break;
        if (exactSeen.has(u.ek)) continue;
        exactSeen.add(u.ek);
        out.push({ source: 'web', bvid: u.v.bvid, title: u.nice, band: 'B站', sec: u.v.sec || 0 });
        webCount++;
      }
    } catch (e) { if (log) log('列表联网搜索失败: ' + e.message); }
  }
  return out.slice(0, 10);
}

function fmtList(items) {
  const lines = ['……找到这些，回数字挑：'];
  items.forEach((it, i) => {
    let t = it.title;
    if (t.length > 22) t = t.slice(0, 22) + '…';
    const where = it.source === 'lib' ? (it.band || '曲库') : (it.source === 'dl' ? '下载过' : 'B站');
    const dur = it.sec ? Math.floor(it.sec / 60) + ':' + String(Math.round(it.sec % 60)).padStart(2, '0') : '';
    lines.push((i + 1) + '. ' + t + '｜' + where + (dur ? '｜' + dur : ''));
  });
  lines.push('要原 mp3 加「文件」，如「2 文件」；群里记得带 #（如 #2）。');
  return lines.join('\n');
}

// 发一首：B 站候选先下载，然后按 wantFile 决定 mp3 / silk 语音条
async function sendItem(ctx, cfg, item, wantFile) {
  const { sessionKey, reply, sendFile, sendRecord, log } = ctx;
  let it = item;
  if (it.source === 'web') {
    try {
      const nice = String(it.title || '').replace(/\s*[【\[].*?[】\]]\s*/g, ' ').replace(/\s+/g, ' ').trim();
      const mp3 = await web.downloadBiliAudio(it.bvid, DOWNLOAD_DIR, log, nice);
      it = { source: 'dl', file: mp3, title: nice || it.title, band: '下载过', sec: it.sec || 0 };
    } catch (e) {
      if (log) log('列表选中的 B 站歌下载失败: ' + e.message);
      await reply('……这首下载不下来。');
      return;
    }
  }

  const abs = path.isAbsolute(it.file) ? it.file : path.join(resolveLib(cfg), it.file);
  let bytes = 0;
  try { bytes = fs.statSync(abs).size; } catch {
    await reply('……这首文件不见了。');
    return;
  }

  if (wantFile) {
    if (bytes > (cfg.maxBytes || 0)) { await reply('……这首太大了，传不上去。'); return; }
    lastSent.set(sessionKey, Date.now());
    await reply(pick(cfg.repliesFile) + '（' + it.title + '）');
    if (typeof sendFile === 'function') await sendFile(abs, path.basename(abs));
    if (log) log('发原文件：' + abs);
    return;
  }

  try {
    const silk = await ensureSilk(cfg, it, log);
    lastSent.set(sessionKey, Date.now());
    const sec = Number(cfg.recordSeconds) > 0 ? Number(cfg.recordSeconds) : 0;
    const shortTitle = it.title.length > 10 ? it.title.slice(0, 10) : it.title;
    const hint = (sec > 0 && it.sec && it.sec > sec + 5) ? '（前 ' + sec + ' 秒，要整首说「音乐 ' + shortTitle + ' 文件」）' : '';
    await reply(pick(cfg.repliesVoice) + '（' + it.title + '）' + hint);
    if (typeof sendRecord === 'function') await sendRecord(silk);
    if (log) log('发语音：' + abs);
  } catch (e) {
    if (log) log('语音条失败，改发文件：' + e.message);
    lastSent.set(sessionKey, Date.now());
    await reply(pick(cfg.repliesFile) + '（' + it.title + '）');
    if (typeof sendFile === 'function') await sendFile(abs, path.basename(abs));
  }
}

async function handle(ctx) {
  const { text, sessionKey, reply, sendFile, sendRecord, log } = ctx;
  const cfg = loadCfg();
  if (!cfg.enable) return false;

  // 1) 还在等用户挑歌：换一批 / 回数字（可多选）
  const pd = pending.get(sessionKey);
  if (pd && Date.now() - pd.at < (cfg.pickTimeoutSeconds || 180) * 1000) {
    if (isShuffle(text)) {
      const page = Number(pd.page || 1) + 3;
      let cands = [];
      try {
        cands = await buildCandidates(cfg, loadIndex(cfg), pd.query || '', log, {
          startPage: page,
          exclude: pd.seen || new Set(),
        });
      } catch (e) { if (log) log('换一批失败: ' + e.message); }
      if (!cands.length) { await reply('……没有更多了。'); return true; }
      const seen = new Set([...(pd.seen || []), ...cands.map(c => norm(c.title))]);
      pending.set(sessionKey, { at: Date.now(), items: cands, query: pd.query, page, seen });
      if (log) log('歌单换一批：' + cands.length + ' 个（第 ' + page + ' 页起）');
      await reply(fmtList(cands));
      return true;
    }

    const pk = parsePicks(text);
    if (pk) {
      if (pk.nums.some(n => n > pd.items.length)) {
        await reply('……只列了 ' + pd.items.length + ' 个。');
        return true;
      }
      pending.delete(sessionKey);
      for (const n of pk.nums) {
        await sendItem(ctx, cfg, pd.items[n - 1], pk.wantFile);
      }
      if (log) log('发歌多选：' + pk.nums.join(','));
      return true;
    }
    if (parseIntent(text)) pending.delete(sessionKey);   // 又发了新指令，旧列表作废
  } else if (pd) {
    pending.delete(sessionKey);
  }

  const intent = parseIntent(text);
  if (!intent) return false;

  const idx = loadIndex(cfg);
  if (!idx || !Array.isArray(idx.items) || !idx.items.length) {
    if (faults) faults.fail('song', 'library', '曲库为空（_index.json 没有条目）', { detail: String(cfg.libDir || '') });
    await reply('……曲库还是空的。' + '（' + (cfg.libDir || '素材库/音乐') + ' 里没找到 _index.json 条目，安装时可能没勾音乐包）');
    return true;
  }

  const cd = Math.max(0, cfg.cooldownSeconds || 0) * 1000;
  const last = lastSent.get(sessionKey) || 0;
  if (cd > 0 && Date.now() - last < cd) {
    await reply('……刚放过，等一下。');
    return true;
  }

  // 2) 写了曲名：列候选（本地曲库 + 下载夹 + B 站，最多 10 个）
  if (intent.query) {
    const cands = await buildCandidates(cfg, idx, intent.query, log);
    if (!cands.length) {
      const why = ['曲库 ' + idx.items.length + ' 首'];
      try {
        const s = faults ? faults.summary() : {};
        if (s.bili && s.bili.fail) why.push('B站：' + (s.bili.lastError || '失败'));
      } catch (e) {}
      await reply('……没有这首。（' + why.join('，') + '）');
      return true;
    }
    if (cands.length === 1) {
      await sendItem(ctx, cfg, cands[0], intent.wantFile);
      return true;
    }
    pending.set(sessionKey, {
      at: Date.now(),
      items: cands,
      query: intent.query,
      page: 1,
      seen: new Set(cands.map(c => norm(c.title))),
    });
    if (log) log('发歌列表：' + cands.length + ' 个（' + cands.map(c => c.source).join(',') + '）');
    await reply(fmtList(cands));
    return true;
  }

  // 3) 没写曲名：曲库随机一首
  const picked = choose(idx.items, '');
  if (!picked) {
    await reply('……没有这首。');
    return true;
  }
  await sendItem(ctx, cfg, { source: 'lib', file: picked.item.file, title: picked.item.title, band: picked.item.band, sec: picked.item.sec || 0 }, intent.wantFile);
  return true;
}

function isPending(sessionKey) {
  const pd = pending.get(sessionKey);
  if (!pd) return false;
  if (Date.now() - pd.at > (loadCfg().pickTimeoutSeconds || 180) * 1000) { pending.delete(sessionKey); return false; }
  return true;
}

const meta = { id: 'music-send', name: '发歌', version: '1.2' };

module.exports = { meta, handle, parsePick, parsePicks, isShuffle, fmtList, isPending, _internal: { norm, similarity, choose, parseIntent, silkNameFor, rankLocal, buildCandidates } };
