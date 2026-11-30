// 通过 NapCat 的 set_qq_avatar 接口给机器人账号换头像
// 用法: node set_avatar.js <图片路径>
const fs = require('fs');
const path = require('path');
const WS = require(path.join(process.env.MEMORY_BASE || process.cwd(), 'NapCat', 'napcat', 'node_modules', 'ws'));

const img = process.argv[2];
const b64 = fs.readFileSync(img).toString('base64');
console.log('图片:', img, (fs.statSync(img).size / 1024).toFixed(0) + ' KB');

const wss = new WS.Server({ port: 6701, host: '127.0.0.1' });
console.log('等待 NapCat 连入 6701 ...');

wss.on('connection', (ws) => {
  console.log('NapCat 已连入，发送 set_qq_avatar');
  ws.send(JSON.stringify({
    action: 'set_qq_avatar',
    params: { file: 'base64://' + b64 },
    echo: 'setavatar-1'
  }));

  ws.on('message', (d) => {
    let m;
    try { m = JSON.parse(d.toString()); } catch { return; }
    if (m.echo === 'setavatar-1') {
      console.log('返回:', JSON.stringify(m));
      const ok = m.retcode === 0 || (m.data && m.data.result === 0);
      console.log(ok ? '设置成功' : '设置失败');
      setTimeout(() => process.exit(ok ? 0 : 2), 800);
    }
  });
});

setTimeout(() => { console.log('超时'); process.exit(3); }, 45000);
