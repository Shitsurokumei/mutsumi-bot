'use strict';
/**
 * 戳一戳互动
 *   A 陌生人 → 「变态」一类
 *   B 好友   → 「干什么」一类
 *   C 主人   → 娇羞一类
 * 每次被戳都戳回去；台词随机，不固定。
 * 配置：panel-data/interaction.json（控制台「互动」页可改）
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'panel-data', 'interaction.json');

const DEFAULTS = {
  enable: true,
  pokeBack: true,
  cooldownSec: 3,
  lines: {
    stranger: [
      '……变态。',
      '（往后退了一步）……请不要戳我。',
      '……你谁啊。',
      '（皱眉）……再戳一下试试。',
      '……报警了。',
    ],
    friend: [
      '……干什么。',
      '（抬头）……有事？',
      '……戳我干嘛。',
      '……说。',
      '（看了你一眼）……嗯？',
    ],
    master: [
      '……别、别戳了。',
      '（脸红）……你干嘛啦。',
      '……真是的，每次都这样。',
      '（小声）……知道了啦。',
      '……再戳就不理你了。',
      '（把脸别过去）……讨厌。',
    ],
  },
  stats: { stranger: 0, friend: 0, master: 0 },
};

function load() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return {
      enable: j.enable !== false,
      pokeBack: j.pokeBack !== false,
      cooldownSec: Number.isFinite(Number(j.cooldownSec)) ? Number(j.cooldownSec) : 3,
      lines: Object.assign({}, DEFAULTS.lines, j.lines || {}),
      stats: Object.assign({ stranger: 0, friend: 0, master: 0 }, j.stats || {}),
    };
  } catch (e) {
    return JSON.parse(JSON.stringify(DEFAULTS));
  }
}

function save(cfg) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  // 每次保存前先备份一份，改错了还能找回来
  try {
    if (fs.existsSync(FILE)) {
      const bakDir = path.join(path.dirname(FILE), 'backups');
      fs.mkdirSync(bakDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.copyFileSync(FILE, path.join(bakDir, 'interaction-' + stamp + '.json'));
    }
  } catch (e) {}
  const out = {
    enable: cfg.enable !== false,
    pokeBack: cfg.pokeBack !== false,
    cooldownSec: Math.max(0, Math.min(60, Number(cfg.cooldownSec) || 0)),
    lines: {
      stranger: (cfg.lines && cfg.lines.stranger) || [],
      friend: (cfg.lines && cfg.lines.friend) || [],
      master: (cfg.lines && cfg.lines.master) || [],
    },
    stats: cfg.stats || { stranger: 0, friend: 0, master: 0 },
  };
  fs.writeFileSync(FILE, JSON.stringify(out, null, 2), 'utf8');
  return out;
}

/** 按类别随机取一句 */
function pick(cat) {
  const cfg = load();
  const arr = ((cfg.lines || {})[cat] || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (!arr.length) return '';
  return arr[Math.floor(Math.random() * arr.length)];
}

/** 记一次被戳（面板能看到次数） */
function bump(cat) {
  try {
    // 只加统计，绝不重写台词：文件读不出来就跳过，宁可不记次数
    let raw;
    try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')); }
    catch (e) { return; }
    raw.stats = Object.assign({ stranger: 0, friend: 0, master: 0 }, raw.stats || {});
    raw.stats[cat] = (raw.stats[cat] || 0) + 1;
    fs.writeFileSync(FILE, JSON.stringify(raw, null, 2), 'utf8');
  } catch (e) { /* 统计失败不影响互动 */ }
}

module.exports = { load, save, pick, bump, DEFAULTS, FILE };

if (require.main === module) {
  const cfg = load();
  console.log('enable=', cfg.enable, 'pokeBack=', cfg.pokeBack, 'cooldown=', cfg.cooldownSec);
  ['stranger', 'friend', 'master'].forEach((c) => console.log(c, '→', pick(c)));
}
