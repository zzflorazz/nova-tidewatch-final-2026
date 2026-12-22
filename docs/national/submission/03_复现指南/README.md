# 复现指南

> 本指南面向评委与复核者，命令均在**仓库根目录**执行。全部数据为模拟推送。

## 1. 三步启动

```bash
# 第 1 步：创建虚拟环境
python3 -m venv .venv
source .venv/bin/activate

# 第 2 步：安装依赖
python -m pip install -r requirements.txt

# 第 3 步：一键启动演示环境
bash scripts/run-demo.sh
```

`scripts/run-demo.sh` 默认使用端口 **8011**，依次完成：检测/启动 MQTT broker → 启动 FastAPI 服务 → 启动水文节点模拟器，最后打印三个访问地址。

## 2. 访问地址

| 页面 | 地址 |
|---|---|
| 监测台 | http://127.0.0.1:8011/monitor/ |
| 工作台（溯源） | http://127.0.0.1:8011/workbench/ |
| 3D 视图 | http://127.0.0.1:8011/monitor/3d.html |

服务端挂载关系（`backend/api.py` 实测）：`/workbench` 挂载 `web/workbench/`，`/monitor` 挂载 `web/`（`html=True`），因此 `/monitor/3d.html` 与 `/monitor/index.html` 均可直接访问。

## 3. 必须通过本地服务访问

**直接双击 HTML 文件打开会失败。** 页面以 `file://` 协议打开时无法调用后端接口，`web/js/app.js` 与 `web/workbench/app.js` 会检测 `location.protocol === 'file:'` 并在页面顶部插入一条红色提示横幅：

```text
当前以本地文件方式打开，接口不可用。请在项目根目录执行 bash scripts/run-demo.sh，然后访问 http://127.0.0.1:8011/monitor/
```

这不是页面故障，而是预期行为。请务必用第 2 节的 `http://127.0.0.1:8011/...` 地址访问。

## 4. 依赖清单

`requirements.txt` 实际内容（**未锁定版本**）：

```text
fastapi
uvicorn
httpx
pytest
```

| 依赖 | 用途 |
|---|---|
| `fastapi` | Web 接口与静态页面托管 |
| `uvicorn` | ASGI 服务器 |
| `httpx` | API 测试客户端依赖 |
| `pytest` | 测试运行器 |

MQTT 模拟链路额外需要系统级 `mosquitto`，**不在** `requirements.txt` 中，需单独安装。

## 5. MQTT broker 缺失时的表现

`run-demo.sh` 会先探测 `127.0.0.1:1883`：

- 端口已通：显示 `[1/3] MQTT broker 已在运行`，继续启动模拟器。
- 未安装 `mosquitto`：显示

  ```text
  [1/3] 未安装 mosquitto，页面将无法收到实时数据
        macOS: brew install mosquitto
  ```

  随后 `[3/3] 跳过模拟器（无 broker）`。此时页面与服务仍可打开，但实时数据不更新，指标显示为占位符「—」，水位/流量趋势为空。

安装方式（macOS）：

```bash
brew install mosquitto
```

## 6. 常见问题

**Q1：端口 8011 被占用**
- 现象：脚本提示 `[2/3] 端口 8011 已被占用，跳过启动`，但页面可能连到上一个残留进程。
- 处理：先结束旧的 uvicorn / run-demo 进程，再重新执行 `bash scripts/run-demo.sh`。
- 若需换端口，修改 `scripts/run-demo.sh` 中的 `PORT` 变量，或手动执行 `uvicorn backend.api:app --host 127.0.0.1 --port 8012` 并同步修改浏览器地址。

**Q2：页面显示旧版本 / 样式没变**
- 原因：浏览器缓存了旧的 JS/CSS。
- 处理：强制刷新（macOS `Cmd+Shift+R`），或打开无痕窗口。最新提交 `c5ba2f4` 已在页面侧禁用缓存，仍显示旧版时按上述方式清缓存。

**Q3：数据全是「—」**
- 原因：模拟器未启动，通常是缺少 MQTT broker（见第 5 节），或 `python/mqtt_node.py` 启动失败。
- 处理：确认 `mosquitto` 已安装并监听 1883；查看 `/tmp/tw-mqtt.log` 与 `/tmp/tw-broker.log` 的报错；重新执行 `bash scripts/run-demo.sh`。

**Q4：`pytest` 报 `ModuleNotFoundError: No module named 'backend'`**
- 原因：不在仓库根目录执行，或未把根目录加入模块搜索路径。
- 处理：`cd` 到仓库根目录后使用 `PYTHONPATH=. pytest tests -q`。

## 7. 验收清单

- [ ] `bash scripts/run-demo.sh` 三条启动日志依次出现，最后打印三个地址
- [ ] http://127.0.0.1:8011/api/health 返回 `"status": "ok"` 与 `"data_classification": "SIMULATED"`
- [ ] 监测台首屏加载，无红色 file:// 提示横幅
- [ ] 工作台可选择场景并运行，右侧出现结论、候选表与排除依据
- [ ] 3D 视图能渲染河道场景
- [ ] 数据不再是「—」，趋势图有曲线

## 8. 已知限制

| 限制 | 影响 |
|---|---|
| 单机单进程 + SQLite | 不具备生产并发能力，仅作教学演示 |
| 全部为模拟数据 | 指标不代表真实水体效果，排序分不是因果概率 |
| 未锁定依赖版本 | 高版本依赖可能引入兼容问题 |
| Windows 未验证 | 脚本为 bash，Windows 需 WSL 或 Git Bash |
