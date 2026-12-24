'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PetBrain, pick, pickWeighted } = require('../src/core/brain.js');

const animations = () => ({
  idle: ['待机'],
  clicks: ['开心', '害羞'],
  drag: ['悬空'],
  impacts: ['撞晕'],
  idleWeight: 60,
  categories: [{ id: '小动作', weight: 40, actions: ['摇摆', '伸懒腰'] }],
  sleep: [{ start: ['入睡'], loop: ['睡着'], end: ['醒来'] }],
});
/** 按给定序列出数的随机函数。 */
const seq = (...values) => {
  let i = 0;
  return () => values[i++ % values.length];
};

test('pick：池里有多个时不连抽同一个', () => {
  for (let i = 0; i < 20; i += 1) assert.notEqual(pick(['a', 'b'], 'a', Math.random), 'a');
  assert.equal(pick(['a'], 'a', Math.random), 'a');
  assert.equal(pick([], 'a', Math.random), null);
});

test('pickWeighted：按权重落点', () => {
  const items = [{ id: 1, weight: 60 }, { id: 2, weight: 40 }];
  assert.equal(pickWeighted(items, () => 0.59).id, 1);
  assert.equal(pickWeighted(items, () => 0.61).id, 2);
  assert.equal(pickWeighted([{ weight: 0 }], () => 0.5), null);
});

test('启动先播待机；播完按权重接待机或小动作', () => {
  const brain = new PetBrain(animations(), seq(0, 0.9, 0));
  assert.deepEqual(brain.start(), { anim: '待机', loop: false });
  const next = brain.onEnded();
  assert.ok(['摇摆', '伸懒腰'].includes(next.anim));
  assert.equal(next.loop, false);
});

test('点击打断，播完回到自播链', () => {
  const brain = new PetBrain(animations(), () => 0);
  brain.start();
  const click = brain.onClick();
  assert.ok(['开心', '害羞'].includes(click.anim));
  assert.equal(brain.mode, 'click');
  assert.equal(brain.onEnded().anim, '待机');
  assert.equal(brain.mode, 'idle');
});

test('拖拽：循环悬空姿势，期间不推进也不响应点击，放下后回待机', () => {
  const brain = new PetBrain(animations(), () => 0);
  brain.start();
  assert.deepEqual(brain.onDragStart(), { anim: '悬空', loop: true });
  assert.equal(brain.onEnded(), null);
  assert.equal(brain.onClick(), null);
  assert.deepEqual(brain.onDragEnd(), { anim: '待机', loop: false });
});

test('撞击：播一次，正在播时不被新的撞击打断', () => {
  const brain = new PetBrain(animations(), () => 0);
  brain.start();
  brain.onDragStart();
  assert.equal(brain.onImpact().anim, '撞晕');
  assert.equal(brain.onImpact(), null);
  assert.equal(brain.onDragEnd(), null, '撞击反应期间落地不应被待机掐断');
  assert.equal(brain.onEnded().anim, '待机');
});

test('睡觉三段接力：入睡 → 循环 → 点击叫醒 → 醒来 → 自播链', () => {
  const brain = new PetBrain(animations(), () => 0);
  brain.start();
  assert.deepEqual(brain.sleep(), { anim: '入睡', loop: false });
  assert.equal(brain.sleep(), null, '已经在睡了');
  assert.deepEqual(brain.onEnded(), { anim: '睡着', loop: true });
  assert.equal(brain.onEnded(), null);
  assert.deepEqual(brain.onClick(), { anim: '醒来', loop: false });
  assert.equal(brain.onClick(), null, '起身途中不打断');
  assert.equal(brain.onEnded().anim, '待机');
});

test('没有睡觉动画的宠物不能睡', () => {
  const a = animations();
  a.sleep = [];
  const brain = new PetBrain(a);
  assert.equal(brain.canSleep, false);
  assert.equal(brain.sleep(), null);
});
