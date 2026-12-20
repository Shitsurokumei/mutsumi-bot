// 生成「原创曲审核目录」：node tools/rvc_cover/whitelist/build_catalog.js
// 数据源：Bestdori API songs/all.8.json（tag=normal 的原创曲）+ BanG Dream! Wiki (bandori.miraheze.org) / 官方 discography 补充
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = __dirname;

function norm(s) {
  return String(s || '').normalize('NFC').toLowerCase()
    .replace(/[\s！!？?。、，,．.・·'’‘"“”「」『』\-—_~～:：;；()（）\[\]【】＊*★☆]/g, '');
}

// ---------- 1) Bestdori 原创曲（tag = normal） ----------
const best = JSON.parse(fs.readFileSync(path.join(DIR, '_bestdori_originals.json'), 'utf8'));
const bands = {};
function addBand(name, list) { bands[name] = list || []; }
for (const b of Object.keys(best)) addBand(b, best[b]);

// 清理 Bestdori 列表：去掉 [FULL] / 3D 模式重复项，去重
const SKIP_RE = /3Dライブモード対応/;
for (const b of Object.keys(bands)) {
  const seen = new Set();
  const out = [];
  for (let t of bands[b]) {
    t = String(t || '').trim().replace(/^\[FULL\]\s*/i, '').trim();
    if (!t || SKIP_RE.test(t)) continue;
    const k = norm(t);
    if (seen.has(k)) continue;
    seen.add(k); out.push(t);
  }
  bands[b] = out;
}

// ---------- 2) 官方/Wiki 补充（Bestdori 未收录的新歌） ----------
const extra = {
  "MyGO!!!!!": [
    "ナモナキ", "マヨイウタ", "回層浮", "夜隠染", "孤壊牢", "明弦音", "砂寸奏", "霧周途",
    "Mayoiuta", "Namonaki", "Otoichie", "Senzai Hyoumei", "Hitoshizuku", "Shiori",
    "Sasurai", "Kaisou", "Kokyuu", "Panorama", "Refrain", "Kokoro", "Speed", "Again", "Mist",
    "Yokaze", "Adayume", "Tanebi", "Page", "Shoushinshoumei", "Shoumeisanka", "Egakumirai",
    "Silent", "Sukima", "Sunday", "Line", "Ichijitsusenshu", "Ourai", "Sepia", "Meikyoushisui"
  ],
  "Ave Mujica": [
    "Angles", "‘S/’ The Way", "Sophie", "Symbol I: △", "Symbol II: Air", "Symbol II: 🜁",
    "Symbol III: ▽", "Symbol IV: Earth", "Symbol IV: 🜃", "Ether",
    "ふたつの月 ~Deep Into The Forest~", "神さま、バカ", "Choir ‘S’ Choir",
    "素晴らしき世界 でも どこにもない場所", "DIVINE", "碧い瞳の中に",
    "A Song Of Romance", "A Song Of Romance Pt.2", "BADDY BADDY", "神の名を",
    "Vertigo", "The Whole Blue World"
  ],
  "CRYCHIC": ["春日影", "人間になりたいうた", "人間になりたいうたⅡ", "Haruhikage", "Ningen ni naritai uta"],
  "Millsage": [
    "鳴らす", "Narasu", "カーネーションの咲く日に", "Carnation no Saku Hi ni",
    "Kishi Kaisen", "everscape", "Odd Dice", "Hanshou wa Hairi", "Byakuya Soukyoku"
  ],
  "梦限大": [
    "Mugen My World", "Big Mouth", "Genkai Genjitsu Survival Tenshi", "Empty Puppet",
    "✞animal Party✞Kaisaichuu✞", "Kohaku", "Newtype wa Virtual no Yume wo Miru ka?",
    "TRASH LIFE", "Telepathy", "Dream Voyage", "Gradient", "Tuning", "Calling",
    "Kore wa Bokutachi no Seizon no Arasuji", "TearJerker", "Face The Next",
    "Ichiban no Hikari", "Uchuu no Fushigi", "Yume wa True End!", "Ai wa Shoudou",
    "in my words", "Mugamuchuu", "KEEP ON", "Komyu Chakka Fire!", "Hi-Vision",
    "Mayonaka Yuenchi", "Chou Wakusei X e no Tabi", "Yawayawa NERD Chou FreQuency",
    "Nikoichi Mirai", "Ai no Mugen", "Dongaragasshan", "Mewtan to Mutant",
    "LET'S Achiachi Training!", "It's our choice", "Progress Sign"
  ],
  "一家Dumb Rock": [
    "ピースフル・ピーシーズ！", "Peaceful Pieces!", "Keep on Riddim",
    "アイライク・ユアライク", "I like Your like", "Giant Killer Tune",
    "Homie's Tie!!", "Once More and More", "Ride on Pride!"
  ],
  "sumimi": ["Here, the world!"]
};

const cfg = JSON.parse(fs.readFileSync(path.join(DIR, '..', 'config.json'), 'utf8'));
const allowed = cfg.allowed_bands || [];
for (const b of Object.keys(extra)) {
  if (!bands[b]) bands[b] = [];
  const seen = new Set(bands[b].map(norm));
  for (const t of extra[b]) {
    const k = norm(t);
    if (!k || seen.has(k)) continue;
    seen.add(k); bands[b].push(t);
  }
}
// 按 config 白名单顺序整理
const ordered = {};
for (const b of allowed) ordered[b] = bands[b] || [];
// 允许名单里存在但数据没有的乐队保留空数组

const catalog = {
  _说明: '睦子米翻唱·原创曲审核目录。只允许翻唱本目录内的歌曲（键=乐队名，值=原创曲名/别名）。',
  generatedAt: new Date().toISOString().slice(0, 10),
  sources: [
    'Bestdori API songs/all.8.json（tag=normal 原创曲）',
    'BanG Dream! Wiki (bandori.miraheze.org) 各乐队 Discography',
    'BanG Dream! 官方 discography（bang-dream.com，millsage / 一家Dumb Rock!）'
  ],
  bands: ordered
};

fs.writeFileSync(path.join(DIR, '原创曲目录.json'), JSON.stringify(catalog, null, 1), 'utf8');

// 可读文本版
let txt = '# 睦子米翻唱 · 原创曲审核目录\n# 生成日期: ' + catalog.generatedAt + '\n\n';
let total = 0;
for (const b of Object.keys(ordered)) {
  txt += '== ' + b + ' (' + ordered[b].length + ')\n';
  ordered[b].forEach((t, i) => { txt += (i + 1) + '. ' + t + '\n'; });
  txt += '\n';
  total += ordered[b].length;
}
txt += '# 合计 ' + total + ' 首\n';
fs.writeFileSync(path.join(DIR, '原创曲目录.txt'), txt, 'utf8');
console.log('catalog written: ' + Object.keys(ordered).length + ' bands, ' + total + ' entries');
