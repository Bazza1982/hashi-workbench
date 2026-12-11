#!/usr/bin/env bash

set -Eeuo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPOSITORY_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
SCRIPT_PATH="$SCRIPT_DIR/start_workbench_v2.sh"
ACTION="${1:-start}"

API_PORT="${HASHI_WORKBENCH_LAUNCHER_API_PORT:-3004}"
UI_PORT="${HASHI_WORKBENCH_LAUNCHER_UI_PORT:-5176}"
RUNTIME_DIR="${HASHI_WORKBENCH_LAUNCHER_RUNTIME_DIR:-$HOME/.local/state/hashi-workbench-v2}"
PRIVATE_DATA_DIR="${HASHI_WORKBENCH_LAUNCHER_DATA_DIR:-$HOME/.local/share/hashi-workbench-v2}"
WORKBENCH_STATE_DIR="$PRIVATE_DATA_DIR/state"
WORKBENCH_DATA_DIR="$PRIVATE_DATA_DIR/data"
OBSERVABILITY_DIR="$WORKBENCH_STATE_DIR/logs"
CONNECTIONS_FILE="$WORKBENCH_STATE_DIR/connections.json"
SECRETS_FILE="${HASHI_WORKBENCH_SECRETS_FILE:-/home/lily/projects/hashi2/secrets.json}"
PID_FILE="$RUNTIME_DIR/workbench.pid"
LOG_FILE="$RUNTIME_DIR/workbench.log"
DISCOVERY_FILE="$RUNTIME_DIR/discovered_connections.json"
API_URL="http://127.0.0.1:$API_PORT"
UI_URL="http://127.0.0.1:$UI_PORT"

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  return 1
}

require_port() {
  local port="$1"
  [[ "$port" =~ ^[0-9]+$ ]] && ((port > 0 && port <= 65535))
}

require_commands() {
  local command_name
  for command_name in node npm curl git setsid ss; do
    command -v "$command_name" >/dev/null 2>&1 || fail "Required command is missing: $command_name"
  done
  require_port "$API_PORT" || fail "Invalid Workbench API port: $API_PORT"
  require_port "$UI_PORT" || fail "Invalid Workbench UI port: $UI_PORT"
  [[ "$API_PORT" != "$UI_PORT" ]] || fail 'Workbench API and UI ports must differ.'
}

read_owned_pid() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(tr -d '[:space:]' < "$PID_FILE")"
  [[ "$pid" =~ ^[0-9]+$ ]] && ((pid > 1)) || return 1
  printf '%s' "$pid"
}

pid_is_owned_workbench() {
  local pid="$1"
  kill -0 "$pid" 2>/dev/null || return 1
  [[ -r "/proc/$pid/cmdline" ]] || return 1
  local process_cwd process_group command_line
  process_cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
  process_group="$(ps -o pgid= -p "$pid" 2>/dev/null | tr -d '[:space:]')"
  command_line="$(tr '\0' ' ' < "/proc/$pid/cmdline")"
  [[ "$process_cwd" == "$REPOSITORY_ROOT" ]]
  [[ "$process_group" == "$pid" ]]
  [[ "$command_line" == *"npm run dev"* ]]
}

process_group_alive() {
  kill -0 -- "-$1" 2>/dev/null
}

terminate_owned_workbench() {
  local pid="$1"
  pid_is_owned_workbench "$pid" || fail "Refusing to stop unowned process $pid."
  kill -TERM -- "-$pid" 2>/dev/null || true
  local attempt
  for attempt in {1..40}; do
    process_group_alive "$pid" || break
    sleep 0.25
  done
  if process_group_alive "$pid"; then
    kill -KILL -- "-$pid" 2>/dev/null || true
  fi
  rm -f -- "$PID_FILE"
}

port_has_listener() {
  [[ -n "$(ss -H -ltn "sport = :$1" 2>/dev/null || true)" ]]
}

frontend_is_ready() {
  curl -fsS --max-time 4 "$UI_URL/" >/dev/null 2>&1
}

source_commit() {
  git -C "$REPOSITORY_ROOT" rev-parse HEAD
}

source_branch() {
  git -C "$REPOSITORY_ROOT" branch --show-current
}

api_matches_source() {
  local expected_commit="$1"
  curl -fsS --max-time 5 "$API_URL/api/config" 2>/dev/null \
    | EXPECTED_COMMIT="$expected_commit" EXPECTED_ROOT="$REPOSITORY_ROOT" node -e '
        let raw = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => { raw += chunk; });
        process.stdin.on("end", () => {
          try {
            const value = JSON.parse(raw);
            const valid = value.sourceCommit === process.env.EXPECTED_COMMIT
              && value.repositoryRoot === process.env.EXPECTED_ROOT;
            process.exit(valid ? 0 : 1);
          } catch {
            process.exit(1);
          }
        });
      '
}

print_live_summary() {
  curl -fsS --max-time 5 "$API_URL/api/config" \
    | node -e '
        let raw = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => { raw += chunk; });
        process.stdin.on("end", () => {
          const value = JSON.parse(raw);
          const active = value.hashi?.active_connection || "offline";
          const connections = Array.isArray(value.hashi?.connections)
            ? value.hashi.connections.length
            : 0;
          process.stdout.write(`HASHI_ACTIVE_INSTANCE=${active}\n`);
          process.stdout.write(`HASHI_DISCOVERED_INSTANCES=${connections}\n`);
        });
      '
  printf 'HASHI_WORKBENCH_URL=%s\n' "$UI_URL"
}

discover_connections() {
  HASHI_WORKBENCH_SECRETS_FILE="$SECRETS_FILE" \
  HASHI_WORKBENCH_CLIENT_ID=WORKBENCH \
    node "$SCRIPT_DIR/discover_hashi_remote.mjs"
}

rotate_launcher_log() {
  [[ -s "$LOG_FILE" ]] || return 0
  local archived stamp
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  archived="$RUNTIME_DIR/workbench-$stamp.log"
  mv -- "$LOG_FILE" "$archived"
  chmod 600 -- "$archived" || true
  mapfile -t old_logs < <(find "$RUNTIME_DIR" -maxdepth 1 -type f -name 'workbench-*.log' -printf '%T@ %p\n' \
    2>/dev/null | sort -nr | awk 'NR>5 {$1=""; sub(/^ /, ""); print}')
  if ((${#old_logs[@]})); then
    rm -f -- "${old_logs[@]}"
  fi
}

start_workbench() {
  require_commands
  mkdir -p -- "$RUNTIME_DIR" "$WORKBENCH_STATE_DIR" "$WORKBENCH_DATA_DIR" "$OBSERVABILITY_DIR"
  chmod 700 -- "$RUNTIME_DIR" "$PRIVATE_DATA_DIR" "$WORKBENCH_STATE_DIR" "$WORKBENCH_DATA_DIR" "$OBSERVABILITY_DIR"

  local commit pid
  commit="$(source_commit)"
  if pid="$(read_owned_pid 2>/dev/null)"; then
    if pid_is_owned_workbench "$pid"; then
      if api_matches_source "$commit" && frontend_is_ready; then
        printf 'HASHI Workbench V2 is already running.\n'
        print_live_summary
        return 0
      fi
      printf 'Repairing the owned Workbench process because it is not healthy.\n'
      terminate_owned_workbench "$pid"
    elif kill -0 "$pid" 2>/dev/null; then
      fail "PID file points to an unowned live process ($pid); no process was stopped."
      return 1
    else
      rm -f -- "$PID_FILE"
    fi
  fi

  if port_has_listener "$API_PORT" || port_has_listener "$UI_PORT"; then
    fail "Port $API_PORT or $UI_PORT is already owned by another process; nothing was stopped."
    return 1
  fi

  local discovered active_connection connection_count ready_count discovery_temp
  discovered="$(discover_connections)"
  discovery_temp="$DISCOVERY_FILE.tmp.$$"
  printf '%s\n' "$discovered" > "$discovery_temp"
  chmod 600 -- "$discovery_temp"
  mv -f -- "$discovery_temp" "$DISCOVERY_FILE"
  active_connection="$(node -e 'const c=JSON.parse(process.argv[1]); process.stdout.write(c.active_connection || "")' "$discovered")"
  connection_count="$(node -e 'const c=JSON.parse(process.argv[1]); process.stdout.write(String(c.connections?.length || 0))' "$discovered")"
  ready_count="$(node -e 'const c=JSON.parse(process.argv[1]); process.stdout.write(String(c.connections?.filter((item) => item.enabled).length || 0))' "$discovered")"
  if [[ -n "$active_connection" ]]; then
    printf 'Backend discovery selected %s (%s ready, %s discovered).\n' \
      "$active_connection" "$ready_count" "$connection_count"
  else
    printf 'No authenticated HASHI Remote is reachable; starting in offline-design mode.\n'
  fi

  rotate_launcher_log
  : > "$LOG_FILE"
  chmod 600 -- "$LOG_FILE"
  local branch run_id
  branch="$(source_branch)"
  run_id="launcher-$(date -u +%Y%m%dT%H%M%SZ)-$$"
  (
    cd -- "$REPOSITORY_ROOT"
    exec setsid env \
      PORT="$API_PORT" \
      HASHI_SERVER_PORT="$API_PORT" \
      HASHI_CLIENT_PORT="$UI_PORT" \
      HASHI_WORKBENCH_CONNECTIONS_JSON="$discovered" \
      HASHI_WORKBENCH_CONNECTIONS_FILE="$CONNECTIONS_FILE" \
      HASHI_WORKBENCH_AUTO_DISCOVERY="${HASHI_WORKBENCH_AUTO_DISCOVERY:-1}" \
      HASHI_WORKBENCH_SECRETS_FILE="$SECRETS_FILE" \
      HASHI_WORKBENCH_CLIENT_ID=WORKBENCH \
      HASHI_WORKBENCH_STATE_DIR="$WORKBENCH_STATE_DIR" \
      HASHI_WORKBENCH_DATA_DIR="$WORKBENCH_DATA_DIR" \
      HASHI_WORKBENCH_OBSERVABILITY_DIR="$OBSERVABILITY_DIR" \
      HASHI_WORKBENCH_REPOSITORY_ROOT="$REPOSITORY_ROOT" \
      HASHI_WORKBENCH_SOURCE_COMMIT="$commit" \
      HASHI_WORKBENCH_SOURCE_BRANCH="$branch" \
      HASHI_WORKBENCH_RUN_ID="$run_id" \
      npm run dev
  ) >> "$LOG_FILE" 2>&1 < /dev/null &
  pid="$!"
  printf '%s\n' "$pid" > "$PID_FILE.tmp.$$"
  chmod 600 -- "$PID_FILE.tmp.$$"
  mv -f -- "$PID_FILE.tmp.$$" "$PID_FILE"

  local attempt
  for attempt in {1..80}; do
    if api_matches_source "$commit" && frontend_is_ready; then
      printf 'HASHI Workbench V2 started successfully.\n'
      print_live_summary
      return 0
    fi
    if ! kill -0 "$pid" 2>/dev/null; then
      break
    fi
    sleep 0.5
  done

  printf 'Workbench startup log:\n' >&2
  tail -n 80 -- "$LOG_FILE" >&2 || true
  if pid_is_owned_workbench "$pid"; then
    terminate_owned_workbench "$pid" || true
  fi
  fail 'HASHI Workbench V2 did not become ready.'
}

status_workbench() {
  local pid
  if ! pid="$(read_owned_pid 2>/dev/null)"; then
    printf 'HASHI Workbench V2 is not running.\n'
    return 1
  fi
  if ! pid_is_owned_workbench "$pid"; then
    printf 'HASHI Workbench V2 PID is stale or unowned; no process was changed.\n' >&2
    return 1
  fi
  if ! api_matches_source "$(source_commit)" || ! frontend_is_ready; then
    printf 'HASHI Workbench V2 process exists but is not ready.\n' >&2
    return 1
  fi
  printf 'HASHI Workbench V2 is running (PID %s).\n' "$pid"
  print_live_summary
}

stop_workbench() {
  local pid
  if ! pid="$(read_owned_pid 2>/dev/null)"; then
    printf 'HASHI Workbench V2 is not running.\n'
    return 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then
    rm -f -- "$PID_FILE"
    printf 'Removed a stale Workbench PID file.\n'
    return 0
  fi
  terminate_owned_workbench "$pid"
  printf 'HASHI Workbench V2 stopped. No HASHI instance was changed.\n'
}

pick_free_port() {
  node -e '
    const net = require("node:net");
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      process.stdout.write(String(server.address().port));
      server.close();
    });
  '
}

self_test() {
  require_commands
  local temporary_root test_api_port test_ui_port result
  temporary_root="$(mktemp -d -t hashi-workbench-v2-test.XXXXXX)"
  test_api_port="$(pick_free_port)"
  test_ui_port="$(pick_free_port)"
  while [[ "$test_ui_port" == "$test_api_port" ]]; do test_ui_port="$(pick_free_port)"; done
  result=0

  if ! env \
    HASHI_WORKBENCH_LAUNCHER_API_PORT="$test_api_port" \
    HASHI_WORKBENCH_LAUNCHER_UI_PORT="$test_ui_port" \
    HASHI_WORKBENCH_LAUNCHER_RUNTIME_DIR="$temporary_root/runtime" \
    HASHI_WORKBENCH_LAUNCHER_DATA_DIR="$temporary_root/data" \
    HASHI_WORKBENCH_SECRETS_FILE="$SECRETS_FILE" \
      bash "$SCRIPT_PATH" start; then
    result=1
  fi

  if ((result == 0)); then
    if ! curl -fsS --max-time 8 "http://127.0.0.1:$test_api_port/api/config" \
      | DISCOVERY_FILE="$temporary_root/runtime/discovered_connections.json" \
        SECRETS_FILE="$SECRETS_FILE" node -e '
          const fs = require("node:fs");
          let raw = "";
          process.stdin.setEncoding("utf8");
          process.stdin.on("data", (chunk) => { raw += chunk; });
          process.stdin.on("end", () => {
            try {
              const value = JSON.parse(raw);
              const discovery = JSON.parse(fs.readFileSync(process.env.DISCOVERY_FILE, "utf8"));
              let token = "";
              try { token = String(JSON.parse(fs.readFileSync(process.env.SECRETS_FILE, "utf8").replace(/^\uFEFF/u, "")).hashi_remote_shared_token || ""); } catch {}
              const valid = value.hashi?.active_connection === (discovery.active_connection || null)
                && (!token || !raw.includes(token));
              process.exit(valid ? 0 : 1);
            } catch { process.exit(1); }
          });
        '; then
      printf 'Self-test failed: local startup or connection settings are inconsistent.\n' >&2
      result=1
    fi
    if ! curl -fsS --max-time 8 "http://127.0.0.1:$test_ui_port/" >/dev/null; then
      printf 'Self-test failed: Workbench UI is not reachable.\n' >&2
      result=1
    fi
  fi

  env \
    HASHI_WORKBENCH_LAUNCHER_API_PORT="$test_api_port" \
    HASHI_WORKBENCH_LAUNCHER_UI_PORT="$test_ui_port" \
    HASHI_WORKBENCH_LAUNCHER_RUNTIME_DIR="$temporary_root/runtime" \
    HASHI_WORKBENCH_LAUNCHER_DATA_DIR="$temporary_root/data" \
    HASHI_WORKBENCH_SECRETS_FILE="$SECRETS_FILE" \
      bash "$SCRIPT_PATH" stop || result=1

  if ((result == 0)); then
    rm -rf -- "$temporary_root"
    printf 'HASHI Workbench V2 launcher self-test passed.\n'
  else
    printf 'Self-test files retained at %s\n' "$temporary_root" >&2
  fi
  return "$result"
}

case "$ACTION" in
  start|--start) start_workbench ;;
  status|--status) status_workbench ;;
  stop|--stop) stop_workbench ;;
  self-test|--self-test) self_test ;;
  *)
    printf 'Usage: %s [start|status|stop|self-test]\n' "$0" >&2
    exit 2
    ;;
esac
