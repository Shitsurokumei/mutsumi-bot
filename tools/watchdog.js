// ============================================================
//  看门狗 (tools/watchdog.js)
//  · 每 25 秒检查：知识网关 6700 / 记忆记录器 6701 / TTS 9880 / ASR 9881
//    挂了就自动拉起（同一个服务 45 秒内只拉一次，避免死循环刷屏）
//  · 每 60 秒采一次显存，超过阈值写警告
//  · 日志：logs\watchdog.log
//  由 start-bot.ps1 启动，stop-bot.ps1 关闭
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execFile, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const LOG_DIR = path.join(ROOT, 'logs');
const LOG = path.join(LOG_DIR, 'watchdog.log');
const NODE = process.execPath;
const TTS_PY = path.join(ROOT, 'tts', 'runtime', 'python.exe');
const VRAM_WARN_MB = Number(process.env.MUTSUMI_VRAM_WARN_MB || 11500);

function log(s) {
  const line = `[${new Date().toISOString()}] ${s}`;
  try { fs.mkdirSync(LOG_DIR, { recursive: true }); fs.appendFileSync(LOG, line + '\n'); } catch (e) {}
  console.log(line);
}

function isUp(port) {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port: port });
    let done = false;
    const fin = v => { if (done) return; done = true; try { s.destroy(); } catch (e) {} resolve(v); };
    s.on('connect', () => fin(true));
    s.on('error', () => fin(false));
    s.setTimeout(1500, () => fin(false));
  });
}

// 记忆目录（与 start-bot.ps1 同一套规则）
function memoryDir() {
  const def = path.join(ROOT, 'memory');
  try {
    const p = path.join(ROOT, 'memory-path.txt');
    if (fs.existsSync(p)) {
      const cand = fs.readFileSync(p, 'utf8').trim();
      if (cand) {
        const root = path.parse(cand).root;
        if (root && fs.existsSync(root)) return cand;
      }
    }
  } catch (e) {}
  return def;
}

function spawnNode(script, env) {
  const p = spawn(NODE, [script], {
    cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
    env: Object.assign({}, process.env, env || {}),
  });
  p.unref();
  return p.pid;
}

function spawnHidden(exe, args, env) {
  // 清掉外部 shell 可能带来的 PYTHONUTF8：部分 .pth 文件不是 UTF-8，带上它会让 python 启动直接崩
  const base = Object.assign({}, process.env);
  delete base.PYTHONUTF8;
  delete base.PYTHONIOENCODING;
  const p = spawn(exe, args, {
    cwd: ROOT, detached: true, stdio: 'ignore', windowsHide: true,
    env: Object.assign(base, env || {}),
  });
  p.unref();
  return p.pid;
}

const services = [
  {
    name: '知识网关',
    port: 6700,
    match: 'knowledge-gateway.js',
    start() { return 'pid ' + spawnNode('knowledge-gateway.js'); },
  },
  {
    name: '记忆记录器',
    port: 6701,
    match: 'memory-logger.js',
    start() {
      const md = memoryDir();
      return 'pid ' + spawnNode('memory-logger.js', { MEMORY_DIR: md, MEMORY_BASE: ROOT });
    },
  },
  {
    name: 'TTS 语音合成',
    port: 9880,
    match: 'api_v2.py',
    cooldownMs: 150000,   // 首次加载 torch+权重 40~120 秒，期间端口未开是正常的
    start() {
      if (!fs.existsSync(TTS_PY)) return '缺少 tts 运行时';
      return 'pid ' + spawnHidden(TTS_PY, ['api_v2.py', '-a', '127.0.0.1', '-p', '9880', '-c', 'GPT_SoVITS/configs/tts_infer.yaml'],
        { PYTHONIOENCODING: 'utf-8', PWD: path.join(ROOT, 'tts') });
    },
  },
  {
    name: 'ASR 语音转文字',
    port: 9881,
    match: 'asr-serve.py',
    cooldownMs: 90000,
    start() {
      if (!fs.existsSync(TTS_PY)) return '缺少 tts 运行时';
      return 'pid ' + spawnHidden(TTS_PY, [path.join(ROOT, 'tools', 'asr-serve.py'), '9881'],
        { PYTHONIOENCODING: 'utf-8', PWD: ROOT });
    },
  },
];

// 看某个脚本的进程是否已经在跑（网关启动到绑端口有 3~5 秒空窗，只看端口会误判）
function pidsFor(script) {
  try {
    // 注意排除 powershell 自身：它的命令行里也带脚本名，会把查询进程当成目标进程（误判“已在启动中”）
    const cmd = "Get-CimInstance Win32_Process | Where-Object { $_.Name -notmatch '^(powershell|pwsh|cmd)\\.exe$' -and $_.CommandLine -like '*" + script + "*' } | ForEach-Object { $_.ProcessId }";
    const out = execFileSync('powershell', ['-NoProfile', '-Command', cmd], { timeout: 9000, encoding: 'utf8' });
    const me = process.pid;
    return String(out || '').split(/\s+/).map(Number).filter(n => n && n !== me);
  } catch (e) { return []; }
}

const lastStart = {};
const lastNoted = {};
let vramWarned = 0;

async function checkLoop() {
  for (const sv of services) {
    const up = await isUp(sv.port);
    if (up) continue;
    const now = Date.now();
    const cooldown = sv.cooldownMs || 45000;
    if (lastStart[sv.name] && now - lastStart[sv.name] < cooldown) continue;   // 刚拉过，等它起来
    // 进程已经在跑（只是还没绑上端口）就别再拉一个
    const alive = pidsFor(sv.match);
    if (alive.length) {
      if (!lastNoted[sv.name]) {
        lastNoted[sv.name] = now;
        log(`${sv.name} 进程已在启动中（pid ${alive.join(',')}），等它绑定端口`);
      }
      continue;
    }
    lastNoted[sv.name] = 0;
    lastStart[sv.name] = now;
    try {
      const info = sv.start();
      log(`发现 ${sv.name}（${sv.port}）未运行 → 已拉起：${info}`);
    } catch (e) {
      log(`拉起 ${sv.name} 失败：${e.message}`);
    }
  }
}

function sampleVram() {
  execFile('nvidia-smi', ['--query-gpu=memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'], { timeout: 8000 }, (err, stdout) => {
    if (err || !stdout) return;
    const [used, total, util] = String(stdout).trim().split(',').map(x => Number(String(x).trim()));
    if (!total) return;
    if (used >= VRAM_WARN_MB) {
      const now = Date.now();
      if (now - vramWarned > 10 * 60000) {
        vramWarned = now;
        log(`显存偏高：${used}/${total} MB（${util}%），如果开始卡顿可以用「停止睦子米」重来一次`);
      }
    }
  });
}

log(`看门狗启动：PID ${process.pid} / 检查间隔 25s / 显存告警阈值 ${VRAM_WARN_MB} MB`);
checkLoop();
setInterval(checkLoop, 25000);
sampleVram();
setInterval(sampleVram, 60000);
