'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../src/core/physics.js');

const bounds = { minX: 0, maxX: 1000, minY: 0, maxY: 600 };

test('弹簧跟手：朝目标收敛且不越过目标', () => {
  let x = 0;
  let v = 0;
  let max = 0;
  for (let i = 0; i < 240; i += 1) {
    v = p.springStep(v, x, 300, 1 / 60);
    x += v / 60;
    max = Math.max(max, x);
  }
  assert.ok(Math.abs(x - 300) < 1, `应收敛到 300，实际 ${x}`);
  assert.ok(max <= 300.5, `不应明显越过目标，最大 ${max}`);
});

test('软限速：单调递增且不超过上限', () => {
  assert.equal(p.softClampSpeed(0), 0);
  assert.ok(p.softClampSpeed(1000) < p.softClampSpeed(2000));
  assert.ok(p.softClampSpeed(1e6) <= p.MAX_THROW_SPEED);
});

test('松手初速：快速向右甩 → 向右的初速', () => {
  const trail = [];
  for (let i = 0; i <= 10; i += 1) trail.push({ t: 1000 + i * 10, x: i * 20, y: 0 });
  const v = p.estimateReleaseVelocity(trail, 1100);
  assert.ok(v !== null && v.vx > 1000 && Math.abs(v.vy) < 1, JSON.stringify(v));
});

test('松手初速：慢慢挪动 → 轻轻放下', () => {
  const trail = [];
  for (let i = 0; i <= 10; i += 1) trail.push({ t: 1000 + i * 10, x: i * 1, y: 0 });
  assert.equal(p.estimateReleaseVelocity(trail, 1100), null);
});

test('松手初速：甩完停顿再松手 → 轻轻放下', () => {
  const trail = [];
  for (let i = 0; i <= 10; i += 1) trail.push({ t: 1000 + i * 10, x: i * 20, y: 0 });
  assert.equal(p.estimateReleaseVelocity(trail, 1100 + 300), null);
});

test('飞行：从空中落下 → 最终停在地面上', () => {
  let s = { x: 500, y: 100, vx: 300, vy: 0 };
  let rested = false;
  for (let i = 0; i < 60 * 20 && !rested; i += 1) {
    s = p.flightFrame(s, 1 / 60, bounds);
    assert.ok(s.x >= bounds.minX && s.x <= bounds.maxX && s.y <= bounds.maxY, '不应飞出边界');
    rested = s.atRest;
  }
  assert.ok(rested, '20 秒内应停稳');
  assert.equal(s.y, bounds.maxY);
});

test('飞行：高速撞墙 → 反弹且速度变小', () => {
  const r = p.flightFrame({ x: 990, y: 300, vx: 2000, vy: 0 }, 1 / 60, bounds, { ...p.DEFAULT_PHYSICS, gravity: 0 });
  assert.equal(r.hit.edge, 'right');
  assert.ok(r.vx < 0 && Math.abs(r.vx) < 2000, `vx=${r.vx}`);
});

test('飞行：极高速不会穿过地面', () => {
  const r = p.flightFrame({ x: 500, y: 0, vx: 0, vy: 50000 }, 1 / 60, bounds);
  assert.ok(r.y <= bounds.maxY);
  assert.equal(r.hit.edge, 'floor');
});

test('活动范围：身体贴边而不是透明画框贴边', () => {
  const b = p.boundsFor({ x: 0, y: 0, width: 1000, height: 800 }, { width: 400, height: 225 }, { left: 0.25, right: 0.75, top: 0.2, bottom: 0.88 });
  assert.equal(b.minX, -100);
  assert.equal(b.maxX, 700);
  assert.equal(b.maxY, 800 - 225 * 0.88);
  assert.deepEqual(p.clampToBounds({ x: 5000, y: -5000 }, b), { x: b.maxX, y: b.minY });
});
