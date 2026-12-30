#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
run=out/dev
mkdir -p "$run"
url=http://127.0.0.1:3000

# Match both PID and start time so a stale file cannot target a reused PID.
running() {
  local pid started
  [[ -s "$run/$1.pid" ]] || return 1
  read -r pid started < "$run/$1.pid" || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ && -n "$started" ]] &&
    [[ "$(ps -p "$pid" -o lstart= 2>/dev/null | sed "s/ *$//")" == "$started" ]]
}

launch() {
  local name=$1 pid started
  shift
  nohup "$@" >"$run/$name.log" 2>&1 </dev/null &
  pid=$!
  started=$(ps -p "$pid" -o lstart= | sed "s/ *$//") || return 1
  echo "$pid $started" > "$run/$name.pid"
}

status() {
  local name
  for name in web worker; do
    if running "$name"; then echo "$name 运行中"; else echo "$name 已停止"; fi
  done
}

stop_service() {
  local name=$1 pid started
  if running "$name"; then
    read -r pid started < "$run/$name.pid"
    kill -TERM "$pid" || return 1
    echo "正在等待 $name 退出…"
    while running "$name"; do sleep 0.5; done
  fi
  rm -f "$run/$name.pid"
}

start() {
  local bin i
  bin="${NVM_DIR:-$HOME/.nvm}/versions/node/v$(cat .nvmrc)/bin"
  if [[ -x "$bin/node" ]]; then export PATH="$bin:$PATH"; fi
  if ! node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major>22||major===22&&minor>=12?0:1)'; then
    echo "需要 Node.js 22.12+，请先运行 nvm install。" >&2
    return 1
  fi
  if running web && running worker; then
    echo "服务已启动 $url"
    return
  fi
  if running web || running worker; then
    echo "部分服务仍在运行，请先执行 ./mini-atoms.sh stop。" >&2
    return 1
  fi
  if lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null; then
    echo "端口 3000 已占用，请先检查已有服务。" >&2
    return 1
  fi
  if [[ -z "${DEEPSEEK_API_KEY:-}" ]]; then
    echo "当前终端未设置 DEEPSEEK_API_KEY，缺少密钥时生成任务会停止。" >&2
  fi
  env -u DEEPSEEK_API_KEY npm run build:worker
  # Launch the actual processes so SIGTERM reaches Next and the Worker directly.
  trap 'echo "启动失败，请检查 out/dev 下的日志。" >&2; stop_service web; stop_service worker' EXIT
  launch web env -u DEEPSEEK_API_KEY node node_modules/next/dist/bin/next dev --webpack -H 127.0.0.1 -p 3000
  for ((i=0;i<60;i++)); do
    running web || return 1
    if curl --noproxy '*' -fs --max-time 2 "$url/" >/dev/null; then break; fi
    sleep 0.5
  done
  ((i<60)) || return 1
  launch worker node out/worker/server/workers/main.js
  for ((i=0;i<40;i++)); do
    running worker && running web || return 1
    if grep -q '后台任务服务已启动' "$run/worker.log"; then
      grep -m 1 "^构建模式" "$run/worker.log" || true
      trap - EXIT
      echo "Web 和 Worker 已启动 $url"
      return
    fi
    sleep 0.25
  done
  return 1
}

case "${1:-}" in
  start) start ;;
  stop) stop_service web; stop_service worker; status ;;
  status) status ;;
  *) echo "用法：./mini-atoms.sh start|stop|status" >&2; exit 2 ;;
esac
