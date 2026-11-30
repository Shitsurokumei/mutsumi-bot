// ============================================================
//  插件：图像生成 (plugins/image-gen.js)
//
//  触发：/draw <描述> 或 「画一张…」「帮我画…」「生成一张…」
//  后端：siliconflow / zhipu / openai / comfyui(本地)
//  配置：plugins/image-gen.json
//
//  设计原则：任何一步失败都只回一句人设内的说明，不影响正常聊天。
// ============================================================

'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const CFG_PATH = path.join(__dirname, 'image-gen.json');
const { spawn, execFileSync } = require('child_process');

// ---------- ComfyUI 生命周期 ----------
// ComfyUI 即使 /free 后进程仍占约 0.9GB 显存，和 10GB 对话模型放不进 12GB 卡。
// 所以：生图前按需启动，画完立刻关掉，保证聊天优先。
let comfyProc = null;

function portOpen(port) {
  return new Promise(resolve => {
    const net = require('net');
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(1200, () => { s.destroy(); resolve(false); });
  });
}

function comfyRoot(cfg) {
  const cands = [
    cfg.comfyui.root,
    process.env.COMFYUI_ROOT,
    path.join(__dirname, '..', 'ComfyUI_windows_portable'),
    path.join(process.env.USERPROFILE || '', 'ComfyUI_windows_portable')
  ].filter(Boolean);
  for (const c of cands) {
    if (fs.existsSync(path.join(c, 'ComfyUI', 'main.py'))) return c;
  }
  return null;
}

async function ensureComfy(cfg, log) {
  if (await portOpen(8188)) { log('ComfyUI 已在运行'); return true; }
  const root = comfyRoot(cfg);
  if (!root) { throw new Error('找不到 ComfyUI 目录'); }
  const py = path.join(root, 'python_embeded', 'python.exe');
  if (!fs.existsSync(py)) { throw new Error('ComfyUI 缺少内嵌 Python'); }
  log('启动 ComfyUI…');
  // 加 --disable-auto-launch：ComfyUI 默认会弹浏览器页面，这里禁止（画完不留网页）
  comfyProc = spawn(py, ['-s', 'ComfyUI\\main.py', '--windows-standalone-build', '--disable-auto-launch', '--listen', '127.0.0.1', '--port', '8188'],
    { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
  comfyProc.unref();
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 1500));
    if (await portOpen(8188)) { log('ComfyUI 已就绪'); return true; }
  }
  throw new Error('ComfyUI 启动超时');
}

function stopComfy(log) {
  if (!comfyProc || !comfyProc.pid) return;
  try {
    execFileSync('taskkill', ['/PID', String(comfyProc.pid), '/T', '/F'], { stdio: 'ignore' });
    log('已关闭 ComfyUI，交还显存');
  } catch (e) { log('关闭 ComfyUI 失败: ' + e.message); }
  comfyProc = null;
}
const OUT_DIR = path.join(__dirname, '..', 'tmp');

// ---------------- 配置 ----------------
const DEFAULTS = {
  enable: true,
  provider: 'none',            // none | siliconflow | zhipu | openai | comfyui
  cooldownSeconds: 20,
  size: '1024x1024',
  timeoutSeconds: 120,
  siliconflow: { apiKey: '', model: 'Kwai-Kolors/Kolors' },
  zhipu: { apiKey: '', model: 'cogview-3-flash' },
  openai: { apiKey: '', model: 'gpt-image-1', baseUrl: 'https://api.openai.com/v1' },
  comfyui: { baseUrl: 'http://127.0.0.1:8188', workflow: '', checkpoint: '' }
};

function loadCfg() {
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  try {
    if (fs.existsSync(CFG_PATH)) {
      const j = JSON.parse(fs.readFileSync(CFG_PATH, 'utf8'));
      cfg = Object.assign(cfg, j);
      for (const k of ['siliconflow', 'zhipu', 'openai', 'comfyui']) {
        if (j[k]) cfg[k] = Object.assign(DEFAULTS[k], j[k]);
      }
    }
  } catch (e) { /* 配置坏了就用默认 */ }
  return cfg;
}

// ---------------- 意图识别 ----------------
const PATTERNS = [
  /^\/draw\s+([\s\S]{2,300})$/i,
  /^[／/]画\s+([\s\S]{2,300})$/,
  /^(?:帮我|给我|替我)?画(?:一张|一幅|个|张)?\s*([\s\S]{2,200})$/,
  /^(?:帮我|给我)?生成(?:一张|一幅|个)?\s*([\s\S]{2,200}?)(?:的)?(?:图|图片|画)$/
];

// 去掉尾部的「的图」「图片」「画」和标点
function cleanPrompt(s) {
  let p = String(s || '').trim().replace(/[。！!？?，,；;、]+$/, '');
  p = p.replace(/(的)?(图|图片|画)$/, '').trim();
  p = p.replace(/的$/, '').trim();
  p = p.replace(/[。！!？?，,；;、]+$/, '');
  return p;
}

function parseIntent(raw) {
  const t = String(raw || '').trim();
  if (!t || t.length > 320) return null;
  // 「画画好难」「画的不好」这类陈述不算画图请求
  if (/^画(画|的|得|法|面|家|笔|布|风)/.test(t)) return null;

  for (const re of PATTERNS) {
    const m = t.match(re);
    if (!m || !m[1]) continue;
    const p = cleanPrompt(m[1]);
    if (!p) continue;
    if (/^(画|的|得|了|吧|吗|呢)/.test(p)) continue;
    return p;
  }
  return null;
}

// ---------------- HTTP 小工具 ----------------
function request(urlStr, opts = {}, bodyObj = null, timeoutSec = 120) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const body = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = lib.request({
      hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, method: opts.method || 'GET',
      headers: Object.assign(
        { 'User-Agent': 'qq-bot-imagegen/1.0' },
        body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {},
        opts.headers || {}
      )
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, buffer: Buffer.concat(chunks), headers: res.headers }));
    });
    req.on('error', reject);
    req.setTimeout(timeoutSec * 1000, () => req.destroy(new Error('请求超时')));
    if (body) req.write(body);
    req.end();
  });
}

async function download(url, timeoutSec) {
  const r = await request(url, {}, null, timeoutSec);
  if (r.status !== 200) throw new Error('下载图片失败 HTTP ' + r.status);
  return r.buffer;
}

function saveImage(buf, extHint) {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  const ext = extHint || (buf.slice(0, 8).toString('hex').startsWith('89504e47') ? 'png' : 'jpg');
  const p = path.join(OUT_DIR, 'img-' + Date.now() + '.' + ext);
  fs.writeFileSync(p, buf);
  return p;
}

// ---------------- 各后端 ----------------
async function genSiliconFlow(cfg, prompt) {
  const c = cfg.siliconflow;
  if (!c.apiKey) throw new Error('未配置 siliconflow.apiKey');
  const r = await request('https://api.siliconflow.cn/v1/images/generations',
    { method: 'POST', headers: { Authorization: 'Bearer ' + c.apiKey } },
    { model: c.model, prompt, image_size: cfg.size, batch_size: 1 }, cfg.timeoutSeconds);
  const j = JSON.parse(r.buffer.toString('utf8'));
  if (r.status !== 200) throw new Error('接口返回 ' + r.status + ': ' + (j.message || ''));
  const item = (j.images && j.images[0]) || (j.data && j.data[0]);
  if (!item) throw new Error('返回里没有图片');
  if (item.url) return download(item.url, cfg.timeoutSeconds);
  if (item.b64_json) return Buffer.from(item.b64_json, 'base64');
  throw new Error('返回格式不认识');
}

async function genZhipu(cfg, prompt) {
  const c = cfg.zhipu;
  if (!c.apiKey) throw new Error('未配置 zhipu.apiKey');
  const r = await request('https://open.bigmodel.cn/api/paas/v4/images/generations',
    { method: 'POST', headers: { Authorization: 'Bearer ' + c.apiKey } },
    { model: c.model, prompt, size: cfg.size }, cfg.timeoutSeconds);
  const j = JSON.parse(r.buffer.toString('utf8'));
  if (r.status !== 200) throw new Error('接口返回 ' + r.status + ': ' + (j.error && j.error.message || ''));
  const item = j.data && j.data[0];
  if (!item) throw new Error('返回里没有图片');
  if (item.url) return download(item.url, cfg.timeoutSeconds);
  if (item.b64_json) return Buffer.from(item.b64_json, 'base64');
  throw new Error('返回格式不认识');
}

async function genOpenAI(cfg, prompt) {
  const c = cfg.openai;
  if (!c.apiKey) throw new Error('未配置 openai.apiKey');
  const base = (c.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  const r = await request(base + '/images/generations',
    { method: 'POST', headers: { Authorization: 'Bearer ' + c.apiKey } },
    { model: c.model, prompt, n: 1, size: cfg.size }, cfg.timeoutSeconds);
  const j = JSON.parse(r.buffer.toString('utf8'));
  if (r.status !== 200) throw new Error('接口返回 ' + r.status + ': ' + (j.error && j.error.message || ''));
  const item = j.data && j.data[0];
  if (!item) throw new Error('返回里没有图片');
  if (item.b64_json) return Buffer.from(item.b64_json, 'base64');
  if (item.url) return download(item.url, cfg.timeoutSeconds);
  throw new Error('返回格式不认识');
}

async function genComfyUI(cfg, prompt) {
  const c = cfg.comfyui;
  const base = (c.baseUrl || 'http://127.0.0.1:8188').replace(/\/$/, '');

  // 允许自定义工作流文件，否则用内置的最小 txt2img
  let wf;
  if (c.workflow && fs.existsSync(path.join(__dirname, c.workflow))) {
    wf = JSON.parse(fs.readFileSync(path.join(__dirname, c.workflow), 'utf8'));
    // 简单替换：把第一个 CLIPTextEncode 的 text 换成 prompt
    for (const id of Object.keys(wf)) {
      const n = wf[id];
      if (n && n.class_type === 'CLIPTextEncode' && n.inputs && 'text' in n.inputs) { n.inputs.text = prompt; break; }
    }
  } else {
    const ckpt = c.checkpoint || 'v1-5-pruned-emaonly.safetensors';
    wf = {
      '3': { class_type: 'KSampler', inputs: { seed: Math.floor(Math.random() * 1e9), steps: 25, cfg: 7, sampler_name: 'euler', scheduler: 'normal', denoise: 1, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] } },
      '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
      '5': { class_type: 'EmptyLatentImage', inputs: { width: Number(c.width) || 512, height: Number(c.height) || 768, batch_size: 1 } },
      '6': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['4', 1] } },
      '7': { class_type: 'CLIPTextEncode', inputs: { text: 'lowres, worst quality, bad anatomy, bad hands, extra digits, missing fingers, watermark, text, signature, ugly, blurry', clip: ['4', 1] } },
      '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
      '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'qqbot', images: ['8', 0] } }
    };
  }

  const clientId = 'qqbot-' + Date.now();
  const r = await request(base + '/prompt', { method: 'POST' }, { prompt: wf, client_id: clientId }, 30);
  if (r.status !== 200) throw new Error('ComfyUI 提交失败 HTTP ' + r.status);
  const promptId = JSON.parse(r.buffer.toString('utf8')).prompt_id;
  if (!promptId) throw new Error('ComfyUI 没有返回 prompt_id');

  // 轮询历史
  const deadline = Date.now() + cfg.timeoutSeconds * 1000;
  while (Date.now() < deadline) {
    await new Promise(r2 => setTimeout(r2, 1500));
    const h = await request(base + '/history/' + promptId, {}, null, 30);
    const hj = JSON.parse(h.buffer.toString('utf8'));
    const item = hj[promptId];
    if (!item) continue;
    const outputs = item.outputs || {};
    for (const k of Object.keys(outputs)) {
      const imgs = outputs[k].images;
      if (imgs && imgs.length) {
        const q = '/view?filename=' + encodeURIComponent(imgs[0].filename) +
                  '&subfolder=' + encodeURIComponent(imgs[0].subfolder || '') +
                  '&type=' + encodeURIComponent(imgs[0].type || 'output');
        return download(base + q, 60);
      }
    }
  }
  throw new Error('ComfyUI 生成超时');
}

const PROVIDERS = { siliconflow: genSiliconFlow, zhipu: genZhipu, openai: genOpenAI, comfyui: genComfyUI };

// SD1.5 读不懂中文：生图前先用本地对话模型把提示词转成英文标签
// （必须在 freeVram 卸载模型之前调用，否则要把 14B 重新加载一遍）
async function translatePrompt(p, log) {
  const model = process.env.QQBOT_TRANSLATE_MODEL || 'gemma4:12b';
  try {
    const r = await request('http://127.0.0.1:11434/api/generate',
      { method: 'POST', headers: { 'content-type': 'application/json' } },
      {
        model,
        prompt: '把下面的中文描述翻译成英文提示词，用于 Stable Diffusion 绘制动漫图片。'
          + '只输出逗号分隔的英文短语，不要解释、不要引号、不要中文：\n' + p,
        stream: false,
        think: false,               // 关闭思考模式，否则答案会被 thinking 块吃掉
        options: { temperature: 0.2, num_predict: 120 },
        keep_alive: 0               // 用完立刻卸载，不占显存
      }, 90);
    const j = JSON.parse(r.buffer.toString('utf8'));
    let t = String(j.response || j.thinking || '')
      .replace(/<think>[\s\S]*?<\/think>/g, '')
      .replace(/^[\s\S]*?<\/think>/, '')
      .trim();
    t = t.split('\n').filter((l) => l.trim()).pop() || t;
    t = t.replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ' ').trim();
    if (t && /[a-zA-Z]{3}/.test(t) && !/[\u4e00-\u9fa5]/.test(t)) {
      const out = t.replace(/[.。]$/, '') + ', best quality, masterpiece, detailed';
      log('提示词翻译：' + p + ' → ' + out);
      return out;
    }
    log('翻译结果不可用，用原文：' + t.slice(0, 60));
  } catch (e) {
    log('翻译失败，用原文：' + e.message);
  }
  return p;
}

// 本地 ComfyUI 与对话模型抢显存：生图前先让 Ollama 把模型卸掉
function llmModelName() {
  try {
    const cfgPath = path.join(__dirname, '..', 'config.yaml');
    const txt = fs.readFileSync(cfgPath, 'utf8');
    const m = txt.match(/^\s*model:\s*"([^"]+)"/m);
    if (m) return m[1].replace(/^[^/]+\//, '');
  } catch (e) {}
  return process.env.QQBOT_LLM_MODEL || 'mutsumi-14b';
}

// 用完立刻让 ComfyUI 释放显存，否则它会一直占着，导致聊天模型加载不回来
async function freeComfy(log) {
  try {
    const cfg = loadCfg();
    const base = (cfg.comfyui.baseUrl || 'http://127.0.0.1:8188').replace(/\/$/, '');
    await request(base + '/free', { method: 'POST' }, { unload_models: true, free_memory: true }, 15);
    log('已让 ComfyUI 释放显存');
  } catch (e) {
    log('释放 ComfyUI 显存失败: ' + e.message);
  }
}

async function freeVram(log) {
  const model = llmModelName();
  try {
    await request('http://127.0.0.1:11434/api/generate', { method: 'POST' }, { model, keep_alive: 0 }, 20);
    log(`已让 Ollama 卸载 ${model}，腾出显存`);
    await new Promise(r => setTimeout(r, 1500));
  } catch (e) {
    log('释放显存失败（继续尝试）: ' + e.message);
  }
}

// ---------------- 对外接口 ----------------
const lastUsed = new Map();   // sessionKey -> 时间戳

async function handle({ text, sessionKey, reply, sendImage, log }) {
  const cfg = loadCfg();
  if (!cfg.enable) return false;

  const prompt = parseIntent(text);
  if (!prompt) return false;

  const now = Date.now();
  const last = lastUsed.get(sessionKey) || 0;
  if (now - last < cfg.cooldownSeconds * 1000) {
    await reply('……画图要等一会儿，别催。');
    return true;
  }

  if (!cfg.provider || cfg.provider === 'none' || !PROVIDERS[cfg.provider]) {
    await reply('……现在还没有画笔（图像生成没配置）。');
    log('图像插件：未配置 provider');
    return true;
  }

  lastUsed.set(sessionKey, now);
  log(`图像插件：收到「${prompt}」，走 ${cfg.provider}`);

  let drawPrompt = prompt;
  if (cfg.provider === 'comfyui') {
    // 中文提示词先翻成英文标签（趁 14B 还在显存里）
    if (/[\u4e00-\u9fa5]/.test(prompt)) drawPrompt = await translatePrompt(prompt, log);
    // 顺序很重要：先让 Ollama 交还显存，再启 ComfyUI，否则 cudaMalloc 会失败
    await freeVram(log);
    await ensureComfy(cfg, log);   // 按需启动
  }

  try {
    const buf = await PROVIDERS[cfg.provider](cfg, drawPrompt);
    const file = saveImage(buf);
    await sendImage(file);
    await reply(`……画好了。（${prompt}）`);
    log(`图像插件：成功 ${file} (${Math.round(buf.length / 1024)} KB)`);
  } catch (e) {
    log('图像插件失败：' + e.message);
    await reply('……画不出来（' + String(e.message).slice(0, 40) + '）。');
  } finally {
    // 不管成功失败，都让 ComfyUI 交还显存，保证聊天模型能加载
    if (cfg.provider === 'comfyui') {
      await freeComfy(log);
      stopComfy(log);              // 关掉进程，彻底交还显存
    }
  }
  return true;
}

const meta = { id: 'image-gen', name: '生图', version: '1.1' };

module.exports = { meta, handle, parseIntent, loadCfg };
