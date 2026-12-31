/**
 * 海洋生物包：一个文件夹 = 一种生物，里面是 creature.json 和它的图片。
 * 图片可以是横向排开的游动序列帧，也可以只是一张朝右的侧面图（程序会让它自己摆尾）。
 * 这里只负责读取与校验，把配置整理成程序内部统一的形状。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { WORLD } = require('./sea.js');

const DEFAULTS = Object.freeze({
  count: 1,
  size: 90, // 一帧画面在海里的宽度（像素，海域大小为"中"时）
  frames: 1,
  fps: 10,
  speed: 24, // 平时巡游的速度
  dash: 150, // 受惊时窜出去的速度
  shy: 0.5, // 胆小程度 0~1：越大越容易被吓到、越久才平复
  curious: 0.4, // 好奇程度 0~1：越大越愿意凑到停着的鼠标旁边
  school: false, // 是否成群
  whenScared: 'flee', // flee = 窜走；puff = 鼓起来（需要 puffedImage）
});

const num = (value, fallback, min, max) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(Math.max(value, min), max) : fallback;

/**
 * 把 creature.json 的内容整理成成品配置。
 * @param files 该文件夹里实际存在的文件名集合
 * @returns {species, warnings}；species 为 null 表示这个包不可用
 */
function normalizeCreature(id, dir, raw, files) {
  const warnings = [];
  const src = raw && typeof raw === 'object' ? raw : {};
  if (typeof src.image !== 'string' || !files.has(src.image)) {
    warnings.push(`找不到图片（image：${JSON.stringify(src.image ?? null)}）`);
    return { species: null, warnings };
  }
  let puffedImage = null;
  let whenScared = src.whenScared === 'puff' ? 'puff' : DEFAULTS.whenScared;
  if (typeof src.puffedImage === 'string') {
    if (files.has(src.puffedImage)) puffedImage = src.puffedImage;
    else warnings.push(`puffedImage「${src.puffedImage}」不存在，已忽略`);
  }
  if (whenScared === 'puff' && puffedImage === null) {
    warnings.push('whenScared 为 puff 但没有可用的 puffedImage，改为 flee');
    whenScared = 'flee';
  }
  // 家：恋家的种类大多待在这一带（海域坐标，整片海是 560×360，原点在左上）
  let home = null;
  if (src.home && typeof src.home === 'object' && Number.isFinite(src.home.x) && Number.isFinite(src.home.y)) {
    home = { x: num(src.home.x, 0, 0, WORLD.w), y: num(src.home.y, 0, 0, WORLD.h), range: num(src.home.range, 60, 20, 200) };
  } else if (src.home !== undefined) {
    warnings.push('home 需要写成 { "x": 数字, "y": 数字, "range": 数字 }，已忽略');
  }
  // 另外几套长相（比如"自然"）：{ 名字: { image, puffedImage } }，帧数和默认那套相同。图不齐的那一套不采用
  const looks = {};
  if (src.looks && typeof src.looks === 'object') {
    for (const [name, look] of Object.entries(src.looks)) {
      if (!look || typeof look.image !== 'string' || !files.has(look.image)) {
        warnings.push(`长相「${name}」的图片不存在，已忽略`);
        continue;
      }
      const puffed = typeof look.puffedImage === 'string' && files.has(look.puffedImage) ? look.puffedImage : null;
      if (whenScared === 'puff' && puffed === null) {
        warnings.push(`长相「${name}」缺少鼓起来的图，已忽略`);
        continue;
      }
      looks[name] = { image: look.image, puffedImage: puffed };
    }
  }
  const frames = Math.round(num(src.frames, DEFAULTS.frames, 1, 64));
  return {
    warnings,
    species: {
      id,
      dir,
      name: typeof src.name === 'string' && src.name ? src.name : id,
      image: src.image,
      frames,
      fps: num(src.fps, DEFAULTS.fps, 1, 30),
      puffedImage,
      puffedFrames: puffedImage ? Math.round(num(src.puffedFrames, frames, 1, 64)) : 0,
      count: Math.round(num(src.count, DEFAULTS.count, 1, 8)),
      size: Math.round(num(src.size, DEFAULTS.size, 30, 260)),
      speed: num(src.speed, DEFAULTS.speed, 4, 120),
      dash: num(src.dash, DEFAULTS.dash, 20, 400),
      shy: num(src.shy, DEFAULTS.shy, 0, 1),
      curious: num(src.curious, DEFAULTS.curious, 0, 1),
      school: src.school === true,
      whenScared,
      home,
      looks,
    },
  };
}

/** 这种生物在某套长相下用哪几张图；它没有这套长相就用默认的。 */
function lookOf(species, look) {
  return species.looks[look] || { image: species.image, puffedImage: species.puffedImage };
}

/** 读取一个生物包文件夹；不可用时 species 为 null。 */
function loadCreature(dir) {
  const id = path.basename(dir);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'creature.json'), 'utf8'));
  } catch (error) {
    return { species: null, warnings: [`creature.json 读取失败：${error.message}`] };
  }
  return normalizeCreature(id, dir, raw, new Set(fs.readdirSync(dir)));
}

/**
 * 扫描若干根目录下的全部生物包；后面的根目录覆盖前面同名的包（用户自己的覆盖内置的）。
 * @returns {species: Map<id, species>, problems: string[]}
 */
function scanCreatures(roots) {
  const species = new Map();
  const problems = [];
  for (const root of roots) {
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue; // 根目录不存在很正常（比如用户还没放过自己的生物）
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      if (!fs.existsSync(path.join(dir, 'creature.json'))) continue;
      const result = loadCreature(dir);
      for (const warning of result.warnings) problems.push(`[${entry.name}] ${warning}`);
      if (result.species) species.set(result.species.id, result.species);
    }
  }
  return { species, problems };
}

module.exports = { DEFAULTS, normalizeCreature, lookOf, loadCreature, scanCreatures };
