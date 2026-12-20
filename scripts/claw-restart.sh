#!/data/data/com.termux/files/usr/bin/bash
# Safe OpenClaw Gateway helper for Termux on Android
# Usage:
#   ./claw-restart.sh          # restart gateway
#   ./claw-restart.sh status   # check PID, port 18789, and recent logs
#   ./claw-restart.sh stop     # stop gateway

LOG_FILE="$HOME/openclaw-gw.log"
PORT="${OPENCLAW_GATEWAY_PORT:-18789}"

check_status() {
  ps -ef | grep openclaw-gateway | grep -v grep || echo "Gateway process: not running"
  node -e "const n=require('net'),s=n.connect(${PORT},'127.0.0.1');s.setTimeout(1500);s.on('connect',()=>{console.log('PORT_${PORT}=OPEN');s.destroy()});s.on('error',e=>console.log('PORT_${PORT}=CLOSED',e.code));"
  echo "--- Recent logs ---"
  tail -n 20 "$LOG_FILE" 2>/dev/null || echo "No log file yet: $LOG_FILE"
}

case "${1:-restart}" in
  stop)
    pkill -f openclaw-gateway 2>/dev/null && echo "Stopped." || echo "Not running."
    ;;
  status)
    check_status
    ;;
  restart|start)
    pkill -f openclaw-gateway 2>/dev/null || true
    sleep 2
    command -v termux-wake-lock >/dev/null && termux-wake-lock 2>/dev/null || true
    nohup openclaw gateway run --bind loopback --port "$PORT" > "$LOG_FILE" 2>&1 < /dev/null &
    echo "Started OpenClaw Gateway (PID=$!), logging to $LOG_FILE"
    ;;
  *)
    echo "Usage: $0 [start|stop|restart|status]"
    exit 1
    ;;
esac
