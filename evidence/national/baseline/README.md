# 国赛改造前基线

- 采集时间：2026-12-20
- 标签 `v1.0-final`：省赛提交版（提交 `9428ab1`，2026-11-13）
- 标签 `pre-national-rebuild`：本次改造起点（含 3D 阶段 1/2 的 WIP）
- 采集方式：`uvicorn backend.api:app --port 8010`，Playwright Chromium，视口 1920×1080，DPR 1

## 文件

| 文件 | 内容 |
|---|---|
| `ui_monitor.png` | 监测台 `/monitor/`，MQTT 已连、shared_state(8000) 未启动 |
| `ui_workbench.png` | 工作台 `/workbench/`，未运行场景 |
| `ui_3d.png` | 3D `/monitor/3d.html`，MQTT 已连、无实时数据 |
| `video_000020.jpg` 等 6 张 | 省赛成片抽帧（0:20 / 1:40 / 3:00 / 4:00 / 5:30 / 6:50） |

## 改造前已确认的问题

1. **监测台首屏被事件列表占满**：7 条历史事件纵向铺开，三张断面卡片被挤到首屏之外，核心读数看不到。
2. **3D 是孤岛**：站点内仅 `compare.html` 有一处链接，监测台无入口。
3. **3D 构筑物过曝**：护岸墙为纯白高亮条，闸门是一个白色斜面块，形态不可辨；地形绿色过饱和且无阴影；断面标签底板大小随内容变化，三块不齐。
4. **AI 感来源**：emoji 图标（🌊🎯📋）、`radial-gradient` 光晕、40px 巨型读数、统一 14px 圆角卡片阵列。
5. **成片 A/B 段均为工作台录屏**：0:20 与 1:40 两帧同为 `/workbench/` 界面，窗口两侧有黑边，无实体场景。

## 控制台基线

- 监测台：`ERR_CONNECTION_REFUSED`（`http://localhost:8000/api/state`，shared_state 未启动）；MQTT `ws://localhost:8083/mqtt` 连接与订阅正常。
- 工作台：无报错。
- 3D：`场景初始化完成`，无 JS 报错；仅 WebGL `GPU stall due to ReadPixels` 性能提示。

## 测试基线

`156 passed`（2026-11-13 实测，见 README）。
