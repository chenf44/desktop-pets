/**
 * 判断有没有新版本。纯逻辑，不联网。
 * 每次自动构建都会把"这是哪次提交、什么时候构建的"写进应用（build.json），
 * 同时把同样一份放到发布页（version.json）。两份一比就知道装着的是不是最新的。
 */
'use strict';

const VERSION_URL = 'https://github.com/chenf44/desktop-pets/releases/download/latest/version.json';

/** 把一份构建信息整理成 { commit, builtAt, size }；看不懂就返回 null。 */
function parseBuild(value) {
  if (!value || typeof value !== 'object') return null;
  if (typeof value.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(value.commit)) return null;
  if (typeof value.builtAt !== 'string' || Number.isNaN(Date.parse(value.builtAt))) return null;
  return { commit: value.commit, builtAt: value.builtAt, size: Number.isFinite(value.size) && value.size > 0 ? value.size : null };
}

/**
 * @param local 应用里自带的构建信息；开发模式下没有
 * @param remote 发布页上的构建信息
 * @returns 'dev'（本机没有构建信息）| 'error'（发布页那份看不懂）| 'latest' | 'available'
 */
function compare(local, remote) {
  const mine = parseBuild(local);
  if (!mine) return 'dev';
  const theirs = parseBuild(remote);
  if (!theirs) return 'error';
  if (mine.commit === theirs.commit) return 'latest';
  // 提交不同但发布页上的构建更早：说明装着的反而更新，不往回"更新"
  return Date.parse(theirs.builtAt) > Date.parse(mine.builtAt) ? 'available' : 'latest';
}

module.exports = { VERSION_URL, parseBuild, compare };
