'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dayNumber, formatAway, awayNotes } = require('../src/core/journal.js');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const residents = [
  { name: '小虎鲸', curious: 0.95, puffs: false, school: false },
  { name: '河豚', curious: 0.45, puffs: true, school: false },
  { name: '小黄鱼', curious: 0.2, puffs: false, school: true },
];
const fixed = (value) => () => value;

test('第几天：建礁当天是第 1 天，按日历日而不是满 24 小时', () => {
  const at = (y, m, d, h, min = 0) => new Date(y, m - 1, d, h, min);
  assert.equal(dayNumber(at(2026, 12, 29, 23, 50).toISOString(), at(2026, 12, 29, 23, 59)), 1);
  assert.equal(dayNumber(at(2026, 12, 29, 23, 50).toISOString(), at(2026, 12, 30, 0, 5)), 2, '过了零点就是第 2 天');
  assert.equal(dayNumber(at(2026, 12, 29, 8).toISOString(), at(2027, 1, 2, 7)), 5, '跨年也照常数');
  assert.equal(dayNumber('不是日期', at(2026, 12, 30, 0)), 1);
  assert.equal(dayNumber(at(2026, 12, 30, 8).toISOString(), at(2026, 12, 29, 8)), 1, '系统时间被调回去也不会出现第 0 天');
});

test('离开时长的写法', () => {
  assert.equal(formatAway(25 * MIN), '25 分钟');
  assert.equal(formatAway(3 * HOUR), '3 小时');
  assert.equal(formatAway(3 * HOUR + 12 * MIN), '3 小时 12 分钟');
  assert.equal(formatAway(24 * HOUR), '1 天');
  assert.equal(formatAway(26 * HOUR + 40 * MIN), '1 天 2 小时');
  assert.equal(formatAway(75 * HOUR), '3 天');
});

test('第一次打开和只走开一小会儿，各有一句话', () => {
  assert.deepEqual(awayNotes(null, residents), ['今天是建礁的第一天，大家还在认地方。']);
  assert.equal(awayNotes(4 * MIN, residents).length, 1);
  assert.ok(!awayNotes(4 * MIN, residents)[0].includes('离开了'));
});

test('离开久了：先说多久，再挑两件事，只提现在住着的居民', () => {
  for (const roll of [0, 0.3, 0.6, 0.99]) {
    const notes = awayNotes(9.5 * HOUR, residents, fixed(roll));
    assert.equal(notes.length, 3);
    assert.equal(notes[0], '你离开了 9 小时 30 分钟。');
    assert.equal(new Set(notes).size, 3, '不重复说同一件事');
    for (const line of notes) assert.ok(!/NaN|undefined| 0 [次回圈趟]/.test(line), line);
  }
  const alone = awayNotes(2 * HOUR, [residents[0]], fixed(0.5));
  assert.ok(!alone.join('').includes('河豚') && !alone.join('').includes('小黄鱼'));
  assert.equal(awayNotes(2 * HOUR, [], fixed(0.5)).length, 2, '海里没有会被提到的居民时，只剩海星那一件');
});

test('数字随离开的时间变大', () => {
  const count = (hours) => Number(awayNotes(hours * HOUR, [], fixed(0.5)).join('').match(/(\d+) 厘米/)[1]);
  assert.ok(count(20) > count(2));
  assert.ok(count(0.2) >= 1);
});
