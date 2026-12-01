'use strict';
/**
 * 地区表：中国（省/市/区县）+ 睦子米的世界·日本（都道府县/市区町村）
 * 数据来自公开数据生成：region-cn.json（31 省 / 342 市 / 2978 区县）、region-jp.json（58 / 1805）
 * 用途：控制台「天气」页四级联动、安装器地区选择、群里「余杭区天气」这类临时查询
 */

const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const cache = { cn: null, jp: null };

function loadCn() {
  if (!cache.cn) {
    try { cache.cn = JSON.parse(fs.readFileSync(path.join(DIR, 'region-cn.json'), 'utf8')).provinces || []; }
    catch (e) { cache.cn = []; }
  }
  return cache.cn;
}
function loadJp() {
  if (!cache.jp) {
    try { cache.jp = JSON.parse(fs.readFileSync(path.join(DIR, 'region-jp.json'), 'utf8')).prefectures || []; }
    catch (e) { cache.jp = []; }
  }
  return cache.jp;
}

const COUNTRY_CN = '中国';
const COUNTRY_JP = '日本';

/** 一级：省 / 都道府县 */
function topLevel(country) {
  if (country === COUNTRY_JP) return loadJp().map((p) => p.n);
  return loadCn().map((p) => p.n);
}

/** 二级：市 / 区域 */
function secondLevel(country, top) {
  const list = country === COUNTRY_JP ? loadJp() : loadCn();
  const p = list.find((x) => x.n === top);
  return p ? p.c.map((c) => c.n) : [];
}

/** 三级：区县 / 市区町村 */
function thirdLevel(country, top, second) {
  const list = country === COUNTRY_JP ? loadJp() : loadCn();
  const p = list.find((x) => x.n === top);
  if (!p) return [];
  const c = p.c.find((x) => x.n === second) || p.c[0];
  return c ? c.d.slice() : [];
}

/** 拼成显示名：浙江省杭州市余杭区 / 東京都新宿区 */
function label(country, top, second, third) {
  if (country === COUNTRY_JP) {
    const t = String(top || '').trim();
    const d = String(third || '').trim();
    return d && d !== t ? t + d : t;
  }
  const parts = [top, second, third].map((s) => String(s || '').trim()).filter(Boolean);
  const out = [];
  for (const p of parts) if (out[out.length - 1] !== p) out.push(p);
  return out.join('');
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[\s　]/g, '');
}

/**
 * 模糊搜索：返回 [{country, top, second, third, label, score}]
 * 例：search('余杭') → 中国/浙江省/杭州市/余杭区
 */
function search(q, opts) {
  const key = norm(q);
  if (!key) return [];
  const limit = (opts && opts.limit) || 20;
  const wantJp = opts && opts.country === COUNTRY_JP;
  const wantCn = opts && opts.country === COUNTRY_CN;
  const out = [];

  if (!wantJp) {
    for (const p of loadCn()) {
      for (const c of p.c) {
        for (const d of c.d) {
          const full = norm(p.n + c.n + d);
          let score = 0;
          if (norm(d) === key) score = 100;
          else if (norm(d).indexOf(key) === 0) score = 80;
          else if (norm(d).indexOf(key) >= 0) score = 60;
          else if (full.indexOf(key) >= 0) score = 40;
          if (score) out.push({ country: COUNTRY_CN, top: p.n, second: c.n, third: d, label: label(COUNTRY_CN, p.n, c.n, d), score });
        }
      }
    }
  }
  if (!wantCn) {
    for (const p of loadJp()) {
      for (const c of p.c) {
        for (const d of c.d) {
          const full = norm(p.n + d);
          let score = 0;
          if (norm(d) === key) score = 100;
          else if (norm(d).indexOf(key) === 0) score = 80;
          else if (norm(d).indexOf(key) >= 0) score = 60;
          else if (full.indexOf(key) >= 0) score = 40;
          if (score) out.push({ country: COUNTRY_JP, top: p.n, second: c.n, third: d, label: label(COUNTRY_JP, p.n, c.n, d), score });
        }
      }
    }
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

/** 取「默认天气地区」：从 config 文本里读 weather.region（country / city） */
function defaultRegion(cfgText) {
  const txt = String(cfgText || '');
  const pick = (k) => {
    const r = txt.match(new RegExp('^\\s*' + k + '\\s*:\\s*"([^"]*)"', 'm'));
    return r ? r[1].trim() : '';
  };
  const country = pick('region_country') || COUNTRY_CN;
  const city = pick('weather_city');
  return city ? { country, city, label: city } : null;
}

module.exports = { topLevel, secondLevel, thirdLevel, label, search, defaultRegion, COUNTRY_CN, COUNTRY_JP };

// ---------------- 自测：node knowledge/region.js ----------------
if (require.main === module) {
  const assert = require('assert');
  const cn = topLevel(COUNTRY_CN);
  const jp = topLevel(COUNTRY_JP);
  console.log('中国省级 =', cn.length, '｜日本都道府县 =', jp.length);
  assert.ok(cn.length >= 30);
  assert.ok(jp.length >= 40);

  const zj = secondLevel(COUNTRY_CN, '浙江省');
  console.log('浙江省的市 =', zj.join('、'));
  const hz = thirdLevel(COUNTRY_CN, '浙江省', '杭州市');
  console.log('杭州市的区 =', hz.join('、'));
  assert.ok(hz.indexOf('余杭区') >= 0);

  const tk = thirdLevel(COUNTRY_JP, '東京都', '東京都');
  console.log('東京都 市区町村数 =', tk.length, '｜含新宿区 =', tk.indexOf('新宿区') >= 0);
  assert.ok(tk.indexOf('新宿区') >= 0);

  console.log('搜索「余杭」→', JSON.stringify(search('余杭')[0]));
  console.log('搜索「新宿」→', JSON.stringify(search('新宿')[0]));
  console.log('搜索「西湖」→', search('西湖').slice(0, 2).map((x) => x.label).join(' / '));
  console.log('标签：', label(COUNTRY_CN, '浙江省', '杭州市', '余杭区'), '|', label(COUNTRY_JP, '東京都', '', '新宿区'));
  console.log('全部通过');
}
