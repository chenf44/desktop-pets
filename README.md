# DesktopPets

Mac 桌面上的一片海。屏幕下角有一小片水，海洋生物在里面游：平时各游各的，鼠标停着它们会好奇地凑过来，猛地划过会受惊，点海星可以喂食。点一下居民会翻出它的纸质卡片，旁边还有一本手帐，记着今天是建礁第几天、和谁最亲、你不在的时候海里发生了什么。

水的部分点击会穿透到下面的窗口，只有指着居民或海星时才接管鼠标。

现在内置四种居民：小虎鲸（好奇、亲人）、河豚（胆小，受惊会鼓成球）、小黄鱼（三条成群，一条受惊全体炸开）、小蓝鱼（两条结伴）。

## 安装

要求：Apple Silicon（M 系列）的 Mac。在终端粘贴：

```sh
curl -fsSL https://raw.githubusercontent.com/chenf44/desktop-pets/main/install.sh | bash
```

应用装在 `~/Applications/DesktopPets.app`。如果系统提示"无法打开"：系统设置 → 隐私与安全性 → 仍要打开。

**更新**：重新执行同一行命令。设置和你自己添加的生物不会丢。

**卸载**：

```sh
rm -rf ~/Applications/DesktopPets.app
rm -rf ~/Library/Application\ Support/DesktopPets   # 连同设置一起删除，可选
```

## 怎么玩

| 操作 | 效果 |
| --- | --- |
| 鼠标停在水里不动 | 好奇的居民凑过来看 |
| 鼠标猛地划过居民身边 | 受惊：鱼窜走，河豚鼓成球，鱼群一起炸开；过几秒平复 |
| 点一下居民 | 开心地蹦一下，并翻出它的卡片：在干什么、亲密度，可以再摸一摸或喂一粒（受惊时要慢慢靠近才点得到） |
| 点沙地上的海星 | 投一把饵，大家来吃；一条吃到后会让给同伴 |
| 点水边的「手帐」纸签 | 翻开手帐：建礁第几天、居民和亲密度、你不在的时候发生的事、累计投饵和抚摸 |
| 右键居民或海星 | 投饵、打开手帐、选择住哪些居民、大小、放左下角还是右下角、退出 |

亲密度按每只居民分别记：摸一下、喂到一粒各算一次，攒够次数升一级（共五级），存在本机，更新不会丢。卡片和手帐没人理会自己收起。

## 添加自己的海洋生物

一种生物 = 一个文件夹，里面是一个 `creature.json` 和它的图片：

```
sea/
  turtle/
    creature.json
    turtle.png
```

放的位置二选一：

- 放进本仓库的 `sea/`：推送后自动打包，所有人更新后都能看到。
- 放进自己电脑的文件夹（右键 →「打开我的海洋生物文件夹」）：只有自己能看到，重启应用生效。

### 图片要求

- 透明背景的 PNG，生物**朝右**；向左游时程序会自动水平翻转，所以左右两侧不对称的设计（比如只有一边有花纹）不合适。
- 最简单：只给**一张**侧面图，程序会让它自己摆尾。
- 想要更细的动作：给一张横向排开的序列帧图（每帧等宽、首尾相接成一圈），在 `frames` 里写帧数。
- 半透明的部分（比如水母的伞）可以直接画在图里，不需要抠像。

### creature.json

```jsonc
{
  "name": "海龟",          // 菜单里显示的名字
  "image": "turtle.png",   // 必填
  "frames": 1,             // 序列帧的帧数；1 = 单张图，由程序摆尾
  "fps": 10,               // 序列帧的播放速度
  "count": 1,              // 住几只（1~8）
  "size": 90,              // 一帧画面在海里的宽度（像素，大小为"中"时）
  "speed": 24,             // 平时巡游的速度
  "dash": 150,             // 受惊时窜出去的速度
  "shy": 0.5,              // 胆小程度 0~1：越大越容易被吓到、越久才平复
  "curious": 0.4,          // 好奇程度 0~1：越大越愿意凑到停着的鼠标旁边
  "school": false,         // true = 成群游，一条受惊同伴跟着炸开（count 要大于 1）
  "whenScared": "flee",    // flee = 窜走；puff = 鼓起来（需要下面两项）
  "puffedImage": "puffed.png",
  "puffedFrames": 12
}
```

除了 `image` 都可以不写，用默认值。

## 视频宠物（保留功能）

改成一片海之前，这个应用是"透明视频桌宠"：宠物是一段段透明背景的小视频，可以点、拖、甩出去。这部分仍然保留，默认不显示，在海的右键菜单 →「陆地宠物」里打开。

一种宠物 = `pets/` 下的一个文件夹，里面是 `pet.json` 和若干带透明通道的 WebM（VP9，16:9，文件名就是动画名，每段首尾帧是同一个站姿）。`pet.json` 的写法参考内置的占位宠物 `pets/tuanzi/pet.json`；自己的宠物也可以放进右键 →「打开我的宠物文件夹」。

## 开发

```sh
cd app
npm install
npm start      # 本地运行
npm test       # 海里的模拟、手帐文字、生物包读取，以及视频宠物的物理和动画调度
```

重新生成内置素材（需要 `pip install bpy numpy pillow`）：

```sh
python3 tools/make_sea_assets.py            # 四种生物的序列帧 + 礁石布景 + 海星
python3 tools/make_sea_assets.py orca       # 只做某一项
python3 tools/make_placeholder.py           # 占位视频宠物「团子」
```

录一段预览（透明 PNG 序列，鼠标和投饵按脚本进行）：

```sh
cd app && npx electron ../tools/record_preview.js /tmp/preview 28
```

推送到 `main` 后，GitHub Actions 会在 Mac 上自动打包，并更新 `latest` Release 里的 `DesktopPets-mac-arm64.zip`。

## 目录

| 路径 | 内容 |
| --- | --- |
| `app/src/core/sea.js` | 海里的模拟：巡游、成群、好奇、受惊、抢饵、亲密度 |
| `app/src/core/journal.js` | 手帐里的文字：第几天、你不在的时候发生的事 |
| `app/src/core/seapack.js` | 读取并校验海洋生物包 |
| `app/src/reef.js` | 海域窗口、右键菜单、设置 |
| `app/src/renderer/reef.*` | 画水、布景、海草、居民和气泡；上报鼠标 |
| `app/src/renderer/reef-ui.js` | 纸质界面：居民卡片、手帐本 |
| `app/src/main.js` | 装配、状态保存，以及视频宠物的窗口和拖拽 |
| `app/src/core/physics.js`、`brain.js`、`petpack.js` | 视频宠物的物理、动画调度和宠物包 |
| `sea/` | 内置海洋生物 |
| `pets/` | 内置视频宠物 |
| `tools/` | 生成素材、录预览的脚本 |
| `install.sh` | 一键安装 / 更新 |

设计参考见 [NOTICE.md](NOTICE.md)。
