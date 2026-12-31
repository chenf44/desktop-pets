'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compare, parseBuild } = require('../src/core/update.js');

const older = { commit: '637ae9b0c1d2e3f4a5b6c7d8e9f0011223344556', builtAt: '2026-12-31T09:20:00Z' };
const newer = { commit: 'e340ae5aa1b2c3d4e5f60718293a4b5c6d7e8f90', builtAt: '2026-12-31T15:50:00Z', size: 129793615 };

test('同一次提交是最新；发布页上的提交不同且更晚才算有新版本', () => {
  assert.equal(compare(newer, newer), 'latest');
  assert.equal(compare(older, newer), 'available');
  assert.equal(compare(newer, older), 'latest', '发布页上的反而更旧时不往回更新');
});

test('本机没有构建信息是开发版；发布页那份看不懂是出错', () => {
  assert.equal(compare(null, newer), 'dev');
  assert.equal(compare({}, newer), 'dev');
  assert.equal(compare(older, null), 'error');
  assert.equal(compare(older, { commit: 'not-a-hash', builtAt: newer.builtAt }), 'error');
  assert.equal(compare(older, { commit: newer.commit, builtAt: '昨天' }), 'error');
});

test('构建信息只留认识的字段，体积不合理就当没有', () => {
  assert.deepEqual(parseBuild({ ...newer, extra: 'x' }), newer);
  assert.deepEqual(parseBuild(older), { ...older, size: null });
  assert.equal(parseBuild({ ...older, size: -5 }).size, null);
  assert.equal(parseBuild('e340ae5'), null);
});
