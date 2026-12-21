/* 睦子米 · Live2D 桌宠（Cubism 4/5 渲染 + 参数驱动动作）
 * 页面参数：
 *   ?model=model/model.model3.json   模型路径（相对 /pet/）
 *   ?upper=1                         上半身模式（默认 1）
 *   ?zoom=1.6                        额外缩放
 *   ?overlay=1                       透明悬浮模式（隐藏提示）
 */
(function () {
  'use strict';

  var q = new URLSearchParams(location.search);
  var MODEL_URL = q.get('model') || 'model/model.model3.json';
  var UPPER = q.get('upper') !== '0';
  var ZOOM = Number(q.get('zoom') || 1);
  // ↑↓ 调缩放、←→ 调垂直偏移；值存 localStorage，刷新不丢
  var UP_SCALE = Number(localStorage.getItem('pet_up_scale') || 0) || 3.0;
  var UP_OFFSET = Number(localStorage.getItem('pet_up_offset') || 0);
  var hud = null;
  function showHud() {
    if (!hud) {
      hud = document.createElement('div');
      hud.style.cssText = 'position:absolute;left:8px;top:8px;padding:6px 9px;border-radius:8px;background:rgba(27,34,48,.82);color:#fff;font:12px/1.4 Consolas,monospace;z-index:9';
      document.body.appendChild(hud);
    }
    if (q.get('hud') !== '1') { hud.style.display = 'none'; } else { hud.style.display = 'block'; }
    hud.textContent = 'scale=' + UP_SCALE.toFixed(2) + '  offset=' + UP_OFFSET.toFixed(2) + 'H';
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowUp') UP_SCALE = Math.min(4, UP_SCALE + 0.05);
    else if (e.key === 'ArrowDown') UP_SCALE = Math.max(1, UP_SCALE - 0.05);
    else if (e.key === 'ArrowLeft') UP_OFFSET = Math.max(-0.5, UP_OFFSET - 0.01);
    else if (e.key === 'ArrowRight') UP_OFFSET = Math.min(0.5, UP_OFFSET + 0.01);
    else return;
    e.preventDefault();
    localStorage.setItem('pet_up_scale', UP_SCALE.toFixed(2));
    localStorage.setItem('pet_up_offset', UP_OFFSET.toFixed(3));
    showHud();
    if (window.petRelayout) window.petRelayout();
  });
  var OVERLAY = q.get('overlay') === '1';
  if (OVERLAY) document.body.classList.add('overlay');

  var errBox = document.getElementById('err');
  function fail(msg) {
    console.error(msg);
    if (errBox) { errBox.style.display = 'block'; errBox.textContent = String(msg); }
  }
  window.addEventListener('error', function (e) { fail('JS 错误: ' + (e.message || e.type)); });

  var bubble = document.getElementById('bubble');
  var bubbleTimer = 0;
  function say(text, ms) {
    if (!bubble) return;
    bubble.textContent = text;
    bubble.classList.add('show');
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(function () { bubble.classList.remove('show'); }, ms || 2600);
  }
  window.petSay = say;
  // 轮询最新消息：收到 QQ 消息时用气泡提示
  var lastFeedTs = Date.now();
  setInterval(function () {
    fetch('/api/pet/feed').then(function (r) { return r.json(); }).then(function (j) {
      var f = j && j.feed;
      if (!f || !f.t || f.t <= lastFeedTs) return;
      lastFeedTs = f.t;
      say((f.from ? f.from + '：' : '') + f.text, 3200);
    }).catch(function () {});
  }, 3000);

  var LINES = [
    '……怎么了。',
    '（抬头看你）……有事？',
    '……我在。',
    '……别一直戳。',
    '（把吉他放下）……嗯。',
    '……今天也要练习。'
  ];

  function init() {
    if (!window.PIXI) return fail('pixi 没加载成功');
    if (!window.PIXI.live2d && !window.PIXI.live2d) return fail('Live2D 插件没加载成功');
    if (typeof Live2DCubismCore === 'undefined' && typeof window.Live2DCubismCore === 'undefined') return fail('Cubism Core 没加载成功');

    var stage = document.getElementById('stage');
    var w = stage.clientWidth || window.innerWidth;
    var h = stage.clientHeight || window.innerHeight;

    var app = new PIXI.Application({
      width: w, height: h,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(2, window.devicePixelRatio || 1),
      view: document.createElement('canvas')
    });
    stage.appendChild(app.view);

    PIXI.live2d.Live2DModel.from(MODEL_URL, { autoInteract: false }).then(function (model) {
      app.stage.addChild(model);
      app.stage.interactive = true;

      // 布局：默认“上半身”——放大并向下偏移，只露头到胸口
      function hideWatermark() {
        try {
          var d = model.internalModel.coreModel._model.drawables;
          for (var i = 0; i < d.count; i++) {
            if (i === 226 || i === 236 || i === 237) { d.opacities[i] = 0; continue; }
            var vp = d.vertexPositions[i];
            var minY = 1e9;
            for (var k = 1; k < vp.length; k += 2) {
              if (vp[k] >= -0.5 && vp[k] < minY) minY = vp[k];
            }
            if (minY > 0.86) d.opacities[i] = 0;   // 脚以下的文字/水印
          }
        } catch (e) {}
      }
      function visibleBounds() {
        var cm = model.internalModel.coreModel;
        var d = cm._model.drawables;
        var minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
        for (var i = 0; i < d.count; i++) {
          if (i === 226 || d.opacities[i] < 0.02) continue;   // 226 = 水印，不参与取景
          var vp = d.vertexPositions[i];
          for (var k = 0; k + 1 < vp.length; k += 2) {
            var x = vp[k], y = vp[k + 1];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
        return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
      }
      function layout() {
        var W = app.renderer.width / app.renderer.resolution;
        var H = app.renderer.height / app.renderer.resolution;
        var mh = model.internalModel.height || model.height || 1000;
        var mw = model.internalModel.width || model.width || 1000;
        var scale = UPPER ? (H * UP_SCALE / mh) : (H * 0.92 / mh);
        scale *= ZOOM;
        model.scale.set(scale);
        model.anchor.set(0.5, UPPER ? 0 : 1);
        model.position.set(W * 0.5, UPPER ? H * (0.02 + UP_OFFSET) : H * 0.98);
        try {
          if (window.chrome && window.chrome.webview) {
            window.chrome.webview.postMessage(JSON.stringify({ type: 'log', msg: 'layout W=' + W + ' H=' + H + ' mw=' + mw + ' mh=' + mh + ' scale=' + scale.toFixed(4) + ' upper=' + UPPER }));
          }
        } catch (e) {}
      }
      layout();
      window.petRelayout = layout;
      showHud();
      // 尺寸变化防抖：只在真正变了 >4px 时重排，避免抖动/放大
      var lastW = stage.clientWidth, lastH = stage.clientHeight, rzTimer = 0;
      window.addEventListener('resize', function () {
        clearTimeout(rzTimer);
        rzTimer = setTimeout(function () {
          var w2 = stage.clientWidth, h2 = stage.clientHeight;
          if (Math.abs(w2 - lastW) < 4 && Math.abs(h2 - lastH) < 4) return;
          lastW = w2; lastH = h2;
          try { app.renderer.resize(w2, h2); } catch (e) {}
          layout();
        }, 150);
      });

      // 只保留常服：隐藏只使用第二张图集的部件（舞台服）
      try {
        var dd = model.internalModel.coreModel._model.drawables;
        var stat = {};
        for (var di = 0; di < dd.parentPartIndices.length; di++) {
          var pidx = dd.parentPartIndices[di];
          var tidx = dd.textureIndices[di];
          stat[pidx] = stat[pidx] || { t0: 0, t1: 0 };
          if (tidx === 0) stat[pidx].t0++; else stat[pidx].t1++;
        }
        Object.keys(stat).forEach(function (k) {
          if (stat[k].t1 > 0 && stat[k].t0 === 0) {
            try { model.internalModel.coreModel._model.parts.opacities[Number(k)] = 0; } catch (e) {}
          }
        });
      } catch (e) { console.warn('隐藏舞台服部件失败', e); }

      // ---- 参数驱动：呼吸 / 眨眼 / 轻微摆动 ----
      var core = model.internalModel.coreModel;

      var t0 = performance.now();
      var nextBlink = t0 + 2200 + Math.random() * 2500;
      var blinkStart = 0;
      var focusX = 0, focusY = 0, targetX = 0, targetY = 0;

      function param(id, v) {
        try {
          if (core.getParameterIndex && core.getParameterIndex(id) >= 0) core.setParameterValueById(id, v);
          else core.setParameterValueById(id, v);
        } catch (e) { /* 参数不存在就算了 */ }
      }

      app.ticker.add(function () {
        var now = performance.now();
        var t = (now - t0) / 1000;

        // 呼吸
        var breath = Math.sin(t * 1.1) * 0.5 + 0.5;
        param('ParamBreath', breath);

        // 轻微摆动 + 鼠标跟随
        targetX = Math.sin(t * 0.55) * 6;
        targetY = Math.sin(t * 0.8 + 1.2) * 3;
        focusX += (targetX - focusX) * 0.06;
        focusY += (targetY - focusY) * 0.06;
        param('ParamAngleX', focusX);
        param('ParamAngleY', focusY);
        param('ParamAngleZ', Math.sin(t * 0.42) * 3);
        param('ParamBodyAngleX', focusX * 0.5);

        // 眨眼：每 2~5 秒一次
        if (!blinkStart && now > nextBlink) blinkStart = now;
        if (blinkStart) {
          var p = (now - blinkStart) / 160;
          if (p >= 1) { blinkStart = 0; nextBlink = now + 2200 + Math.random() * 3500; param('ParamEyeLOpen', 1); param('ParamEyeROpen', 1); }
          else { var v = p < 0.5 ? 1 - p * 2 : (p - 0.5) * 2; param('ParamEyeLOpen', v); param('ParamEyeROpen', v); }
        }
      });

      // ---- 交互：点一下说话 / 按住拖动窗口 ----
      var dragging = false, moved = 0, sx = 0, sy = 0;
      function post(obj) {
        try {
          if (window.petAPI && window.petAPI.move) {
            if (obj.type === 'drag') window.petAPI.move(obj.dx, obj.dy);
            else if (obj.type === 'click') window.petAPI.click();
            return;
          }
          if (window.chrome && window.chrome.webview) window.chrome.webview.postMessage(JSON.stringify(obj));
        } catch (e) {}
      }

      app.view.addEventListener('mousedown', function (e) {
        dragging = true; moved = 0; sx = e.screenX; sy = e.screenY;
      });

      window.addEventListener('mousemove', function (e) {
        if (!dragging) return;
        var dx = e.screenX - sx, dy = e.screenY - sy;
        if (Math.abs(dx) + Math.abs(dy) > 3) {
          moved += Math.abs(dx) + Math.abs(dy);
          post({ type: 'drag', dx: dx, dy: dy });
          sx = e.screenX; sy = e.screenY;
        }
      });

      window.addEventListener('mouseup', function () {
        if (!dragging) return;
        dragging = false;
        if (moved < 6) {
          say(LINES[Math.floor(Math.random() * LINES.length)]);
          post({ type: 'click' });
        }
      });

      // 鼠标移动时头部跟随
      window.addEventListener('mousemove', function (e) {
        var W = window.innerWidth, H = window.innerHeight;
        targetX = ((e.clientX / W) - 0.5) * 24;
        targetY = ((e.clientY / H) - 0.5) * -16;
      });

      window.addEventListener('dblclick', function () {
        if (window.petAPI && window.petAPI.openConsole) window.petAPI.openConsole();
      });

      window.petModel = model;
      window.petApp = app;
      console.log('pet ready', model.internalModel.width, model.internalModel.height);
      say('……我在这里。', 2200);
    }).catch(function (e) {
      fail('模型加载失败: ' + (e && e.message ? e.message : e));
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
