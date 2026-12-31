/**
 * 主进程：桌面上的一片海。
 * 这里只做装配和设置的读写；海域窗口与右键菜单在 reef.js，海里的模拟在 core/。
 */
'use strict';

const { app, Menu, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { scanCreatures } = require('./core/seapack.js');
const { Reef, registerReefIpc, normalizeSettings } = require('./reef.js');

const SMOKE = process.env.DESKTOP_PETS_SMOKE === '1';

/** 一片海；启动完成前为 null。 */
let reef = null;
let stateFile = '';

const log = (message) => console.log(`[desktop-pets] ${message}`);

/** 读出上次的设置；没有或读不懂就用默认值。 */
function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return normalizeSettings(parsed && parsed.reef);
  } catch {
    return normalizeSettings(null); // 第一次启动没有设置文件
  }
}

function saveSettings() {
  if (!reef) return;
  reef.touch();
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify({ reef: reef.settings }, null, 2));
  } catch (error) {
    log(`保存设置失败：${error.message}`);
  }
}

function boot() {
  const userData = app.getPath('userData');
  const userSeaDir = path.join(userData, 'sea');
  stateFile = path.join(userData, 'state.json');
  fs.mkdirSync(userSeaDir, { recursive: true });
  const builtinDir = app.isPackaged ? path.join(process.resourcesPath, 'sea') : path.join(__dirname, '..', '..', 'sea');
  const { species, problems } = scanCreatures([builtinDir, userSeaDir]);
  for (const problem of problems) log(problem);
  if (species.size === 0) {
    log(`没有可用的海洋生物（内置：${builtinDir}，用户：${userSeaDir}）`);
    app.quit();
    return;
  }
  registerReefIpc(() => reef);
  reef = new Reef(species, loadSettings(), { save: saveSettings, userDir: userSeaDir });

  // 分辨率或显示器变化后，把海贴回角落
  const refit = () => reef.refit();
  screen.on('display-metrics-changed', refit);
  screen.on('display-added', refit);
  screen.on('display-removed', refit);

  if (SMOKE) runSmoke();
}

/** 自检模式：启动几秒后截图、打印状态并退出，供自动化检查使用。 */
function runSmoke() {
  setTimeout(async () => {
    const dir = process.env.DESKTOP_PETS_SMOKE_DIR || app.getPath('temp');
    const web = reef.win.webContents;
    const shot = path.join(dir, 'smoke-reef.png');
    fs.writeFileSync(shot, (await web.capturePage()).toPNG());
    const status = await web.executeJavaScript('window.__reef && window.__reef.status()');
    const menu = Menu.buildFromTemplate(reef.menuTemplate({ name: '自检' }))
      .items.map((item) => item.label)
      .filter(Boolean);
    // 顺带走一遍"菜单 → 打开手帐"这条线：手帐应当翻开，并写着这次离开了多久
    reef.command('book');
    await new Promise((resolve) => setTimeout(resolve, 600));
    const book = await web.executeJavaScript(
      `(() => { const el = document.getElementById('book'); return { open: !el.hidden, day: el.querySelector('.day-num').textContent, notes: el.querySelector('.notes').innerText }; })()`,
    );
    fs.writeFileSync(path.join(dir, 'smoke-reef-book.png'), (await web.capturePage()).toPNG());
    console.log('SMOKE ' + JSON.stringify({ bounds: reef.win.getBounds(), settings: reef.settings, menu, status, book, shot }));
    app.quit();
  }, 4000);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => saveSettings());
  app.whenReady().then(() => {
    if (process.platform === 'darwin' && app.dock) app.dock.hide(); // 桌面摆件不占 Dock
    boot();
  });
}
