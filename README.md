# DesktopPets

Mac 上的透明视频桌宠。宠物是一段段透明背景的小视频，会自己待机、做小动作，可以点、可以拖、可以甩出去。

每种宠物是一个文件夹，放进去就能用，不需要改程序。现在内置一只占位宠物「团子」，猫和狗的素材做好后放进 `pets/` 即可。

## 安装

要求：Apple Silicon（M 系列）的 Mac。在终端粘贴：

```sh
curl -fsSL https://raw.githubusercontent.com/chenf44/desktop-pets/main/install.sh | bash
```

应用装在 `~/Applications/DesktopPets.app`。如果系统提示"无法打开"：系统设置 → 隐私与安全性 → 仍要打开。

**更新**：重新执行同一行命令。宠物的位置、大小和你自己添加的宠物不会丢。

**卸载**：

```sh
rm -rf ~/Applications/DesktopPets.app
rm -rf ~/Library/Application\ Support/DesktopPets   # 连同设置一起删除，可选
```

## 怎么玩

| 操作 | 效果 |
| --- | --- |
| 点一下 | 随机一个互动反应；睡着时点一下是叫醒 |
| 按住拖动 | 抓起来，跟着鼠标走 |
| 拖着甩出去 | 带着速度飞出去，受重力下落，撞到屏幕边会反弹，重重撞上会晕 |
| 慢慢放下 | 停在松手的位置 |
| 右键 | 点播动作、睡觉、调大小、回到角落、选择显示哪些宠物、退出 |

## 添加自己的宠物

一种宠物 = 一个文件夹，里面是一个 `pet.json` 和若干透明视频：

```
pets/
  cat/
    pet.json
    待机.webm
    开心跳跃.webm
    ...
```

放的位置二选一：

- 放进本仓库的 `pets/`：推送后自动打包，所有人更新后都能看到。
- 放进自己电脑的宠物文件夹（右键 →「打开我的宠物文件夹」）：只有自己能看到，重启应用生效。

### 视频要求

- 格式：带透明通道的 WebM（VP9），文件名就是动画名。
- 画幅 16:9，角色位置和大小在每段视频里保持一致。
- 每段动作的第一帧和最后一帧是同一个标准站姿，这样动作之间切换不会跳。
- 睡觉是三段：入睡（站姿 → 睡姿）、循环（首尾帧相同的睡姿）、醒来（睡姿 → 站姿）。

### pet.json

```jsonc
{
  "name": "团子",                 // 菜单里显示的名字
  "size": 360,                    // 画框宽度（像素），高度自动按 16:9
  // 身体在画框里的范围（0~1 的比例）：决定哪里能点、贴屏幕边时贴到哪
  "body": { "left": 0.34, "right": 0.66, "top": 0.4, "bottom": 0.89 },
  "animations": {
    "idle": ["待机"],             // 待机，至少一个
    "clicks": ["开心跳跃", "害羞"], // 点击反应，随机一个
    "drag": ["被抓起来"],          // 被抓起来时循环播放
    "impacts": ["撞晕了"],         // 甩出去重重撞到边时
    "idleWeight": 60,             // 待机的出现权重
    "categories": [               // 随机小动作，按 weight 与待机一起抽
      { "id": "小动作", "weight": 40, "actions": ["左右摇摆", "伸懒腰"] }
    ],
    "sleep": [                    // 可选；不写就没有"睡觉"
      { "start": ["睡觉-开始"], "loop": ["睡觉-循环"], "end": ["睡觉-起来"] }
    ]
  },
  // 可选：手感参数，不写用默认值
  "physics": { "gravity": 1400, "restitution": 0.78, "friction": 2.5, "throwPower": 1 }
}
```

`pet.json` 里写了但找不到对应视频的动画会被自动忽略。

## 开发

```sh
cd app
npm install
npm start      # 本地运行
npm test       # 物理、动画调度、宠物包读取的单元测试
python3 ../tools/make_placeholder.py   # 重新生成占位宠物「团子」
```

推送到 `main` 后，GitHub Actions 会在 Mac 上自动打包，并更新 `latest` Release 里的 `DesktopPets-mac-arm64.zip`。

## 目录

| 路径 | 内容 |
| --- | --- |
| `app/src/main.js` | 窗口、拖拽与飞行的逐帧驱动、右键菜单、状态保存 |
| `app/src/core/physics.js` | 弹簧跟手、松手初速、重力飞行、撞边反弹 |
| `app/src/core/brain.js` | 动画调度：现在播哪段、播完接哪段 |
| `app/src/core/petpack.js` | 读取并校验宠物包 |
| `app/src/renderer/` | 播放透明视频、判断鼠标是否在身体上 |
| `pets/` | 内置宠物 |
| `tools/make_placeholder.py` | 生成占位宠物的脚本 |
| `install.sh` | 一键安装 / 更新 |

设计参考见 [NOTICE.md](NOTICE.md)。
