/**
 * 宠物包：一个文件夹 = 一种宠物，里面是 pet.json 和若干透明视频（<动画名>.webm）。
 * 这里只负责读取与校验，把配置整理成程序内部统一的形状；引用了不存在的视频会被剔除并给出提示。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_PHYSICS } = require('./physics.js');

const VIDEO_EXT = '.webm';
const DEFAULT_SIZE = 360;
/** 身体在 16:9 画框里的默认位置：与素材提示词约定一致（左右 25%~75%，头顶约 15%，脚底约 88%）。 */
const DEFAULT_BODY = Object.freeze({ left: 0.25, right: 0.75, top: 0.15, bottom: 0.88 });

const clamp01 = (value, fallback) => (typeof value === 'number' && value >= 0 && value <= 1 ? value : fallback);

/** 只保留确实有视频文件的动画名。 */
function existing(names, available, warnings, label) {
  if (!Array.isArray(names)) return [];
  return names.filter((name) => {
    if (typeof name === 'string' && available.has(name)) return true;
    warnings.push(`${label} 引用的动画「${name}」没有对应的视频文件，已忽略`);
    return false;
  });
}

/**
 * 把 pet.json 的内容整理成成品配置。
 * @param raw 解析后的 pet.json
 * @param available 该文件夹里实际存在的动画名集合
 * @returns {pack, warnings}；pack 为 null 表示这个包不可用（warnings 里有原因）
 */
function normalizePack(id, dir, raw, available) {
  const warnings = [];
  const src = raw && typeof raw.animations === 'object' && raw.animations !== null ? raw.animations : {};
  const idle = existing(src.idle, available, warnings, 'idle');
  if (idle.length === 0) {
    warnings.push('至少需要一个可用的待机动画（animations.idle）');
    return { pack: null, warnings };
  }
  const categories = (Array.isArray(src.categories) ? src.categories : [])
    .map((category, index) => ({
      id: typeof category.id === 'string' && category.id ? category.id : `分类${index + 1}`,
      weight: typeof category.weight === 'number' && category.weight > 0 ? category.weight : 0,
      actions: existing(category.actions, available, warnings, `categories[${index}]`),
    }))
    .filter((category) => category.actions.length > 0);
  const sleep = (Array.isArray(src.sleep) ? src.sleep : [])
    .map((set, index) => ({
      start: existing(set.start, available, warnings, `sleep[${index}].start`),
      loop: existing(set.loop, available, warnings, `sleep[${index}].loop`),
      end: existing(set.end, available, warnings, `sleep[${index}].end`),
    }))
    .filter((set) => set.start.length > 0 && set.loop.length > 0 && set.end.length > 0);

  const body = raw.body && typeof raw.body === 'object' ? raw.body : {};
  const physics = raw.physics && typeof raw.physics === 'object' ? raw.physics : {};
  const num = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback);

  return {
    warnings,
    pack: {
      id,
      dir,
      name: typeof raw.name === 'string' && raw.name ? raw.name : id,
      size: Math.round(Math.min(Math.max(num(raw.size, DEFAULT_SIZE), 120), 1200)),
      body: {
        left: clamp01(body.left, DEFAULT_BODY.left),
        right: clamp01(body.right, DEFAULT_BODY.right),
        top: clamp01(body.top, DEFAULT_BODY.top),
        bottom: clamp01(body.bottom, DEFAULT_BODY.bottom),
      },
      physics: {
        gravity: num(physics.gravity, DEFAULT_PHYSICS.gravity),
        restitution: Math.min(num(physics.restitution, DEFAULT_PHYSICS.restitution), 0.98),
        friction: num(physics.friction, DEFAULT_PHYSICS.friction),
        throwPower: num(physics.throwPower, DEFAULT_PHYSICS.throwPower),
        ceilingBounce: typeof physics.ceilingBounce === 'boolean' ? physics.ceilingBounce : DEFAULT_PHYSICS.ceilingBounce,
      },
      animations: {
        idle,
        clicks: existing(src.clicks, available, warnings, 'clicks'),
        drag: existing(src.drag, available, warnings, 'drag'),
        impacts: existing(src.impacts, available, warnings, 'impacts'),
        categories,
        sleep,
        idleWeight: num(src.idleWeight, 60),
      },
      all: [...available].sort((a, b) => a.localeCompare(b, 'zh')),
    },
  };
}

/** 读取一个宠物包文件夹；不可用时 pack 为 null。 */
function loadPack(dir) {
  const id = path.basename(dir);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'pet.json'), 'utf8'));
  } catch (error) {
    return { pack: null, warnings: [`pet.json 读取失败：${error.message}`] };
  }
  const available = new Set(
    fs
      .readdirSync(dir)
      .filter((file) => file.toLowerCase().endsWith(VIDEO_EXT))
      .map((file) => file.slice(0, -VIDEO_EXT.length)),
  );
  return normalizePack(id, dir, raw, available);
}

/**
 * 扫描若干根目录下的全部宠物包；后面的根目录覆盖前面同名的包（用户自己的覆盖内置的）。
 * @returns {packs: Map<id, pack>, problems: string[]}
 */
function scanPacks(roots) {
  const packs = new Map();
  const problems = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue; // 根目录不存在很正常（比如用户还没放过自己的宠物）
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      if (!fs.existsSync(path.join(dir, 'pet.json'))) continue;
      const { pack, warnings } = loadPack(dir);
      for (const warning of warnings) problems.push(`[${entry.name}] ${warning}`);
      if (pack) packs.set(pack.id, pack);
    }
  }
  return { packs, problems };
}

module.exports = { VIDEO_EXT, DEFAULT_BODY, normalizePack, loadPack, scanPacks };
