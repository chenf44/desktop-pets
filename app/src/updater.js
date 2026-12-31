/**
 * 应用内更新（macOS）：查发布页有没有更新的构建；有的话运行随应用带着的安装脚本——
 * 和终端里那行安装命令走的是同一条路：下载、退出旧版、替换、重新打开。
 */
'use strict';

const { app, net } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { VERSION_URL, compare, parseBuild } = require('./core/update.js');

const CHECK_TIMEOUT_MS = 12000;

/** 只有装好的 Mac 应用才能自己更新；开发模式和其他系统不行。 */
const supported = () => process.platform === 'darwin' && app.isPackaged;

/** 这份应用自己的构建信息；开发模式下没有这个文件。 */
function localBuild() {
  try {
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'build.json'), 'utf8'));
  } catch {
    return null;
  }
}

const logFile = () => path.join(app.getPath('logs'), 'update.log');

/**
 * 查一次。
 * @returns { state: 'dev' | 'latest' | 'available' | 'error', remote?, detail? }
 */
async function check() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    const response = await net.fetch(`${VERSION_URL}?t=${Date.now()}`, { cache: 'no-store', signal: controller.signal });
    if (!response.ok) return { state: 'error', detail: `发布页返回 ${response.status}` };
    const remote = JSON.parse(await response.text());
    return { state: compare(localBuild(), remote), remote: parseBuild(remote) };
  } catch (error) {
    return { state: 'error', detail: error.name === 'AbortError' ? '连接超时' : error.message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 开始更新：把安装脚本复制到临时目录再运行（原件在应用包里，替换应用时会被删掉）。
 * 脚本在最后一步会结束本应用并启动新版，所以顺利的话 onFail 永远不会被调用。
 * @param onFail (原因) => void：脚本没跑成（比如下载失败）时调用，此时旧版还在运行
 */
function install(onFail) {
  try {
    const script = path.join(os.tmpdir(), `desktop-pets-update-${Date.now()}.sh`);
    fs.copyFileSync(path.join(process.resourcesPath, 'install.sh'), script);
    fs.mkdirSync(path.dirname(logFile()), { recursive: true });
    const log = fs.openSync(logFile(), 'a');
    const child = spawn('/bin/bash', [script], { detached: true, stdio: ['ignore', log, log] }); // detached：本应用退出后脚本继续跑完
    child.on('error', (error) => onFail(error.message));
    child.on('exit', (code) => {
      if (code !== 0) onFail(`安装脚本退出码 ${code}`);
    });
    child.unref();
  } catch (error) {
    onFail(error.message);
  }
}

module.exports = { supported, check, install, logFile };
