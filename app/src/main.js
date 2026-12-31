/**
 * 主进程：桌面上的一片海。
 * 这里只做装配和设置的读写；海域窗口与右键菜单在 reef.js，海里的模拟在 core/。
 */
'use strict';

const { app, Menu, dialog, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { scanCreatures } = require('./core/seapack.js');
const { Reef, registerReefIpc, normalizeSettings } = require('./reef.js');
const updater = require('./updater.js');

const SMOKE = process.env.DESKTOP_PETS_SMOKE === '1';
const FIRST_CHECK_MS = 20 * 1000; // 启动后过一会儿悄悄查一次更新
const RECHECK_MS = 6 * 60 * 60 * 1000;

/** 一片海；启动完成前为 null。 */
let reef = null;
let stateFile = '';
/** 已经查到发布页上有更新的构建（{ commit, builtAt, size }）；还没查到为 null。 */
let newer = null;
let updating = false;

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

/** 弹一个系统提示框。本应用不在 Dock 里，先把自己叫到前台，提示框才不会被别的窗口盖住。 */
function ask(options) {
  app.focus({ steal: true });
  return dialog.showMessageBox(options);
}

/** 问一句"现在更新吗"，同意就开始。 */
async function offerUpdate() {
  if (updating) return;
  const size = newer && newer.size ? `会下载约 ${Math.round(newer.size / 1e6)} MB。` : '';
  const { response } = await ask({
    type: 'question',
    message: '有新版本，现在更新吗？',
    detail: `${size}下载完这片海会消失几秒，然后自己回来。你的设置、亲密度和手帐都会保留。`,
    buttons: ['现在更新', '以后再说'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  updating = true;
  saveSettings();
  reef.notice('正在下载新版本，下载完会自动重启');
  updater.install((reason) => {
    updating = false;
    reef.notice(null);
    ask({
      type: 'warning',
      message: '更新没有成功',
      detail: `${reason}。现在运行的还是原来的版本，可以稍后再试。\n详细记录在 ${updater.logFile()}`,
      buttons: ['好'],
    });
  });
}

/**
 * 查一次更新。
 * @param manual true = 用户在菜单里点的，无论结果如何都给个回话；false = 后台悄悄查，只在有新版本时提示一下
 */
async function checkForUpdate(manual) {
  const result = await updater.check();
  if (result.state === 'available') {
    newer = result.remote;
    if (manual) await offerUpdate();
    else reef.notice('有新版本：右键任意居民 → 更新', 14);
  } else if (manual) {
    const said = {
      latest: { message: '已经是最新版本', detail: '' },
      dev: { message: '这是开发版本', detail: '它不是从发布页安装的，没法比较新旧。' },
      error: { message: '没能查到更新', detail: `${result.detail || '发布页上的版本信息看不懂'}。请检查网络后再试。` },
    }[result.state];
    await ask({ type: 'info', ...said, buttons: ['好'] });
  }
}

/** 右键菜单里和更新有关的那一项。 */
function updateMenuItems() {
  if (!updater.supported()) return [];
  if (updating) return [{ label: '正在更新…', enabled: false }];
  return [newer ? { label: '更新到新版本', click: () => offerUpdate() } : { label: '检查更新', click: () => checkForUpdate(true) }];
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
  reef = new Reef(species, loadSettings(), { save: saveSettings, userDir: userSeaDir, updateItems: updateMenuItems });
  if (updater.supported() && !SMOKE) {
    setTimeout(() => checkForUpdate(false), FIRST_CHECK_MS);
    setInterval(() => checkForUpdate(false), RECHECK_MS);
  }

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
    const update = await updater.check(); // 发布页上的版本信息取不取得到、看不看得懂
    // 可选：把"运行随包的安装脚本"这条线也走一遍（在非 Mac 上脚本会自己拒绝，正好用来检查失败时的回话）
    let install = null;
    if (process.env.DESKTOP_PETS_SMOKE_INSTALL === '1') {
      install = await new Promise((resolve) => {
        updater.install((reason) => resolve({ failed: reason, log: updater.logFile() }));
        setTimeout(() => resolve({ failed: null }), 8000);
      });
    }
    console.log('SMOKE ' + JSON.stringify({ bounds: reef.win.getBounds(), settings: reef.settings, menu, status, book, update, install, shot }));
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
