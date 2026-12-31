/**
 * 海域窗口的渲染端：画水、布景、海草、居民和气泡，并把鼠标交给模拟（core/sea.js）。
 * 谁在哪、什么心情由模拟决定；这里只管"画出来"和"上报鼠标"。
 */
'use strict';

const { WORLD, WATER_SOLID, floorY, waterDepth, Sea } = window.SeaCore;
const canvas = document.getElementById('sea');
const ctx = canvas.getContext('2d');

const FRAME_GAP_MS = 30; // 约 30 帧/秒：桌面摆件不需要更高，省电
const STARFISH = { x: WORLD.w - 66, y: WORLD.h - 30, size: 50 }; // 沙地上的海星：点它喂食，右键是菜单
const HINT_SECONDS = 9;
const UI_MIN_SCALE = 0.75; // 窗口小于这个比例时纸片上的字看不清：不弹卡片、不开手帐（与主进程的菜单一致）
/** 海草丛。tone：green 绿、teal 远处的青、rose 偏粉的红藻。 */
const WEEDS = [
  { x: 70, y: 6, blades: 3, height: 46, front: false, tone: 'teal' },
  { x: 196, y: 4, blades: 4, height: 64, front: false, tone: 'teal' },
  { x: 300, y: 0, blades: 3, height: 44, front: false, tone: 'rose' },
  { x: 398, y: 2, blades: 3, height: 56, front: false, tone: 'teal' },
  { x: 536, y: -8, blades: 3, height: 58, front: false, tone: 'teal' },
  { x: 138, y: 62, blades: 4, height: 82, front: true, tone: 'green' },
  { x: 232, y: 64, blades: 3, height: 46, front: true, tone: 'green' },
  { x: 330, y: 60, blades: 5, height: 92, front: true, tone: 'green' },
];
const WEED_TONES = {
  green: ['rgb(24, 150, 104)', 'rgb(160, 234, 142)', 'rgba(220, 255, 200, 0.4)'],
  teal: ['rgba(30, 140, 140, 0.85)', 'rgba(110, 214, 180, 0.85)', 'rgba(210, 255, 236, 0.28)'],
  rose: ['rgba(232, 120, 140, 0.9)', 'rgba(255, 196, 184, 0.9)', 'rgba(255, 240, 230, 0.4)'],
};

let sea = null;
let generation = 0;
let mirrored = false; // 贴在左下角时整幅画面左右镜像
let pixel = 1; // 一个海域单位等于多少画布像素
let backdrop = null; // 静态层：水色 + 布景
let mask = null; // 水域外形的透明度蒙版
let rays = null; // 预先模糊好的光柱
let caustics = null; // 可平铺的水底光斑纹理
let causticScratch = null;
let reefImage = null;
let starImage = null;
let particles = [];
/** 水里漂着的微粒：很小很淡，只是让水看起来有厚度。 */
const specks = Array.from({ length: 30 }, (_, i) => ({
  x: (i * 97.3) % WORLD.w,
  y: (i * 53.7) % WORLD.h,
  r: 0.5 + ((i * 7) % 10) / 11,
  drift: 2 + ((i * 13) % 7),
  seed: i * 1.9,
}));
let clock = 0; // 画面用的时间（秒）
let lastDraw = 0;
let manual = false; // 录制预览时改由外部逐帧推进
let hovered = null; // { kind: 'creature' | 'starfish', creature? }
let overUi = null; // 鼠标正指着的纸片（卡片、手帐或纸签）
let lastClient = null; // 鼠标最后的窗口坐标；不在窗口里时为 null
let interactive = false;
let createdAt = '';
let notice = null; // 主进程让海里冒的一句话：{ text, until }；until 为 null 表示一直留着
let castNow = ''; // 现在海里住着谁（种类和数量），用来判断一次设置变化是不是只换了长相
let awayMs = null;
let starPulse = 0;
let bubbleTimer = 1;
let savedStats = { fed: 0, petted: 0 };
let statsTimer = 0;
let everFed = false;

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const smooth = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`图片加载失败：${url}`));
    image.src = url;
  });
}

/** 水域蒙版：在模拟用的外形上加一点起伏，边缘不那么规整。 */
function buildMask() {
  const w = Math.round(WORLD.w / 2);
  const h = Math.round(WORLD.h / 2);
  const small = new OffscreenCanvas(w, h);
  const sctx = small.getContext('2d');
  const data = sctx.createImageData(w, h);
  for (let j = 0; j < h; j += 1) {
    for (let i = 0; i < w; i += 1) {
      const x = (i + 0.5) * 2;
      const y = (j + 0.5) * 2;
      const angle = Math.atan2(WORLD.h - y, WORLD.w - x);
      const depth = waterDepth(x, y) + 0.028 * Math.sin(angle * 7 + 0.8) + 0.016 * Math.sin(angle * 13 + 2.1);
      const alpha = 1 - smooth(WATER_SOLID, 1, depth);
      const k = (j * w + i) * 4;
      data.data[k] = 255;
      data.data[k + 1] = 255;
      data.data[k + 2] = 255;
      data.data[k + 3] = Math.round(alpha * 255);
    }
  }
  sctx.putImageData(data, 0, 0);
  return small;
}

/** 静态层：水的颜色、布景和一层让布景"泡在水里"的薄雾。 */
function buildBackdrop() {
  const layer = new OffscreenCanvas(canvas.width, canvas.height);
  const lctx = layer.getContext('2d');
  lctx.scale(pixel, pixel);
  const water = lctx.createLinearGradient(0, 0, 0, WORLD.h);
  water.addColorStop(0, 'rgba(146, 230, 228, 0.8)');
  water.addColorStop(0.45, 'rgba(78, 202, 214, 0.87)');
  water.addColorStop(1, 'rgba(34, 148, 180, 0.93)');
  lctx.fillStyle = water;
  lctx.fillRect(0, 0, WORLD.w, WORLD.h);
  const glow = lctx.createRadialGradient(WORLD.w * 0.78, 0, 10, WORLD.w * 0.78, 0, WORLD.h * 0.9);
  glow.addColorStop(0, 'rgba(255, 255, 255, 0.38)');
  glow.addColorStop(1, 'rgba(255, 255, 255, 0)');
  lctx.fillStyle = glow;
  lctx.fillRect(0, 0, WORLD.w, WORLD.h);
  if (reefImage) lctx.drawImage(reefImage, 0, 0, WORLD.w, WORLD.h);
  const haze = lctx.createLinearGradient(0, WORLD.h * 0.45, 0, WORLD.h);
  haze.addColorStop(0, 'rgba(60, 190, 205, 0)');
  haze.addColorStop(0.35, 'rgba(70, 198, 212, 0.24)');
  haze.addColorStop(1, 'rgba(50, 170, 198, 0.06)');
  lctx.fillStyle = haze;
  lctx.fillRect(0, WORLD.h * 0.45, WORLD.w, WORLD.h * 0.55);
  return layer;
}

/** 光柱：先画成硬边的斜条再整体模糊，每帧只需把这张图挪一挪、调调透明度。 */
function buildRays() {
  const layer = new OffscreenCanvas(Math.round(WORLD.w * 1.5), WORLD.h);
  const lctx = layer.getContext('2d');
  lctx.filter = 'blur(7px)';
  const slant = WORLD.h * 0.42;
  for (let i = 0; i < 9; i += 1) {
    const x = 60 + i * 96 + ((i * 37) % 30);
    const width = 16 + ((i * 11) % 4) * 9;
    const fill = lctx.createLinearGradient(0, 0, 0, WORLD.h * 0.92);
    fill.addColorStop(0, `rgba(255, 255, 255, ${0.5 + 0.12 * (i % 3)})`);
    fill.addColorStop(1, 'rgba(255, 255, 255, 0)');
    lctx.fillStyle = fill;
    lctx.beginPath();
    lctx.moveTo(x - width / 2, -10);
    lctx.lineTo(x + width / 2, -10);
    lctx.lineTo(x + width / 2 - slant + 12, WORLD.h);
    lctx.lineTo(x - width / 2 - slant - 12, WORLD.h);
    lctx.closePath();
    lctx.fill();
  }
  return layer;
}

/** 水底光斑：几组互相扭曲的正弦波，取它们过零的细线，连成一张亮线网；频率取整数所以能无缝平铺。 */
function buildCaustics() {
  const size = 192;
  const layer = new OffscreenCanvas(size, size);
  const lctx = layer.getContext('2d');
  const data = lctx.createImageData(size, size);
  for (let j = 0; j < size; j += 1) {
    for (let i = 0; i < size; i += 1) {
      const x = (i / size) * Math.PI * 2;
      const y = (j / size) * Math.PI * 2;
      const a = Math.abs(Math.sin(2 * x + y + 1.5 * Math.sin(x - 2 * y)));
      const b = Math.abs(Math.sin(-x + 3 * y + 1.3 * Math.sin(2 * x + y + 1)));
      const c = Math.abs(Math.sin(3 * x + y + 1.2 * Math.sin(-x + 2 * y + 2)));
      const line = Math.pow(1 - Math.min(a, b, c), 15);
      const k = (j * size + i) * 4;
      data.data[k] = 255;
      data.data[k + 1] = 255;
      data.data[k + 2] = 240;
      data.data[k + 3] = Math.round(line * 255);
    }
  }
  lctx.putImageData(data, 0, 0);
  return layer;
}

/** 现在的大小下纸质界面用不用得上。 */
const paperOn = () => window.innerWidth / WORLD.w >= UI_MIN_SCALE;

function resize() {
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(window.innerWidth * ratio));
  canvas.height = Math.max(1, Math.round(window.innerHeight * ratio));
  pixel = canvas.width / WORLD.w;
  window.ReefUI.scale(window.innerWidth / WORLD.w);
  if (!paperOn()) window.ReefUI.hide();
  document.getElementById('ui').hidden = !paperOn();
  mask = mask || buildMask();
  rays = rays || buildRays();
  caustics = caustics || buildCaustics();
  causticScratch = causticScratch || new OffscreenCanvas(WORLD.w, Math.round(WORLD.h * 0.5));
  backdrop = buildBackdrop();
}

/** 在海域坐标 (x, y) 处画不该被镜像的东西（文字、符号）。 */
function upright(x, y, paint) {
  ctx.save();
  ctx.translate(x, y);
  if (mirrored) ctx.scale(-1, 1);
  paint();
  ctx.restore();
}

function drawRays() {
  // 两层光柱以不同的速度左右缓缓摆动，明暗此起彼伏
  for (let layer = 0; layer < 2; layer += 1) {
    const sway = Math.sin(clock * (0.11 + layer * 0.05) + layer * 2) * 26;
    ctx.globalAlpha = 0.2 + 0.12 * Math.sin(clock * (0.5 + layer * 0.23) + layer * 1.7);
    ctx.drawImage(rays, -WORLD.w * 0.2 - layer * 48 + sway, 0, WORLD.w * 1.5, WORLD.h);
  }
  ctx.globalAlpha = 1;
}

/** 沙地和礁石上晃动的光斑：两层纹理朝不同方向慢慢流，叠在画面下半部，越往上越淡。 */
function drawCaustics() {
  const top = WORLD.h * 0.5;
  const sctx = causticScratch.getContext('2d');
  sctx.globalCompositeOperation = 'source-over';
  sctx.clearRect(0, 0, causticScratch.width, causticScratch.height);
  const size = 176;
  for (let layer = 0; layer < 2; layer += 1) {
    const ox = ((clock * (layer ? -5 : 7)) % size) - size;
    const oy = ((clock * (layer ? 3 : 2)) % size) - size;
    sctx.globalAlpha = layer ? 0.55 : 0.8;
    for (let x = ox; x < causticScratch.width; x += size) {
      for (let y = oy; y < causticScratch.height; y += size) sctx.drawImage(caustics, x, y, size, size);
    }
  }
  sctx.globalAlpha = 1;
  sctx.globalCompositeOperation = 'destination-in';
  const fade = sctx.createLinearGradient(0, 0, 0, causticScratch.height);
  fade.addColorStop(0, 'rgba(0, 0, 0, 0)');
  fade.addColorStop(0.5, 'rgba(0, 0, 0, 0.18)');
  fade.addColorStop(1, 'rgba(0, 0, 0, 1)');
  sctx.fillStyle = fade;
  sctx.fillRect(0, 0, causticScratch.width, causticScratch.height);
  ctx.globalAlpha = 0.15;
  ctx.globalCompositeOperation = 'lighter';
  ctx.drawImage(causticScratch, 0, top, WORLD.w, WORLD.h - top);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
}

function drawSpecks() {
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  for (const speck of specks) {
    const x = (speck.x + clock * speck.drift * 0.6 + Math.sin(clock * 0.4 + speck.seed) * 8) % WORLD.w;
    const y = (speck.y - clock * speck.drift * 0.35 + WORLD.h * 1000) % WORLD.h;
    ctx.globalAlpha = 0.22 + 0.2 * Math.sin(clock * 0.9 + speck.seed);
    ctx.beginPath();
    ctx.arc(x, y, speck.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawWeeds(front) {
  for (const [index, weed] of WEEDS.entries()) {
    if (weed.front !== front) continue;
    const baseY = floorY(weed.x) + weed.y;
    for (let b = 0; b < weed.blades; b += 1) {
      const seed = index * 3.1 + b * 1.7;
      const height = weed.height * (0.62 + 0.38 * Math.abs(Math.sin(seed * 2.4)));
      const segments = 10;
      const length = height / segments;
      const lean = (b - (weed.blades - 1) / 2) * 0.09;
      const half = front ? 4 : 2.9;
      const tone = WEED_TONES[weed.tone];
      const spine = [];
      let x = weed.x + (b - (weed.blades - 1) / 2) * (front ? 9 : 7);
      let y = baseY + (b % 2) * 3;
      // 一片叶子 = 一条越往上越细的带子：先沿中线走一遍，记下左右两条边，再整片填色
      const left = [];
      const right = [];
      for (let i = 0; i <= segments; i += 1) {
        const k = i / segments;
        const sway = Math.sin(clock * 1.05 + seed + k * 2.2) * 0.3 * k + Math.sin(clock * 0.37 + seed * 1.7) * 0.12 * k;
        const angle = -Math.PI / 2 + lean + sway;
        const w = half * (1 - 0.82 * k);
        left.push([x - Math.sin(angle) * w, y + Math.cos(angle) * w]);
        right.push([x + Math.sin(angle) * w, y - Math.cos(angle) * w]);
        spine.push([x, y]);
        x += Math.cos(angle) * length;
        y += Math.sin(angle) * length;
      }
      const fill = ctx.createLinearGradient(0, baseY, 0, baseY - height);
      fill.addColorStop(0, tone[0]);
      fill.addColorStop(1, tone[1]);
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.moveTo(left[0][0], left[0][1]);
      for (const point of left) ctx.lineTo(point[0], point[1]);
      ctx.lineTo(x, y); // 叶尖
      for (const point of right.reverse()) ctx.lineTo(point[0], point[1]);
      ctx.closePath();
      ctx.fill();
      // 中脉：一道细细的亮线，叶子就不那么平
      ctx.strokeStyle = tone[2];
      ctx.lineWidth = front ? 1.1 : 0.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(spine[1][0], spine[1][1]);
      for (let i = 2; i < spine.length - 2; i += 1) ctx.lineTo(spine[i][0], spine[i][1]);
      ctx.stroke();
    }
  }
}

/** 只有一张图的生物：把图竖着切成条，按行波上下错开，看起来就在摆尾。 */
function drawWiggle(image, phase) {
  const slices = 22;
  const w = image.naturalWidth;
  const h = image.naturalHeight;
  const sw = w / slices;
  for (let i = 0; i < slices; i += 1) {
    const u = 1 - (i + 0.5) / slices; // 0 在头（右），1 在尾（左）
    const shift = Math.sin(phase * Math.PI * 2 - u * 3.2) * h * 0.07 * u * u;
    ctx.drawImage(image, i * sw, 0, sw + 1, h, -w / 2 + i * sw, -h / 2 + shift, sw + 1, h);
  }
}

function drawSprite(image, frames, phase) {
  if (frames <= 1) {
    drawWiggle(image, phase);
    return;
  }
  const fw = image.naturalWidth / frames;
  const fh = image.naturalHeight;
  const frame = Math.floor(phase * frames) % frames;
  ctx.drawImage(image, frame * fw, 0, fw, fh, -fw / 2, -fh / 2, fw, fh);
}

function drawCreature(creature) {
  const species = creature.species;
  const near = 0.86 + 0.22 * creature.depth;
  const seed = creature.x * 0 + creature.offset.x;
  const bob = Math.sin(clock * 1.6 + seed) * 2.2;
  // 高兴：往上蹦一下，再左右扭几下
  const joy = creature.happy > 0 ? clamp(1 - creature.happy / 1.5, 0, 1) : 1;
  const hop = creature.happy > 0 ? -12 * Math.sin(Math.PI * Math.min(1, joy * 1.8)) : 0;
  const wiggle = creature.happy > 0 ? Math.sin(joy * Math.PI * 7) * 0.2 * (1 - joy) : 0;
  const p = creature.flip;
  let side = p < 0.5 ? creature.flipFrom * (1 - 2 * p) : creature.facing * (2 * p - 1);
  if (Math.abs(side) < 0.08) side = 0.08 * (side < 0 ? -1 : 1);
  const tilt = clamp(Math.atan2(creature.vy, Math.abs(creature.vx) + 20) * 0.7, -0.35, 0.35);

  // 沙地上的影子：离沙地越近越清楚
  const ground = floorY(creature.x);
  const lift = clamp((ground - creature.y) / 170, 0, 1);
  ctx.fillStyle = `rgba(10, 70, 90, ${(0.16 * (1 - lift)).toFixed(3)})`;
  ctx.beginPath();
  ctx.ellipse(creature.x, ground + 9, creature.size * near * 0.22, 4, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.save();
  ctx.translate(creature.x, creature.y + bob + hop);
  ctx.scale(side, 1);
  ctx.rotate(tilt + wiggle);
  const baseAlpha = 0.84 + 0.16 * creature.depth;
  const unit = (creature.size * near) / (species.img.naturalWidth / species.frames);
  if (species.puffedImg && creature.puff > 0.01) {
    // 鼓起来：两套图交叠着换，同时弹一下
    const puff = creature.puff;
    const tremble = puff > 0.9 ? Math.sin(clock * 38) * 0.012 : 0; // 鼓到头时紧张得微微发抖
    ctx.save();
    ctx.globalAlpha = baseAlpha * (1 - puff);
    ctx.scale(unit * (1 + 0.3 * puff), unit * (1 + 0.3 * puff));
    drawSprite(species.img, species.frames, creature.phase);
    ctx.restore();
    const unitPuffed = (creature.size * near) / (species.puffedImg.naturalWidth / species.puffedFrames);
    ctx.globalAlpha = baseAlpha * puff;
    ctx.scale(unitPuffed * (0.72 + 0.28 * puff + tremble), unitPuffed * (0.72 + 0.28 * puff - tremble));
    drawSprite(species.puffedImg, species.puffedFrames, creature.phase);
  } else {
    ctx.globalAlpha = baseAlpha;
    ctx.scale(unit, unit);
    drawSprite(species.img, species.frames, creature.phase);
  }
  ctx.restore();
}

function drawHeart(size) {
  ctx.beginPath();
  ctx.moveTo(0, size * 0.35);
  ctx.bezierCurveTo(-size, -size * 0.3, -size * 0.45, -size, 0, -size * 0.4);
  ctx.bezierCurveTo(size * 0.45, -size, size, -size * 0.3, 0, size * 0.35);
  ctx.fill();
}

function drawEmote(creature) {
  const emote = creature.emote;
  if (!emote) return;
  const near = 0.86 + 0.22 * creature.depth;
  const pop = Math.min(1, emote.age / 0.16);
  const scale = pop < 1 ? 0.4 + 0.75 * pop : 1 + 0.15 * Math.max(0, 1 - (emote.age - 0.16) / 0.12);
  const fade = clamp((1.4 - emote.age) / 0.3, 0, 1);
  const lift = creature.size * near * (0.26 + 0.1 * creature.puff) + 14;
  upright(creature.x + creature.facing * creature.size * 0.16, creature.y - lift, () => {
    ctx.globalAlpha = fade;
    ctx.scale(scale, scale);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
    ctx.beginPath();
    ctx.arc(0, 0, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-4, 9);
    ctx.lineTo(0, 16);
    ctx.lineTo(4, 9);
    ctx.fill();
    if (emote.kind === 'heart') {
      ctx.fillStyle = '#ff6f91';
      ctx.translate(0, 1.5);
      drawHeart(7.5);
    } else {
      ctx.fillStyle = emote.kind === 'alarm' ? '#ff6a3d' : '#3a9ad9';
      ctx.font = '800 15px -apple-system, "PingFang SC", "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(emote.kind === 'alarm' ? '!' : '?', 0, 1);
    }
  });
}

function spawnBubble(x, y, big) {
  particles.push({
    type: 'bubble',
    x,
    y,
    vx: (Math.random() - 0.5) * 8,
    vy: -(18 + Math.random() * 20),
    r: (big ? 2.6 : 1.4) + Math.random() * 1.8,
    wobble: Math.random() * 6.28,
    age: 0,
    life: 9,
  });
}

function takeEvents() {
  for (const event of sea.drainEvents()) {
    if (event.type === 'bubbles') {
      for (let i = 0; i < event.count; i += 1) spawnBubble(event.x + (Math.random() - 0.5) * 24, event.y + (Math.random() - 0.5) * 14, true);
    } else if (event.type === 'hearts') {
      for (let i = 0; i < event.count; i += 1) {
        particles.push({ type: 'heart', x: event.x + (i - 1) * 12, y: event.y, vx: (i - 1) * 7, vy: -26 - i * 4, r: 5, wobble: i * 2, age: -i * 0.12, life: 1.5 });
      }
    } else if (event.type === 'eat') {
      for (let i = 0; i < 5; i += 1) {
        particles.push({ type: 'crumb', x: event.x, y: event.y, vx: (Math.random() - 0.5) * 46, vy: (Math.random() - 0.6) * 40, r: 1.3, wobble: 0, age: 0, life: 0.7 });
      }
      spawnBubble(event.x, event.y, false);
    } else if (event.type === 'plop') {
      for (let i = 0; i < 4; i += 1) spawnBubble(event.x + (Math.random() - 0.5) * 40, 26 + Math.random() * 12, false);
    }
  }
}

function stepParticles(dt) {
  bubbleTimer -= dt;
  if (bubbleTimer <= 0) {
    const x = WORLD.w * (0.3 + 0.66 * Math.random());
    spawnBubble(x, floorY(x) + 4, Math.random() < 0.3);
    bubbleTimer = 0.9 + Math.random() * 1.8;
  }
  for (const particle of particles) {
    particle.age += dt;
    if (particle.age < 0) continue;
    particle.x += (particle.vx + Math.sin(clock * 3 + particle.wobble) * (particle.type === 'bubble' ? 7 : 3)) * dt;
    particle.y += particle.vy * dt;
    if (particle.type === 'crumb') particle.vy += 60 * dt;
  }
  particles = particles.filter((particle) => particle.age < particle.life && particle.y > 6 && (particle.type !== 'bubble' || waterDepth(particle.x, particle.y) < 0.9));
}

function drawParticles() {
  for (const particle of particles) {
    if (particle.age < 0) continue;
    const left = 1 - particle.age / particle.life;
    if (particle.type === 'bubble') {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(particle.x, particle.y, particle.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (particle.type === 'heart') {
      ctx.save();
      ctx.globalAlpha = clamp(left * 2, 0, 1);
      ctx.translate(particle.x, particle.y);
      ctx.fillStyle = '#ff7d9c';
      drawHeart(particle.r * (0.7 + 0.5 * (1 - left)));
      ctx.restore();
    } else {
      ctx.fillStyle = `rgba(214, 140, 70, ${clamp(left * 1.5, 0, 1).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(particle.x, particle.y, particle.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawFood() {
  for (const pellet of sea.food) {
    const fade = pellet.rest > 19 ? clamp((22 - pellet.rest) / 3, 0, 1) : 1;
    ctx.fillStyle = `rgba(196, 116, 52, ${fade.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(pellet.x, pellet.y, 3.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(255, 214, 160, ${(0.85 * fade).toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(pellet.x - 0.9, pellet.y - 1, 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawStarfish() {
  if (!starImage) return;
  const over = hovered && hovered.kind === 'starfish';
  const breathe = 1 + 0.025 * Math.sin(clock * 1.4);
  const pulse = starPulse > 0 ? 0.22 * Math.sin(Math.PI * (1 - starPulse)) : 0;
  const scale = breathe * (over ? 1.13 : 1) + pulse;
  ctx.save();
  ctx.translate(STARFISH.x, STARFISH.y);
  ctx.rotate(over ? Math.sin(clock * 9) * 0.06 : 0);
  ctx.scale(scale, scale);
  ctx.drawImage(starImage, -STARFISH.size / 2, -STARFISH.size / 2, STARFISH.size, STARFISH.size);
  ctx.restore();
}

/** 第一次用时的提示：告诉人海星能点。画在最上层，不会被海草挡住。 */
function drawHint() {
  let text;
  let fade;
  if (notice) {
    // 主进程的通知（更新之类）优先于新手提示
    if (notice.until !== null && clock >= notice.until) {
      notice = null;
      return;
    }
    text = notice.text;
    fade = clamp((clock - notice.since) / 0.4, 0, 1) * (notice.until === null ? 1 : clamp((notice.until - clock) / 0.6, 0, 1));
  } else {
    if (everFed || clock >= HINT_SECONDS) return;
    text = paperOn() ? '点居民看卡片 · 点海星喂食' : '点海星喂食 · 右键有菜单';
    fade = clamp(clock / 0.4, 0, 1) * clamp((HINT_SECONDS - clock) / 0.6, 0, 1);
  }
  upright(STARFISH.x - 4, STARFISH.y - 44, () => {
    ctx.globalAlpha = fade;
    ctx.font = '600 12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    const width = ctx.measureText(text).width + 18;
    const left = mirrored ? -22 : -width + 26; // 气泡朝屏幕里侧展开：海在左下角时向右，在右下角时向左
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.beginPath();
    ctx.roundRect(left, -13, width, 26, 13);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(2, 12);
    ctx.lineTo(8, 21);
    ctx.lineTo(13, 12);
    ctx.fill();
    ctx.fillStyle = '#17687c';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + 9, 0.5);
  });
}

function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (mirrored) ctx.setTransform(-pixel, 0, 0, pixel, canvas.width, 0);
  else ctx.setTransform(pixel, 0, 0, pixel, 0, 0);
  ctx.imageSmoothingQuality = 'high'; // 序列帧比屏幕上画的大，缩小时用高质量采样，边缘才不发虚、不闪
  ctx.drawImage(backdrop, 0, 0, WORLD.w, WORLD.h);
  drawCaustics();
  drawRays();
  drawSpecks();
  drawWeeds(false);
  drawStarfish();
  const order = [...sea.creatures].sort((a, b) => a.depth - b.depth);
  for (const creature of order) drawCreature(creature);
  drawFood();
  drawWeeds(true);
  drawParticles();
  for (const creature of order) drawEmote(creature);
  drawHint();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'destination-in'; // 最后按水域外形裁掉：游到边上的鱼会隐进雾里
  ctx.drawImage(mask, 0, 0, WORLD.w, WORLD.h);
  ctx.globalCompositeOperation = 'source-over';
}

/** 推进 dt 秒并重画。 */
function advance(dt) {
  if (!sea) return;
  let left = Math.min(dt, 0.2);
  while (left > 0.0005) {
    const step = Math.min(left, 0.04);
    sea.step(step);
    left -= step;
  }
  clock += dt;
  // 鼠标不动时也要重新判断它指着谁：鱼会自己游走、纸片会自己收起，之后这里就该恢复点击穿透
  if (lastClient) {
    overUi = window.ReefUI.panelOf(document.elementFromPoint(lastClient.x, lastClient.y));
    hovered = overUi || !sea.cursor.inside ? null : targetAt(sea.cursor);
    setInteractive(overUi !== null || hovered !== null);
  }
  window.ReefUI.tick(dt, overUi);
  starPulse = Math.max(0, starPulse - dt / 0.35);
  takeEvents();
  stepParticles(dt);
  draw();
  statsTimer += dt;
  if (statsTimer > 3 && (sea.stats.fed !== savedStats.fed || sea.stats.petted !== savedStats.petted)) {
    savedStats = { fed: sea.stats.fed, petted: sea.stats.petted };
    statsTimer = 0;
    window.reef.saveStats({ ...savedStats, bonds: sea.bonds() });
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  if (manual || !sea) return;
  if (now - lastDraw < FRAME_GAP_MS) return;
  const dt = lastDraw === 0 ? 0.033 : (now - lastDraw) / 1000;
  lastDraw = now;
  advance(dt);
}

function feed() {
  if (!sea) return;
  sea.dropFood(WORLD.w * (0.42 + 0.4 * Math.random()));
  starPulse = 1;
  everFed = true;
}

// ---- 鼠标 ----

function toWorld(event) {
  const x = (event.clientX / window.innerWidth) * WORLD.w;
  return { x: mirrored ? WORLD.w - x : x, y: (event.clientY / window.innerHeight) * WORLD.h };
}

function targetAt(point) {
  if (!sea) return null;
  if (Math.hypot(point.x - STARFISH.x, point.y - STARFISH.y) < STARFISH.size * 0.46) return { kind: 'starfish' };
  const creature = sea.hitTest(point.x, point.y);
  return creature ? { kind: 'creature', creature } : null;
}

function setInteractive(on) {
  if (interactive === on) return;
  interactive = on;
  document.body.classList.toggle('over-target', on);
  window.reef.setInteractive(on); // 只有指着居民或海星时才接管鼠标，其余地方点击照常穿透到桌面
}

/** panel：鼠标正指着的纸片。指着纸片时，对海里来说鼠标"不在"，鱼不会因为你翻手帐而受惊。 */
function pointerMoved(point, now, panel = null) {
  if (!sea) return;
  overUi = panel;
  sea.setCursor(panel ? null : point, now);
  hovered = panel || !point ? null : targetAt(point);
  setInteractive(panel !== null || hovered !== null);
}

/** 在海里点了一下：海星是投饵；居民是摸一下并翻出它的卡片；点空处收起卡片。 */
function clickAt(point) {
  const target = targetAt(point);
  if (!target) {
    window.ReefUI.closeCard();
  } else if (target.kind === 'starfish') {
    feed();
  } else {
    sea.poke(target.creature.id);
    if (paperOn()) window.ReefUI.openCard(target.creature);
  }
}

window.addEventListener('mousemove', (event) => {
  lastClient = { x: event.clientX, y: event.clientY };
  pointerMoved(toWorld(event), performance.now(), window.ReefUI.panelOf(event.target));
});
window.addEventListener('mouseleave', () => {
  lastClient = null;
  pointerMoved(null, performance.now());
});
window.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !sea) return;
  if (window.ReefUI.panelOf(event.target)) return; // 纸片上的点击由纸片自己处理
  clickAt(toWorld(event));
});
window.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  if (window.ReefUI.panelOf(event.target)) return;
  const target = targetAt(toWorld(event));
  if (target) window.reef.menu({ name: target.kind === 'creature' ? target.creature.species.name : null });
});
window.addEventListener('resize', () => {
  resize();
  if (sea) draw();
});

// ---- 与主进程 ----

window.reef.onInit(async (data) => {
  generation += 1;
  const mine = generation;
  try {
    const [reef, star, species] = await Promise.all([
      reefImage || loadImage('assets/reef.png'),
      starImage || loadImage('assets/starfish.png'),
      Promise.all(
        data.species.map(async (item) => ({
          ...item,
          img: await loadImage(item.imageUrl),
          puffedImg: item.puffedUrl ? await loadImage(item.puffedUrl) : null,
        })),
      ),
    ]);
    if (mine !== generation) return; // 已被更新的设置覆盖
    reefImage = reef;
    starImage = star;
    const cast = species.map((item) => `${item.id}×${item.count}`).join(',');
    if (sea && cast === castNow && mirrored === (data.corner === 'left')) {
      // 居民和位置都没变，只是换了长相：鱼留在原地，换上新的图
      const fresh = new Map(species.map((item) => [item.id, item]));
      for (const creature of sea.creatures) {
        const next = fresh.get(creature.species.id);
        creature.species.img = next.img;
        creature.species.puffedImg = next.puffedImg;
      }
      window.ReefUI.hide();
      draw();
      return;
    }
    castNow = cast;
    mirrored = data.corner === 'left';
    sea = new Sea(species, Math.random, data.stats.bonds);
    sea.stats.fed = data.stats.fed;
    sea.stats.petted = data.stats.petted;
    savedStats = { fed: data.stats.fed, petted: data.stats.petted };
    everFed = data.stats.fed > 0;
    createdAt = data.stats.created;
    awayMs = data.awayMs;
    particles = [];
    hovered = null;
    window.ReefUI.reset();
    resize();
    draw();
  } catch (error) {
    console.error(error.message);
  }
});

window.reef.onCommand((command) => {
  if (command.type === 'feed') feed();
  else if (command.type === 'book' && sea && paperOn()) window.ReefUI.toggleBook(true);
  else if (command.type === 'notice') {
    notice = command.text ? { text: command.text, since: clock, until: command.seconds ? clock + command.seconds : null } : null;
  }
});

window.ReefUI.init({
  sea: () => sea,
  mirrored: () => mirrored,
  created: () => createdAt,
  awayMs: () => awayMs,
  pet: (creature) => sea.poke(creature.id),
  feed: (creature) => {
    sea.dropFood(creature.x + creature.facing * 24, 1); // 落在它面前
    everFed = true;
  },
});

/** 供自检和预览录制使用。 */
window.__reef = {
  status: () =>
    sea && {
      time: Number(sea.time.toFixed(2)),
      food: sea.food.length,
      stats: sea.stats,
      creatures: sea.creatures.map((c) => ({ id: c.id, x: Math.round(c.x), y: Math.round(c.y), mood: c.mood, puff: Number(c.puff.toFixed(2)) })),
    },
  manual: (on) => {
    manual = on;
  },
  advance,
  /** 模拟鼠标移到海域坐标 point（null = 移出窗口）。 */
  cursor: (point, now) => {
    if (!point) {
      lastClient = null;
      pointerMoved(null, now);
      return;
    }
    const x = mirrored ? WORLD.w - point.x : point.x;
    lastClient = { x: (x / WORLD.w) * window.innerWidth, y: (point.y / WORLD.h) * window.innerHeight };
    pointerMoved(point, now, window.ReefUI.panelOf(document.elementFromPoint(lastClient.x, lastClient.y)));
  },
  /** 模拟在海域坐标 point 处点一下：点到纸片上的按钮就按下它，否则按点在海里处理。 */
  click: (point) => {
    const x = mirrored ? WORLD.w - point.x : point.x;
    const element = document.elementFromPoint((x / WORLD.w) * window.innerWidth, (point.y / WORLD.h) * window.innerHeight);
    if (window.ReefUI.panelOf(element)) element.click();
    else clickAt(point);
  },
  /** 纸片在海域坐标里的位置，录预览时用来把鼠标移过去。 */
  rect: (selector) => {
    const element = document.querySelector(selector);
    if (!element || element.closest('[hidden]')) return null;
    const box = element.getBoundingClientRect();
    const k = WORLD.w / window.innerWidth;
    const left = mirrored ? WORLD.w - box.right * k : box.left * k;
    return { x: left + (box.width * k) / 2, y: (box.top + box.height / 2) * k, w: box.width * k, h: box.height * k };
  },
};

requestAnimationFrame(frame);
window.reef.ready();
