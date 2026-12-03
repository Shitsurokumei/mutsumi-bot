// 睦子米 · 桌宠（Electron：透明窗口 + 吸附边框，不显示托盘）
const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const CFG = path.join(ROOT, 'panel-data', 'pet.json');
const PID = path.join(ROOT, 'panel-data', 'pet.pid');
const PET_URL = process.env.PET_URL || 'http://127.0.0.1:6702/pet/index.html?overlay=1';
const CONSOLE_URL = process.env.PET_CONSOLE_URL || 'http://127.0.0.1:6702/';
let WIN_W = 150, WIN_H = 220;
let currentModel = 'mutsumi';

let win = null;
let clickThrough = false;
let snapTimer = null;
const SNAP = 90;              // 距离边缘 24px 内自动吸附

function log(s) {
  try {
    const dir = path.join(ROOT, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'pet.log'), new Date().toISOString() + ' [electron] ' + s + '\n', 'utf8');
  } catch (e) {}
}

function loadPos() { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')) || {}; } catch (e) { return {}; } }

function savePos() {
  if (!win) return;
  try {
    const b = win.getBounds();
    fs.mkdirSync(path.dirname(CFG), { recursive: true });
    fs.writeFileSync(CFG, JSON.stringify({ x: b.x, y: b.y, w: b.width, h: b.height, clickThrough, model: currentModel }, null, 2), 'utf8');
  } catch (e) {}
}

// 尺寸锁：不管页面怎么闹，窗口必须是 WIN_W × WIN_H
function enforceSize() {
  if (!win) return;
  const b = win.getBounds();
  // 容差 2px：系统可能因 DPI/边框把 150x220 取整成 151x221，不能反复纠偏（会抖）
  if (Math.abs(b.width - WIN_W) <= 2 && Math.abs(b.height - WIN_H) <= 2) return;
  {
    win.setBounds({ x: b.x, y: b.y, width: WIN_W, height: WIN_H });
    log('size corrected ' + b.width + 'x' + b.height + ' -> ' + WIN_W + 'x' + WIN_H);
  }
}

// 靠近边缘 / 角落时吸附；完全拖出屏幕后自动拉回屏幕内
function snap() {
  if (!win) return;
  enforceSize();
  const b = win.getBounds();
  const wa = screen.getDisplayNearestPoint({ x: b.x + Math.round(b.width / 2), y: b.y + Math.round(b.height / 2) }).workArea;
  const right = wa.x + wa.width;
  const bottom = wa.y + wa.height;

  const nearL = Math.abs(b.x - wa.x) <= SNAP;
  const nearR = Math.abs((b.x + b.width) - right) <= SNAP;
  const nearT = Math.abs(b.y - wa.y) <= SNAP;
  const nearB = Math.abs((b.y + b.height) - bottom) <= SNAP;

  let x = b.x, y = b.y;

  // 角优先：两个轴都靠近时直接贴角
  if (nearL && nearT) { x = wa.x; y = wa.y; }
  else if (nearR && nearT) { x = right - b.width; y = wa.y; }
  else if (nearL && nearB) { x = wa.x; y = bottom - b.height; }
  else if (nearR && nearB) { x = right - b.width; y = bottom - b.height; }
  else {
    if (nearL) x = wa.x;
    if (nearR) x = right - b.width;
    if (nearT) y = wa.y;
    if (nearB) y = bottom - b.height;
  }

  // 兜底：不管拖到哪里，必须完整留在屏幕内
  x = Math.max(wa.x, Math.min(x, right - b.width));
  y = Math.max(wa.y, Math.min(y, bottom - b.height));

  if (x !== b.x || y !== b.y) win.setPosition(x, y);
}

function createWindow() {
  const pos = loadPos();
  currentModel = pos.model === 'nizima' ? 'nizima' : 'mutsumi';
  // 分发版不带猫娘模型：找不到模型文件就退回睦子米，避免白窗
  if (currentModel === 'nizima' && !fs.existsSync(path.join(ROOT, 'panel', 'pet', 'model_nizima', 'model3.json'))) {
    currentModel = 'mutsumi';
    log('nizima model missing, fallback to mutsumi');
  }
  if (currentModel === 'nizima') { WIN_W = 320; WIN_H = 560; } else { WIN_W = 150; WIN_H = 220; }
  const wa = screen.getPrimaryDisplay().workArea;
  const w = WIN_W, h = WIN_H;
  const x = Math.max(wa.x, Math.min(pos.x == null ? wa.x + wa.width - w - 30 : pos.x, wa.x + wa.width - w));
  const y = Math.max(wa.y, Math.min(pos.y == null ? wa.y + wa.height - h - 40 : pos.y, wa.y + wa.height - h));

  win = new BrowserWindow({
    x, y, width: w, height: h,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  const modelPath = currentModel === 'nizima' ? 'model_nizima/model3.json' : 'model/model.model3.json';
  const url = PET_URL + (PET_URL.indexOf('?') >= 0 ? '&' : '?') + 'model=' + encodeURIComponent(modelPath) +
    (currentModel === 'nizima' ? '&upper=0' : '');
  win.loadURL(url);
  // 上次的点击穿透状态也恢复
  clickThrough = !!pos.clickThrough;
  if (clickThrough) { try { win.setIgnoreMouseEvents(true, { forward: true }); } catch (e) {} }
  win.webContents.on('did-finish-load', () => {
    try { win.webContents.setZoomFactor(1); win.webContents.setVisualZoomLevelLimits(1, 1); } catch (e) {}
  });
  win.on('resize', () => { enforceSize(); });
  win.on('move', () => { clearTimeout(snapTimer); snapTimer = setTimeout(snap, 140); });
  win.on('close', () => savePos());
  win.on('closed', () => { win = null; });
  win.webContents.on('render-process-gone', () => log('renderer gone'));

  ipcMain.on('pet:move', (e, d) => {
    if (!win) return;
    const [cx, cy] = win.getPosition();
    win.setPosition(cx + (d.dx | 0), cy + (d.dy | 0));
  });
  ipcMain.on('pet:click', () => {});
  ipcMain.on('pet:hide', () => { if (win) win.hide(); });
  ipcMain.on('pet:open-console', () => { try { shell.openExternal(CONSOLE_URL); } catch (e) {} });
  ipcMain.on('pet:quit', () => { savePos(); app.quit(); });
  ipcMain.on('pet:passthrough', (e, on) => {
    clickThrough = !!on;
    if (win) win.setIgnoreMouseEvents(clickThrough, { forward: true });
  });

  setInterval(() => { if (win && win.isVisible()) win.setAlwaysOnTop(true, 'screen-saver'); }, 3000);
  setInterval(savePos, 5000);
  setInterval(snap, 4000);   // 定时兜底：被外部拖出屏幕也能拉回
  setInterval(enforceSize, 1500);
}

app.whenReady().then(() => {
  try { fs.mkdirSync(path.dirname(PID), { recursive: true }); fs.writeFileSync(PID, String(process.pid), 'utf8'); } catch (e) {}
  log('ready pid=' + process.pid + ' url=' + PET_URL);
  createWindow();
});

app.on('window-all-closed', () => { try { fs.unlinkSync(PID); } catch (e) {} app.quit(); });
app.on('before-quit', () => { savePos(); try { fs.unlinkSync(PID); } catch (e) {} });
