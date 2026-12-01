'use strict';
/**
 * 群内多机器人协作：判断是不是「指令」，以及在别人已经回了的时候退让
 *
 * 设计（只针对指令，不管闲聊）：
 *   1. 收到指令 → 先等一小段随机抖动（本机 0~jitterMs）
 *   2. 窗口内看到对端机器人发过言 → 让（不执行）
 *   3. 让了以后等 takeoverMs：对端始终没回 → 接管执行（防止两边都不说话）
 *   4. 闲聊 / 关键词接话不仲裁，两台各说各的
 */

const DEFAULT_CFG = {
  enabled: false,
  peers: [],          // 对端机器人 QQ 号
  jitterMs: 120,      // 本机抖动上限（另一台应配成 200~320）
  windowMs: 2000,     // 观察窗口
  takeoverMs: 2500,   // 退让后等多久接管
};

// 指令词：句首 0~4 字内出现，且整句不太长
const CMD_WORDS = [
  '点歌', '发歌', '听歌', '唱歌', '音乐', '歌曲', '来一首', '放一首',
  '发图', '来张', '来张图', '发张', '搜图', '换一批', '九宫格',
  '天气', '气温', '下雨', '空气质量',
  '提醒', '闹钟', '备忘',
  '搜一下', '搜索', '查一下', '查查', '翻译',
  '画一', '画张', '生成图', '生图',
  '看图', '识图', '听听',
  '/reset', '/model', '/help',
];

// 这些开头多半是在“描述”而不是下指令
const DESCRIBE_PREFIX = ['我', '他', '她', '你', '刚才', '昨天', '上次', '之前', '那个', '这个', '他说', '她说'];

/** 是不是指令（保守：宁可漏判，不要误判） */
function isCommand(text) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (raw.length > 30) return false;                 // 长句是聊天
  if (/^[/#]/.test(raw)) return true;                // 显式前缀
  const head = raw.slice(0, 6);
  for (const w of CMD_WORDS) {
    const i = head.indexOf(w);
    if (i < 0) continue;
    if (i > 4) continue;
    // 「我刚才点歌了」这类描述，不认
    let described = false;
    for (const p of DESCRIBE_PREFIX) {
      if (raw.startsWith(p) && raw.indexOf(w) > p.length) described = true;
    }
    if (!described) return true;
  }
  return false;
}

function createCollab(opts) {
  const cfg = Object.assign({}, DEFAULT_CFG, opts && opts.cfg);
  const log = (opts && opts.log) || function () {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // groupId -> [{ qq, at, self }]，只留最近 60 条
  const recent = new Map();

  function note(groupId, qq, isSelf, at) {
    if (!groupId) return;
    const key = String(groupId);
    const list = recent.get(key) || [];
    list.push({ qq: String(qq || ''), at: at || Date.now(), self: !!isSelf });
    if (list.length > 60) list.splice(0, list.length - 60);
    recent.set(key, list);
  }

  /** 自上次以来，对端机器人有没有发过言 */
  function peerSpokeSince(groupId, since) {
    const list = recent.get(String(groupId)) || [];
    const peers = new Set((cfg.peers || []).map(String));
    if (!peers.size) return false;
    return list.some((m) => !m.self && peers.has(m.qq) && m.at >= since);
  }

  function lastPeerAt(groupId) {
    const list = recent.get(String(groupId)) || [];
    const peers = new Set((cfg.peers || []).map(String));
    let t = 0;
    for (const m of list) if (!m.self && peers.has(m.qq)) t = Math.max(t, m.at);
    return t;
  }

  /**
   * 指令闸门：返回 'go' 表示本机执行，'yield' 表示让给对方
   * since = 收到这条指令的时间
   */
  async function gate(groupId, since) {
    if (!cfg.enabled || !(cfg.peers || []).length) return 'go';

    // 1) 抖动：两台错开，避免同时判定
    const jitter = Math.floor(Math.random() * Math.max(1, cfg.jitterMs));
    if (jitter > 0) await sleep(jitter);

    // 2) 抖动期间对方已经回了 → 观察接管窗口
    if (peerSpokeSince(groupId, since)) {
      const before = lastPeerAt(groupId);
      await sleep(Math.max(200, cfg.takeoverMs));
      if (lastPeerAt(groupId) > before || peerSpokeSince(groupId, since)) {
        log('仲裁：对端已回应，本机退让（群 ' + groupId + '）');
        return 'yield';
      }
      log('仲裁：对端没动静，本机接管（群 ' + groupId + '）');
      return 'go';
    }
    return 'go';
  }

  return {
    cfg,
    isCommand,
    note,
    gate,
    peerSpokeSince,
    lastPeerAt,
    setCfg(next) { Object.assign(cfg, next || {}); },
  };
}

module.exports = { createCollab, isCommand, DEFAULT_CFG };

// ---------------- 自测：node knowledge/collab.js ----------------
if (require.main === module) {
  const assert = require('assert');
  const logs = [];
  const c = createCollab({ cfg: { enabled: true, peers: ['200'], jitterMs: 120, takeoverMs: 300 }, log: (s) => logs.push(s) });

  // 指令判定
  assert.strictEqual(isCommand('点歌 春日影'), true);
  assert.strictEqual(isCommand('#音乐 mygo'), true);
  assert.strictEqual(isCommand('/reset'), true);
  assert.strictEqual(isCommand('我刚才点歌了'), false, '描述句不算指令');
  assert.strictEqual(isCommand('今天天气不错，我们出去走走吧走走走走走走走走走走走走走走走走走'), false, '长句不算');
  assert.strictEqual(isCommand('她说明天天气很好'), false);

  // 对端先说话 → 退让
  (async () => {
    const gid = '999';
    const t0 = Date.now();
    c.note(gid, '200', false, Date.now());
    const r1 = await c.gate(gid, t0);
    assert.strictEqual(r1, 'yield');

    // 对端不说话 → 本机直接执行
    const gid2 = '1000';
    const r2 = await c.gate(gid2, Date.now());
    assert.strictEqual(r2, 'go');

    // 没配对端 → 永远 go
    const c2 = createCollab({ cfg: { enabled: false, peers: [] } });
    assert.strictEqual(await c2.gate('1', Date.now()), 'go');

    console.log('全部通过', logs.length ? ('| 日志: ' + logs.join(' ; ')) : '');
  })().catch((e) => { console.error('失败:', e.message); process.exit(1); });
}
