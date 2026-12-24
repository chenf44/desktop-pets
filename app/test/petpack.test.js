'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { normalizePack, scanPacks } = require('../src/core/petpack.js');

test('缺少待机动画的包不可用', () => {
  const { pack, warnings } = normalizePack('x', '/x', { animations: { idle: ['没有'] } }, new Set(['别的']));
  assert.equal(pack, null);
  assert.ok(warnings.length >= 1);
});

test('引用了不存在视频的动画被剔除，其余保留', () => {
  const raw = { name: '猫', animations: { idle: ['待机'], clicks: ['开心', '丢失'], sleep: [{ start: ['入睡'], loop: ['丢失'], end: ['醒来'] }] } };
  const { pack, warnings } = normalizePack('cat', '/cat', raw, new Set(['待机', '开心', '入睡', '醒来']));
  assert.deepEqual(pack.animations.clicks, ['开心']);
  assert.deepEqual(pack.animations.sleep, [], '三段不全的睡觉套整套作废');
  assert.equal(pack.name, '猫');
  assert.ok(warnings.some((w) => w.includes('丢失')));
});

test('内置的团子包完整可用', () => {
  const { packs, problems } = scanPacks([path.join(__dirname, '..', '..', 'pets')]);
  assert.deepEqual(problems, []);
  const pack = packs.get('tuanzi');
  assert.ok(pack);
  assert.equal(pack.animations.sleep.length, 1);
  assert.equal(pack.all.length, 10);
});
