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

const ROOT = path.join(__dirname, '..');
const REFS_PATH = path.join(__dirname, 'tts-refs.json');
const { stripActions, polish } = require(path.join(ROOT, 'knowledge', 'text-clean.js'));

const TTS_URL = process.env.TTS_URL || 'http://127.0.0.1:9880';
const TIMEOUT_MS = Number(process.env.TTS_TIMEOUT_MS || 90000);
const RETRIES = Number(process.env.TTS_RETRIES || 2);
const MAX_CHARS = Number(process.env.TTS_MAX_CHARS || 120);

function loadRefs() {
  try { return JSON.parse(fs.readFileSync(REFS_PATH, 'utf8')); }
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
  if (t.length > MAX_CHARS) t = t.slice(0, MAX_CHARS);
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

async function synthesize(text, options = {}) {
  const refs = loadRefs();
  if (!refs) throw new Error('缺少 tools\\tts-refs.json（先运行 node tools\\make-tts-refs.js）');

  const clean = prepareText(text);
  if (!clean) throw new Error('文本为空');

  const emotion = options.emotion || guessEmotion(text);
  const ref = refs[emotion] || refs.normal;
  if (!ref) throw new Error('tts-refs.json 里没有 ' + emotion + ' 的参考音频');

  const body = {
    text: clean,
    text_lang: options.textLang || 'zh',
    ref_audio_path: resolveRefAudio(ref.audio),
    prompt_lang: ref.lang || 'zh',
    prompt_text: ref.text || '',
    text_split_method: 'cut0',     // 整句一次合成；cut5 会被服务端只取第一段（~1 秒）
    batch_size: 1,
    media_type: 'wav',
    streaming_mode: false,
  };

  let lastErr = null;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    const t0 = Date.now();
    try {
      const buf = await postJSON(TTS_URL + '/tts', body, TIMEOUT_MS);
      return { audio: buf, ms: Date.now() - t0, emotion, text: clean, lang: body.text_lang, attempt };
    } catch (e) {
      lastErr = e;
      if (attempt < RETRIES) await new Promise(r => setTimeout(r, 800));
    }
  }
  throw lastErr || new Error('合成失败');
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

module.exports = { synthesize, prepareText, guessEmotion };
