// 语音回复：一段文本 → 只合成日语语音条（可按句拆成多条）
// 依赖：本地 GPT-SoVITS 服务（9880，CPU 推理）、silk-wasm、ffmpeg、ollama（翻译）
//
// 2026-11-29 起：不再合成中文语音；文字回复整段都念（不再截断），按句子切成多条 silk。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = path.join(ROOT, '_voice');
const tts = require(path.join(ROOT, 'tools', 'tts-client.js'));
const ttsModels = require(path.join(ROOT, 'tools', 'tts-models.js'));

let silkLib = null;
function getSilk() {
  if (silkLib !== null) return silkLib;
  try { silkLib = require(path.join(ROOT, 'node_modules', 'silk-wasm')); }
  catch { silkLib = false; }
  return silkLib;
}

// wav → silk（24k 单声道 PCM → silk v3）
async function wavToSilk(wavBuffer, tag) {
  const lib = getSilk();
  if (!lib) throw new Error('没有安装 silk-wasm');
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const id = crypto.createHash('sha1').update(wavBuffer).digest('hex').slice(0, 12);
  const silkPath = path.join(OUT_DIR, `${tag}-${id}.silk`);
  if (fs.existsSync(silkPath)) return silkPath;

  const tmpWav = path.join(os.tmpdir(), `mutsumi-tts-${process.pid}.wav`);
  const tmpPcm = path.join(os.tmpdir(), `mutsumi-tts-${process.pid}.pcm`);
  fs.writeFileSync(tmpWav, wavBuffer);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', tmpWav, '-f', 's16le', '-ar', '24000', '-ac', '1', '-acodec', 'pcm_s16le', tmpPcm], { timeout: 60000 });
  const pcm = new Uint8Array(fs.readFileSync(tmpPcm));
  try { fs.unlinkSync(tmpWav); fs.unlinkSync(tmpPcm); } catch {}
  const res = await lib.encode(pcm, 24000);
  fs.writeFileSync(silkPath, Buffer.from(res.data));
  return silkPath;
}

// ---------------- 翻译配置（config.yaml 的 chat 段，可用环境变量覆盖）----------------
//   chat.translate_model        翻译专用模型，留空 = 用当前已加载的（避免换模型白等几十秒）
//   chat.translate_max_tokens   默认 800（400 会让"会思考"的模型把预算烧光、返回空）
//   chat.translate_fallback     翻译失败时：zh=用中文合成（字音对） / skip=只发文字
function readChatSec() {
  try {
    const txt = fs.readFileSync(path.join(ROOT, 'config.yaml'), 'utf8');
    const i = txt.indexOf('\nchat:');
    return i >= 0 ? txt.slice(i) : '';
  } catch (e) { return ''; }
}
const CHAT_SEC = readChatSec();
function pickCfg(re, def) {
  const m = CHAT_SEC.match(re);
  return m ? String(m[1]).trim() : def;
}
const TRANS = {
  model: process.env.MUTSUMI_TRANS_MODEL || pickCfg(/^\s*translate_model:\s*"([^"]*)"/m, ''),
  maxTokens: Number(pickCfg(/^\s*translate_max_tokens:\s*(\d+)/m, 0)) || 800,
  fallback: (process.env.MUTSUMI_TRANS_FALLBACK || pickCfg(/^\s*translate_fallback:\s*"([^"]*)"/m, '') || 'zh').toLowerCase(),
  timeoutMs: (Number(pickCfg(/^\s*translate_timeout_seconds:\s*(\d+)/m, 0)) || 90) * 1000,
};

// 译文能不能拿去做日语 TTS：必须有假名，中文字符不能多，几乎不能有英文
function isJa(t) {
  const s = String(t || '');
  if (!s) return false;
  const kana = (s.match(/[\u3040-\u30ff]/g) || []).length;
  const han = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (s.match(/[A-Za-z]/g) || []).length;
  const total = s.length || 1;
  return kana >= 3 && han / total < 0.4 && latin / total < 0.1;
}

// 当前真正加载在显存里的对话模型（避免为了翻译把 14B 换成 9B，白等十几秒）
let transModelCache = { at: 0, name: '' };
function getJson(url, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(e); } });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('超时')));
  });
}
async function pickTransModel() {
  if (transModelCache.name && Date.now() - transModelCache.at < 5000) return transModelCache.name;
  let name = TRANS.model;
  if (!name) {
    try {
      const r = await getJson('http://127.0.0.1:11434/api/ps');
      const names = (r.models || []).map(m => m.name).filter(n => !/bge|nomic|embed|minicpm|vision|vl/i.test(n));
      name = names.find(n => /14b/i.test(n)) || names[0] || 'mutsumi-9b';
    } catch (e) { name = 'mutsumi-9b'; }
  }
  transModelCache = { at: Date.now(), name };
  return name;
}

// 中文 → 日语（用当前已加载的模型直译）
// 关键：会"思考"的模型（14B）默认先想一段，把 num_predict 预算烧光就返回空；
// 空译文以前会被当成日语去合成，于是中文被日语 G2P 念出来 = 乱码。这里修的就是这条链。
function postChat(payload, timeoutMs) {
  return new Promise(resolve => {
    const body = JSON.stringify(payload);
    const req = http.request({
      hostname: '127.0.0.1', port: 11434, path: '/api/chat', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(d);
          if (j.error) return resolve({ ok: false, error: String(j.error) });
          let t = ((j.message && j.message.content) || '').trim();
          t = t.replace(/^["「『]|["」』]$/g, '').replace(/\s+/g, ' ').trim();
          resolve({ ok: true, text: t, evalCount: j.eval_count || 0, thinking: String((j.message && j.message.thinking) || '') });
        } catch (e) { resolve({ ok: false, error: 'parse' }); }
      });
    });
    req.on('error', e => resolve({ ok: false, error: e.message }));
    req.setTimeout(timeoutMs, () => req.destroy(new Error('timeout')));
    req.write(body);
    req.end();
  });
}

async function translateOnce(text, timeoutMs, opt) {
  const o = opt || {};
  const model = o.model || await pickTransModel();
  const base = {
    model,
    messages: [
      { role: 'system', content: '你是翻译。把用户给的中文翻成自然口语化的日语，只输出日语译文，不要解释、不要加引号、不要漏句子。' },
      { role: 'user', content: text },
    ],
    stream: false,
    // 不传 num_ctx：和主聊天保持同一套 runner 参数，否则 Ollama 会为了不同的上下文长度
    // 重新加载模型（实测一次 37~54 秒），翻译反而更慢。
    options: { temperature: o.temp == null ? 0.2 : o.temp, num_predict: o.maxTokens || TRANS.maxTokens },
  };
  // 先试着关掉思考；不支持 think 的模型（9B）会报错，再退回不传
  let r = await postChat(Object.assign({}, base, { think: false }), timeoutMs);
  if (!r.ok && /think/i.test(r.error || '')) r = await postChat(base, timeoutMs);
  if (!r.ok) return { ok: false, error: r.error, model };
  return { ok: true, text: r.text, model, thinking: r.thinking || '', evalCount: r.evalCount };
}

async function translateJa(text, diag) {
  const tries = [
    { timeoutMs: TRANS.timeoutMs, maxTokens: TRANS.maxTokens, temp: 0.2 },
    { timeoutMs: TRANS.timeoutMs, maxTokens: Math.max(800, TRANS.maxTokens), temp: 0.1 },
  ];
  for (let i = 0; i < tries.length; i++) {
    const r = await translateOnce(text, tries[i].timeoutMs, tries[i]);
    if (r.ok && isJa(r.text)) return r.text;
    if (diag) diag.push({ try: i + 1, model: r.model, ok: r.ok, error: r.error || '', len: (r.text || '').length, thinking: (r.thinking || '').length, evalCount: r.evalCount || 0 });
  }
  return '';
}

// 语音前清洗：emoji / 网址 / @ / 装饰符 → 它们对日语 G2P 都是垃圾输入
function sanitizeForTts(t) {
  return String(t || '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/@\S+/g, '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}\u{2B00}-\u{2BFF}]/gu, '')
    .replace(/[♪♡♥♢♦★☆]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// 去掉（动作）括号与【】内容：语音不念这些
function stripActions(t) {
  return String(t || '')
    .replace(/[（(][^（）()\n]{1,40}[）)]/g, '')
    .replace(/\[[^\[\]\n]{1,40}\]/g, '')
    .replace(/【[^【】\n]{1,40}】/g, '')
    .replace(/^[\s　]*[-—*·][\s　]*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 按句切块：每块 ≤ maxChars，单句超长就先按逗号切、最后硬切
function chunkText(t, maxChars = 80) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const parts = s.split(/(?<=[。！？；!?;…])/).filter(p => p.trim());
  const out = [];
  let cur = '';
  const push = () => { if (cur.trim()) out.push(cur.trim()); cur = ''; };

  for (const p of parts) {
    if (p.length > maxChars) {
      push();
      let rest = p;
      while (rest.length > maxChars) {
        let cut = Math.max(rest.lastIndexOf('，', maxChars), rest.lastIndexOf('、', maxChars), rest.lastIndexOf(' ', maxChars));
        if (cut < Math.floor(maxChars * 0.5)) cut = maxChars - 1;
        out.push(rest.slice(0, cut + 1).trim());
        rest = rest.slice(cut + 1);
      }
      cur = rest;
    } else {
      if ((cur + p).length > maxChars) push();
      cur += p;
    }
  }
  push();
  // 去掉纯标点的碎片
  return out.filter(x => /[\u3040-\u30ff\u4e00-\u9fa5A-Za-z0-9]/.test(x));
}

// 兼容旧调用：只取第一块（不再截断整段）
function shorten(text, maxChars = 60) {
  const chunks = chunkText(stripActions(text), maxChars);
  return chunks[0] || '';
}

// 主入口：整段读，只出日语语音条，返回 { ja: [silk...], jaText, chunks }
// onChunk(silk, index, total)：每合成一句就回调一次（逐句发送 / 边合成边播），长回复无需等全部合成完
async function buildVoice(text, log, maxChars = 80, onChunk = null) {
  const t0 = Date.now();
  const clean = sanitizeForTts(stripActions(text));
  if (!clean) throw new Error('语音文本为空');

  // 1) 翻译成日语（长文本按句分段翻，逐段校验）
  const srcChunks = chunkText(clean, 120);
  const jaRaw = [];
  const diag = [];
  let usedModel = '';
  for (const c of srcChunks) {
    const ja = await translateJa(c, diag);
    if (!usedModel && diag.length) usedModel = diag[diag.length - 1].model || '';
    jaRaw.push(ja);
  }
  const failed = jaRaw.filter(x => !x).length;

  if (failed) {
    // 关键：绝不能再拿中文去按日语合成（那就是“乱码”的来源）
    if (log) {
      const detail = diag.map(d => `第${d.try}次 ok=${d.ok} 思考=${d.thinking}字符 eval=${d.evalCount} 错误=${d.error || '无'}`).join('；');
      log(`语音翻译失败 ${failed}/${srcChunks.length} 段（模型=${usedModel || '?'}，兜底=${TRANS.fallback}）` + (detail ? '｜' + detail : ''));
    }
    const curModel = ttsModels.getCurrentModel();
    if (TRANS.fallback !== 'zh' || curModel === 'rana') {
      if (log) log('语音跳过：翻译不可用' + (curModel === 'rana' ? '（乐奈模型仅支持日语，不用中文兜底）' : '') + '，本次只发文字');
      return { ja: [], skipped: true, reason: 'translate-failed', model: usedModel };
    }
    // 中文兜底：音色还是睦子米，但字音至少是对的
    const zhChunks = chunkText(clean, maxChars);
    const zhSilks = [];
    let zhMs = 0;
    for (const zc of zhChunks) {
      const res = await tts.synthesize(zc, { textLang: 'zh' });
      zhMs += res.ms || 0;
      zhSilks.push(await wavToSilk(res.audio, 'zh'));
      if (onChunk) await onChunk(zhSilks[zhSilks.length - 1], zhSilks.length - 1, zhChunks.length);
    }
    if (log) log(`语音生成（中文兜底）：${clean.length} 字 → ${zhChunks.length} 条 / 合成 ${(zhMs / 1000).toFixed(1)}s / 总 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    return { ja: zhSilks, jaText: clean, chunks: zhChunks, src: clean, fallback: 'zh', model: usedModel };
  }

  // 2) 日语再按句切块，保证每条语音都不太长
  const jaChunks = [];
  for (const j of jaRaw) jaChunks.push(...chunkText(j, maxChars));

  // 3) 逐块合成（CPU 推理，串行更稳）
  const silks = [];
  let ttsMs = 0;
  for (const jc of jaChunks) {
    const res = await tts.synthesize(jc, { textLang: 'ja' });
    ttsMs += res.ms || 0;
    silks.push(await wavToSilk(res.audio, 'ja'));
    if (onChunk) await onChunk(silks[silks.length - 1], silks.length - 1, jaChunks.length);
  }

  if (log) log(`语音生成：${clean.length} 字 → 日文 ${jaChunks.length} 条 / 合成 ${(ttsMs / 1000).toFixed(1)}s / 翻译模型=${usedModel || await pickTransModel()} / 总 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { ja: silks, jaText: jaChunks.join(''), chunks: jaChunks, src: clean, model: usedModel };
}

module.exports = { buildVoice, translateJa, wavToSilk, shorten, stripActions, chunkText, isJa, sanitizeForTts, TRANS };
