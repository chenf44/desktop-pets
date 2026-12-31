/**
 * 录一段"一片海"的预览：打开和应用里一样的海域页面，按固定步长逐帧推进并截图。
 * 鼠标怎么动、点哪里都按下面的脚本进行，所以每次录出来都一样，也不受机器快慢影响。
 *
 * 用法（在 app/ 目录里）：
 *     npx electron ../tools/record_preview.js <输出目录> [秒数] [长相：cute 或 natural]
 * 输出透明背景的 PNG 序列（f_0000.png…）和每帧的鼠标位置 cursor.json，可再用 ffmpeg 叠到任意桌面背景上合成视频。
 */
'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const appSrc = path.join(__dirname, '..', 'app', 'src');
const { scanCreatures, lookOf } = require(path.join(appSrc, 'core', 'seapack.js'));
const { WORLD } = require(path.join(appSrc, 'core', 'sea.js'));

const outDir = path.resolve(process.argv[2] || 'preview-frames');
const seconds = Number(process.argv[3]) || 28;
const lookName = process.argv[4] && !process.argv[4].startsWith('--') ? process.argv[4] : 'cute'; // 第三个参数：录哪套长相（cute / natural）
const FPS = 30;
const SCALE = 2; // 截图倍率：相当于 Retina 屏
const HOUR = 60 * 60 * 1000;

const STARFISH = [WORLD.w - 66, WORLD.h - 30];
const FEED = '#card [data-act="feed"]';
const PET = '#card [data-act="pet"]';
const CARD_CLOSE = '#card .close';
const TAB = '#tab';
const BOOK_CLOSE = '#book .close';
/**
 * 鼠标脚本：[起始秒, 结束秒, 起点, 终点]；之间线性移动，段与段之间鼠标不在海里。
 * 点可以写成：[x, y] 海域坐标；生物 id 的前缀（如 'orca'）= 那只居民当时的位置；以 # 开头 = 那个界面元素的中心。
 */
const CURSOR = [
  [3.4, 4.0, [150, 30], [300, 150]], // 慢慢移进来
  [4.0, 6.6, [300, 150], [300, 150]], // 停在水里：好奇的居民凑过来
  [6.6, 7.3, [300, 150], 'orca'], // 挪到小虎鲸身上，点它
  [7.3, 8.0, 'orca', 'orca'],
  [8.0, 8.9, 'orca', FEED], // 卡片上：喂一粒
  [8.9, 11.2, FEED, FEED],
  [11.2, 11.8, FEED, PET], // 摸一摸
  [11.8, 13.0, PET, PET],
  [13.0, 13.5, PET, CARD_CLOSE],
  [13.5, 14.0, CARD_CLOSE, CARD_CLOSE],
  [15.5, 15.72, [60, 40], [470, 215]], // 猛地划过去：受惊
  [15.72, 16.2, [470, 215], [545, 300]],
  [18.4, 19.4, [320, 40], STARFISH], // 点海星投饵
  [19.4, 20.2, STARFISH, STARFISH],
  [22.0, 22.8, [420, 150], TAB], // 翻开手帐
  [22.8, 23.6, TAB, TAB],
  [23.6, 24.4, TAB, [432, 236]], // 停在手帐的页边，不挡字
  [24.4, 27.2, [432, 236], [432, 236]],
];
/** 点击脚本：[秒, 点在哪]，到点执行一次。 */
const CLICKS = [
  [7.4, 'orca'],
  [9.2, FEED],
  [12.0, PET],
  [13.7, CARD_CLOSE],
  [19.5, STARFISH],
  [23.0, TAB],
];

app.commandLine.appendSwitch('force-device-scale-factor', String(SCALE));
app.whenReady().then(() => {
  fs.mkdirSync(outDir, { recursive: true });
  const { species, problems } = scanCreatures([path.join(__dirname, '..', 'sea')]);
  for (const problem of problems) console.log(problem);
  const win = new BrowserWindow({
    width: WORLD.w,
    height: WORLD.h,
    transparent: true,
    frame: false,
    show: true,
    webPreferences: { preload: path.join(appSrc, 'reef-preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  const js = (code) => win.webContents.executeJavaScript(code);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** 把脚本里的一个点解析成海域坐标。 */
  async function resolve(point, status) {
    if (Array.isArray(point)) return point;
    if (point.startsWith('#')) {
      const box = await js(`window.__reef.rect(${JSON.stringify(point)})`);
      return box ? [box.x, box.y] : null;
    }
    const creature = status.creatures.find((item) => item.id.startsWith(point));
    return creature ? [creature.x, creature.y] : null;
  }

  async function cursorAt(t, status) {
    for (const [from, to, a, b] of CURSOR) {
      if (t < from || t >= to) continue;
      const [start, end] = [await resolve(a, status), await resolve(b, status)];
      if (!start || !end) return null;
      const k = (t - from) / (to - from);
      const ease = k * k * (3 - 2 * k);
      return { x: start[0] + (end[0] - start[0]) * ease, y: start[1] + (end[1] - start[1]) * ease };
    }
    return null;
  }

  ipcMain.on('reef:interactive', () => {});
  ipcMain.on('reef:stats', () => {});
  ipcMain.on('reef:menu', () => {});
  ipcMain.on('reef:ready', async () => {
    const url = (item, file) => pathToFileURL(path.join(item.dir, file)).href;
    // 假装这片海已经养了几天：手帐里才有东西可看
    win.webContents.send('reef:init', {
      corner: 'right',
      awayMs: 9.5 * HOUR,
      stats: { created: new Date(Date.now() - 2 * 24 * HOUR).toISOString(), fed: 12, petted: 30, bonds: { 'orca-0': 8, 'puffer-0': 3, 'butterfly-0': 5, 'butterfly-1': 2 } },
      species: [...species.values()].map((item) => {
        const look = lookOf(item, lookName);
        return { ...item, imageUrl: url(item, look.image), puffedUrl: look.puffedImage ? url(item, look.puffedImage) : null };
      }),
    });
    for (let waited = 0; waited < 100 && !(await js('Boolean(window.__reef.status())')); waited += 1) await sleep(50);
    await js('window.__reef.manual(true)');
    await sleep(1200); // 等窗口真正画出第一帧，否则截图会失败
    const pending = [...CLICKS];
    const total = Math.round(seconds * FPS);
    const log = [];
    const trail = []; // 每帧的鼠标位置和点击，合成视频时用来画光标
    for (let frame = 0; frame < total; frame += 1) {
      const t = frame / FPS;
      const status = await js('window.__reef.status()');
      const cursor = await cursorAt(t, status);
      await js(`window.__reef.cursor(${JSON.stringify(cursor)}, ${Math.round(t * 1000)})`);
      let click = false;
      while (pending.length > 0 && pending[0][0] <= t) {
        const at = await resolve(pending.shift()[1], status);
        if (at) await js(`window.__reef.click(${JSON.stringify({ x: at[0], y: at[1] })})`);
        click = true;
      }
      trail.push({ cursor, click });
      await js(`window.__reef.advance(${1 / FPS})`);
      await js('new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))'); // 等这一帧真正上屏再截
      const image = await win.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, `f_${String(frame).padStart(4, '0')}.png`), image.toPNG());
      if (frame % FPS === 0) log.push({ t, ...status });
    }
    fs.writeFileSync(path.join(outDir, 'status.json'), JSON.stringify(log, null, 1));
    fs.writeFileSync(path.join(outDir, 'cursor.json'), JSON.stringify(trail));
    console.log(`RECORDED ${total} frames -> ${outDir}`);
    app.quit();
  });
  win.loadFile(path.join(appSrc, 'renderer', 'reef.html'));
});
