#!/usr/bin/env bash
# 给 AI 生成素材加"手机实拍感"，弱化 AI 味。
# 用法：bash scripts/deai-look.sh 输入.mp4 输出.mp4
# 说明：不改变内容，只处理颜色、噪点、锐度、抖动和帧率。

set -euo pipefail

IN="${1:?用法: bash scripts/deai-look.sh 输入.mp4 输出.mp4}"
OUT="${2:?用法: bash scripts/deai-look.sh 输入.mp4 输出.mp4}"

ffmpeg -y -hide_banner -loglevel error -i "$IN" \
  -vf "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,\
eq=saturation=0.86:contrast=0.95:brightness=0.015:gamma=1.03,\
colorbalance=bs=0.025:bm=0.012:rs=-0.01,\
rgbashift=rh=-1:bh=1,\
noise=alls=7:allf=t+u,\
crop=1912:1072:x='4+2.5*sin(t*1.9)':y='4+2.5*cos(t*2.7)',\
scale=1920:1080,fps=24" \
  -map 0:v:0 -map 0:a? \
  -c:v libx264 -preset slow -crf 21 -pix_fmt yuv420p -movflags +faststart \
  -c:a aac -b:a 160k \
  "$OUT"

echo "完成：$OUT"
