// ============================================================
//  天气：Open-Meteo（免 Key）地理编码 + 预报 + 空气质量
//  产出一段「事实块」交给主模型组织语言，数字一律用接口值，不许模型自己编
// ============================================================
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const CONFIG = path.join(ROOT, 'config.yaml');
const OVERRIDES = path.join(ROOT, 'panel-data', 'overrides.json');

// WMO 天气代码 → 中文
const CODE = {
  0: '晴', 1: '晴间多云', 2: '多云', 3: '阴',
  45: '雾', 48: '雾凇',
  51: '毛毛雨', 53: '小雨', 55: '大雨（毛毛雨级）',
  56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪',
  80: '阵雨', 81: '强阵雨', 82: '暴雨',
  85: '阵雪', 86: '强阵雪',
  95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷暴伴冰雹',
};
const desc = c => CODE[c] || ('天气代码 ' + c);

// PM2.5（μg/m³）→ 中国标准的等级
function pmLevel(pm) {
  if (!isFinite(pm)) return '';
  if (pm <= 35) return '优';
  if (pm <= 75) return '良';
  if (pm <= 115) return '轻度污染';
  if (pm <= 150) return '中度污染';
  if (pm <= 250) return '重度污染';
  return '严重污染';
}

function readConfigCity() {
  // 1) 控制台「天气页」选的地区优先（overrides.json 里的 weather.region.label）
  try {
    const ov = JSON.parse(fs.readFileSync(OVERRIDES, 'utf8'));
    const r = ov && ov['weather.region'];
    if (r && typeof r === 'object') {
      const lab = String(r.label || '').trim();
      if (lab) return lab;
      const parts = [r.top, r.second, r.third].filter(Boolean).join('');
      if (parts) return parts;
    }
  } catch (e) { /* 没设过 */ }
  // 2) 回落到 config.yaml 的 weather_city
  try {
    const txt = fs.readFileSync(CONFIG, 'utf8');
    const m = txt.match(/weather_city:\s*"([^"]*)"/);
    if (m && m[1]) return m[1].trim();
  } catch (e) { /* 没有就用默认 */ }
  return '';
}

// 从「搜一下 北京天气怎么样」里抠城市名
function extractCity(query) {
  let s = String(query || '').replace(/[？?！!。，,]/g, ' ').trim();
  s = s.replace(/^(?:搜一下|查一下|查查|搜索|帮我查|看看|查)\s*/g, '').trim();
  // 注意：这里不能写成「全可选」，否则零宽匹配会在每个字之间插空格
  s = s.replace(/(?:今天|明天|后天|现在|当前|最近|未来几天|这几天)的?/g, ' ');
  s = s.replace(/(?:天气|气温|温度|空气质量|空气|下雨|下不下雨|要不要带伞|冷不冷|热不热|穿什么|怎么样|如何|预报|指数|情况|吗|呢|啊)/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  return s;
}

// 中文城市名在 Open-Meteo 里有时代码库只收英文/当地名（「东京」会命中江苏的东京镇），
// 这里给常见城市一个英文别名，查不到大城就换名再查一次
const ALIAS = {
  东京: 'Tokyo', 東京: 'Tokyo', 东京都: 'Tokyo', 大阪: 'Osaka', 京都: 'Kyoto', 札幌: 'Sapporo',
  名古屋: 'Nagoya', 横滨: 'Yokohama', 福冈: 'Fukuoka', 神户: 'Kobe', 奈良: 'Nara',
  上海: 'Shanghai', 北京: 'Beijing', 广州: 'Guangzhou', 深圳: 'Shenzhen', 杭州: 'Hangzhou',
  南京: 'Nanjing', 成都: 'Chengdu', 武汉: 'Wuhan', 西安: "Xi'an", 天津: 'Tianjin',
  重庆: 'Chongqing', 苏州: 'Suzhou', 合肥: 'Hefei', 青岛: 'Qingdao', 大连: 'Dalian',
  厦门: 'Xiamen', 长沙: 'Changsha', 郑州: 'Zhengzhou', 台北: 'Taipei', 香港: 'Hong Kong',
  澳门: 'Macau', 首尔: 'Seoul', 新加坡: 'Singapore', 曼谷: 'Bangkok', 伦敦: 'London',
  巴黎: 'Paris', 纽约: 'New York', 洛杉矶: 'Los Angeles', 旧金山: 'San Francisco',
  悉尼: 'Sydney', 柏林: 'Berlin', 罗马: 'Rome', 莫斯科: 'Moscow',
};

async function geocode(city) {
  const tries = [city];
  const alias = ALIAS[city];
  if (alias && alias !== city) tries.push(alias);
  let best = null;
  for (const q of tries) {
    try {
      const g = await getJsonFast('https://geocoding-api.open-meteo.com/v1/search?name=' +
        encodeURIComponent(q) + '&count=8&language=zh&format=json', 7000, 2500);
      for (const r of ((g && g.results) || [])) {
        if (!best || (r.population || 0) > (best.population || 0)) best = r;
      }
      if (best && (best.population || 0) >= 1000000) break;   // 已经是大城市，别再换名
    } catch (e) { /* 试下一个名字 */ }
  }
  return best;
}

// 复用长连接：首次 DNS/TLS 后后续请求 0.3 秒级，也避开偶发的连接卡死
const KEEP_AGENT = new https.Agent({ keepAlive: true, keepAliveMsecs: 30000, maxSockets: 8 });

function getJsonOnce(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { agent: KEEP_AGENT, headers: { accept: 'application/json' } }, res => {
      let d = '';
      res.setEncoding('utf8');
      res.on('data', c => { d += c; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error('HTTP ' + res.statusCode));
        try { resolve(JSON.parse(d)); } catch (e) { reject(new Error('返回不是 JSON')); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('超时 ' + timeoutMs + 'ms')));
  });
}

// 默认 6 秒、失败再试一次：偶发的 12 秒卡死多半是连接层面的，重试一次就过
async function getJson(url, timeoutMs = 6000, retries = 1) {
  let last = null;
  for (let i = 0; i <= retries; i++) {
    try { return await getJsonOnce(url, timeoutMs); }
    catch (e) {
      last = e;
      if (i < retries) await new Promise(r => setTimeout(r, 300));
    }
  }
  throw last || new Error('请求失败');
}

// 对冲请求：一条连接 2.5 秒还没动静，就并发开第二条，谁先回用谁
// （国际线路偶尔会把单条连接卡到 10 秒，这个方法能把体感拉回 3~5 秒）
function getJsonFast(url, timeoutMs = 8000, hedgeMs = 2500) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let launched = 0;
    let lastErr = null;
    const finish = (fn, v) => { if (settled) return; settled = true; fn(v); };
    const launch = () => {
      if (settled || launched >= 2) return;
      launched++;
      getJsonOnce(url, timeoutMs).then(v => finish(resolve, v)).catch(e => {
        lastErr = e;
        if (!settled) launch();
      });
    };
    launch();
    const h = setTimeout(() => launch(), hedgeMs);
    if (h.unref) h.unref();
    const guard = setTimeout(() => finish(reject, lastErr || new Error('超时')), timeoutMs * 2 + 500);
    if (guard.unref) guard.unref();
  });
}

// ---------------- 日本：JMA ----------------
function readRegionOverride() {
  try {
    const ov = JSON.parse(fs.readFileSync(OVERRIDES, 'utf8'));
    const r = ov && ov['weather.region'];
    return r && typeof r === 'object' ? r : null;
  } catch (e) { return null; }
}

let JP_CACHE = null;
function jpPrefs() {
  if (JP_CACHE) return JP_CACHE;
  try { JP_CACHE = JSON.parse(fs.readFileSync(path.join(__dirname, 'region-jp.json'), 'utf8')).prefectures || []; }
  catch (e) { JP_CACHE = []; }
  return JP_CACHE;
}

function jmaSky(code) {
  const c = Number(code);
  if (!isFinite(c)) return '';
  if (c >= 400) return '雪';
  if (c >= 300) return '雨';
  if (c >= 200) return '多云';
  if (c >= 100) return '晴';
  return '';
}

/** 简体→日文汉字：用户可能输入「东京都新宿区」，数据里是「東京都新宿区」 */
function toTradJp(s) {
  const map = {
    '东': '東', '广': '広', '岛': '島', '滨': '浜', '冈': '岡', '泽': '沢', '边': '辺', '铁': '鉄',
    '爱': '愛', '长': '長', '贺': '賀', '宫': '宮', '儿': '児', '盐': '塩', '后': '後', '丰': '豊',
    '鸟': '鳥', '龙': '竜', '德': '徳', '总': '総', '涩': '渋', '叶': '葉', '陆': '陸', '岛': '島',
  };
  return String(s || '').replace(/[东广岛滨冈泽边铁爱长贺宫儿盐后丰鸟龙德总涩叶陆]/g, (c) => map[c] || c);
}

/** 日本气象厅预报：返回 { jma:true, city, area, updated, days[], temps[] } */
async function fetchJma(prefName) {
  const raw = String(prefName || '').trim();
  const name = toTradJp(raw);
  const list = jpPrefs();
  const p = list.find(x => name.startsWith(x.n))
    || list.find(x => x.n.startsWith(name.slice(0, 2)))
    || list.find(x => name.indexOf(x.n.slice(0, 2)) === 0);
  if (!p || !p.code) throw new Error('找不到日本都道府县：' + raw);
  const j = await getJsonFast('https://www.jma.go.jp/bosai/forecast/data/forecast/' + p.code + '.json', 7000, 2500);
  const r0 = (j && j[0]) || {};
  const ts = r0.timeSeries || [];
  const wArea = ((ts[0] || {}).areas || [])[0] || {};
  const pArea = ((ts[1] || {}).areas || [])[0] || {};
  const tArea = ((ts[2] || {}).areas || [])[0] || {};
  const codes = wArea.weatherCodes || [];
  const times = (ts[0] || {}).timeDefines || [];
  const pops = (pArea.pops || []).map(Number).filter(n => isFinite(n));
  const temps = (tArea.temps || []).map(Number).filter(n => isFinite(n));
  return {
    jma: true,
    city: raw + (raw.indexOf(p.n) === 0 ? '' : ''),
    area: (wArea.area && wArea.area.name) || p.n,
    office: r0.publishingOffice || '',
    updated: r0.reportDatetime || '',
    days: codes.slice(0, 3).map((c, i) => ({ at: times[i], sky: jmaSky(c), code: c })),
    pops,
    temps,
  };
}

const GEO_TTL = 24 * 3600 * 1000;   // 城市坐标基本不变
const WX_TTL = 10 * 60 * 1000;       // 天气 10 分钟内直接用缓存
const geoCache = new Map();
const wxCache = new Map();
const CACHE_FILE = path.join(ROOT, 'panel-data', 'weather-cache.json');

// 把缓存落到磁盘：重启后常用城市仍然瞬回
try {
  const j = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  for (const pair of (j.geo || [])) geoCache.set(pair[0], pair[1]);
  for (const pair of (j.wx || [])) wxCache.set(pair[0], pair[1]);
} catch (e) {}
let cacheSaveTimer = null;
function saveCacheSoon() {
  if (cacheSaveTimer) return;
  cacheSaveTimer = setTimeout(() => {
    cacheSaveTimer = null;
    try {
      fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
      const j = { geo: [...geoCache], wx: [...wxCache] };
      fs.writeFileSync(CACHE_FILE, JSON.stringify(j), 'utf8');
    } catch (e) {}
  }, 1500);
  if (cacheSaveTimer.unref) cacheSaveTimer.unref();
}

function cacheGet(map, key, ttl) {
  const c = map.get(key);
  if (c && Date.now() - c.at < ttl) return c.v;
  if (c) map.delete(key);
  return undefined;
}
function cacheSet(map, key, v) {
  map.set(key, { at: Date.now(), v });
  if (map.size > 200) map.delete(map.keys().next().value);
  saveCacheSoon();
}

async function fetchWeather(query, opts = {}) {
  const asked = extractCity(query);
  const city = opts.city || asked || readConfigCity() || '东京';
  const t0 = Date.now();
  const timings = {};

  // 日本：优先用 JMA（气象厅）官方预报，粒度到都道府县
  const rg = readRegionOverride();
  // 默认地区是日本，且用户没另问别的城市时，才用默认地区（区/市町村也能用）
  const useDefaultJp = !!(rg && rg.country === '日本' &&
    (!asked || asked === rg.label || asked === rg.third || asked === rg.second || asked === rg.top));
  if (useDefaultJp) {
    const label = rg.label || rg.top || rg.second || city;
    const jk = 'jma:' + label + '|' + (rg.top || '');
    const jc = cacheGet(wxCache, jk, WX_TTL);
    if (jc) { jc.timings = { cache: Date.now() - t0 }; return jc; }
    // JMA 预报只到都道府县：用户选的可能是区/市町村（如「世田谷区」），
    // 依次拿 区 → 市 → 都道府县 去试，命中的那条按所选地区名展示。
    const cands = [label, rg.second, rg.top].filter((v, i, a) => v && a.indexOf(v) === i);
    for (const cn of cands) {
      try {
        const jm = await fetchJma(cn);
        if (cn !== label) { jm.pref = jm.city; jm.city = label; }
        jm.timings = { jma: Date.now() - t0 };
        cacheSet(wxCache, jk, jm);
        return jm;
      } catch (e) { timings.jmaFail = Date.now() - t0; }
    }
  }

  const gk = 'geo:' + city;
  let hit = cacheGet(geoCache, gk, GEO_TTL);
  if (!hit) {
    hit = await geocode(city);
    if (hit) cacheSet(geoCache, gk, hit);
  }
  timings.geo = Date.now() - t0;
  if (!hit) {
    // Open-Meteo 不认日文地名时，用 JMA 再试一次（东京都新宿区 / 東京都新宿区 都行）
    try {
      const jm = await fetchJma(city);
      jm.timings = { jma: Date.now() - t0 };
      return jm;
    } catch (e2) { }
    throw new Error('找不到这个城市：' + city);
  }

  const lat = hit.latitude;
  const lon = hit.longitude;
  const tz = hit.timezone || 'Asia/Shanghai';
  const wk = 'wx:' + lat.toFixed(2) + ',' + lon.toFixed(2);
  const wc = cacheGet(wxCache, wk, WX_TTL);
  if (wc) { wc.timings = { cache: Date.now() - t0 }; return wc; }

  const fUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    '&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,' +
    'wind_direction_10m,pressure_msl,cloud_cover,precipitation' +
    '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,' +
    'sunrise,sunset,uv_index_max' +
    `&timezone=${encodeURIComponent(tz)}&forecast_days=3`;
  const aUrl = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
    `&current=pm2_5,pm10,european_aqi&timezone=${encodeURIComponent(tz)}`;

  const [f, a] = await Promise.all([
    getJsonFast(fUrl, 8000, 2500).catch(() => null),
    getJson(aUrl, 4000, 0).catch(() => null),   // 空气是附加信息，不拖住预报
  ]);
  if (!f) throw new Error('天气接口没返回');

  const cur = f.current || {};
  const d = f.daily || {};
  const day = (i) => ({
    date: (d.time || [])[i],
    max: (d.temperature_2m_max || [])[i],
    min: (d.temperature_2m_min || [])[i],
    pop: (d.precipitation_probability_max || [])[i],
    desc: desc((d.weather_code || [])[i]),
    sunrise: (d.sunrise || [])[i],
    sunset: (d.sunset || [])[i],
    uv: (d.uv_index_max || [])[i],
  });

  const air = (a && a.current) || {};
  const pm25 = air.pm2_5;

  const result = {
    city: hit.name + (hit.admin1 && hit.admin1 !== hit.name ? '（' + hit.admin1 + '）' : '') +
      (hit.country && hit.country !== '中国' ? '·' + hit.country : ''),
    now: {
      temp: cur.temperature_2m,
      feels: cur.apparent_temperature,
      humidity: cur.relative_humidity_2m,
      wind: cur.wind_speed_10m,
      windDir: cur.wind_direction_10m,
      pressure: cur.pressure_msl,
      cloud: cur.cloud_cover,
      rain: cur.precipitation,
      desc: desc(cur.weather_code),
      time: cur.time,
    },
    today: day(0),
    tomorrow: day(1),
    air: {
      pm25,
      pm10: air.pm10,
      aqi: air.european_aqi,
      level: pmLevel(pm25),
    },
    sources: ['Open-Meteo 天气预报', 'Open-Meteo 空气质量'],
  };
  result.timings = Object.assign(timings, { total: Date.now() - t0 });
  cacheSet(wxCache, wk, result);
  return result;
}

// 拼成给模型看的事实块：数字都来自接口
function formatForModel(w) {
  if (w && w.jma) {
    const days = (w.days || []).map((d, i) => {
      const label = i === 0 ? '今日' : (i === 1 ? '明日' : '明後日');
      const at = d.at ? '（' + String(d.at).slice(5, 10) + '）' : '';
      return label + at + ' ' + (d.sky || '—');
    });
    const t = w.temps || [];
    const tempTxt = t.length >= 2 ? '气温 ' + t[0] + '〜' + t[t.length - 1] + '℃' : '';
    const p = (w.pops || []).filter(n => isFinite(n));
    const popTxt = p.length ? '降水概率 ' + Math.max.apply(null, p) + '%' : '';
    return '【日本气象厅 JMA】\n地区：' + w.city + '（' + w.area + '）\n' + days.join('\n') +
      (tempTxt ? '\n' + tempTxt : '') + (popTxt ? '\n' + popTxt : '') +
      '\n更新时间：' + (w.updated || '—');
  }
  const m = w.tomorrow || {};
  const n = w.now || {};
  const hm = (iso) => {
    if (!iso) return '';
    const s = String(iso);
    const i = s.indexOf('T');
    return i > 0 ? s.slice(i + 1, i + 6) : s;
  };
  const lines = [
    `【天气 · ${w.city} · 数据时间 ${n.time || ''}】`,
    `【现在的实况】${n.desc}，气温 ${n.temp}°C（体感 ${n.feels}°C），相对湿度 ${n.humidity}%，` +
      `风 ${n.wind} km/h${n.windDir !== undefined ? '（' + windDirText(n.windDir) + '）' : ''}，` +
      `气压 ${n.pressure} hPa，云量 ${n.cloud}%，近一小时降水 ${n.rain} mm`,
  ];
  if (m && m.max !== undefined) {
    lines.push(`【明天（${m.date}）】${m.desc}，最高 ${m.max}°C / 最低 ${m.min}°C，降水概率 ${m.pop}%，` +
      `日出 ${hm(m.sunrise)} / 日落 ${hm(m.sunset)}，紫外线指数 ${m.uv}`);
  }
  if (w.air && w.air.pm25 !== undefined) {
    lines.push(`【空气质量】PM2.5 ${w.air.pm25} μg/m³，PM10 ${w.air.pm10} μg/m³，` +
      `AQI ${w.air.aqi}（按 PM2.5 判为「${w.air.level}」）`);
  } else {
    lines.push('【空气质量】本次没取到（数据暂缺，不要编数字）');
  }
  lines.push('数据来源：' + (w.sources || []).join('、'));
  return lines.join('\n');
}

function windDirText(deg) {
  const d = Number(deg);
  if (!isFinite(d)) return '';
  const dirs = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  return dirs[Math.round(((d % 360) + 360) % 360 / 45) % 8] + '风';
}

// 「建议」段：不交给模型写（模型时常整段漏掉，甚至只回一句），
// 按接口数据在本地生成，口吻照着若叶睦来——短、平、带省略号。
function adviceOf(w) {
  if (!w) return '';
  let max, min, pop, uv, pm, feels;
  if (w.jma) {
    const t = (w.temps || []).map(Number).filter(n => isFinite(n));
    if (t.length) { min = Math.min.apply(null, t); max = Math.max.apply(null, t); }
    const p = (w.pops || []).map(Number).filter(n => isFinite(n));
    if (p.length) pop = Math.max.apply(null, p);
  } else {
    const td = w.today || {};
    const nw = w.now || {};
    max = Number(td.max); min = Number(td.min); pop = Number(td.pop);
    uv = Number(td.uv); feels = Number(nw.feels);
    pm = w.air ? Number(w.air.pm25) : NaN;
  }

  const r0 = n => Math.round(Number(n));
  const bits = [];
  const t = isFinite(feels) ? feels : max;   // 体感优先
  const bigSwing = isFinite(max) && isFinite(min) && max - min >= 9 && min <= 18;   // 热天温差大也不用加衣服

  if (isFinite(t)) {
    let cloth;
    if (t >= 32) cloth = '穿短袖就好，别在太阳底下待太久';
    else if (t >= 27) cloth = '短袖就够，稍微有点热';
    else if (t >= 22) cloth = '长袖刚好，不用加外套';
    else if (t >= 16) cloth = '薄外套或者长袖，穿哪件都行';
    else if (t >= 9) cloth = '外套要穿，里面再加一件薄的最稳';
    else cloth = '厚外套一定要穿，围巾也带上';
    const head = (isFinite(feels) && isFinite(max) && Math.abs(feels - max) >= 2)
      ? `现在体感${r0(feels)}度，白天最高${r0(max)}度`
      : (isFinite(max) && isFinite(min) ? `今天${r0(min)}到${r0(max)}度` : '');
    bits.push((head ? head + '，' : '') + cloth);
  }
  if (bigSwing) bits.push(`早晚差了${r0(max - min)}度，包里多放一件衣服比较稳妥`);
  if (isFinite(pop)) {
    if (pop >= 60) bits.push(`今天降水概率${r0(pop)}%，伞一定要带，别赌`);
    else if (pop >= 30) bits.push(`今天降水概率${r0(pop)}%，带把折叠伞不占地方`);
    else bits.push(`今天降水概率${r0(pop)}%，可以不用带伞`);
  }
  if (isFinite(pm) && pm >= 115) bits.push(`空气不太好，PM2.5 到${r0(pm)}了，少在外面待`);
  if (isFinite(uv) && uv >= 7) bits.push(`紫外线指数${r0(uv)}，晒得很，记得防晒`);

  if (!bits.length) return '建议：……没什么特别的，正常出门就好。';

  // 关心的话：按天气选一句，小睦式的不直说
  let care;
  if (isFinite(pop) && pop >= 60) care = '……淋湿了记得擦干，别感冒。';
  else if (isFinite(t) && t <= 9) care = '……手别冻着，冷了就早点回来。';
  else if (isFinite(t) && t >= 32) care = '……别在外面晒太久，会中暑的。';
  else if (isFinite(pm) && pm >= 115) care = '……口罩别忘了。';
  else care = '……路上小心。';

  const tails = ['……嗯，我是不是说太多了。', '……别嫌我啰嗦。', '……大概就这样。'];
  const tail = tails[Math.floor(Math.random() * tails.length)];
  return '建议：' + bits.join('。') + '。' + care + tail;
}

// ---------------- 天气图卡（ffmpeg drawtext，无需额外依赖） ----------------
const CARD_DIR = path.join(ROOT, 'tmp', 'weather-card');

function wrapText(s, maxChars) {
  const out = [];
  for (const para of String(s || '').split('\n')) {
    let cur = '';
    for (const ch of para) {
      cur += ch;
      if (cur.length >= maxChars) { out.push(cur); cur = ''; }
    }
    if (cur) out.push(cur);
  }
  return out.join('\n');
}

async function renderCard(w, advice) {
  if (!w) return null;
  fs.mkdirSync(CARD_DIR, { recursive: true });
  const fontDst = path.join(CARD_DIR, 'font.ttf');
  if (!fs.existsSync(fontDst)) {
    const cands = ['C:/Windows/Fonts/simhei.ttf', 'C:/Windows/Fonts/msyh.ttc'];
    const src = cands.find(p => { try { return fs.existsSync(p); } catch (e) { return false; } });
    if (!src) return null;
    fs.copyFileSync(src, fontDst);
  }

  const lines = [];
  if (w.jma) {
    const t = (w.temps || []).map(Number).filter(n => isFinite(n));
    lines.push({ t: w.city, size: 50, color: '0xF8FAFC', y: 90 });
    lines.push({
      t: '今日 ' + ((w.days && w.days[0] && w.days[0].sky) || '—') +
        (t.length ? ' · 气温 ' + Math.min.apply(null, t) + '~' + Math.max.apply(null, t) + '℃' : ''),
      size: 34, color: '0xCBD5E1', y: 190,
    });
  } else {
    const n = w.now || {};
    const tm = w.tomorrow || {};
    lines.push({ t: w.city, size: 50, color: '0xF8FAFC', y: 90 });
    lines.push({
      t: (n.desc || '—') + ' · ' + (n.temp !== undefined ? n.temp + '℃' : '—') +
        '（体感 ' + (n.feels !== undefined ? n.feels + '℃' : '—') + '）',
      size: 34, color: '0xCBD5E1', y: 190,
    });
    lines.push({
      t: '明天 ' + (tm.desc || '—') + ' · ' + (tm.min !== undefined ? tm.min : '—') + '到' +
        (tm.max !== undefined ? tm.max : '—') + '℃ · 降水 ' + (tm.pop !== undefined ? tm.pop : '—') + '%',
      size: 28, color: '0x94A3B8', y: 262,
    });
  }
  lines.push({ t: wrapText(String(advice || '').replace(/^建议[:：]\s*/, ''), 19), size: 30, color: '0xE2E8F0', y: 372 });
  lines.push({ t: w.jma ? '来源：日本气象厅 JMA' : '来源：Open-Meteo', size: 22, color: '0x64748B', y: 1000 });

  const filters = [];
  lines.forEach((ln, i) => {
    const name = 'l' + i + '.txt';
    fs.writeFileSync(path.join(CARD_DIR, name), ln.t, 'utf8');
    filters.push('drawtext=fontfile=font.ttf:textfile=' + name +
      ':fontcolor=' + ln.color + ':fontsize=' + ln.size + ':x=64:y=' + ln.y + ':expansion=none');
  });

  // 只留最近 20 张
  try {
    const olds = fs.readdirSync(CARD_DIR).filter(f => /^card-.*\.png$/.test(f)).sort();
    for (const f of olds.slice(0, Math.max(0, olds.length - 20))) {
      try { fs.unlinkSync(path.join(CARD_DIR, f)); } catch (e) {}
    }
  } catch (e) {}

  const out = path.join(CARD_DIR, 'card-' + Date.now() + '.png');
  const ff = path.join(ROOT, 'tools', 'ffmpeg', 'ffmpeg.exe');
  await new Promise((resolve, reject) => {
    execFile(ff, ['-y', '-f', 'lavfi', '-i', 'color=c=0x0F172A:s=720x1100',
      '-vf', filters.join(','), '-frames:v', '1', '-update', '1', out],
      { cwd: CARD_DIR, timeout: 15000 }, (err) => err ? reject(err) : resolve());
  });
  return out;
}

// 是否在问天气（用于把搜索切到天气接口）
function isWeatherQuery(q) {
  const s = String(q || '');
  if (!/(天气|气温|温度|空气质量|空气指数|下雨|带伞|冷不冷|热不热|穿什么|台风|降雪|雾霾)/.test(s)) return false;
  return s.length <= 40;
}

module.exports = { fetchWeather, formatForModel, isWeatherQuery, extractCity, pmLevel, desc, fetchJma, adviceOf, renderCard };
