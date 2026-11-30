// 通用 NapCat API 调用工具
// 用法: node napcat_call.js <action> [params-json]
// 临时占用 6701 端口，让 NapCat 连进来后下发指令
const path = require('path');
const WS = require(path.join(process.env.MEMORY_BASE || process.cwd(), 'NapCat', 'napcat', 'node_modules', 'ws'));

const action = process.argv[2];
let params = {};
if (process.argv[3]) {
  try { params = JSON.parse(process.argv[3]); }
  catch (e) { console.log('参数不是合法 JSON:', e.message); process.exit(1); }
}
console.log('调用:', action, JSON.stringify(params));

const wss = new WS.Server({ port: 6701, host: '127.0.0.1' });
let done = false;

wss.on('connection', (ws) => {
  ws.send(JSON.stringify({ action, params, echo: 'call-1' }));
  ws.on('message', (d) => {
    let m; try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.echo !== 'call-1') return;
    done = true;
    const out = (m.data !== undefined) ? m.data : m;
    console.log('--- 返回 ---');
    console.log(JSON.stringify(out, null, 2));
    console.log('retcode:', m.retcode, m.retcode === 0 ? '(成功)' : '(失败)');
    setTimeout(() => process.exit(0), 300);
  });
});

setTimeout(() => { if (!done) { console.log('超时：NapCat 未连入'); process.exit(3); } }, 40000);
