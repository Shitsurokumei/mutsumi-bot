#!/usr/bin/env node
// GitHub 推送 / 建 Release / 上传附件 脚本（不依赖 gh CLI）
// 用法：
//   node tools/gh-release.js push
//   node tools/gh-release.js release <tag> <标题> <说明文件.md|-> [附件或目录...]
//   node tools/gh-release.js list
// Token 读取顺序：环境变量 GITHUB_TOKEN → 仓库内 panel-data/github-token.txt（已 gitignore）
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OWNER = 'Shitsurokumei';
const REPO = 'mutsumi-bot';
const API_HOST = 'api.github.com';
const UPLOAD_HOST = 'uploads.github.com';

function token() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  const f = path.join(ROOT, 'panel-data', 'github-token.txt');
  if (fs.existsSync(f)) {
    const t = fs.readFileSync(f, 'utf8').trim();
    if (t) return t;
  }
  throw new Error('没有 GitHub Token：请设置环境变量 GITHUB_TOKEN，或把 token 写到 panel-data/github-token.txt');
}

function api(method, p, body, binary) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const req = https.request({
      host: API_HOST,
      path: p,
      method,
      headers: {
        'User-Agent': 'mutsumi-release-script',
        'Authorization': 'Bearer ' + token(),
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
      },
      timeout: 60000,
    }, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) { /* ignore */ }
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(json);
        else {
          const err = new Error(`GitHub API ${method} ${p} -> ${res.statusCode} ${text.slice(0, 300)}`);
          err.status = res.statusCode;
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('API 超时')); });
    if (data) req.write(data);
    req.end();
  });
}

function uploadAsset(release, file) {
  const name = path.basename(file);
  const stat = fs.statSync(file);
  return new Promise((resolve, reject) => {
    const opts = {
      host: UPLOAD_HOST,
      path: `/repos/${OWNER}/${REPO}/releases/${release.id}/assets?name=${encodeURIComponent(name)}`,
      method: 'POST',
      headers: {
        'User-Agent': 'mutsumi-release-script',
        'Authorization': 'Bearer ' + token(),
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/octet-stream',
        'Content-Length': stat.size,
      },
      timeout: 30 * 60 * 1000,
    };
    const req = https.request(opts, (res) => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(JSON.parse(text));
        else {
          const err = new Error(`上传 ${name} 失败 -> ${res.statusCode} ${text.slice(0, 300)}`);
          err.status = res.statusCode;
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('上传超时: ' + name)); });
    const rs = fs.createReadStream(file);
    rs.on('error', reject);
    rs.pipe(req);
  });
}

function log(s) { console.log(s); }

function collectAssets(args) {
  const out = [];
  for (const a of args) {
    const p = path.resolve(process.cwd(), a);
    if (!fs.existsSync(p)) { log('跳过（不存在）: ' + a); continue; }
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(p)) out.push(path.join(p, f));
    } else out.push(p);
  }
  return out;
}

async function cmdPush() {
  const head = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const b64 = Buffer.from('x-access-token:' + token(), 'utf8').toString('base64');
  log(`推送到 ${OWNER}/${REPO} 分支 ${head} ...`);
  const out = execFileSync('git', ['-c', 'credential.helper=', '-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${b64}`, 'push', 'origin', head], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  log(out.trim());
  log('推送完成。');
}

async function cmdRelease(tag, title, notesArg, assetArgs) {
  if (!tag || !title) throw new Error('用法: release <tag> <标题> <说明文件.md|-> [附件...]');
  let notes = '';
  if (notesArg && notesArg !== '-') {
    const nf = path.resolve(process.cwd(), notesArg);
    if (fs.existsSync(nf)) notes = fs.readFileSync(nf, 'utf8');
    else notes = notesArg; // 直接当说明文字
  }
  let rel;
  try {
    rel = await api('GET', `/repos/${OWNER}/${REPO}/releases/tags/${encodeURIComponent(tag)}`);
    log(`Release 已存在: ${tag} (id=${rel.id})`);
  } catch (e) {
    if (e.status !== 404) throw e;
    rel = await api('POST', `/repos/${OWNER}/${REPO}/releases`, {
      tag_name: tag,
      name: title,
      body: notes,
      draft: false,
      prerelease: false,
    });
    log(`已创建 Release: ${tag} (id=${rel.id})`);
  }
  const existing = new Set((rel.assets || []).map(a => a.name));
  const assets = collectAssets(assetArgs || []);
  for (const f of assets) {
    const name = path.basename(f);
    if (existing.has(name)) { log(`已存在，跳过: ${name}`); continue; }
    const mb = (fs.statSync(f).size / 1048576).toFixed(2);
    log(`上传 ${name} (${mb} MB) ...`);
    const r = await uploadAsset(rel, f);
    log(`  完成: ${r.browser_download_url}`);
  }
  log(`发布完成: https://github.com/${OWNER}/${REPO}/releases/tag/${tag}`);
}

async function cmdList() {
  const rels = await api('GET', `/repos/${OWNER}/${REPO}/releases?per_page=20`);
  for (const r of rels) {
    log(`${r.tag_name}  ${r.name || ''}  assets=${(r.assets || []).map(a => a.name).join(', ')}`);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
(async () => {
  if (cmd === 'push') await cmdPush();
  else if (cmd === 'release') await cmdRelease(rest[0], rest[1], rest[2], rest.slice(3));
  else if (cmd === 'list') await cmdList();
  else {
    log('用法:');
    log('  node tools/gh-release.js push');
    log('  node tools/gh-release.js release <tag> <标题> <说明文件.md|-> [附件或目录...]');
    log('  node tools/gh-release.js list');
    process.exitCode = 1;
  }
})().catch(e => { console.error(e.message || e); process.exitCode = 1; });
