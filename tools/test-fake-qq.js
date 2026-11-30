// 模拟 NapCat 客户端：不起 QQ、不连 NapCat，直接向知识网关发一条消息，把回复打到日志文件
// 用法：node tools\test-fake-qq.js "消息内容" [private|group] [群号]
// 例：  node tools\test-fake-qq.js "#在吗" group 123456
//       node tools\test-fake-qq.js "我和祥子是什么关系" private
// 说明：端口 / 路径 / access_token 自动从 config.yaml 读取；日志写到 tools\test-fake-qq.log
const fs = require('fs');
const path = require('path');

const BASE = path.resolve(__dirname, '..');
const CFG = fs.readFileSync(path.join(BASE, 'config.yaml'), 'utf8');
const pick = (re, def) => { const m = CFG.match(re); return m ? m[1] : def; };
const PORT = Number(pick(/^\s*port:\s*(\d+)/m, 6700));
const WSPATH = pick(/path:\s*"([^"]*)"/, '/onebot');
const TOKEN = pick(/access_token:\s*"([^"]*)"/, '');
const MODEL = pick(/model:\s*"([^"]+)"/, '?');

let WS;
try { WS = require(path.join(BASE, 'NapCat', 'napcat', 'node_modules', 'ws')); }
catch (e) { console.error('找不到 NapCat 的 ws 模块，请确认 M:\\睦子米\\NapCat\\napcat\\node_modules\\ws 存在'); process.exit(1); }

const text = process.argv[2] || '在吗';
const kind = process.argv[3] || 'private';
const gid = Number(process.argv[4] || 123456);
const WAIT = Number(process.argv[5] || 4);   // 最后一条之后等几秒（语音要合成很久）
const LOG = path.join(__dirname, 'test-fake-qq.log');
const say = s => fs.appendFileSync(LOG, s + '\n');
try { fs.writeFileSync(LOG, ''); } catch {}

const t0 = Date.now();
const ts = () => ((Date.now() - t0) / 1000).toFixed(1) + 's';
let got = [];
let idle = null;
let finished = false;

const ws = new WS(`ws://127.0.0.1:${PORT}${WSPATH}`, { headers: { Authorization: `Bearer ${TOKEN}` } });

function finish(code) {
  if (finished) return; finished = true;
  say(`===== 收到 ${got.length} 条 / 总耗时 ${ts()} =====`);
  got.forEach((t, i) => say(`[${i + 1}] ${t}`));
  try { ws.close(); } catch {}
  setTimeout(() => process.exit(code), 200);
}
const armIdle = () => { clearTimeout(idle); idle = setTimeout(() => finish(0), WAIT * 1000); };

ws.on('open', () => {
  say(`[${ts()}] 模型=${MODEL}  发送(${kind}): ${text}`);
  // 支持模拟媒体：record:<路径> / image:<路径>
  const parts = [];
  let body = text;
  if (body.startsWith('record:')) {
    parts.push({ type: 'record', data: { file: body.slice(7), path: body.slice(7) } });
    body = '';
  } else if (body.startsWith('image:')) {
    parts.push({ type: 'image', data: { file: body.slice(6), path: body.slice(6) } });
    body = '';
  }
  if (body) parts.push({ type: 'text', data: { text: body } });
  const ev = {
    post_type: 'message', message_type: kind, user_id: 987654, self_id: 10001,
    message_id: 1, time: Math.floor(Date.now() / 1000),
    message: parts, raw_message: body,
  };
  if (kind === 'group') { ev.group_id = gid; ev.sub_type = 'normal'; } else { ev.sub_type = 'friend'; }
  ws.send(JSON.stringify(ev));
  setTimeout(() => finish(got.length ? 0 : 3), Math.max(15000, WAIT * 1000 + 10000));
});

ws.on('message', raw => {
  let m; try { m = JSON.parse(raw.toString()); } catch { return; }
  if (m.action === 'send_private_msg' || m.action === 'send_group_msg') {
    const seg = (m.params && m.params.message) || [];
    const t = seg.map(s => (s.data && s.data.text) || ('[' + s.type + ']')).join('');
    got.push(t);
    say(`[${ts()}] ← ${t}`);
    ws.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 100 + got.length }, echo: m.echo }));
    armIdle();
  } else if (m.echo) {
    ws.send(JSON.stringify({ status: 'ok', retcode: 0, data: {}, echo: m.echo }));
  }
});
ws.on('error', e => { say('WS 错误: ' + e.message); finish(2); });
ws.on('close', () => { if (!finished) finish(got.length ? 0 : 4); });
