// 别名/罗马音条目补歌词：同乐队里把已有歌词的日文曲目复制给对应罗马音别名，并重建索引与歌词表
// 用法：node tools\rvc_cover\lyrics\fill_aliases.js
'use strict';
const fs = require('fs');
const path = require('path');
const OUT_DIR = __dirname;
const CATALOG = path.join(__dirname, '..', 'whitelist', '原创曲目录.json');
const safeFile = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_');

// 别名 → 正名（同乐队内）
const ALIAS = {
  "MyGO!!!!!": {
    "Mayoiuta": "迷星叫",
    "Namonaki": "名無声",
    "Otoichie": "音一会",
    "Senzai Hyoumei": "潜在表明",
    "Hitoshizuku": "壱雫空",
    "Sasurai": "砂寸奏",
    "Kaisou": "回層浮",
    "Kokyuu": "孤壊牢",
    "Adayume": "夜隠染",
    "Egakumirai": "エガクミライ",
    "Ichijitsusenshu": "聿日箋秋",
    "Ourai": "往欄印"
  },
  "CRYCHIC": {
    "Haruhikage": "春日影",
    "Ningen ni naritai uta": "人間になりたいうた"
  },
  "Millsage": {
    "Narasu": "鳴らす",
    "Carnation no Saku Hi ni": "カーネーションの咲く日に"
  },
  "一家Dumb Rock": {
    "Peaceful Pieces!": "ピースフル・ピーシーズ！",
    "I like Your like": "アイライク・ユアライク"
  }
};

function main() {
  for (const band of Object.keys(ALIAS)) {
    const f = path.join(OUT_DIR, safeFile(band) + '.json');
    if (!fs.existsSync(f)) continue;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (!j.songs) j.songs = {};
    for (const [alias, src] of Object.entries(ALIAS[band])) {
      const s = j.songs[src];
      if (!s || !s.lyrics) continue;
      const cur = j.songs[alias];
      if (cur && cur.lyrics) continue;
      j.songs[alias] = { lyrics: s.lyrics, source: 'alias:' + (s.source || ''), id: s.id || '', songTitle: s.songTitle || src, author: s.author || band, fetchedAt: new Date().toISOString().slice(0, 10) };
      console.log('alias filled:', band, alias, '<-', src);
    }
    fs.writeFileSync(f, JSON.stringify(j, null, 1), 'utf8');
  }
  // 重建 _index.json 与 歌词表.txt
  const cat = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const bands = cat.bands || {};
  const index = { generatedAt: new Date().toISOString().slice(0, 19).replace('T', ' '), source: 'QQ音乐 + 酷狗 + utaten', bands: {} };
  let txt = '# 睦子米翻唱 · 歌词表（白名单 14 队原创曲）\n# 生成时间: ' + index.generatedAt + '\n\n';
  for (const b of Object.keys(bands)) {
    const bf = safeFile(b) + '.json';
    let st = { band: b, songs: {} };
    try { st = JSON.parse(fs.readFileSync(path.join(OUT_DIR, bf), 'utf8')); } catch (e) { }
    const songs = st.songs || {};
    const titles = Array.from(new Set(bands[b] || []));
    const have = titles.filter(t => songs[t] && songs[t].lyrics);
    const missing = titles.filter(t => !(songs[t] && songs[t].lyrics));
    index.bands[b] = { file: bf, total: titles.length, have: have.length, missing };
    txt += '===== ' + b + '（' + have.length + '/' + titles.length + '）=====\n';
    for (const t of titles) { const s = songs[t]; if (s && s.lyrics) txt += '\n--- ' + t + ' ---\n' + s.lyrics + '\n'; }
    txt += '\n';
  }
  fs.writeFileSync(path.join(OUT_DIR, '_index.json'), JSON.stringify(index, null, 1), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, '歌词表.txt'), txt, 'utf8');
  const tot = Object.values(index.bands).reduce((a, x) => a + x.total, 0);
  const hav = Object.values(index.bands).reduce((a, x) => a + x.have, 0);
  console.log('index rebuilt: ' + hav + '/' + tot);
  for (const b of Object.keys(index.bands)) console.log('  ' + b + ': ' + index.bands[b].have + '/' + index.bands[b].total + (index.bands[b].missing.length ? '  缺: ' + index.bands[b].missing.join(' | ') : ''));
}
main();
