/**
 * 主进程里的"一片海"：一个贴在屏幕下角的透明置顶窗口，以及它的右键菜单和设置。
 * 海里发生什么（谁在游、怎么游）全在渲染端；这里只管窗口放哪、多大、住着哪些居民。
 */
'use strict';

const { app, BrowserWindow, Menu, ipcMain, screen, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { WORLD } = require('./core/sea.js');
const { lookOf } = require('./core/seapack.js');

const SCALES = [
  { label: '迷你', value: 0.6 },
  { label: '小', value: 0.8 },
  { label: '中', value: 1 },
  { label: '大', value: 1.3 },
];
/** 居民的长相。cute 是每种生物默认的那套图；其余的名字对应生物包里 looks 下的同名一套。 */
const LOOKS = [
  { label: '软萌（大眼睛）', value: 'cute' },
  { label: '自然（更像真鱼）', value: 'natural' },
];
/** 小于这个大小时纸片上的字看不清：不弹卡片、不开手帐，只当一片安静的小海。渲染端用同一个数。 */
const UI_MIN_SCALE = 0.75;
const CORNERS = [
  { label: '右下角', value: 'right' },
  { label: '左下角', value: 'left' },
];

/** 把存档里的海域设置补全成完整的形状（存档可能来自旧版本或被手改过）。 */
function normalizeSettings(saved) {
  const src = saved && typeof saved === 'object' ? saved : {};
  const stats = src.stats && typeof src.stats === 'object' ? src.stats : {};
  const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
  const bonds = {};
  if (stats.bonds && typeof stats.bonds === 'object') {
    for (const [id, value] of Object.entries(stats.bonds).slice(0, 200)) {
      if (Number.isInteger(value) && value >= 0) bonds[id] = value;
    }
  }
  return {
    scale: SCALES.some((item) => item.value === src.scale) ? src.scale : 1,
    corner: src.corner === 'left' ? 'left' : 'right',
    look: LOOKS.some((item) => item.value === src.look) ? src.look : 'cute',
    hidden: Array.isArray(src.hidden) ? src.hidden.filter((id) => typeof id === 'string') : [],
    stats: {
      created: typeof stats.created === 'string' ? stats.created : new Date().toISOString(), // 建礁日：以后算"第几天"用
      fed: count(stats.fed),
      petted: count(stats.petted),
      bonds, // 每只居民的亲密度：{ 居民 id: 累计互动次数 }
      lastSeen: typeof stats.lastSeen === 'string' ? stats.lastSeen : null, // 上次还开着的时间：算"你离开了多久"用
    },
  };
}

class Reef {
  /**
   * @param species Map<id, species>：全部可用的生物
   * @param settings normalizeSettings 的结果；本对象会直接改它
   * @param hooks { save(), userDir, updateItems() } save 持久化设置；userDir 是用户自己放海洋生物的文件夹；updateItems 返回菜单里和更新有关的项
   */
  constructor(species, settings, hooks) {
    this.species = species;
    this.settings = settings;
    this.hooks = hooks;
    this.ready = false;
    const last = Date.parse(settings.stats.lastSeen);
    /** 距离上次打开过了多久；第一次打开为 null。只在启动时算一次，之后换居民、换角落都沿用。 */
    this.awayMs = Number.isFinite(last) ? Math.max(0, Date.now() - last) : null;
    this.keepAlive = setInterval(() => hooks.save(), 5 * 60 * 1000); // 定时记一下"还开着"，被强行关掉也不会把离开时间算得太离谱
    const box = this.box();
    this.win = new BrowserWindow({
      ...box,
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'reef-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false, // 被其他窗口盖住时鱼也照常游
      },
    });
    this.win.setAlwaysOnTop(true, 'floating');
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.win.setIgnoreMouseEvents(true, { forward: true }); // 默认整片点击穿透；指到居民或海星时渲染端再申请接管
    this.win.loadFile(path.join(__dirname, 'renderer', 'reef.html'));
  }

  /** 记下"此刻还开着"。 */
  touch() {
    this.settings.stats.lastSeen = new Date().toISOString();
  }

  /** 窗口的位置和大小：贴着主屏工作区的下角。 */
  box() {
    const area = screen.getPrimaryDisplay().workArea;
    const width = Math.round(WORLD.w * this.settings.scale);
    const height = Math.round(WORLD.h * this.settings.scale);
    const x = this.settings.corner === 'left' ? area.x : area.x + area.width - width;
    return { x, y: area.y + area.height - height, width, height };
  }

  /** 现在住在海里的种类。 */
  residents() {
    const visible = [...this.species.values()].filter((item) => !this.settings.hidden.includes(item.id));
    return visible.length > 0 ? visible : [...this.species.values()].slice(0, 1); // 存档把所有种类都藏了：至少留一种
  }

  sendInit() {
    if (!this.ready || this.win.isDestroyed()) return;
    const url = (item, file) => pathToFileURL(path.join(item.dir, file)).href;
    this.win.webContents.send('reef:init', {
      corner: this.settings.corner,
      stats: this.settings.stats,
      awayMs: this.awayMs,
      species: this.residents().map((item) => {
        const look = lookOf(item, this.settings.look);
        return { ...item, imageUrl: url(item, look.image), puffedUrl: look.puffedImage ? url(item, look.puffedImage) : null };
      }),
    });
  }

  onReady() {
    this.ready = true;
    this.sendInit();
    this.win.showInactive();
  }

  refit() {
    if (!this.win.isDestroyed()) this.win.setBounds(this.box(), false);
  }

  command(type, extra = {}) {
    if (this.ready && !this.win.isDestroyed()) this.win.webContents.send('reef:command', { type, ...extra });
  }

  /** 在海里冒一句话（比如"有新版本"）；seconds 不给就一直留着，text 传 null 是收起。 */
  notice(text, seconds = null) {
    this.command('notice', { text, seconds });
  }

  toggleSpecies(id) {
    const hidden = new Set(this.settings.hidden);
    if (hidden.has(id)) hidden.delete(id);
    else hidden.add(id);
    this.settings.hidden = [...hidden];
    this.hooks.save();
    this.sendInit();
  }

  /** 右键菜单的内容；info.name 是被右键的居民的名字（点在海星上时没有）。 */
  menuTemplate(info) {
    const residents = new Set(this.residents().map((item) => item.id));
    const template = [];
    if (info && typeof info.name === 'string') template.push({ label: info.name, enabled: false }, { type: 'separator' });
    template.push(
      { label: '投一把饵', click: () => this.command('feed') },
      this.settings.scale >= UI_MIN_SCALE
        ? { label: '打开手帐', click: () => this.command('book') }
        : { label: '打开手帐（“迷你”大小下不可用）', enabled: false },
      { type: 'separator' },
      {
        label: '居民',
        submenu: [...this.species.values()].map((item) => ({
          label: item.count > 1 ? `${item.name} ×${item.count}` : item.name,
          type: 'checkbox',
          checked: residents.has(item.id),
          enabled: !(residents.has(item.id) && residents.size === 1), // 海里至少留一种
          click: () => this.toggleSpecies(item.id),
        })),
      },
      {
        label: '风格',
        submenu: LOOKS.map((item) => ({
          label: item.label,
          type: 'radio',
          checked: this.settings.look === item.value,
          click: () => {
            this.settings.look = item.value;
            this.hooks.save();
            this.sendInit();
          },
        })),
      },
      {
        label: '大小',
        submenu: SCALES.map((item) => ({
          label: item.label,
          type: 'radio',
          checked: this.settings.scale === item.value,
          click: () => {
            this.settings.scale = item.value;
            this.hooks.save();
            this.refit();
          },
        })),
      },
      {
        label: '位置',
        submenu: CORNERS.map((item) => ({
          label: item.label,
          type: 'radio',
          checked: this.settings.corner === item.value,
          click: () => {
            this.settings.corner = item.value;
            this.hooks.save();
            this.refit();
            this.sendInit();
          },
        })),
      },
      { label: '打开我的海洋生物文件夹', click: () => shell.openPath(this.hooks.userDir) },
      ...this.hooks.updateItems(),
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    );
    return template;
  }

  openMenu(info) {
    Menu.buildFromTemplate(this.menuTemplate(info)).popup({ window: this.win });
  }

  destroy() {
    clearInterval(this.keepAlive);
    if (!this.win.isDestroyed()) this.win.destroy();
  }
}

/** 注册海域窗口的消息；getReef 返回当前的 Reef（可能为 null）。 */
function registerReefIpc(getReef) {
  const mine = (event) => {
    const reef = getReef();
    return reef && !reef.win.isDestroyed() && reef.win.webContents === event.sender ? reef : null;
  };
  ipcMain.on('reef:ready', (event) => mine(event)?.onReady());
  ipcMain.on('reef:interactive', (event, on) => {
    const reef = mine(event);
    if (!reef) return;
    if (on) reef.win.setIgnoreMouseEvents(false);
    else reef.win.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.on('reef:menu', (event, info) => mine(event)?.openMenu(info));
  ipcMain.on('reef:stats', (event, stats) => {
    const reef = mine(event);
    if (!reef || !stats || !Number.isInteger(stats.fed) || !Number.isInteger(stats.petted)) return;
    reef.settings.stats.fed = Math.max(reef.settings.stats.fed, stats.fed);
    reef.settings.stats.petted = Math.max(reef.settings.stats.petted, stats.petted);
    if (stats.bonds && typeof stats.bonds === 'object') {
      for (const [id, value] of Object.entries(stats.bonds).slice(0, 200)) {
        if (Number.isInteger(value) && value >= 0) reef.settings.stats.bonds[id] = Math.max(reef.settings.stats.bonds[id] || 0, value);
      }
    }
    reef.hooks.save();
  });
}

module.exports = { Reef, registerReefIpc, normalizeSettings, SCALES };
