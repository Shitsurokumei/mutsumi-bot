// 监听群邀请并自动同意
// NapCat 连上 6701 后，任何 request 事件都会打印；group/invite 直接 approve
const fs = require('fs');
const path = require('path');
const WS = require(path.join(process.env.MEMORY_BASE || process.cwd(), 'NapCat', 'napcat', 'node_modules', 'ws'));

const LOG = process.env.JOIN_LOG || path.join(process.cwd(), 'join-watch.log');
function log(s) {
  const line = `[${new Date().toISOString()}] ${s}`;
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n', 'utf8'); } catch (e) {}
}

const wss = new WS.Server({ port: 6701, host: '127.0.0.1' });
log('监听器已启动，等待群邀请事件');

wss.on('connection', (ws) => {
  log('NapCat 已连入');
  ws.on('message', (d) => {
    let ev; try { ev = JSON.parse(d.toString()); } catch { return; }
    if (ev.post_type !== 'request') return;

    log('收到请求事件: ' + JSON.stringify({
      request_type: ev.request_type, sub_type: ev.sub_type,
      group_id: ev.group_id, user_id: ev.user_id, comment: ev.comment, flag: ev.flag
    }));

    if (ev.request_type === 'group' && ev.sub_type === 'invite') {
      log('→ 群邀请，自动同意');
      ws.send(JSON.stringify({
        action: 'set_group_add_request',
        params: { flag: ev.flag, sub_type: 'invite', approve: true },
        echo: 'approve-1'
      }));
    } else if (ev.request_type === 'group' && ev.sub_type === 'add') {
      log('→ 他人申请入群，未处理（需人工判断）');
    } else if (ev.request_type === 'friend') {
      log('→ 好友申请，未处理');
    }
  });
  ws.on('close', () => log('NapCat 断开'));
  ws.on('error', (e) => log('WS 错误: ' + e.message));
});

// 把 approve 的返回也打出来
wss.on('connection', (ws) => {
  const orig = ws.listeners('message')[0];
  ws.on('message', (d) => {
    let m; try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.echo === 'approve-1') log('同意结果: ' + JSON.stringify(m));
  });
});

log('监听中，最长 30 分钟');
setTimeout(() => { log('监听结束'); process.exit(0); }, 30 * 60 * 1000);
