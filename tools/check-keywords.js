#!/usr/bin/env node
// 关键词门槛自检：验证单字词的「独立出现」规则和多字词匹配
// 用法：node tools\check-keywords.js
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { parseKeywords, matchKeyword } = require(path.join(ROOT, 'knowledge', 'keyword-gate.js'));

let keywords = [];
try {
  const cfg = fs.readFileSync(path.join(ROOT, 'config.yaml'), 'utf8');
  const m = cfg.match(/group_keywords:\s*"([^"]*)"/);
  keywords = parseKeywords(m ? m[1] : '');
} catch (e) {
  console.error('读取 config.yaml 失败:', e.message);
  process.exit(1);
}

if (!keywords.length) {
  console.error('config.yaml 里没有 group_keywords');
  process.exit(1);
}
console.log('关键词 ' + keywords.length + ' 个\n');

const cases = [
  ['睦，在吗', true, '单字在开头'],
  ['小睦今天怎么样', true, '双字词'],
  ['今天天气不错', false, '普通闲聊'],
  ['和睦相处很重要', false, '单字被包在词里'],
  ['关灯', false, '单字不是独立出现'],
  ['前面有个灯', false, '单字在词尾但前面不是标点'],
  ['灯', true, '单字独立成句'],
  ['Mortis 在吗', true, '英文名'],
  ['高松灯最近怎么样', true, '三字名'],
  ['祥子呢', true, '两字名'],
  ['弦卷心是谁', true, '三字名'],
  ['露帕是贝斯手', true, '四字名'],
  ['我们在听春日影', false, '歌名不在表里'],
  ['你好', false, '打招呼'],
  ['若叶睦', true, '全名'],
];

let pass = 0, fail = 0;
for (const [text, expect, note] of cases) {
  const hit = matchKeyword(text, keywords);
  const ok = expect ? Boolean(hit) : !hit;
  if (ok) { pass++; console.log('  PASS  ' + JSON.stringify(text) + '  ' + (expect ? '命中「' + hit + '」' : '未命中') + '  (' + note + ')'); }
  else { fail++; console.log('  FAIL  ' + JSON.stringify(text) + '  期望' + (expect ? '命中' : '不命中') + '，实际' + (hit ? '命中「' + hit + '」' : '未命中') + '  (' + note + ')'); }
}

console.log('\n通过 ' + pass + ' / ' + (pass + fail));
process.exit(fail === 0 ? 0 : 1);
