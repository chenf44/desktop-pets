'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Sea, WORLD, SWIM_LIMIT, waterDepth, floorY, bondLevel } = require('../src/core/sea.js');
const { normalizeCreature, lookOf, scanCreatures } = require('../src/core/seapack.js');

/** 可重复的随机数，测试结果不随运行变化。 */
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const species = (over = {}) => ({
  id: 'fish', name: '鱼', frames: 12, fps: 12, count: 1, size: 62,
  speed: 30, dash: 180, shy: 0.6, curious: 0, school: false, whenScared: 'flee', home: null,
  ...over,
});
const run = (sea, seconds, each) => {
  for (let i = 0; i < seconds * 30; i += 1) {
    sea.step(1 / 30);
    if (each) each(i / 30);
  }
};
/** 让鼠标以给定速度（像素/秒）沿直线冲到 to，模拟真实的一串移动事件。 */
function sweep(sea, from, to, speed) {
  const dist = Math.hypot(to.x - from.x, to.y - from.y);
  const steps = Math.max(2, Math.round((dist / speed) * 120));
  for (let i = 0; i <= steps; i += 1) {
    const k = i / steps;
    sea.setCursor({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }, 1000 + (i * 1000) / 120);
  }
}

test('居民始终留在水里：不出水域、不钻进沙地', () => {
  const sea = new Sea([species({ id: 'a', count: 3, school: true }), species({ id: 'b', size: 170, speed: 22 }), species({ id: 'c', size: 100 })], seeded(11));
  let worst = 0;
  run(sea, 240, () => {
    for (const c of sea.creatures) {
      worst = Math.max(worst, waterDepth(c.x, c.y));
      assert.ok(c.y < floorY(c.x), `${c.id} 钻进了沙地：y=${c.y}`);
      assert.ok(c.x < WORLD.w && c.y > 0, `${c.id} 游出了窗口`);
    }
  });
  assert.ok(worst < SWIM_LIMIT + 0.08, `离角落最远到了 ${worst.toFixed(2)}，超出活动范围太多`);
});

test('鼠标猛地冲到跟前会受惊并逃开；慢慢靠近不会', () => {
  const sea = new Sea([species()], seeded(3));
  run(sea, 2);
  const fish = sea.creatures[0];
  sweep(sea, { x: fish.x - 200, y: fish.y - 6 }, { x: fish.x - 30, y: fish.y - 6 }, 120);
  sea.step(1 / 30);
  assert.equal(fish.nervous, 0, '慢慢靠近不应受惊');

  const before = { x: fish.x, y: fish.y };
  const from = { x: fish.x - 200, y: fish.y - 6 };
  sweep(sea, from, { x: fish.x - 30, y: fish.y - 6 }, 2400);
  sea.step(1 / 30);
  assert.equal(fish.mood, 'startled');
  assert.ok(fish.emote && fish.emote.kind === 'alarm', '受惊时冒出惊叹号');
  sea.setCursor(null, 0);
  run(sea, 0.6);
  assert.ok(fish.x - before.x > 25, `应朝远离鼠标的方向逃开，实际位移 ${(fish.x - before.x).toFixed(1)}`);
  run(sea, 8);
  assert.equal(fish.nervous, 0, '过一会儿会平复');
  assert.equal(fish.mood, 'calm');
});

test('贴着右边被吓到也不会冲出窗口，而是沿着边溜走', () => {
  const sea = new Sea([species({ count: 3, school: true, dash: 210 })], seeded(41));
  run(sea, 1);
  for (const [i, fish] of sea.creatures.entries()) {
    fish.x = WORLD.w - 40 - i * 12; // 摆到紧贴右边的位置
    fish.y = 120 + i * 24;
  }
  const lead = sea.creatures[0];
  sweep(sea, { x: lead.x - 260, y: lead.y - 10 }, { x: lead.x - 40, y: lead.y - 10 }, 2600);
  let rightmost = 0;
  let moved = 0;
  const start = sea.creatures.map((fish) => ({ x: fish.x, y: fish.y }));
  run(sea, 1.5, () => {
    for (const [i, fish] of sea.creatures.entries()) {
      rightmost = Math.max(rightmost, fish.x);
      moved = Math.max(moved, Math.hypot(fish.x - start[i].x, fish.y - start[i].y));
    }
  });
  assert.ok(rightmost <= WORLD.w - 62 * 0.2 + 0.01, `最右到了 ${rightmost.toFixed(1)}，冲出了窗口`);
  assert.ok(moved > 40, `被堵在边上也应溜走，实际只动了 ${moved.toFixed(0)}`);
});

test('河豚受惊是鼓起来，而且鼓着的时候游不快', () => {
  const sea = new Sea([species({ whenScared: 'puff', shy: 0.9, speed: 15, dash: 60 })], seeded(5));
  run(sea, 2);
  const puffer = sea.creatures[0];
  assert.equal(puffer.puff, 0);
  sweep(sea, { x: puffer.x - 220, y: puffer.y }, { x: puffer.x - 20, y: puffer.y }, 2600);
  let fastest = 0;
  run(sea, 1.2, () => {
    fastest = Math.max(fastest, Math.hypot(puffer.vx, puffer.vy));
  });
  assert.ok(puffer.puff > 0.9, `应鼓起来，实际 ${puffer.puff.toFixed(2)}`);
  assert.ok(fastest < 40, `鼓着的时候不该窜出去，最快 ${fastest.toFixed(0)}`);
  sea.setCursor(null, 0);
  run(sea, 14);
  assert.ok(puffer.puff < 0.05, '平复后瘪回去');
});

test('刚受过惊的一小段时间内不会再被吓到', () => {
  const sea = new Sea([species({ shy: 0.2 })], seeded(8));
  run(sea, 1);
  const fish = sea.creatures[0];
  sweep(sea, { x: fish.x - 200, y: fish.y }, { x: fish.x - 20, y: fish.y }, 2400);
  sea.step(1 / 30);
  assert.equal(fish.nervous > 0.9, true, '第一次应被吓到');
  sea.setCursor(null, 0);
  run(sea, 3.2); // shy 0.2 时约 2.6 秒平复
  assert.equal(fish.nervous, 0);
  sweep(sea, { x: fish.x - 200, y: fish.y }, { x: fish.x - 20, y: fish.y }, 2400);
  sea.step(1 / 30);
  assert.equal(fish.nervous, 0, '平复后的几秒内应该不为所动');
});

test('鼠标停在水里，好奇的居民会凑过来，不好奇的不会', () => {
  const sea = new Sea([species({ id: 'bold', curious: 0.95, shy: 0.2 }), species({ id: 'aloof', curious: 0 })], seeded(21));
  run(sea, 1);
  const spot = { x: 380, y: 170 };
  let closest = Infinity;
  run(sea, 9, (t) => {
    sea.setCursor(spot, 5000 + t * 1000 + Math.floor(t * 30) * 400); // 时间在走、位置不动 = 鼠标停着
    closest = Math.min(closest, Math.hypot(sea.creatures[0].x - spot.x, sea.creatures[0].y - spot.y));
  });
  const [bold, aloof] = sea.creatures;
  assert.ok(closest < 60, `好奇的应凑到鼠标旁边，最近时还差 ${closest.toFixed(0)}`);
  assert.equal(bold.mood, 'curious');
  assert.notEqual(aloof.mood, 'curious');
});

test('投饵后会被吃掉，一条吃饱了同伴接着吃', () => {
  const sea = new Sea([species({ count: 3, school: true })], seeded(13));
  run(sea, 1);
  assert.equal(sea.dropFood(360, 3), 3);
  assert.equal(sea.food.length, 3);
  run(sea, 12);
  assert.equal(sea.food.length, 0, '饵应被吃完');
  assert.equal(sea.stats.fed, 3);
});

test('没被吃到的饵沉到沙上，过一阵消失', () => {
  const sea = new Sea([], seeded(2));
  sea.dropFood(360, 2);
  run(sea, 14);
  for (const pellet of sea.food) assert.ok(Math.abs(pellet.y - (floorY(pellet.x) - 3)) < 0.5, '应停在沙面上');
  run(sea, 30);
  assert.equal(sea.food.length, 0);
});

test('成群的鱼待在一起；一条受惊同伴跟着炸开', () => {
  const sea = new Sea([species({ count: 4, school: true })], seeded(17));
  run(sea, 30);
  let spread = 0;
  for (const a of sea.creatures) for (const b of sea.creatures) spread = Math.max(spread, Math.hypot(a.x - b.x, a.y - b.y));
  assert.ok(spread < 150, `鱼群散得太开：${spread.toFixed(0)}`);
  const lead = sea.creatures[0];
  sweep(sea, { x: lead.x - 200, y: lead.y }, { x: lead.x - 30, y: lead.y }, 2600);
  sea.step(1 / 30);
  assert.ok(sea.creatures.filter((c) => c.nervous > 0.5).length >= 3, '附近的同伴应一起受惊');
});

test('脸朝游动的方向：不会倒着游', () => {
  const sea = new Sea([species({ count: 2 }), species({ id: 'big', size: 170, speed: 22 })], seeded(29));
  const steady = new Map();
  run(sea, 120, () => {
    for (const c of sea.creatures) {
      const dir = Math.abs(c.vx) > 12 ? Math.sign(c.vx) : 0;
      const prev = steady.get(c.id) || { dir: 0, time: 0 };
      const next = dir !== 0 && dir === prev.dir ? { dir, time: prev.time + 1 / 30 } : { dir, time: 0 };
      steady.set(c.id, next);
      if (next.time > 0.6) assert.equal(c.facing, dir, `${c.id} 朝 ${dir} 游了 ${next.time.toFixed(1)} 秒，脸却朝 ${c.facing}`);
    }
  });
});

test('点一下居民：高兴、冒爱心，并计数', () => {
  const sea = new Sea([species()], seeded(1));
  const fish = sea.creatures[0];
  assert.equal(sea.hitTest(fish.x + 3, fish.y - 2), fish);
  assert.equal(sea.hitTest(fish.x + 200, fish.y), null);
  sea.poke(fish.id);
  assert.ok(fish.happy > 0);
  assert.equal(fish.emote.kind, 'heart');
  assert.equal(sea.stats.petted, 1);
  assert.ok(sea.drainEvents().some((event) => event.type === 'hearts'));
  assert.deepEqual(sea.drainEvents(), []);
});

test('亲密度：摸一下、喂到一粒各涨一次，存档里的会接着算', () => {
  const sea = new Sea([species({ count: 2, school: true })], seeded(6), { 'fish-0': 9, 'fish-1': -3, other: 5 });
  const [first, second] = sea.creatures;
  assert.equal(first.bond, 9);
  assert.equal(second.bond, 0, '存档里不合理的数值不采用');
  assert.equal(first.label, '鱼 1 号');
  sea.poke(first.id);
  assert.equal(first.bond, 10);
  assert.deepEqual([0, 1, 3, 4, 10, 39, 40].map(bondLevel), [0, 1, 1, 2, 3, 4, 5]);
  sea.dropFood(360, 2);
  run(sea, 12);
  assert.equal(first.bond + second.bond, 12, '吃到的两粒各记在吃到的那条身上');
  assert.deepEqual(sea.bonds(), { 'fish-0': first.bond, 'fish-1': second.bond });
});

test('卡片上的一句话跟着状态变', () => {
  const sea = new Sea([species({ whenScared: 'puff', shy: 0.9 })], seeded(5));
  run(sea, 1);
  const puffer = sea.creatures[0];
  assert.ok(['在巡游', '在发呆'].includes(sea.describe(puffer)));
  sweep(sea, { x: puffer.x - 220, y: puffer.y }, { x: puffer.x - 20, y: puffer.y }, 2600);
  sea.step(1 / 30);
  assert.equal(sea.describe(puffer), '吓得鼓成了球');
  sea.setCursor(null, 0);
  run(sea, 14);
  sea.poke(puffer.id);
  assert.equal(sea.describe(puffer), '很开心');
});

test('投下的饵落在居民够得着的地方，不会落进淡得看不清的水里', () => {
  const sea = new Sea([], seeded(9));
  for (let x = 100; x <= 540; x += 40) sea.dropFood(x, 1);
  for (const pellet of sea.food) assert.ok(waterDepth(pellet.x, pellet.y + 14) <= SWIM_LIMIT, `x=${pellet.x.toFixed(0)} 处落得太靠外`);
});

test('恋家的种类大多待在家附近，没有家的满海巡游', () => {
  const home = { x: 240, y: 236, range: 62 };
  const sea = new Sea([species({ id: 'homebody', count: 2, school: true, home }), species({ id: 'rover' })], seeded(23));
  const far = { homebody: 0, rover: 0 };
  let samples = 0;
  run(sea, 180, () => {
    samples += 1;
    for (const c of sea.creatures) {
      if (Math.hypot(c.x - home.x, c.y - home.y) > 130) far[c.species.id] += c.species.id === 'homebody' ? 0.5 : 1;
    }
  });
  assert.ok(far.homebody / samples < 0.2, `恋家的离家太久：${((far.homebody / samples) * 100).toFixed(0)}% 的时间在外面`);
  assert.ok(far.rover / samples > 0.3, `没有家的应该到处游：只有 ${((far.rover / samples) * 100).toFixed(0)}% 的时间离得远`);
});

test('生物包：缺图不可用；puff 没有鼓起图时退回 flee；数值被夹到合理范围', () => {
  assert.equal(normalizeCreature('x', '/x', { image: 'a.png' }, new Set(['b.png'])).species, null);
  const { species: fish, warnings } = normalizeCreature('x', '/x', { image: 'a.png', whenScared: 'puff', count: 99, size: 5, shy: 3 }, new Set(['a.png']));
  assert.equal(fish.whenScared, 'flee');
  assert.equal(fish.count, 8);
  assert.equal(fish.size, 30);
  assert.equal(fish.shy, 1);
  assert.equal(fish.frames, 1, '只给一张图时按单帧处理，由程序让它摆尾');
  assert.equal(fish.home, null);
  const homed = normalizeCreature('x', '/x', { image: 'a.png', home: { x: 9999, y: 100 } }, new Set(['a.png'])).species;
  assert.deepEqual(homed.home, { x: 560, y: 100, range: 60 }, '家的位置被夹进海域里，范围有默认值');
  assert.ok(normalizeCreature('x', '/x', { image: 'a.png', home: 'reef' }, new Set(['a.png'])).warnings.length >= 1);
  assert.ok(warnings.length >= 1);
});

test('多套长相：图齐的才采用，没有那套长相的生物用默认图', () => {
  const files = new Set(['a.png', 'a-n.png', 'p.png', 'p-n.png']);
  const fish = normalizeCreature('x', '/x', { image: 'a.png', looks: { natural: { image: 'a-n.png' }, ghost: { image: 'missing.png' } } }, files);
  assert.deepEqual(fish.species.looks, { natural: { image: 'a-n.png', puffedImage: null } });
  assert.ok(fish.warnings.some((line) => line.includes('ghost')));
  assert.deepEqual(lookOf(fish.species, 'natural'), { image: 'a-n.png', puffedImage: null });
  assert.deepEqual(lookOf(fish.species, 'cute'), { image: 'a.png', puffedImage: null }, '默认长相就是 image');
  assert.deepEqual(lookOf(fish.species, 'nonexistent'), { image: 'a.png', puffedImage: null });
  // 会鼓起来的生物：另一套长相也得有鼓起来的图，否则换装后一受惊就对不上
  const puffer = normalizeCreature('y', '/y', { image: 'a.png', puffedImage: 'p.png', whenScared: 'puff', looks: { natural: { image: 'a-n.png' } } }, files);
  assert.deepEqual(puffer.species.looks, {});
  const whole = normalizeCreature('y', '/y', { image: 'a.png', puffedImage: 'p.png', whenScared: 'puff', looks: { natural: { image: 'a-n.png', puffedImage: 'p-n.png' } } }, files);
  assert.deepEqual(lookOf(whole.species, 'natural'), { image: 'a-n.png', puffedImage: 'p-n.png' });
});

test('内置的六种海洋生物完整可用', () => {
  const { species: all, problems } = scanCreatures([path.join(__dirname, '..', '..', 'sea')]);
  assert.deepEqual(problems, []);
  assert.deepEqual([...all.keys()].sort(), ['butterfly', 'chromis', 'clownfish', 'manta', 'orca', 'puffer']);
  assert.ok(all.get('clownfish').home, '小丑鱼有家（海葵旁边）');
  for (const item of all.values()) {
    const natural = lookOf(item, 'natural');
    assert.notEqual(natural.image, item.image, `${item.id} 应有一套“自然”长相`);
    if (item.whenScared === 'puff') assert.notEqual(natural.puffedImage, item.puffedImage);
  }
  assert.equal(all.get('puffer').whenScared, 'puff');
  assert.equal(all.get('butterfly').count, 3);
});
