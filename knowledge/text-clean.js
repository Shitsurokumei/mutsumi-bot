// 你本人的称呼（main-name.txt）：本人是男性，句子里出现这个称呼时不能把「他」改成「她」
const fsX = require('fs');
const pathX = require('path');
let MAIN_NAME = '';
try { MAIN_NAME = fsX.readFileSync(pathX.join(__dirname, '..', 'main-name.txt'), 'utf8').trim(); } catch (e) {}
// 输出清洗：剔除模型的自评、元说明、格式泄漏
// ---------------- 输出清洗 ----------------
// 模型偶尔会在回复末尾自评（“这样如何？保持了清冷的语气…”），
// 提示词只能压低概率，这里做确定性剔除。
const META_PATTERNS = [
  /^(这样|这么|如此)\s*(如何|行吗|可以吗|够吗|好吧|是否)/,
  /(保持|符合|遵循|按照)了?[^。！？!?\n]{0,14}(语气|风格|设定|要求|人设|角色|格式)/,
  /(加入|添加|增加|配上|穿插)了?[^。！？!?\n]{0,10}(动作|表情|神态|细节|描写|引号)/,
  /(希望|但愿)[^。！？!?\n]{0,8}(回答|回复|表现|满意|符合)/,
  /^如果(你)?(还有|有其他|想要|需要)[^。！？!?\n]{0,10}(问题|需要|问|说)/,
  /^需要我(再|继续|为你)[^。！？!?\n]{0,10}(吗|？|\?)/,
  /^(注|备注|说明|提示|ps|PS)\s*[:：]/,
  /^(以上|总之|总结一下)[，,。]?$/,
  /^好的[，,]\s*.{0,30}(我将|我会|我以|接下来我)/,
  /我(将|会|要)以.{0,12}(身份|角色)/,
  /^(以下是|下面是|我来介绍|先来介绍)/,
  /结合.{0,12}(话题|设定|记忆).{0,8}(回应|回答)/,
];

function isMetaSentence(s) {
  const t = String(s || '').trim();
  if (!t) return false;
  return META_PATTERNS.some(re => re.test(t));
}

function sanitize(text) {
  if (!text) return '';
  let t = String(text);
  // 去掉 markdown 强调与标题符号
  t = t.replace(/\*\*([^*]+)\*\*/g, '$1');
  t = t.replace(/^#{1,6}\s*/gm, '');

  // 去掉括号内的“动作：”“神态：”前缀
  t = t.replace(/[（(]\s*(动作|神态|表情|心理|内心)\s*[:：]\s*/g, '（');

  const paras = t.split(/\r?\n/);
  const kept = [];
  for (const p of paras) {
    if (!p.trim()) { kept.push(''); continue; }
    // 按句切分（保留句尾标点）
    const parts = p.split(/(?<=[。！？!?；;])/).filter(x => x !== '');
    const rest = parts.filter(s => !isMetaSentence(s));
    const joined = rest.join('').trim();
    if (joined) kept.push(joined);
  }

  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}


// ---------------- 格式层兜底：polish ----------------
// 实测 glm4:9b（mutsumi-9b）事实题比 14B 准，但格式崩：
//   ① 整条单段　② 动作括号连续堆在句首　③ 爱加引号　④ 被要求 JSON 就真吐 JSON
// 这些是确定性的格式问题，用规则兜住，比让模型自觉靠谱得多。

const CODE_BLOCK_RE = /```[\s\S]*?```/g;
const JSONISH_RE = /^\s*[{[]|[\u4e00-\u9fa5A-Za-z_]{1,12}"\s*:/;

function looksLikeCode(t) {
  return /```/.test(t) || JSONISH_RE.test(t);
}

// 去掉成对引号，保留词内的撇号（Poppin'Party）
function stripQuotes(t) {
  return t
    .replace(/「([^「」\n]{1,300})」/g, '$1')
    .replace(/“([^“”\n]{1,300})”/g, '$1')
    .replace(/"([^"\n]{1,300})"/g, '$1')
    .replace(/‘([^‘’\n]{1,300})’/g, '$1');
}

// 相邻完全相同的括号动作合并：（抿了下嘴）（抿了下嘴）→（抿了下嘴）
function squeezeActions(t) {
  // ① 合并完全重复的相邻动作
  let s = t.replace(/([（(][^）)\n]{1,20}[）)])\s*\1/g, '$1');
  // ② 段首连续多个动作（不论是否重复）只保留第一个：模型爱把动作堆在句首
  s = s.replace(/(^|\n\n?)(?:[ \t\u3000]*[（(][^）)\n]{1,20}[）)])+/gm, (m, lead) => {
    const first = m.match(/[（(][^）)\n]{1,20}[）)]/);
    return lead + (first ? first[0] : '');
  });
  return s;
}

// 一段太长的回复按句子切成 2~3 段，段间空行
function splitParagraphs(t) {
  const blocks = String(t).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean);
  if (blocks.length >= 2) return blocks.join('\n\n');
  const one = blocks[0] || '';
  if (one.length <= 55) return one;
  const sents = one.split(/(?<=[。！？…])/).map(s => s.trim()).filter(Boolean);
  if (sents.length < 2) return one;
  const n = one.length > 130 ? 3 : 2;
  const per = Math.ceil(sents.length / n);
  const out = [];
  for (let i = 0; i < sents.length; i += per) out.push(sents.slice(i, i + per).join(''));
  return out.join('\n\n');
}

// 删掉相邻完全相同的句子（小模型偶尔把同一句写两遍）
function dedupeSentences(t) {
  const parts = String(t).split(/(?<=[。！？…])/);
  const out = [];
  for (const p of parts) {
    const s = p.trim();
    if (!s) continue;
    if (out.length && out[out.length - 1].trim() === s) continue;
    out.push(p);
  }
  return out.join('');
}

// 女性角色名单：句子里出现她们时，把「他」改成「她」（你本人是男性，不能全局替换）
const FEMALE_NAMES = [
  '祥子', '丰川祥子', '初华', '三角初华', '海铃', '八幡海铃', '若麦', '喵梦',
  '乐奈', '真白', '仓田真白', '亚子', '宇田川亚子', '弦卷心', '琴吹紬', '紬',
  '香澄', '明日香', '六花', '六花', '纱夜', '日菜', '千圣', '灯', '爱音', '智',
  '虹夏', '喜多', '郁代', '凉', '波奇', '后藤一里', '露帕', 'RUPA',
];

function fixGender(t, ctx = '') {
  const ctxFemale = FEMALE_NAMES.some(n => String(ctx).includes(n));
  return String(t).split(/(?<=[。！？…\n])/).map(sent => {
    if (!sent.includes('他')) return sent;
    if (MAIN_NAME && sent.includes(MAIN_NAME)) return sent;   // 你本人是男性，不动
    if (ctxFemale || FEMALE_NAMES.some(n => sent.includes(n))) return sent.replace(/(?<![吉其])他/g, '她');
    return sent;
  }).join('');
}

// 列表序号、角色称谓缩写（Key/Gt/Ba…）——模型把资料原样拄出来了
function stripListAndLabels(t) {
  let s = String(t).replace(/^\s*\d+\s*[.、)]\s*/gm, '');
  s = s.replace(/^\s*[-*·]\s+/gm, '');
  s = s.replace(/\s*\b(Vo|Gt|Ba|Dr|Key|Vn|DJ)\b\s*/g, ' ');
  s = s.replace(/\s+([，。！？、])/g, '$1');
  return s.replace(/[ \t]{2,}/g, ' ').trim();
}

// 结尾只剩一个动作段的，直接删掉（模型爱拿动作尾巴当结尾）
function dropTrailingActionOnly(t) {
  const blocks = String(t).split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  if (blocks.length <= 1) return String(t).trim();
  const actionOnly = (b) => /^[（(][^）)\n]{1,30}[）)]$/.test(b);
  while (blocks.length > 1 && actionOnly(blocks[blocks.length - 1])) blocks.pop();
  return blocks.join('\n\n');
}

// 小模型会写错的名字（保持短、只收实际见过的）
const NAME_FIX = [
  [/冰老塚/g, '海老塚'],
  [/海老冢/g, '海老塚'],
  [/若叶陸/g, '若叶睦'],
  [/琴吹绌/g, '琴吹紬'],
  [/宇田川雅子/g, '宇田川亚子'],
  [/吉她手/g, '吉他手'],
  [/吉它手/g, '吉他手'],
];

function fixNames(t) {
  let s = t;
  for (const [re, to] of NAME_FIX) s = s.replace(re, to);
  return s;
}

// 段落层面的整形：去掉分隔线、把「只有动作的首段」并在下一段前面
function tidyBlocks(t) {
  let blocks = String(t).split(/\n\s*\n/).map(s => s.trim()).filter(Boolean);
  blocks = blocks.filter(b => !/^[-—_=*~·]{2,}$/.test(b));       // —— / --- / ***
  const actionOnly = (b) => /^[（(][^）)\n]{1,30}[）)]$/.test(b);
  if (blocks.length >= 2 && actionOnly(blocks[0])) {
    blocks[1] = blocks[0] + blocks[1];
    blocks.shift();
  }
  return blocks.join('\n\n');
}

// 小模型会把提示词原文抄进回复（实测：整段【冲突处理】或整段规则被原样吐出来）
// 遇到这些节标题就直接截断，只保留前面的台词
const LEAK_HEADS = [
  '【格式硬要求', '【冲突处理', '【称呼', '【对不同人的区别', '【指令消息', '【双人格设定',
  '【世界观与羁绊', '【性格', '【说话风格', '【情绪怎么表达', '【输出格式', '【彩蛋反应',
  '【长期记忆', '【参考资料', '【和这条消息最相关的记忆', '【你记得的事', '【在 QQ 上的注意事项',
  '【最后再强调', '【答复风格参考', '【不要在回复里评价自己', '【这次太短了', '[[AUTO_MEMORY',
  '【重要',
];

function cutLeakedPrompt(t) {
  let cut = t.length;
  for (const h of LEAK_HEADS) {
    const i = t.indexOf(h);
    if (i >= 0 && i < cut) cut = i;
  }
  return t.slice(0, cut).trim();
}

/**
 * 输出格式兜底。sanitize 之后再走一遍。
 * opts.fallback：整条都是代码/JSON 时用来替换的一句话
 */
function polish(text, opts = {}) {
  if (!text) return '';
  let t = String(text).trim();
  if (looksLikeCode(t)) return opts.fallback || '（别开视线）……这种东西，我不写。';
  t = t.replace(CODE_BLOCK_RE, '').trim();
  if (!t) return opts.fallback || '（别开视线）……这种东西，我不写。';
  t = cutLeakedPrompt(t);
  if (!t) return opts.fallback || '（别开视线）……这种东西，我不写。';
  t = stripQuotes(t);
  t = t.replace(/^(睦|若叶睦)\s*[:：]\s*/, '');
  t = t.replace(/[ \t]+/g, ' ');
  t = fixNames(t);
  t = fixGender(t, opts.context || '');
  t = stripListAndLabels(t);
  t = dedupeSentences(t);
  t = squeezeActions(t);
  t = tidyBlocks(t);
  t = dropTrailingActionOnly(t);
  t = splitParagraphs(t);
  return t.replace(/\n{3,}/g, '\n\n').trim();
}


// ---------------- 供 TTS 使用：去掉（动作）括号 ----------------
// 语音合成不该把「（抿了下嘴）」念出来，只保留台词。
function stripActions(t) {
  let s = String(t || '');
  s = s.replace(/[（(][^（）()\n]{1,40}[）)]/g, '');       // 中文/英文圆括号里的动作
  s = s.replace(/\[[^\[\]\n]{1,40}\]/g, '');              // 方括号
  s = s.replace(/【[^【】\n]{1,40}】/g, '');
  s = s.replace(/^\s*[-—*·]\s*/gm, '');
  s = s.replace(/[ \t]{2,}/g, ' ');
  s = s.replace(/\n{2,}/g, '\n').trim();
  return s;
}

module.exports = { sanitize, isMetaSentence, polish, looksLikeCode, splitParagraphs, fixGender, fixNames, dedupeSentences, stripListAndLabels, dropTrailingActionOnly, tidyBlocks, cutLeakedPrompt, stripActions };
