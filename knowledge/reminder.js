// ============================================================
//  提醒 / 日程
//  · 解析中文说法：「提醒我 明天19:00 排练」「10分钟后提醒我喝水」
//  · 存 memory\reminders.json，网关每 20 秒扫一次，到点私聊发出
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'memory');
const FILE = path.join(DIR, 'reminders.json');
const MAX_AHEAD_DAYS = 365;

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || []; }
  catch { return []; }
}
function save(list) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(list, null, 1), 'utf8');
  } catch (e) { /* 写不进就算了 */ }
}

const pad = n => String(n).padStart(2, '0');
function fmt(d) {
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const tom = new Date(now.getTime() + 86400000);
  const day = sameDay ? '今天' : (d.toDateString() === tom.toDateString() ? '明天' : `${d.getMonth() + 1}月${d.getDate()}日`);
  return `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 中文数字转阿拉伯：「三点半」→「3点半」「十一点」→「11点」
function cnToNum(str) {
  const map = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (!str) return 0;
  if (str === '十') return 10;
  if (str[0] === '十') return 10 + (map[str[1]] || 0);
  if (str.includes('十')) {
    const [a, b] = str.split('十');
    return (map[a] || 0) * 10 + (map[b] || 0);
  }
  return map[str] || 0;
}
function cnNums(t) {
  return String(t || '').replace(/[零一二两三四五六七八九十]{1,3}(?=\s*(?:点|时|分|[:：]))/g, (m) => String(cnToNum(m)));
}

// 从一段文字里抠出时间，返回 { at: Date, rest: string } 或 null
function extractTime(text) {
  const s = cnNums(String(text || ''));
  const now = new Date();
  let rest = s;
  let at = null;

  // 1) 相对：30分钟后 / 2小时以后
  let m = rest.match(/(\d{1,3})\s*(分钟|分|小时|钟头|个小时)\s*(?:后|以后|之后|过后)/);
  if (m) {
    const n = Number(m[1]);
    const unit = /小时|钟头/.test(m[2]) ? 3600000 : 60000;
    at = new Date(now.getTime() + n * unit);
    rest = rest.replace(m[0], ' ');
  }

  // 2) 绝对：明天晚上七点半 / 今天 19:00 / 8点
  if (!at) {
    m = rest.match(/(今天|今晚|明天|明晚|后天|大后天)?\s*(早上|上午|中午|下午|傍晚|晚上|夜里|凌晨)?\s*(\d{1,2})\s*(?:点|时|[:：])\s*(半|\d{1,2})?/);
    if (m) {
      const dayKw = m[1] || '';
      const seg = m[2] || '';
      let h = Number(m[3]);
      let mi = 0;
      if (m[4] === '半') mi = 30;
      else if (m[4]) mi = Number(m[4]);
      if (/下午|傍晚|晚上|夜里/.test(seg) && h < 12) h += 12;
      if (/今晚|明晚/.test(dayKw) && h < 12) h += 12;      // 「今晚11点半」= 23:30
      if (/中午/.test(seg) && h < 11) h += 12;
      if (/凌晨/.test(seg) && h === 12) h = 0;
      const d = new Date(now.getTime());
      const offset = dayKw === '明天' || dayKw === '明晚' ? 1 : (dayKw === '后天' ? 2 : (dayKw === '大后天' ? 3 : 0));
      d.setDate(d.getDate() + offset);
      d.setHours(h, mi, 0, 0);
      // 没说哪天的，时间已过就顺延到明天
      if (!dayKw && d.getTime() < now.getTime() + 60000) d.setDate(d.getDate() + 1);
      at = d;
      rest = rest.replace(m[0], ' ');
    }
  }

  if (!at) return null;
  const ms = at.getTime() - now.getTime();
  if (ms < 30000) return null;                                   // 太近，当普通聊天
  if (ms > MAX_AHEAD_DAYS * 86400000) return null;
  return { at, rest };
}

function cleanText(t) {
  return String(t || '')
    .replace(/^(?:帮我|请|能不能|可以)?\s*/, '')
    .replace(/^(?:提醒我|提醒一下我|提醒下我|叫我|记得叫我|设个提醒|定个提醒|定个闹钟|设个闹钟)[\s，,:：]*/,'')
    .replace(/[\s，,、:：]+$/,'')
    .replace(/^(?:要|去|得|该)\s*/, '')
    .trim();
}

// 解析整句：命中返回 { at: Date, text } ，否则 null
function parseReminder(raw) {
  const t = String(raw || '').trim().replace(/^[#＃]+/, '').trim();
  if (!t || t.length > 80) return null;
  if (!/提醒|叫我|闹钟/.test(t)) return null;
  if (/^(?:怎么|为什么|是不是)/.test(t)) return null;

  // 时间可能在「提醒我」前面或后面，两边都试
  const idx = t.search(/提醒我|提醒一下我|提醒下我|叫我|设个提醒|定个提醒|定个闹钟|设个闹钟/);
  const pre = idx > 0 ? t.slice(0, idx) : '';
  const post = idx >= 0 ? t.slice(idx) : t;

  let hit = extractTime(pre);
  let text = '';
  if (hit) text = cleanText(hit.rest) + ' ' + cleanText(post);
  else {
    hit = extractTime(post);
    if (hit) text = cleanText(pre) + ' ' + cleanText(hit.rest);
  }
  if (!hit) return null;
  text = cleanText(text.replace(/\s{2,}/g, ' ').trim());
  if (!text) text = '时间到了';
  return { at: hit.at, text: text.slice(0, 60) };
}

function add(rem) {
  const list = load();
  const item = {
    id: 'r' + Date.now().toString(36) + Math.floor(Math.random() * 1000),
    userId: String(rem.userId || ''),
    groupId: rem.groupId ? String(rem.groupId) : '',
    at: rem.at.getTime(),
    text: rem.text,
    createdAt: Date.now(),
  };
  list.push(item);
  save(list);
  return item;
}

// 取所有到期且 30 分钟内没发过的
function takeDue(now = Date.now()) {
  const list = load();
  const due = list.filter(x => x && x.at <= now && !x.fired);
  if (!due.length) return [];
  for (const d of due) d.fired = now;
  save(list);
  return due;
}

// 清掉 7 天前的记录
function prune(now = Date.now()) {
  const list = load();
  const keep = list.filter(x => x && x.at > now - 7 * 86400000);
  if (keep.length !== list.length) save(keep);
  return keep;
}

module.exports = { parseReminder, add, takeDue, prune, load, fmt, extractTime, cleanText, cnNums };
