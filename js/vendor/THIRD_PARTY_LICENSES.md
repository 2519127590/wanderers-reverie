# 第三方开源组件与许可来源

《幻境行记》运行时**零外网请求、零 CDN**，以下第三方组件已按对应开源协议本地随附或仅在开发期用于离线资产预生成。

## 1. Three.js (`js/vendor/three.min.js`)
- **版本**：`0.149.0`（经典全局脚本版 `window.THREE`，兼容 `file://` 直开与 `<script defer>`）
- **来源**：`https://cdn.jsdelivr.net/npm/three@0.149.0/build/three.min.js`
- **协议**：MIT License（完整原文见 [three.LICENSE.txt](three.LICENSE.txt)）
- **用途**：驱动《幻境行记》WebGL 2.5D 弧面全景深度网格与透视相机渲染。

## 2. Depth Anything V2（开发期离线深度估计）
- **模型**：`onnx-community/depth-anything-v2-base`（基于官方 `DepthAnything/Depth-Anything-V2`，NeurIPS 2024）
- **协议**：Apache License 2.0
- **用途**：仅在开发期运行 [tools/gen_depth.py](../../tools/gen_depth.py) 对 6 张只读底图 `assets/bg/bg_*.jpg` 离线预生成平滑深度图 `assets/depth/depth_*.png` 及 `assets/depthdata/depth_*.js`；**模型权重不包含在项目目录内，运行时无需 Python/PyTorch/ONNX**。

## 3. 设计思路参考
- 弧面深度位移网格、分位归一化与保边双边滤波防拉伸后处理思路参考自 `BrokenSource/DepthFlow`（GitHub 开源项目），具体 GLSL Shader 与 Three.js 渲染管线为本项目自研实现，未拷贝第三方源码。
