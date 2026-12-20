#!/usr/bin/env node
'use strict';
// 批量下载青木阳菜说话素材（B站）
const path = require('path');
const fs = require('fs');
const ROOT = path.resolve(__dirname, '..', '..');
const { downloadOne, initCookie } = require('./fetch_bili.js');
const OUT = path.join(ROOT, 'tmp', 'aoki_voice', 'raw');
const LIST = [
  // ひなりんオンラジオ（みゆ_w，双人对谈，每期约 1 小时）
  ['BV1xdLt6YEEn', 'hinarin_radio_16'],
  ['BV1Ad7P6AE4V', 'hinarin_radio_17'],
  ['BV19bge62EpX', 'hinarin_radio_18'],
  ['BV1Ba8u6TE9s', 'hinarin_radio_19'],
  ['BV1gSe16KEzW', 'hinarin_radio_20'],
  ['BV1kynt6BEYo', 'hinarin_radio_21'],
  ['BV1FDyZz8EDp', 'hinarin_radio_22'],
  // 长篇生放送/特别篇
  ['BV14y5hz9Eog', 'hinarin_spring_2025'],
  ['BV1Gvxc6bEo9', 'hinarin_halloween_2026'],
  ['BV1rhyszPEu5', 'hinarin_birthday'],
  // 单人官方/采访/花絮（纯阳菜说话）
  ['BV1kw411w7hR', 'solo_vlog_shanghai_2023'],
  ['BV1pF4m1P7tP', 'solo_vlog_shanghai_2024'],
  ['BV1EUCiztE4b', 'solo_minikyun_intro'],
  ['BV1PJeVz2ExM', 'solo_magazine_dragon_1'],
  ['BV1SDewzdEMm', 'solo_magazine_dragon_2'],
  ['BV1j5eAzgEGT', 'solo_magazine_dragon_3'],
  ['BV1NqYQzREE7', 'solo_photobook_making_clip'],
  ['BV1J2QvBtEGQ', 'solo_photobook_making_dvd'],
  ['BV16nQoBdEmS', 'solo_impressions'],
  ['BV1oJ9uYbE2n', 'solo_tft_interview'],
  ['BV14L9MYVELT', 'solo_tft_interview_full'],
  ['BV1N12kB1Ecx', 'solo_nhk_interview'],
  ['BV1tZL3zTEMk', 'solo_billboard_comment'],
  ['BV1qcj66QEYy', 'solo_cardgame_fes_vlog'],
];
function log(m) { console.log(`[${new Date().toISOString().slice(0, 19)}] ${m}`); }
(async () => {
  await initCookie();
  for (const [bv, name] of LIST) {
    try {
      log(`START ${name} ${bv}`);
      const rs = await downloadOne(bv, name, OUT);
      log(`OK ${name} parts=${rs.length} ${rs.map(r => Math.round(r.sec) + 's').join('+')}`);
    } catch (e) { log(`FAIL ${name} ${bv}: ${e.message}`); }
    await new Promise(r => setTimeout(r, 2000));
  }
  log('ALL DONE');
})();
