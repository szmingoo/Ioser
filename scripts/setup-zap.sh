#!/bin/sh
set -eu
umask 077
[ "$(uname -s)" = Darwin ] || { printf '%s\n' '此脚本用于 macOS。' >&2; exit 1; }
service_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
data_root=${IOSER_DATA_DIR:-"$HOME/Library/Application Support/Ioser"}
service_env="$data_root/zap-service.env"
command -v docker >/dev/null 2>&1 || { printf '%s\n' '请先安装并启动 Docker Desktop。' >&2; exit 1; }
docker info >/dev/null
mkdir -p "$data_root"
if [ ! -e "$service_env" ]; then
  service_key=$(/usr/bin/openssl rand -hex 32)
  (set -C; printf 'IOSER_ZAP_API_KEY=%s\n' "$service_key" > "$service_env")
fi
/usr/bin/grep -Eq '^IOSER_ZAP_API_KEY=[a-f0-9]{64}$' "$service_env" || { printf '%s\n' '已有 ZAP 凭据格式无效，原文件已保留。' >&2; exit 1; }
chmod 600 "$service_env"
docker compose --env-file "$service_env" -f "$service_root/docker-compose.zap.yml" up -d
printf '%s\n' 'ZAP 正在启动：http://127.0.0.1:18082' '进入 Ioser 的“项目设置 → ZAP 连接配置”，等待服务启动后保存并测试连接。' 'Intel 与 Apple Silicon 由 Docker 自动选择对应镜像。'
