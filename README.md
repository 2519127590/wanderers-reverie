# 幻境行记 · Wanderer's Reverie

> 行至风起云深处，揽尽四时山海光。

**把「原神 / 鸣潮」式的二次元大世界，搬进 Windows 桌面。**

一款能走、能转头、能换天气的 **2.5D 深度视差互动壁纸**：不打开浏览器窗口，壁纸就挂在桌面图标后面；按 `Tab` 移动鼠标环顾景深，按 `WASD` 以第一人称走动，`R` / `T` 换天气与时段，`H` 打开漫游指南。纯前端、零外网、零构建。

![樱落之里 · 2.5D 转头视角](screenshots/hero_sakura_look.jpg)

<sub>↑ 游戏内实拍：樱落之里 · 落樱 · 清晨，鼠标向右上看（v2.2 的 2.5D 深度立体相机）。</sub>

| | |
|---|---|
| 版本 | **v2.2**（R1–R18 全量验收通过 18/18） |
| 前端自测 | **77/77**（`file://` 与 HTTP 双模式，118–124 FPS） |
| 桌面真机自测 | **10/10**（WebView2 实测 60 FPS） |
| 形态 | Windows 桌面壁纸（主）· 浏览器预览 · Wallpaper Engine 工程 |
| 体量 | 原生 JS，零 npm、零构建、零 CDN、零联网 |

> **这是一个「一个人 + 一支 AI 代理小队」在一天里搓出来的原型。** 它现在是一张相当能打的互动壁纸，但还不是我真正想要的那个「可以在桌面上探索的世界」。所以我把它开源出来，想请社区帮我看看下一步该怎么走 → [**想请你帮的忙**](#想请你帮的忙help-wanted)

## 目录

- [它现在是什么](#它现在是什么)
- [六景 · 六天气 · 四时段](#六景--六天气--四时段)
- [已经做到什么（v2.2）](#已经做到什么v22)
- [我想做成什么样子（愿景）](#我想做成什么样子愿景)
- [诚实的差距](#诚实的差距)
- [想请你帮的忙（Help Wanted）](#想请你帮的忙help-wanted)
- [快速开始](#快速开始)
- [操作速查](#操作速查)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [文档](#文档)
- [License](#license)
- [English](#english)

## 它现在是什么

《幻境行记》是一张「能玩、会回应你」的风景画卷。

- **挂在桌面图标后面**：Windows 桌面驻留宿主（pywebview + WebView2 + Win32 WorkerW 嵌入）把页面铺进桌面图标下层，无浏览器窗框、无任务栏按钮；全局键盘钩子只在桌面处于前台时转发按键，切去打字完全不受影响。
- **在桌面上直接玩**：`WASD` 第一人称走动，`Tab` 进入观景模式（移动鼠标连续环顾 2.5D 景深，`Esc` 退出并精确还原光标），`Q/E` 或 `1–6` 换景，`R/T` 换天气 / 时段，`H` 打开漫游指南，`P` 拍照，`O N [ ] L - =` 播本地音乐，`M` 轻环境音。
- **三种形态**：① Windows 桌面壁纸（主形态）；② 浏览器预览（`index.html` / `启动预览.bat`，可点击 HUD）；③ Wallpaper Engine Web 工程（`project.json`）。

### 截图

| | |
|---|---|
| ![](screenshots/01_meadow.jpg) | ![](screenshots/02_sakura.jpg) |
| 风起草原 · 晴 · 白昼 | 樱落之里 · 落樱 · 清晨 |
| ![](screenshots/03_lake.jpg) | ![](screenshots/04_sea.jpg) |
| 星落冰湖 · 雪 · 夜晚 | 碧海云岛 · 雨 · 黄昏 |
| ![](screenshots/05_autumn.jpg) | ![](screenshots/06_skyisland.jpg) |
| 枫火秋谷 · 雾 · 黄昏 | 云上仙岛 · 晴 · 夜晚 |

| 漫游指南（`H`） | 21:9 超宽屏 |
|---|---|
| ![](screenshots/help_panel.jpg) | ![](screenshots/ultrawide_21x9.jpg) |

## 六景 · 六天气 · 四时段

| # | 场景 | 诗意文案 | 默认氛围 |
|---|---|---|---|
| 1 | 风起草原 · Windward Meadow | 风过青丘千重浪，白车轻转云影长。 | 晴 · 白昼 |
| 2 | 樱落之里 · Sakura Shrine Village | 朱门花雨浮灯暖，一溪春水照重楼。 | 落樱 · 清晨 |
| 3 | 星落冰湖 · Starfall Glacial Lake | 长夜垂光落冰镜，孤舟守星照雪峰。 | 雪 · 夜晚 |
| 4 | 碧海云岛 · Azure Cliff & Lighthouse | 白鸥掠过千顷碧，一塔临风听潮生。 | 晴 · 白昼 |
| 5 | 枫火秋谷 · Crimson Maple Valley | 霜枫燃尽半山霞，石桥流水映孤亭。 | 晴 · 黄昏 |
| 6 | 云上仙岛 · Celestial Cloud Isles | 飞瀑垂云悬玉阙，长虹绕树入仙岚。 | 雾 · 黄昏 |

- **天气**：晴 → 雨 → 雷雨 → 雪 → 雾 → 落樱
- **时段**：清晨 → 白昼 → 黄昏 → 夜晚
- 6 × 6 × 4 = **144 种组合**，各有逐景调色与专属粒子（樱瓣 / 枫叶 / 蒲公英 / 光尘 / 冰晶 / 海羽……）

## 已经做到什么（v2.2）

**2.5D 深度立体相机（R18）**
- 6 张 2688×1536 原画 → `Depth Anything V2 Base` 离线生成深度图 → 本地打包 `Three.js 0.149.0` 弧面全景网格（9-tap 邻域平滑、与 2D 调色对齐、21:9 自适应 FOV）
- 鼠标转头：偏航 ±28°、俯仰 ±13°；滚轮 FOV 36–56°；`?render=2d` 或 WebGL 不可用时自动回退 2D 视图

**第一人称行走**
- `WASD` 相对当前视线朝向走动，0.25s 加速 / 0.35s 缓停惯性
- 走路 head-bob（`B` 开关、记忆偏好；`prefers-reduced-motion` 自动减弱）
- 走到画面左右边缘继续推 0.5s → 流光充能 → 自动切到下一景

**氛围与内容**
- 6 天气 × 4 时段 × 6 场景；雷雨闪电 + 雷声同步、冰湖极光脉动、灯塔旋转光柱、雨夜水面涟漪
- 自动巡游（无操作 45s 触发，`Space` 手动开关）；观景点驻足 0.6s 收录「行记明信片」6 张
- 极简 HUD：4s 自动隐身、键帽脉冲、Toast、切景标题卡、视野罗盘、开场引导
- `H` 漫游指南（4 枚速查条 + 按键表 + 六景行记）；`P` 纯净拍照（无 HUD PNG，文件名 `幻境行记_<场景>_<天气>_<时段>.png`）
- 本地音乐：`O` 选歌（桌面原生文件框，纯键盘）/ `N` 播停 / `[ ]` 切歌 / `L` 循环 / `- =` 音量；歌单与偏好持久化
- 轻环境音：WebAudio 程序化合成风雨雷电鸟鸣风铃（`M`，默认关）
- 性能：DPR 上限 1.5、固定粒子池 1400 / 800 / 400 三档、掉帧自动降档

**桌面宿主（R15）**
- `pywebview 6.2.1` + `WebView2` + `pywin32`：`Progman → WorkerW` 桌面层嵌入（Win10 / Win11 双方案），无边框、无任务栏按钮
- `WH_KEYBOARD_LL` 钩子只在桌面前台生效，其余应用完全放行
- `Tab` 观景模式：`WH_MOUSE_LL` 相对位移转头 + 滚轮 FOV，吞掉桌面误触，`Esc/Tab` 退出并精确恢复光标
- 单实例、`--windowed` / `--no-hook` / `--status` / `--stop`、`host.log`、`--dry-run` 的 bat 脚本
- 可选开机自启（只写当前用户「启动」文件夹，不碰注册表）

**质量**
- 前端自测 `tools/selftest.mjs`：`file://` 与 HTTP 各 **77/77**，0 console error / 0 异常 / 0 外网请求
- 桌面真机自测 `desktop/selftest.py`：**10/10**（含真实桌面嵌入、按键转发、前台隔离、观景模式鼠标）
- 逐条证据见 [docs/02_验收报告.md](docs/02_验收报告.md)

## 我想做成什么样子（愿景）

**一句话：把「打开原神 / 鸣潮，在提瓦特散步」的那种感觉，直接放进 Windows 桌面。**

- 鼠标一滑，**360° 环顾四周**——抬头是天空，回头是来路，而不是 ±28° 的小幅视差；
- `WASD` **真的走进场景里**——走近樱花树、绕过鸟居、踏上石桥，看花瓣从头顶落下；
- 风吹草动、光影流转是活的：下雨时屋檐滴水、石灯笼亮起，夜晚的极光会呼吸；
- 不用打开浏览器，也不打扰工作：想玩就玩，想工作就工作。

我知道这个想法听起来「有点离谱」——游戏里的大世界，哪有那么容易搬进桌面。但已经有一张能走、能转头的小世界摆在桌面上了，我想知道它还能走多远。

## 诚实的差距

| 维度 | v2.2 现在 | 理想 |
|---|---|---|
| 视角 | ±28° 偏航 / ±13° 俯仰的 2.5D 深度视差 | 360° 自由环顾 |
| 移动 | 在单张画前 ±1.65m 的小平面里走 | 在场景里真正行走，有碰撞、有高低差 |
| 世界 | 6 张 2D 原画 + 深度图；换景 = 整张交叉推镜 | 真 3D / 可重建的世界，能绕到物体背后 |
| 光影 | 2D 调色 + 粒子 + 叠加特效 | 动态光照、阴影、体积雾、水面反射 |
| 互动 | 切景、天气、时段、音乐、拍照、打卡 | 可交互物件、角色、剧情、任务 |
| 输入 | 桌面要按 `Tab` 才锁鼠标；平时点击归桌面图标 | 像游戏一样直接捕获鼠标 / 点击移动 |
| 内容 | 6 景，一次产出 | 可持续的内容生产管线 |

**为什么卡住**：单图 2.5D（DepthFlow 式）的本质，是把一张画弯成弧面。转头超过 ±28°，侧面没有像素可看；想绕到树后，背后没有内容可画。这是**信息不足**，不是参数没调好——要跨过去，得换一条路线。

## 想请你帮的忙（Help Wanted）

完整版见 [ROADMAP.md](ROADMAP.md)。这里是最想听到回音的几件事：

1. **指条路**：单张插画 → 可自由探索的桌面世界，哪条路线最现实？
   - 单图 → 真 3D：3D Gaussian Splatting、多视图扩散、深度补全 + 分层重投影？
   - 分层 2.5D：前景 / 中景 / 背景拆成 5–10 层，逐层补画被遮挡区域？
   - 程序化 3D 场景：用 Three.js 真建低模 / 赛璐璐场景，牺牲一点画质换自由？
   - 或者别的我没想到的路。
2. **踩坑提醒**：做过「桌面级 3D 场景 / 游戏化壁纸」的朋友——性能、显存、WebView2、鼠标捕获、多显示器，有哪些坑？
3. **直接贡献**：Issue、PR、原型、链接都欢迎。觉得这个想法有意思，点个 ⭐ 也是支持。
4. **来聊聊**：欢迎在 Issues / Discussions 里指路、吐槽、投票。

**硬约束**（也是我为什么不敢乱选路线）：
- 必须能挂在 Windows 桌面图标后面，不打开浏览器窗口；
- 目标机器是 RTX 4050 Laptop（6GB 显存）的笔记本，希望 60 FPS；
- 尽量本地运行、零联网（一次性离线生成资产可以接受）；
- 现在是纯前端 Web（WebView2）+ Python 宿主，欢迎推荐能嵌进这套管线的渲染器。

## 快速开始

> **只想看效果**：下载后直接双击 `index.html`（Edge / Chrome）即可，零依赖。

### A. Windows 桌面壁纸（主形态）

环境：Windows 10/11 · Python 3.11+ · WebView2 Runtime（Win11 自带）· `pip install -r requirements.txt`

1. `pip install -r requirements.txt`（`pywebview` / `pywin32` / `Pillow`）
2. 双击 **`开启桌面壁纸.bat`** → 1–2 秒后壁纸出现在桌面图标下方
3. 在桌面按 `Tab` 进入观景模式（移动鼠标环顾，`Esc` 退出）；`WASD` 走动，`H` 打开漫游指南
4. 双击 **`关闭桌面壁纸.bat`** 优雅退出（约 1 秒，无损恢复原壁纸）
5. 可选：`安装开机自启.bat` / `卸载开机自启.bat`（仅写当前用户「启动」文件夹）

> 批处理会先找 `D:\python\pythonw.exe`，找不到就用 PATH 上的 `pythonw.exe`；也可以用环境变量 `HJ_PYTHON` 指定解释器（开启脚本建议指向 `pythonw.exe`）。详细原理与实测见 [docs/04_桌面宿主说明.md](docs/04_桌面宿主说明.md)。

### B. 浏览器预览（调试 / 备用）

- 双击 **`启动预览.bat`**（Edge `--app` 窗口 1920×1080），或直接打开 **`index.html`**
- 浏览器模式可直接用鼠标点击底部 HUD / 漫游指南里的六景列表；点画布空白处或按 `V` 进入鼠标转头

### C. Wallpaper Engine（保留形态）

把整个文件夹复制到 `…\wallpaper_engine\projects\myprojects\`，或在 WE 里导入 `project.json`。
WE 的 Web 壁纸**不转发键盘**，只支持自动巡游 / 属性面板 / 音频联动 / 鼠标视差；要 WASD 漫游请用形态 A。

## 操作速查

| 按键 | 功能 |
|---|---|
| `W` `A` `S` `D` | 第一人称走动（按当前视线朝向） |
| `Tab`（桌面）/ 点画布或 `V`（浏览器） | 进入 / 退出鼠标转视角（±28° / ±13°） |
| 鼠标滚轮 | 调 FOV（36°–56°） |
| `B` | 走路抖动（head-bob）开关 |
| `Q` / `E` · `1`–`6` | 上一景 / 下一景 · 直达六景 |
| `R` / `Shift+R` · `T` / `Shift+T` | 下 / 上一个天气 · 下 / 上一个时段 |
| `O` / `Shift+N` | 选本地音乐（多选） |
| `N` · `[` `]` · `L` · `-` `=` | 播放暂停 · 切歌 · 循环模式 · 音量 |
| `P` | 拍照（纯净无 HUD PNG；桌面模式静默存 `photos/`） |
| `Space` | 自动巡游 开 / 关 |
| `H` | 漫游指南（`Esc` 关闭） |
| `M` | 程序化轻环境音 开 / 关（默认关） |
| `Esc` | 关闭指南 / 退出观景模式 |

完整版（含观景点、WE 属性面板、自定义底图）见 [docs/使用手册.md](docs/使用手册.md)。

## 技术栈

- **渲染**：原生 JS（无框架、无构建）+ Canvas 2D（天气 / 氛围层）+ Three.js 0.149.0（2.5D 深度网格）
- **深度**：Depth Anything V2 Base（Apache-2.0），`tools/gen_depth.py` 离线预生成 6 张深度图；权重不随仓库分发
- **桌面宿主**：Python（pywebview 6.2.1 / pywin32 312 / Pillow）+ WebView2；`WorkerW` 桌面层嵌入、`WH_KEYBOARD_LL` / `WH_MOUSE_LL` 钩子
- **音频**：WebAudio 程序化环境音 + `<audio>` 本地音乐（桌面 loopback Range 流 / 浏览器 IndexedDB）
- **测试**：Node 无头 Edge CDP 自测（77 项）+ Python 桌面真机自测（10 项）
- **零**：npm、打包器、CDN、外网请求

## 项目结构

```text
wanderers-reverie/
├── index.html                # 入口（经典 <script> + window.HJ）
├── css/style.css
├── js/
│   ├── main.js               # 主循环、输入、相机、拍照、WE 接入
│   ├── scene3d.js            # Three.js 2.5D 深度网格相机
│   ├── scenes.js             # 六景元数据 / 色板 / 观景点
│   ├── grading.js            # 时段 × 天气 × 场景调色
│   ├── weather.js            # 六种天气粒子与光效
│   ├── audio.js              # WebAudio 程序化环境音
│   ├── music.js              # 本地音乐播放
│   ├── hud.js                # HUD / 漫游指南 / 明信片
│   ├── storage.js / fx-fallback.js
│   └── vendor/               # three.min.js + 许可
├── assets/
│   ├── bg/                   # 6 张 2688×1536 底图
│   ├── bgdata/               # file:// 拍照用内嵌底图数据
│   ├── depth/ depthdata/     # 深度图（PNG + JS）
├── desktop/                  # Windows 桌面宿主（host.pyw / 钩子 / 自测）
├── tools/                    # gen_depth.py / make_bgdata.py / selftest.mjs
├── docs/                     # 美术设定、验收报告、宿主说明、使用手册…
├── screenshots/
├── project.json preview.jpg  # Wallpaper Engine 工程
├── *.bat                     # 一键开启 / 关闭 / 预览 / 开机自启
└── 任务书.md                  # 原始需求（AI 小队工作文档，过程记录）
```

## 文档

- [完整使用手册](docs/使用手册.md) — 按键、六景、WE 安装、自定义底图、调参
- [路线图与求助清单](ROADMAP.md) — 愿景、差距、候选路线、具体问题
- [验收报告（R1–R18）](docs/02_验收报告.md) — 逐条验收证据与已知限制
- [桌面宿主说明](docs/04_桌面宿主说明.md) — WorkerW 嵌入、钩子、观景模式、实测
- [美术设定](docs/01_美术设定.md) · [UI 交互审阅](docs/05_UI交互审阅.md)
- [原始任务书](任务书.md) — 「老板 + 主脑 + 队友」的 AI 小队工作文档，原样保留
- [贡献指南](CONTRIBUTING.md)

## License

- **代码**（`js/` `css/` `desktop/` `tools/` `index.html` …）：[MIT](LICENSE)
- **美术底图**（`assets/bg/` 6 张原画、`preview.jpg`、`screenshots/`）：**AI 生成**（作者挑选）；详见 [LICENSE-ART.md](LICENSE-ART.md)
- **第三方**：Three.js 0.149.0（MIT）· Depth Anything V2 Base（Apache-2.0，仅离线生成深度图）· 思路参考 [BrokenSource/DepthFlow](https://github.com/BrokenSource/DepthFlow)；详见 [js/vendor/THIRD_PARTY_LICENSES.md](js/vendor/THIRD_PARTY_LICENSES.md)

## English

**Wanderer's Reverie** is an interactive anime-style desktop wallpaper for Windows: six illustrated scenes with a 2.5D depth-parallax camera (Three.js + Depth Anything V2 depth maps), WASD first-person walking, six weathers × four times of day, local music, photo mode, and a real Windows desktop host (pywebview + WebView2 embedded behind desktop icons, with scoped keyboard hooks).

It is a one-day prototype built by a human and a team of AI agents. It is **not yet** the "Genshin / Wuthering Waves-like explorable world" we want: the camera is limited to ±28° yaw / ±13° pitch, movement is a small plane in front of a single image, and there is nothing behind the objects to see.

**We are looking for help**: which path leads from a single illustration to a freely explorable desktop world — 3D Gaussian splatting, multi-view generation, layered inpainting, or a procedural 3D scene? Ideas, issues, PRs and links are very welcome. See [ROADMAP.md](ROADMAP.md).

---

<p align="center"><sub>行至风起云深处，揽尽四时山海光。</sub></p>
