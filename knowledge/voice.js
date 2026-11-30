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
  let name = process.env.MUTSUMI_TRANS_MODEL || '';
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
async function translateOnce(text, timeoutMs) {
  const model = await pickTransModel();
  return new Promise(resolve => {
    const body = JSON.stringify({
      model,
      messages: [
        { role: 'system', content: '你是翻译。把用户给的中文翻成自然口语化的日语，只输出日语译文，不要解释、不要加引号、不要漏句子。' },
        { role: 'user', content: text },
      ],
      stream: false,
      options: { temperature: 0.2, num_predict: 400 },
    });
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
          let t = ((j.message && j.message.content) || '').trim();
          t = t.replace(/^["「『]|["」』]$/g, '').replace(/\s+/g, ' ').trim();
          resolve(t);
        } catch { resolve(''); }
      });
    });
    req.on('error', () => resolve(''));
    req.setTimeout(timeoutMs, () => req.destroy());
    req.write(body);
    req.end();
  });
}

async function translateJa(text) {
  for (let i = 0; i < 2; i++) {
    const t = await translateOnce(text, i === 0 ? 60000 : 90000);
    if (t) return t;
  }
  return '';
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
async function buildVoice(text, log, maxChars = 80) {
  const t0 = Date.now();
  const clean = stripActions(text);
  if (!clean) throw new Error('语音文本为空');

  // 1) 翻译成日语：短文本一次翻完；长的按句分段翻，避免输出被截断
  const srcChunks = chunkText(clean, 120);
  const jaRaw = [];
  if (srcChunks.length <= 1) {
    const ja = await translateJa(clean);
    jaRaw.push(ja || clean);
  } else {
    for (const c of srcChunks) {
      const ja = await translateJa(c);
      jaRaw.push(ja || c);
    }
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
  }

  if (log) log(`语音生成：${clean.length} 字 → 日文 ${jaChunks.length} 条 / 合成 ${(ttsMs / 1000).toFixed(1)}s / 翻译模型=${await pickTransModel()} / 总 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return { ja: silks, jaText: jaChunks.join(''), chunks: jaChunks, src: clean };
}

module.exports = { buildVoice, translateJa, wavToSilk, shorten, stripActions, chunkText };
