#!/usr/bin/env bash
# TideWatch Trace 演示环境一键启动
# 用法：bash scripts/run-demo.sh
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

PY="$ROOT/.venv/bin/python"
PORT=8011

echo "== TideWatch Trace 演示环境 =="

if [ ! -x "$PY" ]; then
  echo "[错误] 未找到虚拟环境：$PY"
  echo "请先执行："
  echo "  python3 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt"
  exit 1
fi

# 1. MQTT broker
if nc -z 127.0.0.1 1883 2>/dev/null; then
  echo "[1/3] MQTT broker 已在运行"
else
  if command -v mosquitto >/dev/null 2>&1; then
    echo "[1/3] 启动 MQTT broker…"
    mosquitto -c scripts/mosquitto.conf > /tmp/tw-broker.log 2>&1 &
    sleep 1
  else
    echo "[1/3] 未安装 mosquitto，页面将无法收到实时数据"
    echo "      macOS: brew install mosquitto"
  fi
fi

# 2. API
if nc -z 127.0.0.1 "$PORT" 2>/dev/null; then
  echo "[2/3] 端口 $PORT 已被占用，跳过启动"
else
  echo "[2/3] 启动 API 服务（端口 $PORT）…"
  "$PY" -m uvicorn backend.api:app --host 127.0.0.1 --port "$PORT" > /tmp/tw-api.log 2>&1 &
  API_PID=$!
  for _ in $(seq 1 30); do
    curl -s -o /dev/null -m 1 "http://127.0.0.1:$PORT/monitor/" && break
    sleep 0.5
  done
fi

# 3. 模拟数据
if nc -z 127.0.0.1 1883 2>/dev/null; then
  echo "[3/3] 启动水文节点模拟器…"
  "$PY" python/mqtt_node.py --calm --interval 3 > /tmp/tw-mqtt.log 2>&1 &
  SIM_PID=$!
else
  echo "[3/3] 跳过模拟器（无 broker）"
fi

sleep 2
echo
echo "----------------------------------------------------------------"
echo "  监测台   http://127.0.0.1:$PORT/monitor/"
echo "  工作台   http://127.0.0.1:$PORT/workbench/"
echo "  3D       http://127.0.0.1:$PORT/monitor/3d.html"
echo "----------------------------------------------------------------"
echo "  注意：必须通过以上地址访问。直接双击 HTML 文件无法取到数据。"
echo "  Ctrl+C 停止全部服务"
echo

cleanup() {
  echo
  echo "正在停止服务…"
  [ -n "${SIM_PID:-}" ] && kill "$SIM_PID" 2>/dev/null
  [ -n "${API_PID:-}" ] && kill "$API_PID" 2>/dev/null
  exit 0
}
trap cleanup INT TERM
wait
