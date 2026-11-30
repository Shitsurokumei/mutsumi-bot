/* 表情包导入：把任意目录里的图片去重、平铺进 plugins\gallery\表情包
 * 用法：
 *   node tools\emoji-import.js "Y:\某目录"            单个目录
 *   node tools\emoji-import.js "Y:\目录1" "Y:\目录2"   多个目录
 *   node tools\emoji-import.js --prefix 小狗睦 "Y:\目录"  指定文件名前缀
 * 说明：图片会被**移动**（不是复制），源目录里的清单/日志会被清掉，空目录会被删除。
 *      加 --copy 则只复制不移动。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DST = path.join(ROOT, 'plugins', 'gallery', '表情包');
const IDX_PATH = path.join(__dirname, '_download-index.json');
const IMG = /\.(png|jpg|jpeg|webp|gif|bmp)$/i;

const args = process.argv.slice(2);
const COPY = args.includes('--copy');
const pi = args.indexOf('--prefix');
const PREFIX = pi >= 0 ? args[pi + 1] : '';
const dirs = args.filter((a, i) => !a.startsWith('--') && !(pi >= 0 && i === pi + 1));

if (!dirs.length) {
  console.log('用法：node tools\\emoji-import.js [--prefix 名字] [--copy] "目录1" ["目录2" ...]');
  process.exit(1);
}

fs.mkdirSync(DST, { recursive: true });

// 现有表情包的哈希 + 最大编号
const seen = new Map();
let counter = 0;
for (const f of fs.readdirSync(DST)) {
  const p = path.join(DST, f);
  if (!fs.statSync(p).isFile() || !IMG.test(f)) continue;
  seen.set(crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex'), f);
  const m = f.match(/_(\d+)\.[a-z]+$/i);
  if (m) counter = Math.max(counter, parseInt(m[1], 10));
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (IMG.test(e.name)) out.push(p);
  }
  return out;
}

const added = [], dup = [];
for (const d of dirs) {
  if (!fs.existsSync(d)) { console.log('跳过（不存在）: ' + d); continue; }
  const baseName = path.basename(path.resolve(d)).replace(/[【】\[\]（）()《》「」]/g, '');
  const prefix = PREFIX || baseName.replace(/表情包|第.弹|来辣|！|!/g, '').slice(0, 6) || '表情';
  for (const src of walk(d, []).sort((a, b) => a.localeCompare(b, 'zh'))) {
    const buf = fs.readFileSync(src);
    const h = crypto.createHash('sha1').update(buf).digest('hex');
    if (seen.has(h)) { dup.push(path.basename(src)); if (!COPY) fs.unlinkSync(src); continue; }
    counter++;
    const ext = path.extname(src).toLowerCase();
    const dst = path.join(DST, prefix + '_' + String(counter).padStart(2, '0') + ext);
    seen.set(h, path.basename(dst));
    if (COPY) fs.copyFileSync(src, dst); else fs.renameSync(src, dst);
    added.push(path.basename(dst));
  }
}

// 把哈希写进下载去重索引
let idx = {};
try { idx = JSON.parse(fs.readFileSync(IDX_PATH, 'utf8').replace(/^\uFEFF/, '')); } catch (e) {}
for (const f of fs.readdirSync(DST)) {
  const p = path.join(DST, f);
  if (fs.statSync(p).isFile() && IMG.test(f)) idx[crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex')] = 'plugins/gallery/表情包/' + f;
}
fs.writeFileSync(IDX_PATH, JSON.stringify(idx), 'utf8');

const total = fs.readdirSync(DST).filter((f) => IMG.test(f)).length;
console.log('导入 ' + added.length + ' 张，重复跳过 ' + dup.length + ' 张');
console.log('表情包现在共 ' + total + ' 张');
if (added.length) console.log('示例：' + added.slice(0, 5).join(', '));
if (dup.length) console.log('重复：' + dup.slice(0, 8).join(', '));
