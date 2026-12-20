#!/usr/bin/env node
// ============================================================
//  TTS 客户端（第 4 轮，命令行先跑通）
//  调用本地 GPT-SoVITS 服务（默认 http://127.0.0.1:9880/tts）
//
//  用法：
//    node tools\tts-client.js "今天的黄瓜长得很好"
//    node tools\tts-client.js "……那是什么。" cold out.wav
//    node tools\tts-client.js --json "你来了。"        （只输出 JSON 结果）
//
//  情绪：normal / cold / doubt / excited（对应 ai Mutsumi-Sound\Mutsumi-Sound\ 下的参考音频）
//        不写时按文本自动猜：……→cold， ？→doubt，！→excited，否则 normal
//  参考音频与文本：tools\tts-refs.json（由 tools\make-tts-refs.js 生成）
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const REFS_PATH = path.join(__dirname, 'tts-refs.json');
const REFS_RANA_PATH = path.join(__dirname, 'tts-refs-rana.json');
const ttsModels = require(path.join(__dirname, 'tts-models.js'));
const { stripActions, polish } = require(path.join(ROOT, 'knowledge', 'text-clean.js'));

const TTS_URL = process.env.TTS_URL || 'http://127.0.0.1:9880';
const TIMEOUT_MS = Number(process.env.TTS_TIMEOUT_MS || 90000);
const RETRIES = Number(process.env.TTS_RETRIES || 2);
const MAX_CHARS = Number(process.env.TTS_MAX_CHARS || 120);

// ---- 句子级合成缓存（磁盘）：相同模型/情绪/语言/文本直接复用，重试与重复台词不重复合成 ----
const CACHE_DIR = process.env.TTS_CACHE_DIR || path.join(ROOT, 'tmp', 'tts-cache');
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
const CACHE_MAX_FILES = 600;
function cacheKey(modelId, emotion, textLang, text) {
  return crypto.createHash('sha1').update([modelId, emotion, textLang, text].join('\u0001')).digest('hex');
}
function cacheGet(key) {
  try {
    const f = path.join(CACHE_DIR, key + '.wav');
    const st = fs.statSync(f);
    if (Date.now() - st.mtimeMs > CACHE_TTL_MS) { try { fs.unlinkSync(f); } catch (e) {} return null; }
    return fs.readFileSync(f);
  } catch (e) { return null; }
}
function cachePut(key, buf) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(path.join(CACHE_DIR, key + '.wav'), buf);
    const files = fs.readdirSync(CACHE_DIR).filter(x => x.endsWith('.wav'));
    if (files.length > CACHE_MAX_FILES) {
      const list = files.map(x => { try { return { x, t: fs.statSync(path.join(CACHE_DIR, x)).mtimeMs }; } catch (e) { return { x, t: 0 }; } });
      list.sort((a, b) => a.t - b.t);
      for (const it of list.slice(0, files.length - CACHE_MAX_FILES)) { try { fs.unlinkSync(path.join(CACHE_DIR, it.x)); } catch (e) {} }
    }
  } catch (e) {}
}

function loadRefs(modelId) {
  const p = modelId === 'rana' ? REFS_RANA_PATH : REFS_PATH;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch { return null; }
}

// 参考音频路径兜底：
//   1) 原样（绝对路径，本机开发时最准）
//   2) 去掉盘符后挂到安装目录（打包后的 tts-refs.json 里可能残留开发机的 M:\睦子米\...）
//   3) 相对安装目录
// 换机器安装时靠 2/3 命中，避免 9880 报 "tts failed" 却看不出原因。
function resolveRefAudio(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const cands = [];
  if (path.isAbsolute(s)) cands.push(s);
  const m = s.match(/(?:^|[\\/])(tts[\\/].*)$/i);
  if (m) cands.push(path.join(ROOT, m[1]));
  cands.push(path.join(ROOT, s.replace(/^[A-Za-z]:[\\/]/, '')));
  for (const c of cands) {
    try { if (fs.existsSync(c)) return c; } catch {}
  }
  throw new Error('参考音频不存在：' + s + '（试过 ' + cands.join(' | ') + '）');
}

function guessEmotion(text) {
  const t = String(text || '');
  if (/[?？]/.test(t)) return 'doubt';
  if (/[!！]/.test(t)) return 'excited';
  if (/……|\.\.\.|—/.test(t)) return 'cold';
  return 'normal';
}

// 合成前的文本清洗：去动作括号、去引号、压缩空白、截断
function prepareText(raw) {
  let t = String(raw || '');
  t = stripActions(t);
  t = t.replace(/[「」『』“”"']/g, '');
  t = t.replace(/\s+/g, ' ').trim();
  const maxc = Number(process.env.TTS_MAX_CHARS || MAX_CHARS);
  if (t.length > maxc) t = t.slice(0, maxc);
  return t;
}

function postJSON(url, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const data = JSON.stringify(body);
    const req = http.request({
      hostname: u.hostname,
      port: u.port || 80,
      path: u.pathname + (u.search || ''),
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode + ' ' + buf.toString('utf8').slice(0, 200)));
        resolve(buf);
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('超时 ' + timeoutMs + 'ms')));
    req.write(data);
    req.end();
  });
}

// 乐奈模型（纯日语）长句拆短：按句号拆，短句向后合并，过长再按逗号拆
function splitJaSentences(text, minChars = 14, maxChars = 55) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const parts = raw.match(/[^。！？!?]+[。！？!?]?/g) || [raw];
  const units = [];
  for (let s of parts) {
    s = s.trim();
    if (!s) continue;
    if (s.length <= maxChars) { units.push(s); continue; }
    let buf = '';
    for (const seg of (s.match(/[^、，,]+[、，,]?/g) || [s])) {
      if (buf && (buf + seg).length > maxChars - 5) { units.push(buf); buf = seg; }
      else buf += seg;
    }
    if (buf) units.push(buf);
  }
  const out = [];
  let cur = '';
  for (const u of units) {
    if (!cur) cur = u;
    else if (cur.length < minChars && (cur + u).length <= maxChars) cur += u;
    else { out.push(cur); cur = u; }
  }
  if (cur) out.push(cur);
  if (out.length >= 2 && out[out.length - 1].length < 8 && (out[out.length - 2] + out[out.length - 1]).length <= maxChars) {
    out[out.length - 2] += out[out.length - 1]; out.pop();
  }
  return out;
}

// 拼接多个 WAV（同采样率/声道/位深），句间插入 gapSec 秒静音
function parseWav(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('TTS 返回的不是 WAV');
  let off = 12; let fmt = null; let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const start = off + 8;
    if (id === 'fmt ') {
      fmt = { channels: buf.readUInt16LE(start + 2), sampleRate: buf.readUInt32LE(start + 4), bits: buf.readUInt16LE(start + 14) };
    } else if (id === 'data') {
      data = buf.subarray(start, Math.min(buf.length, start + size));
      break;
    }
    off = start + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('WAV 解析失败');
  return { fmt, data };
}
function concatWav(buffers, gapSec = 0.10) {
  if (buffers.length === 1) return buffers[0];
  const parsed = buffers.map(parseWav);
  const fmt = parsed[0].fmt;
  const bps = fmt.channels * (fmt.bits / 8);
  const gap = gapSec > 0 ? Buffer.alloc(Math.floor(fmt.sampleRate * gapSec) * bps) : Buffer.alloc(0);
  const chunks = [];
  parsed.forEach((p, i) => { if (i > 0 && gap.length) chunks.push(gap); chunks.push(p.data); });
  const data = Buffer.concat(chunks);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(fmt.channels, 22);
  h.writeUInt32LE(fmt.sampleRate, 24); h.writeUInt32LE(fmt.sampleRate * bps, 28);
  h.writeUInt16LE(bps, 32); h.writeUInt16LE(fmt.bits, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

async function synthesize(text, options = {}) {
  const modelId = options.model || ttsModels.getCurrentModel();
  const isRana = modelId === 'rana';
  const refs = loadRefs(modelId);
  if (!refs) throw new Error('缺少参考配置：' + (isRana ? 'tools\\tts-refs-rana.json' : 'tools\\tts-refs.json'));

  const clean = prepareText(text);
  if (!clean) throw new Error('文本为空');

  const emotion = options.emotion || guessEmotion(text);
  const ref = refs[emotion] || refs.normal;
  if (!ref) throw new Error('参考配置里没有 ' + emotion + ' 的参考音频');

  let textLang = isRana ? 'all_ja' : (options.textLang || 'zh');
  let promptLang = isRana ? 'all_ja' : (ref.lang || 'zh');
  // 句子级缓存命中：直接返回（ms=0，cached=true）
  const fullKey = cacheKey(modelId, emotion, textLang, clean);
  const hit = cacheGet(fullKey);
  if (hit && !options.noCache) {
    return { audio: hit, ms: 0, emotion, text: clean, lang: textLang, attempt: 0, model: modelId, cached: true };
  }
  const baseBody = {
    text_lang: textLang,
    ref_audio_path: resolveRefAudio(ref.audio),
    prompt_lang: promptLang,
    prompt_text: ref.text || '',
    text_split_method: 'cut0',     // 整句一次合成；cut0 保证服务端只取第一段时也是完整句子
    batch_size: 1,
    media_type: 'wav',
    streaming_mode: false,
  };

  async function callOnce(body) {
    let lastErr = null;
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      try {
        const t0 = Date.now();
        const buf = await postJSON(TTS_URL + '/tts', body, TIMEOUT_MS);
        return { buf, ms: Date.now() - t0, attempt };
      } catch (e) {
        lastErr = e;
        if (attempt < RETRIES) await new Promise(r => setTimeout(r, 800));
      }
    }
    throw lastErr || new Error('合成失败');
  }

  // 乐奈模型：纯日语；多句时逐句合成再拼接（每句单独缓存，失败重试时可复用已完成句子）
  if (isRana) {
    const parts = splitJaSentences(clean);
    const bufs = []; let totalMs = 0, lastAttempt = 0;
    for (const part of parts) {
      const pk = cacheKey(modelId, emotion, textLang, part);
      const ph = options.noCache ? null : cacheGet(pk);
      if (ph) { bufs.push(ph); continue; }
      const body = Object.assign({}, baseBody, { text: part });
      const r = await callOnce(body);
      cachePut(pk, r.buf);
      bufs.push(r.buf); totalMs += r.ms; lastAttempt = r.attempt;
    }
    const audio = concatWav(bufs, 0.10);
    if (!options.noCache) cachePut(fullKey, audio);
    return {
      audio, ms: totalMs, emotion, text: clean,
      lang: textLang, attempt: lastAttempt, model: modelId, parts: parts.length,
    };
  }

  const r = await callOnce(Object.assign({}, baseBody, { text: clean }));
  if (!options.noCache) cachePut(fullKey, r.buf);
  return { audio: r.buf, ms: r.ms, emotion, text: clean, lang: textLang, attempt: r.attempt, model: modelId };
}

// ---------------- CLI ----------------
if (require.main === module) {
  const args = process.argv.slice(2);
  const jsonMode = args[0] === '--json';
  let rest = jsonMode ? args.slice(1) : args;
  let lang = 'zh';
  const li = rest.indexOf('--lang');
  if (li >= 0) { lang = rest[li + 1] || 'zh'; rest = rest.filter((_, i) => i !== li && i !== li + 1); }
  const text = rest[0];
  const emotion = rest[1];
  const out = rest[2] || path.join(process.cwd(), 'tts-out.wav');

  if (!text) {
    console.log('用法：node tools\\tts-client.js "要合成的台词" [normal|cold|doubt|excited] [输出文件] [--lang zh|ja]');
    process.exit(2);
  }

  synthesize(text, { emotion, textLang: lang }).then(r => {
    fs.writeFileSync(out, r.audio);
    if (jsonMode) {
      console.log(JSON.stringify({ file: out, emotion: r.emotion, lang: r.lang, text: r.text, ms: r.ms, bytes: r.audio.length }, null, 1));
    } else {
      console.log(`OK  情绪=${r.emotion}  语言=${r.lang}  用时=${r.ms}ms  大小=${(r.audio.length / 1024).toFixed(1)}KB  文本="${r.text}"`);
      console.log('已保存 ' + out);
    }
  }).catch(e => {
    console.error('失败：' + e.message);
    process.exit(1);
  });
}

module.exports = { synthesize, prepareText, guessEmotion, splitJaSentences, concatWav };
