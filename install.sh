#!/bin/bash
# 桌宠一键安装 / 更新（macOS，Apple Silicon）。
# 用法：curl -fsSL https://raw.githubusercontent.com/chenf44/desktop-pets/main/install.sh | bash
#
# 做三件事：
#   1. 下载 dsh-pet 独立版（https://github.com/PC2005-cloud/dsh-pet）到 ~/Applications/dsh-pet
#   2. 把本仓库 pet/ 下的宠物（配置 + 动画）同步到数据目录
#   3. 清掉隔离标记并启动
# 重复执行即更新：播放器换成最新版，动画素材覆盖，已有的宠物配置不动。
set -euo pipefail

PLAYER_ZIP_URL="https://github.com/PC2005-cloud/dsh-pet/releases/latest/download/dsh-pet-mac-arm64.zip"
PETS_TARBALL_URL="https://github.com/chenf44/desktop-pets/archive/refs/heads/main.tar.gz"
APP_DIR="$HOME/Applications/dsh-pet"
# 数据目录与 dsh-pet 自己的规则一致：$DSH_HOME/dsh-pet，未设置时是 ~/.dsh/dsh-pet
DATA_DIR="${DSH_HOME:-$HOME/.dsh}/dsh-pet"

say() { printf '\033[1m==> %s\033[0m\n' "$1"; }
fail() { printf '安装失败：%s\n' "$1" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || fail "这个脚本只支持 macOS。"
[ "$(uname -m)" = "arm64" ] || fail "只支持 Apple Silicon（M 系列芯片）的 Mac。"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

say "下载桌宠播放器"
curl -fL --progress-bar -o "$TMP/player.zip" "$PLAYER_ZIP_URL" || fail "播放器下载失败，请检查网络。"
ditto -x -k "$TMP/player.zip" "$TMP/player"
NEW_APP="$(find "$TMP/player" -maxdepth 2 -name 'dsh-pet.app' -type d | head -n 1)"
[ -n "$NEW_APP" ] || fail "压缩包里没找到 dsh-pet.app。"

say "安装到 $APP_DIR"
# 正在运行的旧版先退出，否则替换后还是旧进程
pkill -x dsh-pet 2>/dev/null || true
mkdir -p "$APP_DIR"
rm -rf "$APP_DIR/dsh-pet.app"
mv "$NEW_APP" "$APP_DIR/dsh-pet.app"
xattr -cr "$APP_DIR/dsh-pet.app" 2>/dev/null || true

say "同步宠物素材"
curl -fsSL -o "$TMP/pets.tar.gz" "$PETS_TARBALL_URL" || fail "宠物素材下载失败，请检查网络。"
mkdir -p "$TMP/pets"
tar -xzf "$TMP/pets.tar.gz" -C "$TMP/pets" --strip-components 1
SRC_PET="$TMP/pets/pet"
installed=0
if [ -d "$SRC_PET" ]; then
  mkdir -p "$DATA_DIR/pet"
  for config in "$SRC_PET"/*-config.json; do
    [ -e "$config" ] || continue
    name="$(basename "$config" -config.json)"
    [ -d "$SRC_PET/$name-animation" ] || continue
    # 动画素材整目录覆盖；配置只在首次安装时写入，保留用户自己改过的大小、位置
    rm -rf "$DATA_DIR/pet/$name-animation"
    cp -R "$SRC_PET/$name-animation" "$DATA_DIR/pet/$name-animation"
    [ -e "$DATA_DIR/pet/$name-config.json" ] || cp "$config" "$DATA_DIR/pet/$name-config.json"
    echo "    已安装：$name"
    installed=$((installed + 1))
  done
fi
[ "$installed" -gt 0 ] || echo "    仓库里还没有自定义宠物，先用默认宠物。"

say "启动"
open "$APP_DIR/dsh-pet.app"
cat <<EOF

装好了。
  应用位置：$APP_DIR/dsh-pet.app
  数据目录：$DATA_DIR
如果系统提示"无法打开"：系统设置 → 隐私与安全性 → 仍要打开。
以后更新：重新执行同一行安装命令。
EOF
