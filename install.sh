#!/bin/bash
# DesktopPets（桌面上的一片海）一键安装 / 更新（macOS，Apple Silicon）。
# 用法：curl -fsSL https://raw.githubusercontent.com/chenf44/desktop-pets/main/install.sh | bash
#
# 下载最新版应用到 ~/Applications/DesktopPets.app 并启动；重复执行即更新。
# 应用内的「检查更新」运行的也是这个脚本（打包时带了一份在应用里）。
# 你的设置和自己添加的生物存在 ~/Library/Application Support/DesktopPets，更新不会动它。
set -euo pipefail

ZIP_URL="https://github.com/chenf44/desktop-pets/releases/download/latest/DesktopPets-mac-arm64.zip"
APP_DIR="$HOME/Applications"
APP="$APP_DIR/DesktopPets.app"

say() { printf '\033[1m==> %s\033[0m\n' "$1"; }
fail() { printf '安装失败：%s\n' "$1" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "这个脚本只支持 macOS。"
[ "$(uname -m)" = "arm64" ] || fail "只支持 Apple Silicon（M 系列芯片）的 Mac。"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

say "下载 DesktopPets"
curl -fL --progress-bar -o "$TMP/app.zip" "$ZIP_URL" || fail "下载失败，请检查网络后重试。"
ditto -x -k "$TMP/app.zip" "$TMP/unzip"
[ -d "$TMP/unzip/DesktopPets.app" ] || fail "压缩包里没找到 DesktopPets.app。"

say "安装到 $APP"
# 正在运行的旧版先退出，否则替换后跑的还是旧进程
pkill -x DesktopPets 2>/dev/null && sleep 1 || true
mkdir -p "$APP_DIR"
rm -rf "$APP"
mv "$TMP/unzip/DesktopPets.app" "$APP"
xattr -cr "$APP" 2>/dev/null || true

say "启动"
open "$APP"
cat <<MSG

装好了，屏幕右下角会出现一片海。
  鼠标停在水里：好奇的会凑过来      猛地划过：会受惊
  点一下居民：翻出它的卡片          点海星：投饵
  点水边的"手帐"纸签：第几天、亲密度、你不在时的事
  右键居民或海星：居民、大小、位置、退出
如果系统提示"无法打开"：系统设置 → 隐私与安全性 → 仍要打开。
以后更新：右键任意居民或海星 → 检查更新。
MSG
