// 由公开数据生成紧凑的地区表：knowledge/region-cn.json / region-jp.json
const fs = require('fs');
const path = require('path');

const TMP = 'C:/Users/顾东杭/AppData/Local/Temp/chatbox-sandbox/fa2f9ddd-2308-47cf-9d96-007058aad654';
const OUT = 'M:/睦子米/knowledge';

// ---------- 中国：省 → 市 → 区县 ----------
const src = JSON.parse(fs.readFileSync(path.join(TMP, 'pcas.json'), 'utf8'));
const norm = (s) => String(s || '').trim();
let dcount = 0;
const cn = src.map((p) => {
  const pn = norm(p.name);
  const cities = [];
  for (const c of (p.children || [])) {
    let cnm = norm(c.name);
    // 直辖市：市辖区 / 县 → 用省名当城市名
    if (cnm === '市辖区' || cnm === '县' || cnm === '省直辖县级行政区划' || cnm === '自治区直辖县级行政区划') cnm = pn;
    const ds = [];
    for (const d of (c.children || [])) {
      const dn = norm(d.name);
      if (!dn) continue;
      ds.push(dn);
      dcount++;
    }
    if (ds.length) cities.push({ n: cnm, d: ds });
  }
  return { n: pn, c: cities };
});
fs.writeFileSync(path.join(OUT, 'region-cn.json'), JSON.stringify({ updated: new Date().toISOString().slice(0, 10), provinces: cn }), 'utf8');

// ---------- 日本：都道府县 → 市区町村（JMA class20s，按 parent 链归到 office） ----------
const jma = JSON.parse(fs.readFileSync(path.join(TMP, 'jma.json'), 'utf8'));
const offices = jma.offices || {};
const c10 = jma.class10s || {};
const c15 = jma.class15s || {};
const c20 = jma.class20s || {};

function officeOf(id, depth) {
  if (!id || depth > 4) return '';
  if (offices[id]) return id;
  const n = c10[id] || c15[id] || c20[id];
  if (!n) return '';
  return officeOf(n.parent, depth + 1);
}

const jpMap = new Map();
let jcount = 0;
for (const [id, area] of Object.entries(c20)) {
  const nm = String(area.name || '').trim();
  if (!nm) continue;
  const offId = officeOf(area.parent, 0);
  const pref = offId && offices[offId] ? String(offices[offId].name || '').trim() : '日本';
  if (!jpMap.has(pref)) jpMap.set(pref, []);
  jpMap.get(pref).push(nm);
  jcount++;
}
const jp = [...jpMap.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ja'))
  .map(([pref, towns]) => ({ n: pref, c: [{ n: pref, d: towns.sort((a, b) => a.localeCompare(b, 'ja')) }] }));
// 补上 JMA 的 office code（预报接口要用）
const prefCode = {};
for (const [code, off] of Object.entries(offices)) prefCode[String(off.name || '').trim()] = code;
for (const p of jp) p.code = prefCode[p.n] || '';
fs.writeFileSync(path.join(OUT, 'region-jp.json'), JSON.stringify({ updated: new Date().toISOString().slice(0, 10), prefectures: jp }), 'utf8');

const size = (f) => Math.round(fs.statSync(path.join(OUT, f)).size / 1024) + 'KB';
console.log('CN 省=' + cn.length + ' 市=' + cn.reduce((a, p) => a + p.c.length, 0) + ' 区县=' + dcount + ' 文件=' + size('region-cn.json'));
console.log('JP 都道府县=' + jp.length + ' 市区町村=' + jcount + ' 文件=' + size('region-jp.json'));
console.log('CN 样例：' + JSON.stringify(cn.find(p => p.n.indexOf('浙江') >= 0)).slice(0, 200));
console.log('JP 样例：' + JSON.stringify(jp.find(p => p.n.indexOf('東京') >= 0)).slice(0, 200));
