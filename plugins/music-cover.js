// ============================================================
//  插件：让睦子米「翻唱」 (plugins/music-cover.js)
//  指令（群里 # 前缀或 @ 我，私聊直接说）：
//    唱 春日影 / 翻唱 春日影 / #翻唱 迷星叫
//  流程：按歌名在曲库匹配 → 后台跑 tools\rvc_cover\run-cover.js 全自动翻唱流水线
//        （HP5/HP2 分离 → HP2 补句 → MDX 伴奏 → 测基频定调 → RVC 转换 →
//          rubberband 同步降调 → 动态伴唱混音 → loudnorm）→ 完成后发 mp3 文件
//  同一时间只跑一首（4～6 分钟/首）；列表等待 180 秒。
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');

let cover = null;
try { cover = require(path.join(__dirname, '..', 'tools', 'rvc_cover', 'run-cover.js')); } catch (e) { cover = null; }
let source = null;
try { source = require(path.join(__dirname, '..', 'tools', 'rvc_cover', 'fetch-source.js')); } catch (e) { source = null; }

const CFG_PATH = path.join(__dirname, 'music-cover.json');
const ROOT = path.resolve(__dirname, '..');
const DEFAULTS = { enable: true, pickTimeoutSeconds: 180, maxList: 6, sendMode: 'silk' };
function loadCfg() {
  const cfg = Object.assign({}, DEFAULTS);
  try { if (fs.existsSync(CFG_PATH)) Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'))); } catch (e) { }
  return cfg;
}

// ---------- silk 语音条转换（与 music-send 同一套：ffmpeg → 24k 单声道 pcm → silk-wasm） ----------
let silkLib = null;
function getSilkLib() {
  if (silkLib !== null) return silkLib;
  try { silkLib = require(path.join(ROOT, 'node_modules', 'silk-wasm')); } catch (e) { silkLib = false; }
  return silkLib;
}
function ffmpegPath() {
  const p = path.join(ROOT, 'tools', 'ffmpeg', 'ffmpeg.exe');
  return fs.existsSync(p) ? p : 'ffmpeg';
}
async function ensureSilk(mp3Path, log) {
  const lib = getSilkLib();
  if (!lib) throw new Error('没有 silk-wasm');
  const dir = path.join(path.dirname(mp3Path), '_silk');
  fs.mkdirSync(dir, { recursive: true });
  const dst = path.join(dir, path.basename(mp3Path).replace(/\.[^.]+$/, '') + '_full.silk');
  try {
    if (fs.existsSync(dst) && fs.statSync(dst).mtimeMs >= fs.statSync(mp3Path).mtimeMs) return dst;
  } catch (e) { }
  const os = require('os');
  const tmp = path.join(os.tmpdir(), 'mutsumi-cover-silk-' + process.pid + '-' + Date.now() + '.pcm');
  const { execFileSync } = require('child_process');
  execFileSync(ffmpegPath(), ['-v', 'error', '-y', '-i', mp3Path, '-f', 's16le', '-ar', '24000', '-ac', '1', '-acodec', 'pcm_s16le', tmp], { timeout: 300000 });
  const pcm = new Uint8Array(fs.readFileSync(tmp));
  try { fs.unlinkSync(tmp); } catch (e) { }
  const res = await lib.encode(pcm, 24000);
  fs.writeFileSync(dst, Buffer.from(res.data));
  if (log) log('翻唱 silk 转换完成: ' + dst);
  return dst;
}

const pending = new Map(); // sessionKey -> { at, items, query }
const job = { running: false, title: '' };

function parseIntent(raw) {
  const t = String(raw || '').trim().replace(/^[#＃]+/, '').trim();
  const m = t.match(/^(?:翻唱|唱一首|唱|cover)[\s:：,，、]*?(.{1,60})$/i);
  if (!m) return null;
  let q = m[1].trim();
  let force = false;
  const fm = q.match(/\s*(?:重做|重唱|重新唱|重新生成|重来|redo)\s*$/i);
  if (fm) { force = true; q = q.slice(0, q.length - fm[0].length).trim(); }
  // 乐奈（青木阳菜）模型：歌名末尾带（乐奈）/(乐奈) 或开头「乐奈 歌名」
  let variant = 'watase';
  const vm = q.match(/\s*[（(【\[]\s*(?:乐奈|要乐奈|乐奈酱|青木阳菜|阳菜)\s*[）)】\]]\s*$/);
  if (vm) { variant = 'aoki'; q = q.slice(0, q.length - vm[0].length).trim(); }
  else {
    const vm2 = q.match(/^(?:要?乐奈|青木阳菜|阳菜)\s*[,，:：]?\s*(.+)$/);
    if (vm2 && vm2[1].trim()) { variant = 'aoki'; q = vm2[1].trim(); }
  }
  // 乐奈版也支持「重做」：在去掉（乐奈）之后再检测一次
  if (!force) {
    const fm2 = q.match(/\s*(?:重做|重唱|重新唱|重新生成|重来|redo)\s*$/i);
    if (fm2) { force = true; q = q.slice(0, q.length - fm2[0].length).trim(); }
  }
  return q ? { query: q, force, variant } : null;
}

// 两套模型的提示语：乐奈（青木阳菜）版带「找乐奈」口吻
function promptsFor(variant) {
  if (variant === 'aoki') return {
    start: (bandTxt, title) => '好的，我去找一下乐奈。让她唱' + bandTxt + '《' + title + '》。',
    ready: (bandTxt, title, ktxt) => '乐奈来了。' + bandTxt + '《' + title + '》' + (ktxt ? '（' + ktxt + '）' : '') + '，她唱好了。',
    fail: (title, err) => '我还没有找到乐奈……《' + title + '》先算了。' + (err ? '（' + err + '）' : ''),
    onlineStart: (title) => '曲库里没有《' + title + '》，我先去找一下乐奈。',
    fetchFail: () => '我还没有找到乐奈……只找到些奇怪的版本，先算了。',
    notFoundModule: (title) => '我还没有找到乐奈。',
  };
  return {
    start: (bandTxt, title) => '……我去准备' + bandTxt + '《' + title + '》，等我一下。',
    ready: (bandTxt, title, ktxt) => '……准备好了。' + bandTxt + '《' + title + '》' + (ktxt ? '（' + ktxt + '）' : ''),
    fail: (title, err) => '……没准备成。《' + title + '》' + (err ? '（' + err + '）' : ''),
    onlineStart: (title) => '……曲库里没有，我去网上找《' + title + '》的原曲。',
    fetchFail: () => '……只找到些奇怪的版本，都不像原曲。算了。',
    notFoundModule: (title) => '……没有联网模块，找不到《' + title + '》的原曲。',
  };
}

function safeName(s) {
  return String(s || '').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 60) || 'song';
}
function coverOutPath(title, variant) {
  return path.join(ROOT, '素材库', '翻唱', safeName(title) + (variant === 'aoki' ? '-乐奈翻唱' : '-睦子米翻唱') + '.mp3');
}

// ---------- 歌词（本地 lyrics 文件夹 → 缺了联网补抓并回写） ----------
let lyricsMod = null;
try { lyricsMod = require(path.join(__dirname, '..', 'tools', 'rvc_cover', 'lyrics', 'build_lyrics.js')); } catch (e) { lyricsMod = null; }
const LYRICS_DIR = path.join(ROOT, 'tools', 'rvc_cover', 'lyrics');

async function getLyrics(band, title) {
  try {
    const f = path.join(LYRICS_DIR, safeName(band) + '.json');
    if (fs.existsSync(f)) {
      const j = JSON.parse(fs.readFileSync(f, 'utf8'));
      const e = j.songs && j.songs[title];
      if (e && e.lyrics) return { lyrics: e.lyrics, source: e.source || 'local' };
    }
  } catch (e) { }
  if (lyricsMod && typeof lyricsMod.findLyricsFor === 'function') {
    try {
      const r = await lyricsMod.findLyricsFor(band, title);
      if (r && r.lyrics) {
        try {
          const f = path.join(LYRICS_DIR, safeName(band) + '.json');
          let j = { band, songs: {} };
          try { j = JSON.parse(fs.readFileSync(f, 'utf8')); if (!j.songs) j.songs = {}; } catch (e) { }
          j.songs[title] = { lyrics: r.lyrics, source: r.source || 'netease', id: r.id, songTitle: r.songTitle, author: r.author, fetchedAt: new Date().toISOString().slice(0, 10) };
          fs.writeFileSync(f, JSON.stringify(j, null, 1), 'utf8');
        } catch (e) { }
        return { lyrics: r.lyrics, source: r.source || 'netease' };
      }
    } catch (e) { }
  }
  return null;
}

// ---------- 翻唱后的专属评价（本地 ollama；默认睦口吻，乐奈版用乐奈口吻） ----------
function generateReview(band, title, ktxt, lyrics, log, variant) {
  return new Promise((resolve) => {
    try {
      const cfg = loadCfg();
      if (cfg.evalEnable === false) return resolve('');
      const model = cfg.evalModel || 'mutsumi-14b';
      const excerpt = lyrics ? String(lyrics).split('\n').slice(0, 10).join('\n') : '';
      let prompt;
      if (variant === 'aoki') {
        prompt = '你在扮演要乐奈（MyGO!!!!! 的吉他手）——像猫一样自由的女孩子，说话简短、直白、有点孩子气，想到什么说什么。说话像下面这样（只学语气，不要照抄句子）：\n「……这首歌，有趣。弹起来很开心，猫也凑过来听了一会儿。」\n「……有点难。不过唱完，心情不错。」\n现在你用青木阳菜的声音唱了 ' + band + ' 的《' + title + '》（' + ktxt + '）。' + (excerpt ? ('歌词摘录：\n' + excerpt + '\n') : '') + '请用乐奈的口吻写一句对这首歌的评价（15~45字，全部用简体中文、不要夹英文单词，输出一行，不要引号、不要解释）。';
      } else {
        prompt = '你在扮演若叶睦（睦子米）——安静、话少、语气平淡的少女。说话像下面这样（只学语气，不要照抄句子）：\n「……春日影。以前弹过很多遍。……这次用我的声音唱，有一点不一样。」\n「……迷星叫。副歌很难。……唱完了，还好。」\n现在你刚用渡濑结月的声音翻唱了 ' + band + ' 的《' + title + '》（' + ktxt + '）。' + (excerpt ? ('歌词摘录：\n' + excerpt + '\n') : '') + '请用同样的口吻、用简体中文评价这首歌（15~45字，输出一行，不要引号、不要解释）。';
      }
      const body = JSON.stringify({ model, prompt, stream: false, keep_alive: 0, think: false, options: { num_predict: 420, temperature: 0.7 } });
      fetch('http://127.0.0.1:11434/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(120000) })
        .then(r => r.json()).then(j => {
          let t = String(j.response || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
          t = t.replace(/^[\s"“”「」『』]+|[\s"“”「」『』]+$/g, '').replace(/\n+/g, ' ').trim();
          if (t.length > 120) t = t.slice(0, 120);
          resolve(t || '');
        }).catch((e) => { if (log) log('评价生成失败: ' + e.message); resolve(''); });
    } catch (e) { resolve(''); }
  });
}

// 已有定版/缓存：直接转 silk 发送（不发重新跑流水线）
async function sendExisting(ctx, cfg, item, mp3Path) {
  const { reply, sendFile, sendRecord, log } = ctx;
  const bandTxt = item.band ? (item.band + ' 的') : '';
  const P = promptsFor(item.variant || 'watase');
  const mode = String(cfg.sendMode || 'silk').toLowerCase();
  let sent = false;
  if (mode === 'silk' && typeof sendRecord === 'function') {
    try {
      const silk = await ensureSilk(mp3Path, log);
      try { await Promise.resolve(reply(P.ready(bandTxt, item.title, ''))); } catch (e) { }
      await sendRecord(silk);
      if (log) log('翻唱发送已有定版（语音条）: ' + mp3Path);
      sent = true;
    } catch (e) { if (log) log('翻唱 silk 失败，改发文件: ' + e.message); }
  }
  if (!sent) {
    try { await Promise.resolve(reply(P.ready(bandTxt, item.title, ''))); } catch (e) { }
    try { await sendFile(mp3Path, path.basename(mp3Path)); } catch (e) { if (log) log('翻唱发文件失败: ' + e.message); }
    if (log) log('翻唱发送已有定版（文件）: ' + mp3Path);
  }
  // 专属评价
  try {
    const ly = await getLyrics(item.band || '', item.title);
    const rv = await generateReview(item.band || '', item.title, '原调', ly ? ly.lyrics : '', log, item.variant || 'watase');
    if (rv) { try { await Promise.resolve(reply(rv)); } catch (e) { } }
  } catch (e) { }
}

function fmtList(items) {
  const lines = ['……要哪首：'];
  items.forEach((it, i) => {
    lines.push((i + 1) + '. ' + it.title + (it.band ? '（' + it.band + '）' : ''));
  });
  lines.push('回数字，或者直接把歌名说完整。');
  return lines.join('\n');
}

function parseNum(raw) {
  const t = String(raw || '').trim().replace(/^[#＃]+/, '').trim();
  const m = t.match(/^第?\s*(\d{1,2})\s*(?:个|首|号)?$/);
  if (!m) return 0;
  const n = Number(m[1]);
  return n >= 1 && n <= 12 ? n : 0;
}

function startPipeline(ctx, cfg, item) {
  const { reply, sendFile, sendRecord, log } = ctx;
  job.running = true; job.title = item.title;
  const bandTxt = item.band ? (item.band + ' 的') : '';
  const variant = item.variant || 'watase';
  const P = promptsFor(variant);
  if (log) log('翻唱开始(' + variant + '): ' + item.title + ' <- ' + item.file);
  Promise.resolve(reply(P.start(bandTxt, item.title))).catch(() => { });
  (async () => {
    // 先找歌词（本地歌词表 → 缺失时联网补抓）
    let ly = null;
    try { ly = await getLyrics(item.band || '', item.title); } catch (e) { ly = null; }
    if (log) log('翻唱歌词: ' + (ly ? ('已获取(' + ly.source + ')') : '未找到'));
    item._lyrics = ly ? ly.lyrics : '';
    const r = await cover.startCover({
      song: item.file,
      title: item.title,
      variant,
      onLog: (l) => { try { if (log) log('[cover] ' + l); } catch (e) { } },
    });
    job.running = false; job.title = '';
    if (r && r.ok) {
      const k = Number(r.meta.key_semitones) || 0;
      const ktxt = k === 0 ? '原调' : ('降' + Math.abs(k) + '半音');
      const mode = String(cfg.sendMode || 'silk').toLowerCase();
      let sent = false;
      if (mode === 'silk' && typeof sendRecord === 'function') {
        try {
          const silk = await ensureSilk(r.meta.output, log);
          try { await Promise.resolve(reply(P.ready(bandTxt, item.title, ktxt))); } catch (e) { }
          await sendRecord(silk);
          if (log) log('翻唱完成（语音条）: ' + r.meta.output);
          sent = true;
        } catch (e) { if (log) log('翻唱 silk 失败，改发文件: ' + e.message); }
      }
      if (!sent) {
        try { await Promise.resolve(reply(P.ready(bandTxt, item.title, ktxt))); } catch (e) { }
        try { await sendFile(r.meta.output, path.basename(r.meta.output)); } catch (e) { if (log) log('翻唱发文件失败: ' + e.message); }
        if (log) log('翻唱完成（文件）: ' + r.meta.output);
      }
      // 专属评价（睦口吻）
      try {
        const rv = await generateReview(item.band || '', item.title, ktxt, item._lyrics || '', log, variant);
        if (rv) { try { await Promise.resolve(reply(rv)); } catch (e) { } }
      } catch (e) { }
    } else {
      try { await reply(P.fail(item.title, r && r.error ? String(r.error).split('\n')[0].slice(0, 60) : '')); } catch (e) { }
      if (log) log('翻唱失败: ' + ((r && r.error) || '').slice(0, 300));
    }
  })().catch((e) => {
    job.running = false; job.title = '';
    if (log) log('翻唱异常: ' + (e && e.message));
  });
}

function launch(ctx, cfg, item, force, variant) {
  item.variant = variant || 'watase';
  // 已有成品（定版/之前生成的翻唱）直接发送，不重跑；说「重做」才重唱
  const existing = coverOutPath(item.title, item.variant);
  if (!force && fs.existsSync(existing)) {
    Promise.resolve(sendExisting(ctx, cfg, item, existing)).catch(() => { });
    return;
  }
  startPipeline(ctx, cfg, item);
}

// 曲库没有：按审核目录确定曲名/乐队 → 联网找可靠原曲 → 再走翻唱流水线
function launchOnline(ctx, cfg, m, force, variant) {
  const { reply, log } = ctx;
  const item = { title: m.title, band: m.band, file: '', variant: variant || 'watase' };
  const P = promptsFor(item.variant);
  const existing = coverOutPath(m.title, item.variant);
  if (!force && fs.existsSync(existing)) {
    Promise.resolve(sendExisting(ctx, cfg, item, existing)).catch(() => { });
    return;
  }
  if (!source || typeof source.fetchOriginal !== 'function') {
    Promise.resolve(reply(P.notFoundModule(m.title))).catch(() => { });
    return;
  }
  job.running = true; job.title = m.title;
  if (log) log('翻唱联网找原曲(' + item.variant + '): ' + m.title + ' [' + m.band + ']');
  Promise.resolve(reply(P.onlineStart(m.title))).catch(() => { });
  source.fetchOriginal({
    band: m.band, title: m.title,
    log: (l) => { try { if (log) log('[fetch] ' + l); } catch (e) { } },
  }).then((r) => {
    if (!r || !r.ok) {
      job.running = false; job.title = '';
      Promise.resolve(reply(P.fetchFail(m.title))).catch(() => { });
      if (log) log('原曲获取失败: ' + m.title + ' -> ' + ((r && r.reason) || ''));
      return;
    }
    if (log) log('原曲获取成功（' + r.source + '）: ' + r.file);
    job.running = false; job.title = '';
    startPipeline(ctx, cfg, { title: m.title, band: m.band, file: r.file, variant: item.variant });
  }).catch((e) => {
    job.running = false; job.title = '';
    Promise.resolve(reply('……找原曲出错了，《' + m.title + '》先不准备了。')).catch(() => { });
    if (log) log('原曲获取异常: ' + (e && e.message));
  });
}

async function handle(ctx) {
  const { text, sessionKey, reply, log } = ctx;
  const cfg = loadCfg();
  if (!cfg.enable) return false;
  if (!cover) return false;

  // 1) 等待用户从候选里挑一首
  const pd = pending.get(sessionKey);
  if (pd && Date.now() - pd.at < cfg.pickTimeoutSeconds * 1000) {
    const n = parseNum(text);
    if (n) {
      if (n > pd.items.length) { await reply('……只列了 ' + pd.items.length + ' 首。'); return true; }
      pending.delete(sessionKey);
      if (job.running) { await reply('……等一下。上一首还没好。'); return true; }
      launch(ctx, cfg, pd.items[n - 1], !!pd.force, pd.variant || 'watase');
      return true;
    }
    if (parseIntent(text)) pending.delete(sessionKey); // 新指令，旧列表作废
  } else if (pd) {
    pending.delete(sessionKey);
  }

  const intent = parseIntent(text);
  if (!intent) return false;

  if (job.running) { await reply('……等一下。上一首还没好。'); return true; }

  const cands = cover.findSongs(intent.query, cfg.maxList || 6);
  if (!cands.length) {
    const bi = typeof cover.blockedInfo === 'function' ? cover.blockedInfo(intent.query) : null;
    if (bi && bi.reason === 'cover') { await reply('……翻唱曲。不唱。换一首原创的吧。'); return true; }
    if (bi && bi.reason === 'not_original') { await reply('……没听过这首。不唱。'); return true; }
    if (bi && bi.reason === 'band') {
      await reply('……不认识的乐队。不唱。');
      return true;
    }
    // 本地曲库没有：看审核目录里有没有这首歌，有就联网找原曲
    const cm = (source && typeof source.catalogMatch === 'function') ? source.catalogMatch(intent.query) : null;
    if (cm) { launchOnline(ctx, cfg, cm, !!intent.force, intent.variant); return true; }
    await reply('……没有这首歌。别乱点。');
    return true;
  }
  if (cands.length === 1 || cands[0].score >= 0.99) {
    launch(ctx, cfg, cands[0], !!intent.force, intent.variant);
    return true;
  }
  pending.set(sessionKey, { at: Date.now(), items: cands, query: intent.query, force: !!intent.force, variant: intent.variant });
  if (log) log('翻唱候选: ' + cands.map(c => c.title).join(' / '));
  await reply(fmtList(cands));
  return true;
}

function isPending(sessionKey) {
  const pd = pending.get(sessionKey);
  if (!pd) return false;
  if (Date.now() - pd.at > loadCfg().pickTimeoutSeconds * 1000) { pending.delete(sessionKey); return false; }
  return true;
}

const meta = { id: 'music-cover', name: '翻唱', version: '1.1' };
module.exports = { meta, handle, isPending, _internal: { ensureSilk, parseIntent } };
