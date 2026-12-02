// 预加载桥：把拖动/点击事件传给主进程
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAPI', {
  move: (dx, dy) => ipcRenderer.send('pet:move', { dx, dy }),
  click: () => ipcRenderer.send('pet:click'),
  hide: () => ipcRenderer.send('pet:hide'),
  isElectron: true,
});
