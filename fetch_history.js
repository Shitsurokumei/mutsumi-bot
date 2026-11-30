// 拉取与指定好友的完整聊天历史，保存为 JSON 供后续处理
const fs = require('fs');
const path = require('path');
const WS = require(path.join(process.env.MEMORY_BASE || process.cwd(), 'NapCat', 'napcat', 'node_modules', 'ws'));

// 主号 QQ：优先命令行第 1 个参数，其次环境变量 QQBOT_MAIN_QQ，再次 main-qq.txt
function resolveTarget() {
  const arg = process.argv[2] && /^\d{5,}$/.test(process.argv[2]) ? process.argv[2] : '';
  if (arg) return arg;
  if (process.env.QQBOT_MAIN_QQ) return String(process.env.QQBOT_MAIN_QQ).trim();
  try {
    const f = path.join(process.env.MEMORY_BASE || process.cwd(), 'main-qq.txt');
    if (fs.existsSync(f)) return String(fs.readFileSync(f, 'utf8')).replace(/\D/g, '');
  } catch (e) {}
  return '';
}
const TARGET = resolveTarget();
if (!TARGET) { console.error('没配置主号 QQ：在安装目录建 main-qq.txt 写号码，或设置 QQBOT_MAIN_QQ'); process.exit(1); }
const OUT = process.argv[3] || path.join(process.cwd(), 'history_raw.json');

const wss = new WS.Server({ port: 6701, host: '127.0.0.1' });
let done = false;

wss.on('connection', (ws) => {
  console.log('NapCat 已连入，请求好友历史');
  ws.send(JSON.stringify({
    action: 'get_friend_msg_history',
    params: { user_id: TARGET, count: 200 },
    echo: 'hist-1'
  }));
  ws.on('message', (d) => {
    let m; try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.echo !== 'hist-1') return;
    done = true;
    if (m.retcode !== 0) { console.log('失败:', JSON.stringify(m).slice(0, 300)); process.exit(2); }
    const msgs = (m.data && m.data.messages) || m.data || [];
    console.log('拿到消息数:', Array.isArray(msgs) ? msgs.length : '非数组');
    fs.writeFileSync(OUT, JSON.stringify(msgs, null, 2), 'utf8');
    console.log('已保存:', OUT);
    setTimeout(() => process.exit(0), 300);
  });
});
setTimeout(() => { if (!done) { console.log('超时'); process.exit(3); } }, 40000);
