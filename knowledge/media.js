// ============================================================
//  媒体处理：语音消息转文字、图片理解
//  - 语音：silk/amr/等 → wav → 本地 ASR 服务（9881，faster-whisper small）
//  - 图片：base64 → Ollama 视觉模型（默认 minicpm-v）
//  依赖：ffmpeg、silk-wasm、tools\asr-serve.py（或退化到 tools\asr.py 一次性调用）
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const TMP = path.join(os.tmpdir(), 'mutsumi-media');
const ASR_URL = process.env.MUTSUMI_ASR_URL || 'http://127.0.0.1:9881';
const OLLAMA = 'http://127.0.0.1:11434';
const PY = path.join(ROOT, 'tts', 'runtime', 'python.exe');
const ASR_CLI = path.join(ROOT, 'tools', 'asr.py');

let silkLib = null;
function getSilk() {
  if (silkLib !== null) return silkLib;
  try { silkLib = require(path.join(ROOT, 'node_modules', 'silk-wasm')); }
  catch { silkLib = false; }
  return silkLib;
}

function postJson(url, obj, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const body = JSON.stringify(obj);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + (u.search || ''), method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => {
        try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('返回解析失败: ' + d.slice(0, 120))); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs || 60000, () => req.destroy(new Error('请求超时')));
    req.write(body);
    req.end();
  });
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https') ? https : http;
    const req = mod.get(url, { timeout: 30000 }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return download(res.headers.location, dest).then(resolve, reject);
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const out = fs.createWriteStream(dest);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(dest)));
      out.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('下载超时')));
  });
}

// 事件里的图片 / 语音段
function collectMedia(ev) {
  const images = [];
  const records = [];
  if (Array.isArray(ev.message)) {
    for (const s of ev.message) {
      if (!s || !s.data) continue;
      if (s.type === 'image') images.push(s);
      else if (s.type === 'record') records.push(s);
    }
  }
  return { images, records };
}

// 把段里的地址/路径/base64 统一变成本地文件
async function resolveMediaFile(seg, tag) {
  fs.mkdirSync(TMP, { recursive: true });
  const d = seg.data || {};
  const cands = [d.path, d.file, d.url, d.file_path].filter(Boolean).map(String);
  for (const src of cands) {
    if (/^base64:\/\//i.test(src)) {
      const ext = /^data:audio/.test(src) ? '.silk' : '.bin';
      const p = path.join(TMP, `${tag}-${Date.now()}${ext}`);
      fs.writeFileSync(p, Buffer.from(src.replace(/^base64:\/\/[^,]*,/, ''), 'base64'));
      return p;
    }
    if (/^https?:\/\//i.test(src)) {
      const ext = path.extname(src).slice(0, 6) || '.bin';
      const p = path.join(TMP, `${tag}-${Date.now()}${ext}`);
      try { await download(src, p); return p; } catch (e) { /* 试下一个 */ }
    }
    try {
      if (fs.existsSync(src) && fs.statSync(src).isFile()) return src;
    } catch (e) { /* ignore */ }
  }
  return null;
}

function writeWav(dest, pcm, rate, channels, bits) {
  const byteRate = rate * channels * bits / 8;
  const blockAlign = channels * bits / 8;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(byteRate, 28);
  h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(bits, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(dest, Buffer.concat([h, pcm]));
}

// 任意音频 → 16k 单声道 wav（silk 走 silk-wasm，其余交给 ffmpeg）
async function toWav(file) {
  fs.mkdirSync(TMP, { recursive: true });
  const out = path.join(TMP, `wav-${Date.now()}.wav`);
  const buf = fs.readFileSync(file);
  const isSilk = buf.length > 10 && buf[0] === 0x02 && buf.slice(1, 10).toString('ascii') === '#!SILK_V3';
  if (isSilk) {
    const lib = getSilk();
    if (!lib) throw new Error('没有 silk-wasm，无法解码语音');
    const res = await lib.decode(new Uint8Array(buf), 24000);   // 24k PCM（异步）
    const pcm = Buffer.from(res.data);
    writeWav(out, pcm, 24000, 1, 16);
    return out;
  }
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-ar', '16000', '-ac', '1', '-acodec', 'pcm_s16le', out], { timeout: 90000 });
  return out;
}

function transcribeCli(wavPath, lang) {
  try {
    const out = execFileSync(PY, [ASR_CLI, wavPath, lang || 'zh'], { timeout: 180000, encoding: 'buffer' });
    return Buffer.from(out).toString('utf8').trim();
  } catch (e) {
    const o = e && e.stdout ? Buffer.from(e.stdout).toString('utf8').trim() : '';
    return o;
  }
}

// 语音 → 文字；ASR 服务优先，挂了退化到一次性命令行
async function transcribeFile(file, lang, log) {
  let wav;
  try { wav = await toWav(file); }
  catch (e) { if (log) log('音频转换失败: ' + e.message); return ''; }
  try {
    const r = await postJson(ASR_URL + '/asr', { path: wav, lang: lang || 'zh' }, 120000);
    if (r && typeof r.text === 'string') return r.text.trim();
    if (r && r.error && log) log('ASR 服务报错: ' + r.error);
  } catch (e) {
    if (log) log('ASR 服务不可用，改一次性调用: ' + e.message);
    return transcribeCli(wav, lang);
  }
  return '';
}

// 图片 → 一句客观描述（给主模型当上下文用）
async function describeImage(file, opts, log) {
  const maxBytes = (opts && opts.maxBytes) || 8 * 1024 * 1024;
  let bytes = 0;
  try { bytes = fs.statSync(file).size; } catch { return ''; }
  if (bytes > maxBytes) { if (log) log('图片太大，跳过理解: ' + Math.round(bytes / 1024) + 'KB'); return ''; }
  const model = (opts && opts.model) || process.env.MUTSUMI_VL_MODEL || 'minicpm-v';
  const prompt = (opts && opts.prompt)
    || '用一到两句话客观描述这张图片：画面里是谁或什么、场景、动作、表情；如果图里有文字就照抄出来。不要评价，不要推测关系。';
  try {
    const b64 = fs.readFileSync(file).toString('base64');
    const r = await postJson(OLLAMA + '/api/chat', {
      model,
      messages: [{ role: 'user', content: prompt, images: [b64] }],
      stream: false,
      options: { temperature: 0.3, num_predict: 160 },
    }, 240000);
    const t = ((r && r.message && r.message.content) || '').trim();
    if (log) log('图片理解：' + t.slice(0, 60));
    return t;
  } catch (e) {
    if (log) log('图片理解失败: ' + e.message);
    return '';
  }
}

module.exports = { collectMedia, resolveMediaFile, toWav, transcribeFile, describeImage };
