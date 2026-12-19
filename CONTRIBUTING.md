# 贡献指南 · Contributing

谢谢你看这个项目！不管是「指条路」还是「提个 PR」，都欢迎。

## 最想收到的帮助

见 [ROADMAP.md](ROADMAP.md) 的「想请教的具体问题」：

- **路线建议 / 开源项目链接 / 经验** → 开 Issue 或 Discussion
- **Bug 反馈** → Issue（请附系统版本、Edge / WebView2 版本、复现步骤）
- **代码贡献** → 直接开 PR（先开 Issue 聊两句更稳）

## 本地跑起来

### 浏览器（零依赖）

用 Edge / Chrome 打开 `index.html` 即可。

### Windows 桌面宿主

需要 Windows 10/11、Python 3.11+、WebView2 Runtime：

```powershell
pip install -r requirements.txt
```

- 启动：`python desktop/host.pyw`，或双击 `开启桌面壁纸.bat`
- **安全调试**：`python desktop/host.pyw --windowed`（普通窗口，不嵌入桌面、不装钩子）
- 状态 / 停止：`python desktop/host.pyw --status` / `--stop`
- 不装键盘钩子：`--no-hook`
- 详见 [docs/04_桌面宿主说明.md](docs/04_桌面宿主说明.md)

### 前端自测（Node 22+ 自带 WebSocket + 本机 Edge）

```powershell
node tools/selftest.mjs http://127.0.0.1:8000/index.html out/selftest
node tools/selftest.mjs file:///D:/path/to/index.html out/selftest-file
```

（用任意静态服务器把仓库根目录挂在 8000 端口；`--quick` 可跑快速版。）

### 桌面真机自测

```powershell
python desktop/selftest.py
```

> 注意：它会**真实地**临时嵌入桌面、发送键盘输入、截屏；结束后会自动退出并恢复桌面。建议先看一遍脚本，或在虚拟机 / 可接受打扰的环境里跑。

### 重新生成深度图（可选，开发期）

```powershell
pip install -r requirements-dev.txt
python tools/gen_depth.py --model <depth_anything_v2_base.onnx>
python tools/make_bgdata.py
```

模型权重不随仓库分发（Depth Anything V2 Base，Apache-2.0）；说明见 [js/vendor/THIRD_PARTY_LICENSES.md](js/vendor/THIRD_PARTY_LICENSES.md)。

## 代码约定

- 原生 JS，经典 `<script>`（不用 ESM、不打包），全局命名空间 `window.HJ`
- 零外网请求、零 CDN、零 npm
- 界面文案与注释用中文
- 不要修改 `assets/bg/` 里的原画（只读素材）
- 改完跑一遍自测，并在 PR 里贴结果

## 许可

- 提交的代码默认按 [MIT 许可](LICENSE)
- 不要提交不属于你的美术素材
