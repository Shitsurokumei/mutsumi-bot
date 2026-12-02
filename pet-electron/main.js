// 睦子米 · 桌宠（Electron：透明窗口 + 吸附边框，不显示托盘）
const { app, BrowserWindow, ipcMain, screen, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const CFG = path.join(ROOT, 'panel-data', 'pet.json');
const PID = path.join(ROOT, 'panel-data', 'pet.pid');
const PET_URL = process.env.PET_URL || 'http://127.0.0.1:6702/pet/index.html?overlay=1';

let win = null;
let clickThrough = false;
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
    fs.writeFileSync(CFG, JSON.stringify({ x: b.x, y: b.y, w: b.width, h: b.height, clickThrough }, null, 2), 'utf8');
  } catch (e) {}
}

// 靠近屏幕边缘时吸附
function snap() {
  if (!win) return;
  const b = win.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  let x = b.x, y = b.y;
  if (Math.abs(b.x - wa.x) <= SNAP) x = wa.x;
  if (Math.abs((b.x + b.width) - (wa.x + wa.width)) <= SNAP) x = wa.x + wa.width - b.width;
  if (Math.abs(b.y - wa.y) <= SNAP) y = wa.y;
  if (Math.abs((b.y + b.height) - (wa.y + wa.height)) <= SNAP) y = wa.y + wa.height - b.height;
  if (x !== b.x || y !== b.y) win.setPosition(x, y);
}

function createWindow() {
  const pos = loadPos();
  const wa = screen.getPrimaryDisplay().workArea;
  const w = 150, h = 220;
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
  win.loadURL(PET_URL);
  win.on('moved', () => { setTimeout(snap, 80); });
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
  ipcMain.on('pet:quit', () => { savePos(); app.quit(); });
  ipcMain.on('pet:passthrough', (e, on) => {
    clickThrough = !!on;
    if (win) win.setIgnoreMouseEvents(clickThrough, { forward: true });
  });

  setInterval(() => { if (win && win.isVisible()) win.setAlwaysOnTop(true, 'screen-saver'); }, 3000);
  setInterval(savePos, 5000);
}

app.whenReady().then(() => {
  try { fs.mkdirSync(path.dirname(PID), { recursive: true }); fs.writeFileSync(PID, String(process.pid), 'utf8'); } catch (e) {}
  log('ready pid=' + process.pid + ' url=' + PET_URL);
  createWindow();
});

app.on('window-all-closed', () => { try { fs.unlinkSync(PID); } catch (e) {} app.quit(); });
app.on('before-quit', () => { savePos(); try { fs.unlinkSync(PID); } catch (e) {} });
