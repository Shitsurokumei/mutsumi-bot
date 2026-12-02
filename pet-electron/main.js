// 睦子米 · 桌宠（Electron 壳：真透明窗口）
const { app, BrowserWindow, ipcMain, Tray, Menu, nativeImage, screen, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const CFG = path.join(ROOT, 'panel-data', 'pet.json');
const PET_URL = process.env.PET_URL || 'http://127.0.0.1:6702/pet/index.html?overlay=1';

let win = null;
let tray = null;
let clickThrough = false;
let topMost = true;

function log(s) {
  try {
    const dir = path.join(ROOT, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'pet.log'), new Date().toISOString() + ' [electron] ' + s + '\n', 'utf8');
  } catch (e) {}
}

function loadPos() {
  try { return JSON.parse(fs.readFileSync(CFG, 'utf8')) || {}; } catch (e) { return {}; }
}

function savePos() {
  if (!win) return;
  try {
    const b = win.getBounds();
    fs.mkdirSync(path.dirname(CFG), { recursive: true });
    fs.writeFileSync(CFG, JSON.stringify({
      x: b.x, y: b.y, w: b.width, h: b.height,
      clickThrough, topMost,
    }, null, 2), 'utf8');
  } catch (e) {}
}

function createWindow() {
  const pos = loadPos();
  const wa = screen.getPrimaryDisplay().workArea;
  const w = pos.w || 190;
  const h = pos.h || 280;
  const x = Math.max(wa.x, Math.min(pos.x == null ? wa.x + wa.width - w - 40 : pos.x, wa.x + wa.width - w));
  const y = Math.max(wa.y, Math.min(pos.y == null ? wa.y + wa.height - h - 60 : pos.y, wa.y + wa.height - h));

  win = new BrowserWindow({
    x, y, width: w, height: h,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.loadURL(PET_URL);
  win.on('closed', () => { win = null; });
  win.on('moved', () => { /* 拖动结束会自动存一次 */ });

  // 页面拖动 / 点击
  ipcMain.on('pet:move', (e, d) => {
    if (!win) return;
    const [cx, cy] = win.getPosition();
    win.setPosition(cx + (d.dx | 0), cy + (d.dy | 0));
  });
  ipcMain.on('pet:click', () => { /* 预留：接 TTS */ });
  ipcMain.on('pet:hide', () => { if (win) win.hide(); });

  setInterval(() => {
    if (win && win.isVisible()) win.setAlwaysOnTop(true, 'screen-saver');
  }, 3000);
  setInterval(savePos, 5000);
}

function buildTray() {
  const iconPath = path.join(ROOT, '睦.ico');
  let img = nativeImage.createFromPath(iconPath);
  if (img.isEmpty()) img = nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip('睦子米 · 桌宠');

  const menu = Menu.buildFromTemplate([
    { label: '显示 / 隐藏', click: () => { if (!win) return; win.isVisible() ? win.hide() : win.show(); } },
    { label: '窗口置顶', type: 'checkbox', checked: topMost, click: (mi) => {
        topMost = mi.checked;
        if (win) win.setAlwaysOnTop(topMost, 'screen-saver');
      } },
    { label: '鼠标穿透', type: 'checkbox', checked: clickThrough, click: (mi) => {
        clickThrough = mi.checked;
        if (win) win.setIgnoreMouseEvents(clickThrough, { forward: true });
      } },
    { type: 'separator' },
    { label: '打开控制台', click: () => { shell.openPath(path.join(ROOT, 'app', '睦子米.exe')); } },
    { label: '退出桌宠', click: () => { savePos(); app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => { if (win) (win.isVisible() ? win.hide() : win.show()); });
}

app.whenReady().then(() => {
  log('ready, url=' + PET_URL);
  createWindow();
  buildTray();
});

app.on('window-all-closed', () => { savePos(); app.quit(); });
app.on('before-quit', () => { savePos(); });
