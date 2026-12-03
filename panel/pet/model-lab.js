(async function () {
  const BASE = '/pet/model_nizima/';
  const stage = document.getElementById('stage');
  const statusEl = document.getElementById('status');

  const app = new PIXI.Application({
    resizeTo: stage,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
  });
  stage.appendChild(app.view);

  let manifest;
  try {
    manifest = await fetch(BASE + 'ui.json').then(r => r.json());
  } catch (e) {
    statusEl.textContent = '读取控制清单失败：' + e.message;
    return;
  }

  const model = await PIXI.live2d.Live2DModel.from(BASE + 'model3.json', { autoInteract: false });
  app.stage.addChild(model);
  model.anchor.set(0.5, 0.5);

  let saved = { on: [], params: {} };
  try { saved = (await fetch('/api/nizima/state').then(r => r.json())) || saved; } catch (e) {}

  let userScale = 1;
  function hideWatermark() {
    try {
      const d = model.internalModel.coreModel._model.drawables;
      for (let i = 0; i < d.count; i++) {
        if (i === 226 || i === 236 || i === 237) { d.opacities[i] = 0; continue; }
        const vp = d.vertexPositions[i];
        let minY = 1e9;
        for (let k = 1; k < vp.length; k += 2) if (vp[k] >= -0.5 && vp[k] < minY) minY = vp[k];
        if (minY > 0.86) d.opacities[i] = 0;
      }
    } catch (e) {}
  }
  function labBounds() {
    const cm = model.internalModel.coreModel;
    const d = cm._model.drawables;
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    for (let i = 0; i < d.count; i++) {
      if (i === 226 || d.opacities[i] < 0.02) continue;   // 226 = 水印
      const vp = d.vertexPositions[i];
      for (let k = 0; k + 1 < vp.length; k += 2) {
        const x = vp[k], y = vp[k + 1];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    return { minX, minY, maxX, maxY };
  }
  function layout() {
    const W = app.renderer.width / app.renderer.resolution;
    const H = app.renderer.height / app.renderer.resolution;
    const mh = model.internalModel.height || 1000;
    const mw = model.internalModel.width || 1000;
    try {
      hideWatermark();
      const b = labBounds();
      const spanY = (b.maxY - b.minY) * mh / 2;
      const spanX = (b.maxX - b.minX) * mw / 2;
      if (!(spanY > 0) || !(spanX > 0)) throw new Error('bad bounds');
      const fit = Math.min(H * 0.96 / spanY, W * 0.96 / spanX);
      const sc = fit * userScale;
      model.scale.set(sc);
      model.anchor.set(0.5, 0.5);
      const cx = (b.minX + b.maxX) / 2 * mw / 2;
      const cy = (b.minY + b.maxY) / 2 * mh / 2;
      model.position.set(W / 2 - cx * sc, H / 2 - cy * sc);
    } catch (e) {
      const fit = (H * 0.96 / mh) * userScale;
      model.scale.set(fit);
      model.anchor.set(0.5, 0.5);
      model.position.set(W / 2, H / 2);
    }
  }
  layout();
  window.addEventListener('resize', () => setTimeout(layout, 50));

  const active = new Set();
  const expCache = new Map();
  const paramValues = {};
  const core = model.internalModel.coreModel;
  // 水印参数默认隐藏（Param28=1；=0 才显示）
  try { core.setParameterValueById('Param28', 1); } catch (e) {}
  window.__lab = { model, app, core, manifest, active, paramValues };

  async function loadExp(name) {
    if (expCache.has(name)) return expCache.get(name);
    const meta = manifest.expressions.find(e => e.id === name);
    if (!meta) return null;
    try {
      const j = await fetch(BASE + meta.file).then(r => r.json());
      expCache.set(name, j);
      return j;
    } catch (e) { return null; }
  }

  function applyAll() {
    // 水印：Param28=0 显示、=1 隐藏；「水印」开关语义改成“显示”
    try { core.setParameterValueById('Param28', active.has('Watermark') ? 0 : 1); } catch (e) {}
    for (const id in paramValues) {
      try { core.setParameterValueById(id, paramValues[id]); } catch (e) {}
    }
    for (const name of active) {
      if (name === 'Watermark') continue;
      const exp = expCache.get(name);
      if (!exp) continue;
      for (const p of (exp.Parameters || [])) {
        const v = Number(p.Value) || 0;
        try {
          if (p.Blend === 'Add' && core.addParameterValueById) core.addParameterValueById(p.Id, v);
          else if (p.Blend === 'Multiply' && core.multiplyParameterValueById) core.multiplyParameterValueById(p.Id, 1 + v);
          else core.setParameterValueById(p.Id, v);
        } catch (e) {}
      }
    }
  }

  const im = model.internalModel;
  const origUpdate = im.update.bind(im);
  im.update = function (dt, now) {
    origUpdate(dt, now);
    hideWatermark();
    applyAll();
  };

  let pushTimer = null;
  function pushState() {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      fetch('/api/nizima/state', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ on: Array.from(active), params: paramValues }),
      }).catch(function () {});
    }, 150);
  }

  // 表情 / 开关
  const expBox = document.getElementById('exprs');
  manifest.expressions.forEach((e, i) => {
    const b = document.createElement('button');
    b.className = 'tg';
    b.innerHTML = e.name + (e.key ? '<small>' + e.key + '</small>' : '');
    b.dataset.idx = i;
    if (saved.on && saved.on.indexOf(e.id) >= 0) {
      active.add(e.id);
      b.classList.add('on');
      loadExp(e.id);
    }
    b.onclick = async () => {
      if (active.has(e.id)) {
        active.delete(e.id);
        b.classList.remove('on');
      } else {
        await loadExp(e.id);
        active.add(e.id);
        b.classList.add('on');
      }
      statusEl.textContent = active.size ? ('已开启：' + Array.from(active).join('、')) : '全部关闭';
      pushState();
    };
    expBox.appendChild(b);
  });

  // 预设
  const preBox = document.getElementById('presets');
  manifest.presets.forEach(p => {
    const b = document.createElement('button');
    b.className = 'preset';
    b.textContent = p.name;
    b.onclick = async () => {
      active.clear();
      Array.from(expBox.children).forEach(x => x.classList.remove('on'));
      for (const id of p.on) {
        const idx = manifest.expressions.findIndex(x => x.id === id);
        if (idx < 0) continue;
        await loadExp(id);
        active.add(id);
        if (expBox.children[idx]) expBox.children[idx].classList.add('on');
      }
      statusEl.textContent = '预设：' + p.name;
      pushState();
    };
    preBox.appendChild(b);
  });

  // 参数滑杆
  const pBox = document.getElementById('params');
  const paramInputs = {};
  manifest.params.forEach(p => {
    let min = -1, max = 1, def = 0;
    try {
      min = core.getParameterMinimumValue(p.id);
      max = core.getParameterMaximumValue(p.id);
      def = core.getParameterDefaultValue(p.id);
    } catch (e) {}
    if (!isFinite(min)) min = -1;
    if (!isFinite(max)) max = 1;
    if (!isFinite(def)) def = 0;
    if (saved.params && saved.params[p.id] !== undefined && isFinite(Number(saved.params[p.id]))) def = Number(saved.params[p.id]);
    paramValues[p.id] = def;

    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('label');
    const nameSpan = document.createElement('span');
    nameSpan.textContent = p.name;
    const valSpan = document.createElement('span');
    valSpan.textContent = Number(def).toFixed(2);
    label.appendChild(nameSpan);
    label.appendChild(valSpan);
    const inp = document.createElement('input');
    inp.type = 'range';
    inp.min = min;
    inp.max = max;
    inp.step = (max - min) / 100 || 0.01;
    inp.value = def;
    inp.oninput = () => {
      paramValues[p.id] = Number(inp.value);
      valSpan.textContent = Number(inp.value).toFixed(2);
      pushState();
    };
    row.appendChild(label);
    row.appendChild(inp);
    pBox.appendChild(row);
    paramInputs[p.id] = { inp, valSpan };
  });

  // 缩放
  const scale = document.getElementById('scale');
  const scaleVal = document.getElementById('scaleVal');
  scale.oninput = () => {
    userScale = Number(scale.value);
    scaleVal.textContent = userScale.toFixed(2);
    layout();
  };

  document.getElementById('reset').onclick = () => {
    active.clear();
    Array.from(expBox.children).forEach(x => x.classList.remove('on'));
    manifest.params.forEach(p => {
      let def = 0;
      try { def = core.getParameterDefaultValue(p.id); } catch (e) {}
      paramValues[p.id] = def;
      const it = paramInputs[p.id];
      if (it) { it.inp.value = def; it.valSpan.textContent = Number(def).toFixed(2); }
    });
    userScale = 1;
    scale.value = 1;
    scaleVal.textContent = '1.00';
    layout();
    statusEl.textContent = '已全部重置';
    pushState();
  };
  document.getElementById('setDefault').onclick = async function () {
    try {
      await fetch('/api/nizima/default', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ on: Array.from(active), params: paramValues }),
      });
      pushState();
      statusEl.textContent = '已设为默认参数（桌宠下次启动生效）';
    } catch (e) { statusEl.textContent = '设为默认失败：' + e.message; }
  };
  document.getElementById('reload').onclick = () => location.reload();

  statusEl.textContent = '已加载：' + manifest.expressions.length + ' 个开关 / ' + manifest.params.length + ' 个参数';
})().catch(e => {
  const s = document.getElementById('status');
  if (s) s.textContent = '加载失败：' + (e && e.message ? e.message : e);
});
