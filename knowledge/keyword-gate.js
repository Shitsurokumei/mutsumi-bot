// 群聊关键词门槛
// 规则：
//   多字词 —— 文本里出现即命中
//   单字词 —— 只在「独立出现」时算命中（开头，或前后都是标点/空格），
//              避免「和睦相处」「前面有个灯」这类误触发
const PUNCT = /[\s，。！？、；：,.!?;:~～…—·"'“”‘’()（）\[\]【】《》<>]/;

function parseKeywords(raw) {
  if (!raw) return [];
  return String(raw)
    .split(/[,，;；|\n]/)
    .map(s => s.trim())
    .filter(Boolean);
}

function isPunct(ch) {
  return !ch || PUNCT.test(ch);
}

/** 返回命中的关键词（多个命中时取最长的），没命中返回 '' */
function matchKeyword(text, list) {
  const t = String(text || '');
  if (!t || !Array.isArray(list) || !list.length) return '';
  const lower = t.toLowerCase();
  let best = '';
  for (const raw of list) {
    const kw = String(raw || '').trim();
    if (!kw) continue;
    const k = kw.toLowerCase();
    if ([...kw].length === 1) {
      let idx = -1;
      for (let i = 0; i < t.length; i++) {
        if (lower[i] === k) { idx = i; break; }
      }
      if (idx < 0) continue;
      const before = idx === 0 ? '' : t[idx - 1];
      const after = t[idx + 1] || '';
      const ok = idx === 0 ? isPunct(after) : (isPunct(before) && isPunct(after));
      if (ok && kw.length > best.length) best = kw;
    } else if (lower.includes(k)) {
      if (kw.length > best.length) best = kw;
    }
  }
  return best;
}

module.exports = { parseKeywords, matchKeyword };
