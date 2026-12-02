#!/bin/sh
set -eu
umask 077
if [ "$(uname -s)" != Darwin ]; then
  printf '%s\n' '此部署脚本用于 macOS，请在 Mac 上运行。' >&2
  exit 1
fi
service_root=$(CDPATH='' cd -P "$(dirname "$0")/.." && pwd)
data_root=${IOSER_DATA_DIR:-"$HOME/Library/Application Support/Ioser"}
service_env="$data_root/mobsf-service.env"
command -v docker >/dev/null 2>&1 || { printf '%s\n' '请先安装并启动 Docker Desktop for Mac。' >&2; exit 1; }
docker info >/dev/null 2>&1 || { printf '%s\n' 'Docker 尚未启动，请启动 Docker Desktop 后重试。' >&2; exit 1; }
docker compose version >/dev/null
mkdir -p "$data_root"
if [ ! -e "$service_env" ]; then
  service_key=$(/usr/bin/openssl rand -hex 32)
  # noclobber also prevents a parallel setup from replacing an existing key.
  (set -C; printf 'IOSER_MOBSF_API_KEY=%s\n' "$service_key" > "$service_env")
fi
if ! /usr/bin/grep -Eq '^IOSER_MOBSF_API_KEY=[a-f0-9]{64}$' "$service_env"; then
  printf '%s\n' '现有 MobSF 凭据文件格式无效，原文件已保留。请检查 mobsf-service.env。' >&2
  exit 1
fi
chmod 600 "$service_env"
docker compose --env-file "$service_env" -f "$service_root/docker-compose.mobsf.yml" up -d --wait --wait-timeout 300
printf '%s\n' 'MobSF 已就绪：http://127.0.0.1:18001' '进入 Ioser 的“项目设置 → MobSF 连接配置”，将自动导入本机连接凭据。' 'Intel 和 M 系列由 Docker 自动选择原生镜像。此服务仅用于静态扫描。'
