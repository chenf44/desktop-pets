/** 海域窗口与主进程之间的窄接口。 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('reef', {
  onInit: (handler) => ipcRenderer.on('reef:init', (_event, data) => handler(data)),
  onCommand: (handler) => ipcRenderer.on('reef:command', (_event, command) => handler(command)),
  ready: () => ipcRenderer.send('reef:ready'),
  setInteractive: (on) => ipcRenderer.send('reef:interactive', on),
  menu: (info) => ipcRenderer.send('reef:menu', info),
  saveStats: (stats) => ipcRenderer.send('reef:stats', stats),
});
