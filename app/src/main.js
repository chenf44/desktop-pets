/**
 * 主进程。应用的主体是屏幕下角的"一片海"（见 reef.js）；
 * 另外保留了透明视频宠物：每只一个透明置顶小窗，窗口位置就是宠物位置，默认不显示，可在海的右键菜单里打开。
 * 这里负责装配、视频宠物的拖拽与飞行逐帧驱动、它们的右键菜单，以及状态保存；
 * 物理、动画调度和海里的模拟规则都在 core/ 里。
 */
'use strict';

const { app, BrowserWindow, Menu, ipcMain, screen, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const physics = require('./core/physics.js');
const { PetBrain } = require('./core/brain.js');
const { scanPacks, VIDEO_EXT } = require('./core/petpack.js');
const { scanCreatures } = require('./core/seapack.js');
const { Reef, registerReefIpc, normalizeSettings } = require('./reef.js');

const FRAME_MS = 1000 / 60;
const CLICK_MOVE_PX = 5; // 按下后移动超过它才算拖拽，否则算点击
const IMPACT_SPEED = 700; // 撞边速度超过它才播撞击反应
const SQUASH_SPEED = 300; // 落地速度超过它才有 Q 弹
const SCALES = [
  { label: '小', value: 0.7 },
  { label: '中', value: 1 },
  { label: '大', value: 1.35 },
];
const SMOKE = process.env.DESKTOP_PETS_SMOKE === '1';
const STATE_VERSION = 2; // 2 = 改成一片海之后的存档

/** 所有已创建的宠物窗口，按宠物包 id 索引。 */
const pets = new Map();
let packs = new Map();
/** 一片海；没有任何可用的海洋生物时为 null。 */
let reef = null;
let savedState = { version: STATE_VERSION, pets: {}, reef: null };
let stateFile = '';
let userPetsDir = '';
let userSeaDir = '';

const log = (message) => console.log(`[desktop-pets] ${message}`);
const nowMs = () => Number(process.hrtime.bigint() / 1000n) / 1000;

function loadState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (!parsed || typeof parsed.pets !== 'object' || parsed.pets === null) return;
    savedState = { version: STATE_VERSION, pets: parsed.pets, reef: parsed.reef ?? null };
    if (parsed.version !== STATE_VERSION) {
      // 旧版存档里视频宠物默认是显示的；改成一片海后它们默认收起，位置和大小保留
      for (const entry of Object.values(savedState.pets)) {
        if (entry && typeof entry === 'object') entry.visible = false;
      }
    }
  } catch {
    // 第一次启动没有状态文件，用默认值
  }
}

function saveState() {
  for (const pet of pets.values()) {
    savedState.pets[pet.pack.id] = { visible: true, x: pet.pos.x, y: pet.pos.y, scale: pet.scale };
  }
  if (reef) {
    reef.touch();
    savedState.reef = reef.settings;
  }
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(savedState, null, 2));
  } catch (error) {
    log(`保存状态失败：${error.message}`);
  }
}

class Pet {
  constructor(pack, saved, index) {
    this.pack = pack;
    this.scale = saved && typeof saved.scale === 'number' ? saved.scale : 1;
    this.brain = new PetBrain(pack.animations);
    this.mode = 'rest'; // rest / press / drag / flight
    this.v = { vx: 0, vy: 0 };
    this.trail = [];
    this.grab = { dx: 0, dy: 0 };
    this.pressAt = { x: 0, y: 0 };
    this.timer = null;
    this.lastTick = 0;
    this.playId = 0;
    this.ready = false;

    const box = this.box();
    const start =
      saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: saved.x, y: saved.y } : this.homePosition(index);
    this.pos = physics.clampToBounds(start, this.boundsAt(start));

    this.win = new BrowserWindow({
      x: Math.round(this.pos.x),
      y: Math.round(this.pos.y),
      width: box.width,
      height: box.height,
      transparent: true,
      frame: false,
      hasShadow: false,
      resizable: false,
      movable: false, // 位置完全由本程序驱动，不交给系统拖动
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      acceptFirstMouse: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false, // 被其他窗口盖住时动画也照常推进
      },
    });
    this.win.setAlwaysOnTop(true, 'floating');
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.win.setIgnoreMouseEvents(true, { forward: true }); // 透明区域点击穿透，身体区域由渲染端申请接管
    this.win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    this.win.webContents.once('did-finish-load', () => {
      this.ready = true;
      this.win.webContents.send('init', { body: this.pack.body, name: this.pack.name });
      this.play(this.brain.start());
      this.win.showInactive();
    });
    this.win.on('closed', () => this.stopLoop());
  }

  box() {
    const width = Math.round(this.pack.size * this.scale);
    return { width, height: Math.round((width * 9) / 16) };
  }

  /** 以窗口中心所在屏幕的工作区为活动范围。 */
  boundsAt(pos) {
    const box = this.box();
    const center = { x: Math.round(pos.x + box.width / 2), y: Math.round(pos.y + box.height / 2) };
    const area = screen.getDisplayNearestPoint(center).workArea;
    return physics.boundsFor(area, box, this.pack.body);
  }

  /** 默认位置：主屏右下角，多只宠物依次向左错开。 */
  homePosition(index) {
    const area = screen.getPrimaryDisplay().workArea;
    const bounds = physics.boundsFor(area, this.box(), this.pack.body);
    const bodyWidth = this.box().width * (this.pack.body.right - this.pack.body.left);
    return { x: bounds.maxX - 24 - index * (bodyWidth + 16), y: bounds.maxY };
  }

  moveWindow() {
    if (!this.win.isDestroyed()) this.win.setPosition(Math.round(this.pos.x), Math.round(this.pos.y), false);
  }

  play(cue) {
    if (!cue || !cue.anim || !this.ready || this.win.isDestroyed()) return;
    this.playId += 1;
    const url = pathToFileURL(path.join(this.pack.dir, cue.anim + VIDEO_EXT)).href;
    this.win.webContents.send('play', { id: this.playId, url, loop: cue.loop, anim: cue.anim });
  }

  startLoop() {
    if (this.timer !== null) return;
    this.lastTick = nowMs();
    this.timer = setInterval(() => this.tick(), FRAME_MS);
  }

  stopLoop() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  onPointerDown() {
    if (this.mode === 'drag' || this.mode === 'press') return;
    const cursor = screen.getCursorScreenPoint();
    this.mode = 'press';
    this.pressAt = cursor;
    this.grab = { dx: cursor.x - this.pos.x, dy: cursor.y - this.pos.y };
    this.v = { vx: 0, vy: 0 };
    this.trail = [{ t: nowMs(), x: cursor.x, y: cursor.y }];
    this.win.setIgnoreMouseEvents(false);
    this.startLoop();
  }

  onPointerUp() {
    if (this.mode === 'press') {
      this.mode = 'rest';
      this.stopLoop();
      this.play(this.brain.onClick());
      return;
    }
    if (this.mode !== 'drag') return;
    const release = physics.estimateReleaseVelocity(this.trail, nowMs(), this.pack.physics);
    if (release === null) {
      this.settle(); // 轻轻放下：停在原地，不受重力影响
      return;
    }
    this.v = release;
    this.mode = 'flight';
  }

  /** 停稳：夹回屏幕内、停掉逐帧循环、回到自播动画、记住位置。 */
  settle() {
    this.pos = physics.clampToBounds(this.pos, this.boundsAt(this.pos));
    this.moveWindow();
    this.v = { vx: 0, vy: 0 };
    this.mode = 'rest';
    this.stopLoop();
    this.play(this.brain.onDragEnd());
    saveState();
  }

  tick() {
    const now = nowMs();
    const dt = Math.min((now - this.lastTick) / 1000, 0.05);
    this.lastTick = now;
    if (this.mode === 'press' || this.mode === 'drag') {
      const cursor = screen.getCursorScreenPoint();
      if (this.mode === 'press') {
        if (Math.hypot(cursor.x - this.pressAt.x, cursor.y - this.pressAt.y) < CLICK_MOVE_PX) return;
        this.mode = 'drag';
        this.play(this.brain.onDragStart());
      }
      this.trail = physics.trimTrail(this.trail, now);
      this.trail.push({ t: now, x: cursor.x, y: cursor.y });
      const power = this.pack.physics.throwPower;
      this.v.vx = physics.springStep(this.v.vx, this.pos.x, cursor.x - this.grab.dx, dt, power);
      this.v.vy = physics.springStep(this.v.vy, this.pos.y, cursor.y - this.grab.dy, dt, power);
      this.pos = { x: this.pos.x + this.v.vx * dt, y: this.pos.y + this.v.vy * dt };
      this.moveWindow();
      return;
    }
    if (this.mode === 'flight') {
      const result = physics.flightFrame({ ...this.pos, ...this.v }, dt, this.boundsAt(this.pos), this.pack.physics);
      this.pos = { x: result.x, y: result.y };
      this.v = { vx: result.vx, vy: result.vy };
      this.moveWindow();
      if (result.hit !== null) {
        if (result.hit.edge === 'floor' && result.hit.speed > SQUASH_SPEED && this.ready) {
          this.win.webContents.send('squash', Math.min(result.hit.speed / 1500, 1));
        }
        if (result.hit.speed > IMPACT_SPEED) this.play(this.brain.onImpact());
      }
      if (result.atRest) this.settle();
    }
  }

  setScale(scale) {
    this.scale = scale;
    const box = this.box();
    this.win.setSize(box.width, box.height, false);
    this.pos = physics.clampToBounds(this.pos, this.boundsAt(this.pos));
    this.moveWindow();
    saveState();
  }

  goHome() {
    this.stopLoop();
    this.mode = 'rest';
    this.pos = this.homePosition([...pets.keys()].indexOf(this.pack.id));
    this.moveWindow();
    this.play(this.brain.onDragEnd());
    saveState();
  }

  destroy() {
    this.stopLoop();
    if (!this.win.isDestroyed()) this.win.destroy();
  }
}

function petOf(event) {
  for (const pet of pets.values()) {
    if (!pet.win.isDestroyed() && pet.win.webContents === event.sender) return pet;
  }
  return null;
}

function showPet(pack) {
  if (pets.has(pack.id)) return;
  pets.set(pack.id, new Pet(pack, savedState.pets[pack.id], pets.size));
}

function hidePet(id) {
  const pet = pets.get(id);
  if (!pet) return;
  savedState.pets[id] = { visible: false, x: pet.pos.x, y: pet.pos.y, scale: pet.scale };
  pet.destroy();
  pets.delete(id);
  saveState();
}

function openMenu(pet) {
  const brain = pet.brain;
  const template = [
    { label: pet.pack.name, enabled: false },
    { type: 'separator' },
    {
      label: '动作',
      submenu: pet.pack.all.map((anim) => ({ label: anim, click: () => pet.play(brain.playManual(anim)) })),
    },
  ];
  if (brain.canSleep) {
    template.push(
      brain.asleep
        ? { label: '起来', click: () => pet.play(brain.wake()) }
        : { label: '睡觉', click: () => pet.play(brain.sleep()) },
    );
  }
  template.push(
    {
      label: '大小',
      submenu: SCALES.map((item) => ({
        label: item.label,
        type: 'radio',
        checked: Math.abs(pet.scale - item.value) < 0.01,
        click: () => pet.setScale(item.value),
      })),
    },
    { label: '回到角落', click: () => pet.goHome() },
    { type: 'separator' },
    {
      label: '显示哪些宠物',
      submenu: [...packs.values()].map((pack) => ({
        label: pack.name,
        type: 'checkbox',
        checked: pets.has(pack.id),
        enabled: !(pets.has(pack.id) && pets.size === 1 && reef === null), // 没有海的时候至少留一只，否则就没有入口再打开菜单了
        click: () => (pets.has(pack.id) ? hidePet(pack.id) : showPet(pack)),
      })),
    },
    { label: '打开我的宠物文件夹', click: () => shell.openPath(userPetsDir) },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  );
  Menu.buildFromTemplate(template).popup({ window: pet.win });
}

function registerIpc() {
  ipcMain.on('pointer-down', (event) => petOf(event)?.onPointerDown());
  ipcMain.on('pointer-up', (event) => petOf(event)?.onPointerUp());
  ipcMain.on('context-menu', (event) => {
    const pet = petOf(event);
    if (pet) openMenu(pet);
  });
  ipcMain.on('interactive', (event, on) => {
    const pet = petOf(event);
    if (!pet || pet.win.isDestroyed()) return;
    if (pet.mode === 'press' || pet.mode === 'drag') return; // 按住期间始终接管鼠标
    if (on) pet.win.setIgnoreMouseEvents(false);
    else pet.win.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.on('ended', (event, id) => {
    const pet = petOf(event);
    if (pet && id === pet.playId) pet.play(pet.brain.onEnded()); // 只认当前这段的"播完"，迟到的丢弃
  });
  ipcMain.on('play-failed', (event, info) => {
    const pet = petOf(event);
    log(`[${pet ? pet.pack.id : '?'}] 动画播放失败：${info}`);
  });
}

/** 并进海的右键菜单：视频宠物的开关。 */
function petMenuItems() {
  if (packs.size === 0) return [];
  return [
    {
      label: '陆地宠物',
      submenu: [...packs.values()].map((pack) => ({
        label: pack.name,
        type: 'checkbox',
        checked: pets.has(pack.id),
        click: () => (pets.has(pack.id) ? hidePet(pack.id) : showPet(pack)),
      })),
    },
  ];
}

function boot() {
  const userData = app.getPath('userData');
  userPetsDir = path.join(userData, 'pets');
  userSeaDir = path.join(userData, 'sea');
  stateFile = path.join(userData, 'state.json');
  fs.mkdirSync(userPetsDir, { recursive: true });
  fs.mkdirSync(userSeaDir, { recursive: true });
  const builtin = (name) => (app.isPackaged ? path.join(process.resourcesPath, name) : path.join(__dirname, '..', '..', name));
  const scanned = scanPacks([builtin('pets'), userPetsDir]);
  packs = scanned.packs;
  const sea = scanCreatures([builtin('sea'), userSeaDir]);
  for (const problem of [...scanned.problems, ...sea.problems]) log(problem);
  if (packs.size === 0 && sea.species.size === 0) {
    log(`没有可用的海洋生物或宠物包（内置：${builtin('sea')}、${builtin('pets')}）`);
    app.quit();
    return;
  }
  loadState();
  registerIpc();
  registerReefIpc(() => reef);
  if (sea.species.size > 0) {
    reef = new Reef(sea.species, normalizeSettings(savedState.reef), { save: saveState, userDir: userSeaDir, extraMenu: petMenuItems });
    for (const pack of packs.values()) {
      if (savedState.pets[pack.id]?.visible === true) showPet(pack); // 有海的时候，视频宠物只在用户打开过时才出现
    }
  } else {
    // 没有任何海洋生物（比如素材被删光了）：退回到只有视频宠物的样子
    const wanted = [...packs.values()].filter((pack) => savedState.pets[pack.id]?.visible !== false);
    for (const pack of wanted.length > 0 ? wanted : [...packs.values()].slice(0, 1)) showPet(pack);
  }

  // 分辨率或显示器变化后，把海贴回角落，把跑到屏幕外的宠物拉回来
  const refit = () => {
    if (reef) reef.refit();
    for (const pet of pets.values()) {
      if (pet.mode !== 'rest') continue;
      pet.pos = physics.clampToBounds(pet.pos, pet.boundsAt(pet.pos));
      pet.moveWindow();
    }
  };
  screen.on('display-metrics-changed', refit);
  screen.on('display-removed', refit);

  if (SMOKE) runSmoke();
}

/** 自检模式：启动几秒后截一张图、打印状态并退出，供自动化检查使用。 */
function runSmoke() {
  setTimeout(async () => {
    const report = [];
    if (reef) {
      const image = await reef.win.webContents.capturePage();
      const out = path.join(process.env.DESKTOP_PETS_SMOKE_DIR || app.getPath('temp'), 'smoke-reef.png');
      fs.writeFileSync(out, image.toPNG());
      const status = await reef.win.webContents.executeJavaScript('window.__reef && window.__reef.status()');
      const menu = Menu.buildFromTemplate(reef.menuTemplate({ name: '自检' })).items.map((item) => item.label).filter(Boolean);
      // 顺带走一遍"菜单 → 打开手帐"这条线：手帐应当翻开，并写着这次离开了多久
      reef.command('book');
      await new Promise((resolve) => setTimeout(resolve, 600));
      const book = await reef.win.webContents.executeJavaScript(
        `(() => { const el = document.getElementById('book'); return { open: !el.hidden, day: el.querySelector('.day-num').textContent, notes: el.querySelector('.notes').innerText }; })()`,
      );
      fs.writeFileSync(out.replace('.png', '-book.png'), (await reef.win.webContents.capturePage()).toPNG());
      report.push({ id: 'reef', bounds: reef.win.getBounds(), settings: reef.settings, menu, status, book, shot: out });
    }
    for (const pet of pets.values()) {
      const image = await pet.win.webContents.capturePage();
      const out = path.join(process.env.DESKTOP_PETS_SMOKE_DIR || app.getPath('temp'), `smoke-${pet.pack.id}.png`);
      fs.writeFileSync(out, image.toPNG());
      const playing = await pet.win.webContents.executeJavaScript('window.__petStatus && window.__petStatus()');
      report.push({ id: pet.pack.id, anim: pet.brain.current, bounds: pet.win.getBounds(), playing, shot: out });
    }
    console.log('SMOKE ' + JSON.stringify(report));
    app.quit();
  }, 4000);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => saveState());
  app.whenReady().then(() => {
    if (process.platform === 'darwin' && app.dock) app.dock.hide(); // 桌宠不占 Dock
    boot();
  });
}
