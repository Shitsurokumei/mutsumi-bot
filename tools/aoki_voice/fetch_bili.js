#!/usr/bin/env node
'use strict';
// 下载 B 站视频音频到本地（支持多 P），保存为 .m4a（原音频流，不重编码）
// 用法: node tools\aoki_voice\fetch_bili.js <bvid> [<bvid> ...] [--name 名称] [--out-dir 目录]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'tmp', 'aoki_voice', 'raw');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const FFPROBE = path.join(ROOT, 'tools', 'ffmpeg', 'ffprobe.exe');
let cookie = '';
async function initCookie() {
  const r = await fetch('https://www.bilibili.com/', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) });
  try { cookie = (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map(c => c.split(';')[0]).join('; '); } catch { }
}
async function api(url, timeout = 15000) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/', Cookie: cookie }, signal: AbortSignal.timeout(timeout) });
  return r.json();
}
function durOf(file) {
  try { return parseFloat(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim()) || 0; } catch { return 0; }
}
async function downloadOne(bvid, nameHint, outDir) {
  const view = (await api('https://api.bilibili.com/x/web-interface/view?bvid=' + bvid)).data;
  if (!view) throw new Error('view 失败');
  const title = view.title || bvid;
  const safe = String(nameHint || title).replace(/[\\/:*?"<>|【】\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || bvid;
  const pj = await api('https://api.bilibili.com/x/player/pagelist?bvid=' + bvid);
  const pages = (pj.data || []).filter(p => p.cid);
  fs.mkdirSync(outDir, { recursive: true });
  const results = [];
  for (let i = 0; i < pages.length; i++) {
    const pg = pages[i];
    const base = pages.length > 1 ? `${safe}_p${String(i + 1).padStart(2, '0')}` : safe;
    const outFile = path.join(outDir, base + '.m4a');
    if (fs.existsSync(outFile) && fs.statSync(outFile).size > 100 * 1024) {
      results.push({ bvid, part: i + 1, cid: pg.cid, file: outFile, sec: durOf(outFile), skipped: true });
      continue;
    }
    const uj = await api(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${pg.cid}&fnval=16&fourk=1`);
    const dash = uj.data && uj.data.dash;
    const audio = dash && (dash.audio || []).slice().sort((a, b) => b.bandwidth - a.bandwidth)[0];
    if (!audio) throw new Error('没有音频流 ' + bvid + ' p' + (i + 1));
    const ar = await fetch(audio.baseUrl || audio.base_url, { headers: { 'User-Agent': UA, Referer: 'https://www.bilibili.com/video/' + bvid, Cookie: cookie }, signal: AbortSignal.timeout(180000) });
    if (!ar.ok) throw new Error('音频 HTTP ' + ar.status);
    const buf = Buffer.from(await ar.arrayBuffer());
    if (buf.length < 100 * 1024) throw new Error('音频太小 ' + buf.length);
    fs.writeFileSync(outFile, buf);
    const sec = durOf(outFile);
    console.log(`OK ${bvid} p${i + 1}/${pages.length} ${pg.part || ''} ${Math.round(buf.length / 1024)}KB ${Math.round(sec)}s -> ${path.basename(outFile)}`);
    results.push({ bvid, part: i + 1, cid: pg.cid, file: outFile, sec, title: pg.part || title, bw: audio.bandwidth });
  }
  return results;
}
async function main() {
  const args = process.argv.slice(2);
  let nameHint = '', outDir = OUT;
  const bvids = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--name') nameHint = args[++i];
    else if (args[i] === '--out-dir') outDir = args[++i];
    else if (/^BV[0-9A-Za-z]+$/.test(args[i])) bvids.push(args[i]);
  }
  if (!bvids.length) { console.error('用法: node tools/aoki_voice/fetch_bili.js <bvid> [...] [--name 名称] [--out-dir 目录]'); process.exit(1); }
  await initCookie();
  const all = [];
  for (const bv of bvids) {
    try {
      const rs = await downloadOne(bv, nameHint, outDir);
      all.push(...rs);
      await new Promise(r => setTimeout(r, 1200));
    } catch (e) { console.error('FAIL', bv, e.message); }
  }
  const idx = path.join(outDir, '_downloads.json');
  let old = [];
  try { old = JSON.parse(fs.readFileSync(idx, 'utf8')); } catch { }
  const map = new Map(old.map(x => [x.file, x]));
  for (const r of all) map.set(r.file, r);
  fs.writeFileSync(idx, JSON.stringify(Array.from(map.values()), null, 1), 'utf8');
  console.log('DONE ' + all.length);
}
if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
module.exports = { downloadOne, initCookie };
