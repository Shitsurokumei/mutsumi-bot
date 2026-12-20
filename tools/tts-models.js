// ============================================================
//  TTS 语音模型管理：睦模型 / 乐奈模型（青木阳菜）
//  · 切换时调用 9880 服务的 /set_gpt_weights + /set_sovits_weights（无需重启 TTS）
//  · 同步写 panel-data/tts-model.json 与 tts_infer.yaml 的 custom 段（重启后仍生效）
//  CLI: node tools\tts-models.js status | list | set mutsumi|rana
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');

const ROOT = path.resolve(__dirname, '..');
const TTS_DIR = path.join(ROOT, 'tts');
const STATE_FILE = path.join(ROOT, 'panel-data', 'tts-model.json');
const INFER_YAML = path.join(TTS_DIR, 'GPT_SoVITS', 'configs', 'tts_infer.yaml');
const TTS_HOST = '127.0.0.1', TTS_PORT = 9880;

const MODELS = {
  mutsumi: {
    id: 'mutsumi', name: '睦模型', desc: '若叶睦（原模型）',
    gpt: './GPT_weights_v2Pro/Mutsumi.ckpt',
    sovits: './SoVITS_weights_v2Pro/Mutsumi.pth',
    refs: 'tts-refs.json', langMode: 'multi',
  },
  rana: {
    id: 'rana', name: '乐奈模型', desc: '要乐奈 / 青木阳菜 日语模型',
    gpt: './GPT_weights_v2Pro/Hina.ckpt',
    sovits: './SoVITS_weights_v2Pro/Hina.pth',
    refs: 'tts-refs-rana.json', langMode: 'all_ja',
  },
};

function listModels() {
  return Object.values(MODELS).map(m => {
    const gptOk = fs.existsSync(path.resolve(TTS_DIR, m.gpt));
    const sovOk = fs.existsSync(path.resolve(TTS_DIR, m.sovits));
    return { id: m.id, name: m.name, desc: m.desc, available: gptOk && sovOk };
  });
}

function getModel(id) {
  return MODELS[id] || null;
}

function getCurrentModel() {
  try {
    const j = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    if (j && MODELS[j.model]) return j.model;
  } catch (e) { }
  return 'mutsumi';
}

function saveState(id) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify({ model: id, updatedAt: new Date().toISOString() }, null, 1), 'utf8');
}

function updateInferYaml(model) {
  let txt;
  try { txt = fs.readFileSync(INFER_YAML, 'utf8'); } catch (e) { return false; }
  const lines = txt.split(/\r?\n/);
  let inCustom = false, hitT = false, hitV = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^custom:\s*$/.test(line)) { inCustom = true; continue; }
    if (inCustom) {
      if (/^\S/.test(line)) { inCustom = false; continue; }
      if (/^\s+t2s_weights_path:/.test(line)) { lines[i] = '  t2s_weights_path: ' + model.gpt; hitT = true; }
      else if (/^\s+vits_weights_path:/.test(line)) { lines[i] = '  vits_weights_path: ' + model.sovits; hitV = true; }
    }
  }
  if (!hitT || !hitV) return false;
  try { fs.writeFileSync(INFER_YAML, lines.join('\n'), 'utf8'); return true; } catch (e) { return false; }
}

function ttsUp() {
  return new Promise((resolve) => {
    const s = net.connect({ host: TTS_HOST, port: TTS_PORT });
    const done = (v) => { try { s.destroy(); } catch (e) { } resolve(v); };
    s.setTimeout(1500, () => done(false));
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
}

function httpGetJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs || 60000 }, (res) => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => d += c);
      res.on('end', () => {
        let j = null; try { j = JSON.parse(d); } catch (e) { }
        resolve({ status: res.statusCode, body: j, raw: d });
      });
    });
    req.on('timeout', () => req.destroy(new Error('请求 TTS 超时')));
    req.on('error', reject);
  });
}

async function switchViaApi(model) {
  const base = `http://${TTS_HOST}:${TTS_PORT}`;
  const r1 = await httpGetJson(base + '/set_gpt_weights?weights_path=' + encodeURIComponent(model.gpt), 90000);
  if (r1.status !== 200 || !(r1.body && (r1.body.message === 'success' || r1.body.message === 'success\n'))) {
    throw new Error('切换 GPT 权重失败：' + (r1.raw || '').slice(0, 160));
  }
  const r2 = await httpGetJson(base + '/set_sovits_weights?weights_path=' + encodeURIComponent(model.sovits), 90000);
  if (r2.status !== 200 || !(r2.body && (r2.body.message === 'success' || r2.body.message === 'success\n'))) {
    throw new Error('切换 SoVITS 权重失败：' + (r2.raw || '').slice(0, 160));
  }
}

async function info() {
  const cur = getCurrentModel();
  const m = MODELS[cur];
  const up = await ttsUp();
  return {
    current: cur, name: m.name, desc: m.desc,
    models: listModels(), ttsUp: up,
    msg: up ? ('当前模型：' + m.name) : ('当前模型：' + m.name + '（TTS 未启动，启动后生效）'),
  };
}

// 切换模型：TTS 在线则热切换，离线则只记录选择（下次启动生效）
async function setModel(id) {
  const model = MODELS[id];
  if (!model) throw new Error('未知模型：' + id);
  const gptFile = path.resolve(TTS_DIR, model.gpt);
  const sovFile = path.resolve(TTS_DIR, model.sovits);
  if (!fs.existsSync(gptFile)) throw new Error('缺少 GPT 权重文件：' + gptFile);
  if (!fs.existsSync(sovFile)) throw new Error('缺少 SoVITS 权重文件：' + sovFile);
  const up = await ttsUp();
  let switched = false;
  let note = '';
  if (up) {
    await switchViaApi(model);
    switched = true;
    note = '已切换到 ' + model.name;
  } else {
    note = 'TTS 未启动：已记录为 ' + model.name + '，下次启动 TTS 时生效';
  }
  saveState(id);
  updateInferYaml(model);
  // 再写一次状态，避免 TTS 服务保存 yaml 时把它改掉
  updateInferYaml(model);
  return {
    current: id, name: model.name, switched, ttsUp: up, msg: note,
    models: listModels(),
  };
}

module.exports = { MODELS, listModels, getModel, getCurrentModel, info, setModel, ttsUp, updateInferYaml, STATE_FILE };

if (require.main === module) {
  (async () => {
    const cmd = process.argv[2] || 'status';
    if (cmd === 'list') {
      console.log(listModels().map(m => `${m.id}\t${m.name}\t${m.available ? '可用' : '缺文件'}\t${m.desc}`).join('\n'));
    } else if (cmd === 'set') {
      try {
        const r = await setModel(process.argv[3]);
        console.log(JSON.stringify(r, null, 1));
      } catch (e) { console.error('切换失败：' + e.message); process.exit(1); }
    } else {
      console.log(JSON.stringify(await info(), null, 1));
    }
  })();
}
