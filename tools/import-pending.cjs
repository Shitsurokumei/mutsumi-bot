/* 把 待判\ 里已改名（文件名开头是角色名）的图归位到 个人/合影 并重排序号 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LIB = 'Y:/QQ机器人/素材库';
const DRY = process.argv.includes('--dry');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const SRC = new Set(['新邦开服', '新邦活动', '哭泣少女乐队']);   // 这些前缀=还没判

const man = readJson(path.join(LIB, 'manifest.json'));
const byFile = new Map(man.files.map((e) => [e.file, e]));

const todo = [];
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!/\.(jpg|jpeg|png|webp)$/i.test(e.name)) continue;
    const rel = path.relative(LIB, p).replace(/\\/g, '/');
    const base = path.basename(e.name, path.extname(e.name));
    const char = base.split('_')[0];
    if (SRC.has(char) || !char) continue;          // 没改名，跳过
    const old = byFile.get(rel);
    todo.push({ rel, abs: p, char, people: old ? (old.people || 1) : 1, swim: base.includes('_泳装') });
  }
}
walk(path.join(LIB, '待判'));

const plan = todo.map((t) => {
  const folder = t.people >= 2 ? '合影' : '个人';
  return t.char + '  ' + folder + '  ' + path.basename(t.abs) + '   (人数 ' + t.people + ')';
});
fs.writeFileSync('import-plan.txt', todo.length ? todo.length + ' 张待归位\n' + plan.join('\n') : '没有已改名的图', 'utf8');
if (DRY || !todo.length) return;

// 先挪进临时目录，避免撞名
const TMP = path.join(LIB, '_tmp_imp');
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
todo.forEach((t, i) => {
  t.tmp = path.join(TMP, String(i).padStart(4, '0') + path.extname(t.abs).toLowerCase());
  fs.renameSync(t.abs, t.tmp);
  const e = byFile.get(t.rel);
  if (e) { e.folder = t.people >= 2 ? '合影' : '个人'; e.char = t.char; byFile.delete(t.rel); byFile.set('tmp_' + i, e); e._t = t.tmp; e._ext = path.extname(t.abs).toLowerCase(); }
});

// 清理 待判 里的空目录
function prune(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { const p = path.join(dir, e.name); prune(p); try { fs.rmdirSync(p); } catch (err) {} }
  }
}
prune(path.join(LIB, '待判'));

// 重排所有文件（按角色/个人合影/泳装编号）
const all = [...byFile.values()].filter((e) => e.file && !String(e.file).startsWith('tmp_'));
const moved = [...byFile.values()].filter((e) => e._t);
const entries = all.concat(moved);
entries.sort((a, b) => String(a.file).localeCompare(String(b.file), 'zh'));
const counter = {};
for (const e of entries) {
  if (e._t) {
    const key = e.char + '|' + e.folder + '|' + (e.swimsuit ? 1 : 0);
    counter[key] = (counter[key] || 0) + 1;
    const name = e.char + (e.swimsuit ? '_泳装' : '') + (e.folder === '合影' ? '_合影' : '') + '_' + String(counter[key]).padStart(2, '0') + e._ext;
    const dst = path.join(LIB, e.folder, name);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(e._t, dst);
    e.file = e.folder + '/' + name;
    delete e._t; delete e._ext;
  }
}
fs.rmSync(TMP, { recursive: true, force: true });

man.files = entries.filter((e) => fs.existsSync(path.join(LIB, e.file.replace(/\//g, '\\'))));
man.files.sort((a, b) => a.file.localeCompare(b.file, 'zh'));
man.count = man.files.length;
const cnt = (f) => man.files.filter((e) => e.folder === f).length;
man.stat = { 个人: cnt('个人'), 合影: cnt('合影'), 待判: cnt('待判'), 泳装: man.files.filter((e) => e.swimsuit).length };
man.updated = new Date().toISOString();
fs.writeFileSync(path.join(LIB, 'manifest.json'), JSON.stringify(man, null, 1), 'utf8');

const chars = [...new Set(man.files.map((e) => e.char))].sort((a, b) => a.localeCompare(b, 'zh'));
let md = '# 图库索引\n\n共 ' + man.count + ' 张：个人 ' + man.stat.个人 + '、合影 ' + man.stat.合影 +
  '、待判 ' + man.stat.待判 + '；泳装 ' + man.stat.泳装 + ' 张。\n\n';
for (const c of chars) {
  const rows = man.files.filter((e) => e.char === c);
  md += '## ' + c + '（' + rows.length + '）\n\n- 个人 ' + rows.filter((r) => r.folder === '个人').length +
    '，合影 ' + rows.filter((r) => r.folder === '合影').length + '，待判 ' + rows.filter((r) => r.folder === '待判').length +
    '，泳装 ' + rows.filter((r) => r.swimsuit).length + '\n\n';
}
fs.writeFileSync(path.join(LIB, '索引.md'), md, 'utf8');

const idx = {};
for (const e of man.files) idx[crypto.createHash('sha1').update(fs.readFileSync(path.join(LIB, e.file.replace(/\//g, '\\')))).digest('hex')] = e.file;
fs.writeFileSync(path.join(LIB, '_sha1-index.json'), JSON.stringify(idx), 'utf8');
fs.writeFileSync('import-report.txt', '归位 ' + moved.length + ' 张\n个人 ' + man.stat.个人 + ' 合影 ' + man.stat.合影 + ' 待判 ' + man.stat.待判, 'utf8');
