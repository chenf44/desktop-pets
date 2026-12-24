# desktop-pets

把猫和狗做成 Mac 桌宠。播放器用开源的 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 独立版，本仓库提供一键安装脚本和自定义宠物素材。

## 安装

要求：Apple Silicon（M 系列）的 Mac。在终端粘贴：

```sh
curl -fsSL https://raw.githubusercontent.com/chenf44/desktop-pets/main/install.sh | bash
```

脚本会把播放器装到 `~/Applications/dsh-pet`，把宠物素材放到 `~/.dsh/dsh-pet/pet/`，然后启动。

如果系统提示"无法打开"：系统设置 → 隐私与安全性 → 仍要打开。

## 更新

重新执行同一行安装命令。播放器换成最新版，动画素材覆盖，你改过的宠物配置（大小、位置等）会保留。

## 卸载

```sh
rm -rf ~/Applications/dsh-pet
rm -rf ~/.dsh/dsh-pet    # 连同配置和素材一起删除，可选
```

## 仓库结构

```
install.sh              一键安装 / 更新脚本
pet/
  <种类名>-config.json   该宠物的配置（动画池、大小、位置）
  <种类名>-animation/    该宠物的动画素材
```

每种宠物是一个配置文件加一个同前缀的素材目录，格式见 dsh-pet 的 [CONFIG.md](https://github.com/PC2005-cloud/dsh-pet/blob/main/CONFIG.md)「方式四：额外宠物」。Mac 需要带透明通道的 HEVC `.mov` 素材。

## 许可

播放器 dsh-pet 的代码为 MIT 许可，其自带素材禁止商用，详见原仓库。
