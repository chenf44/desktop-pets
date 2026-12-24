/** 渲染端与主进程之间的窄接口：只暴露桌宠用到的几条消息。 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  onInit: (handler) => ipcRenderer.on('init', (_event, data) => handler(data)),
  onPlay: (handler) => ipcRenderer.on('play', (_event, data) => handler(data)),
  onSquash: (handler) => ipcRenderer.on('squash', (_event, strength) => handler(strength)),
  pointerDown: () => ipcRenderer.send('pointer-down'),
  pointerUp: () => ipcRenderer.send('pointer-up'),
  contextMenu: () => ipcRenderer.send('context-menu'),
  setInteractive: (on) => ipcRenderer.send('interactive', on),
  ended: (id) => ipcRenderer.send('ended', id),
  playFailed: (info) => ipcRenderer.send('play-failed', info),
});
