// ============================================================
//  记忆记录器 (memory-logger)
//  作为 NapCat 的第二个 WebSocket 客户端，静默记录「主号私聊」的完整往来。
//
//  - 只记录「主号」的私聊（群聊、其他人一律不记）
//    主号读环境变量 QQBOT_MAIN_QQ，其次 main-qq.txt（安装时写入）；空 = 不记录任何私聊
//  - 群聊、临时会话、其他好友全部忽略
//  - 输出 memory/transcript.jsonl，每行一条 {t, role, text}
// ============================================================

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.dirname(process.argv[1]);           // JS 所在目录，由 start-bot 传入
const BASE = process.env.MEMORY_BASE || process.cwd();

// 记忆目录：优先环境变量，其次 memory-path.txt，最后退回本地 memory\
// 这样把记忆挪到 Y 盘 / 移动硬盘都只改一行文件
function resolveMemDir() {
  if (process.env.MEMORY_DIR) return process.env.MEMORY_DIR;
  try {
    const cfgFile = path.join(BASE, 'memory-path.txt');
    if (fs.existsSync(cfgFile)) {
      const p = fs.readFileSync(cfgFile, 'utf8').trim();
      if (p) {
        const root = path.parse(path.resolve(p)).root;
        if (fs.existsSync(root)) {
          return p;
        }
      }
    }
  } catch (e) {}
  return path.join(BASE, 'memory');
}

const MEM_DIR = resolveMemDir();
const TRANSCRIPT = path.join(MEM_DIR, 'transcript.jsonl');
const LOGFILE = path.join(MEM_DIR, 'logger.log');

// ws 依赖解析：与 knowledge-gateway.js 保持同一套回退链（包里可能没有 NapCat）
function loadWs() {
  const cands = [
    path.join(BASE, 'node_modules', 'ws'),
    path.join(BASE, 'NapCat', 'napcat', 'node_modules', 'ws'),
    path.join(BASE, 'NapCat', 'node_modules', 'ws'),
    path.join(path.dirname(process.execPath), 'node_modules', 'ws'),
    'ws',
  ];
  const tried = [];
  for (const c of cands) {
    try { return require(c); } catch (e) { tried.push(c); }
  }
  throw new Error('缺少 ws 模块，已尝试：' + tried.join(' | '));
}
const WS_PATH = loadWs();
const PORT = 6701;

// 主号 QQ：优先环境变量，其次 main-qq.txt；没配置就不记录任何私聊
// 控制台「互动」页能改，10 秒缓存热读，改完不用重启记录器
let _uidCache = { at: 0, v: '' };
function targetUid() {
  if (process.env.QQBOT_MAIN_QQ) return String(process.env.QQBOT_MAIN_QQ).replace(/\D/g, '');
  if (Date.now() - _uidCache.at < 10000) return _uidCache.v;
  let v = '';
  try {
    const f = path.join(BASE, 'main-qq.txt');
    if (fs.existsSync(f)) v = String(fs.readFileSync(f, 'utf8')).replace(/\D/g, '');
  } catch (e) {}
  _uidCache = { at: Date.now(), v };
  return v;
}
const TARGET_UID = targetUid();

// ---------------- 申请处理策略 ----------------
// auto = 自动同意 / manual = 只记日志不处理 / deny = 自动拒绝
const POLICY_FILE = path.join(BASE, 'request-policy.json');
let policy = {
  friend: 'auto',
  groupInvite: 'auto',
  groupAdd: 'manual',
  denyUsers: []
};
try {
  if (fs.existsSync(POLICY_FILE)) {
    Object.assign(policy, JSON.parse(fs.readFileSync(POLICY_FILE, 'utf8')));
  }
} catch (e) {}

function decidePolicy(kind, uid) {
  if (Array.isArray(policy.denyUsers) && policy.denyUsers.map(String).includes(String(uid))) return 'deny';
  return policy[kind] || 'manual';
}

// ---------------- 待处理好友申请 ----------------
const PENDING_FILE = path.join(MEM_DIR, 'pending-friends.json');

function loadPending() {
  try { return JSON.parse(fs.readFileSync(PENDING_FILE, 'utf8')); } catch (e) { return []; }
}
function savePending(list) {
  try { fs.writeFileSync(PENDING_FILE, JSON.stringify(list, null, 2), 'utf8'); } catch (e) {}
}

// 给大号发私信
function sendOwnerDM(ws, text) {
  ws.send(JSON.stringify({
    action: 'send_private_msg',
    params: { user_id: Number(targetUid()), message: text },
    echo: 'dm-' + Date.now()
  }));
}

function handleRequest(ws, ev) {
  const uid = String(ev.user_id || '');
  let kind, label, action;

  if (ev.request_type === 'friend') {
    kind = 'friend'; label = '好友申请'; action = 'set_friend_add_request';
  } else if (ev.request_type === 'group' && ev.sub_type === 'invite') {
    kind = 'groupInvite'; label = '群邀请'; action = 'set_group_add_request';
  } else if (ev.request_type === 'group' && ev.sub_type === 'add') {
    kind = 'groupAdd'; label = '入群申请'; action = 'set_group_add_request';
  } else {
    log('未知请求事件: ' + JSON.stringify(ev).slice(0, 200));
    return;
  }

  const d = decidePolicy(kind, uid);
  const who = ev.nickname || ev.group_id || '';
  log(`${label} 来自 ${uid} ${who} ${ev.comment ? '（' + ev.comment + '）' : ''} → 策略 ${d}`);

  // 好友申请：先发给大号，等指令
  if (kind === 'friend' && d === 'ask') {
    const list = loadPending();
    const id = list.length ? Math.max(...list.map(x => x.id)) + 1 : 1;
    list.push({ id, uid, nickname: who, comment: ev.comment || '', flag: ev.flag, time: new Date().toISOString() });
    savePending(list);
    const more = list.length > 1 ? `\n（当前共 ${list.length} 个待处理，回复「同意」处理最新的这一个）` : '';
    const text = `【好友申请 #${id}】\nQQ：${uid}\n昵称：${who || '未知'}\n备注：${ev.comment || '无'}\n\n回复「同意」或「拒绝」` + more;
    sendOwnerDM(ws, text);
    log(`  已私发给 ${targetUid()}，等待指令（编号 #${id}）`);
    return;
  }

  if (d === 'manual') {
    log('  未自动处理，请在客户端里手动操作');
    return;
  }

  const params = { flag: ev.flag, approve: d === 'auto' };
  if (action === 'set_group_add_request') params.sub_type = ev.sub_type;
  ws.send(JSON.stringify({ action, params, echo: 'req-' + Date.now() }));
  log(`  已发送${d === 'auto' ? '同意' : '拒绝'}指令`);
}

// 处理大号发来的「同意N / 拒绝N」
function handleDecision(ws, approve, id) {
  const list = loadPending();
  if (!list.length) {
    sendOwnerDM(ws, '现在没有待处理的好友申请。');
    log('指令：没有待处理申请');
    return true;
  }

  let idx = -1;
  if (id === null || id === undefined) {
    // 没写编号：处理最新的一条
    let best = -Infinity;
    list.forEach((x, i) => { if (Number(x.id) > best) { best = Number(x.id); idx = i; } });
  } else {
    idx = list.findIndex(x => Number(x.id) === Number(id));
    if (idx < 0) {
      sendOwnerDM(ws, `没有编号 #${id} 的待处理申请；直接回复「同意」或「拒绝」会处理最新的一条`);
      log(`指令 #${id} 找不到对应申请`);
      return true;
    }
  }
  const item = list[idx];
  ws.send(JSON.stringify({
    action: 'set_friend_add_request',
    params: { flag: item.flag, approve },
    echo: 'dec-' + Date.now()
  }));
  list.splice(idx, 1);
  savePending(list);
  log(`指令：${approve ? '同意' : '拒绝'}（${item.uid} ${item.nickname}）→ 已下发`);
  sendOwnerDM(ws, `${approve ? '已同意' : '已拒绝'}好友申请：${item.nickname || ''}（${item.uid}）` +
    (list.length ? `，还剩 ${list.length} 个待处理` : ''));
  return true;
}

if (!fs.existsSync(MEM_DIR)) fs.mkdirSync(MEM_DIR, { recursive: true });
function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOGFILE, line + '\n', 'utf8'); } catch (e) {}
}

// 从 OneBot message 数组里取纯文本
function extractText(seg) {
  if (typeof seg === 'string') return seg;
  if (!Array.isArray(seg)) return '';
  return seg.map(s => {
    if (s.type === 'text') return (s.data && s.data.text) || '';
    if (s.type === 'at') return '@' + ((s.data && s.data.qq) || '');
    if (s.type === 'face') return '[表情]';
    if (s.type === 'image') return '[图片]';
    return '';
  }).join('').trim();
}

function append(role, text) {
  if (!text) return;
  const rec = { t: new Date().toISOString(), role, text };
  try {
    fs.appendFileSync(TRANSCRIPT, JSON.stringify(rec) + '\n', 'utf8');
    log(`记录 ${role}: ${text.slice(0, 40)}${text.length > 40 ? '…' : ''}`);
  } catch (e) {
    log('写入失败: ' + e.message);
  }
}

const wss = new WS_PATH.Server({ port: PORT, host: '127.0.0.1' });
log(`记忆记录器已启动：ws://127.0.0.1:${PORT}/  仅记录 ${TARGET_UID} 的私聊`);

wss.on('connection', (ws, req) => {
  log('NapCat 已连入');
  ws.on('message', (data) => {
    let ev;
    try { ev = JSON.parse(data.toString()); } catch { return; }

    // 心跳等忽略
    if (ev.post_type === 'meta_event') return;

    // 申请类事件（好友申请 / 群邀请 / 入群申请）
    if (ev.post_type === 'request') {
      handleRequest(ws, ev);
      return;
    }

    // 我方发出的动作结果
    if (ev.echo && String(ev.echo).startsWith('req-')) {
      log('  接口返回: ' + JSON.stringify(ev).slice(0, 200));
      return;
    }

    // 收到对方发来的私聊
    if (ev.post_type === 'message' && ev.message_type === 'private') {
      if (String(ev.user_id) === targetUid()) {
        const raw = (ev.raw_message || extractText(ev.message) || '').trim();
        // 「同意」/「拒绝」（后面带编号也认，兼容旧习惯）
        const dec = raw.match(/^(同意|拒绝)\s*#?(\d*)$/);
        if (dec) {
          handleDecision(ws, dec[1] === '同意', dec[2] ? Number(dec[2]) : null);
          return;   // 指令不写进对话记录
        }
        append('user', extractText(ev.message) || ev.raw_message || '');
      }
      return;
    }

    // 机器人自己发出的消息（需 reportSelfMessage=true）
    if (ev.post_type === 'message_sent' && ev.message_type === 'private') {
      const tid = String(ev.target_id || ev.user_id || '');
      if (tid === targetUid()) {
        append('assistant', extractText(ev.message) || ev.raw_message || '');
      }
      return;
    }
  });
  ws.on('close', () => log('NapCat 断开'));
  ws.on('error', (e) => log('WS 错误: ' + e.message));
});

// 出错时同时写到 logs\logger.err.log，doctor 与面板都靠它归因
function writeErr(line) {
  try {
    const dir = path.join(BASE, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'logger.err.log'), '[' + new Date().toISOString() + '] ' + line + '\n', 'utf8');
  } catch (e) { /* 只读目录就算了 */ }
}

// 问 Windows 谁占着这个端口（只在报错时调一次，不拖慢启动）
function ownerOfPort(port) {
  try {
    const ps = '$c=Get-NetTCPConnection -LocalPort ' + port + ' -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1;' +
      ' if($c){ $p=Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue; "$($c.OwningProcess)|$($p.ProcessName)" }';
    const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 5000, windowsHide: true }).trim();
    const parts = out.split('|');
    return { pid: Number(parts[0]) || 0, name: (parts[1] || '').trim() };
  } catch (e) { return { pid: 0, name: '' }; }
}

wss.on('error', (e) => {
  if (e && e.code === 'EADDRINUSE') {
    const owner = ownerOfPort(6701);
    const who = owner.pid ? `（PID ${owner.pid} ${owner.name || '未知进程'}）` : '（查不到占用进程）';
    const isNode = /node/i.test(owner.name || '');
    const msg = '端口 6701 已被占用' + who + '，本进程退出，避免同一句话被记两遍。' +
      (isNode ? '如果是上一次没退干净的记录器，结束它再启动。' : '结束占用进程后重启机器人。');
    log(msg);
    writeErr(msg);
    setTimeout(() => process.exit(1), 300);
  } else {
    log('服务错误: ' + e.message);
    writeErr('服务错误: ' + e.message);
  }
});

process.on('SIGINT', () => { log('收到退出信号'); process.exit(0); });
setTimeout(() => {}, 1 << 30);  // 常驻
