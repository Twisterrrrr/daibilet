#!/usr/bin/env bash
# Bounded memory pressure snapshot for Daibilet services.
# Cron: */5 * * * * /opt/daibilet/deploy/scripts/oom-watch.sh
# Optional investigation window: oom-watch.sh --watch 30|60 300..3600
set -euo pipefail

LOG_DIR="${LOG_DIR:-/var/log/daibilet}"
OUT="${LOG_DIR}/oom-watch.log"
ALERT_OUT="${LOG_DIR}/oom-watch-alerts.log"
SWAP_ALERT_MIB="${OOM_WATCH_SWAP_MIB:-350}"
MEM_HIGH_RATIO="${OOM_WATCH_MEM_HIGH_RATIO:-0.90}"
MAX_LOG_BYTES="${OOM_WATCH_MAX_LOG_BYTES:-4194304}"
PROC_ROOT="${OOM_WATCH_PROC_ROOT:-/proc}"
SAMPLE_TIMEOUT_SEC="${OOM_WATCH_SAMPLE_TIMEOUT_SEC:-15}"
UNITS=(daibilet-api daibilet-web daibilet-api-staging daibilet-web-staging daibilet-catalog-dto-rebuild)

mkdir -p "$LOG_DIR"

rotate_if_large() {
  local file="$1" size
  [[ -f "$file" ]] || return 0
  size="$(stat -c %s "$file" 2>/dev/null || echo 0)"
  if [[ "$size" =~ ^[0-9]+$ ]] && (( size >= MAX_LOG_BYTES )); then
    mv -f "$file" "${file}.1"
  fi
}

read_pressure_file() {
  local path="$1"
  if [[ -r "$path" ]]; then
    tr '\n' ';' 2>/dev/null <"$path" || printf 'n/a'
  else
    printf 'n/a'
  fi
}

show_property() {
  local key="$1" details="$2"
  awk -F= -v key="$key" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' <<<"$details"
}

read_node_process() {
  local cgdir="$1" process_pid comm rss node_pid='' node_rss=0
  if [[ ! -r "$cgdir/cgroup.procs" ]]; then
    printf 'n/a n/a\n'
    return 0
  fi
  while IFS= read -r process_pid; do
    [[ "$process_pid" =~ ^[1-9][0-9]*$ ]] || continue
    [[ -r "$PROC_ROOT/$process_pid/comm" && -r "$PROC_ROOT/$process_pid/status" ]] || continue
    comm="$(tr -d '\n' <"$PROC_ROOT/$process_pid/comm" 2>/dev/null || true)"
    [[ "$comm" == node || "$comm" == nodejs ]] || continue
    rss="$(awk '$1 == "VmRSS:" {print $2; exit}' "$PROC_ROOT/$process_pid/status" 2>/dev/null || true)"
    [[ "$rss" =~ ^[0-9]+$ ]] || continue
    if (( rss > node_rss )); then
      node_pid="$process_pid"
      node_rss="$rss"
    fi
  done <"$cgdir/cgroup.procs"
  if [[ -n "$node_pid" ]]; then
    printf '%s %s\n' "$node_pid" "$node_rss"
  else
    printf 'n/a n/a\n'
  fi
}

sample_once() {
  local ts swap_used_mib swap_in swap_out loadavg mem_pressure cpu_pressure io_pressure iowait_pct
  local vmstat_output docker_output journal_output
  local unit state pid cg current peak high max swap anon file events cgroup_pressure node_pid rss details
  local cgdir
  local -a alerts=() unit_summary=() diagnostic_errors=()
  ts="$(date -u -Iseconds)"
  swap_used_mib="n/a"
  if [[ -r "$PROC_ROOT/meminfo" ]]; then
    local swap_total_kb swap_free_kb
    swap_total_kb="$(awk '/^SwapTotal:/ {print $2}' "$PROC_ROOT/meminfo" 2>/dev/null || true)"
    swap_free_kb="$(awk '/^SwapFree:/ {print $2}' "$PROC_ROOT/meminfo" 2>/dev/null || true)"
    if [[ "$swap_total_kb" =~ ^[0-9]+$ && "$swap_free_kb" =~ ^[0-9]+$ ]]; then
      swap_used_mib=$(( (swap_total_kb - swap_free_kb) / 1024 ))
      if (( swap_used_mib > SWAP_ALERT_MIB )); then
        alerts+=("swap_used=${swap_used_mib}Mi>${SWAP_ALERT_MIB}Mi")
      fi
    fi
  fi
  swap_in="$(awk '$1 == "pswpin" {print $2}' "$PROC_ROOT/vmstat" 2>/dev/null || echo na)"
  swap_out="$(awk '$1 == "pswpout" {print $2}' "$PROC_ROOT/vmstat" 2>/dev/null || echo na)"
  loadavg="$(cat "$PROC_ROOT/loadavg" 2>/dev/null || echo na)"
  mem_pressure="$(read_pressure_file "$PROC_ROOT/pressure/memory")"
  cpu_pressure="$(read_pressure_file "$PROC_ROOT/pressure/cpu")"
  io_pressure="$(read_pressure_file "$PROC_ROOT/pressure/io")"
  if vmstat_output="$(timeout 3s vmstat -w 1 2 2>/dev/null)"; then
    iowait_pct="$(awk 'END { if (NF >= 16) print $16; else print "n/a" }' <<<"$vmstat_output")"
  else
    iowait_pct=n/a
    diagnostic_errors+=(vmstat)
  fi

  for unit in "${UNITS[@]}"; do
    if details="$(timeout 1s systemctl show --no-pager -p ActiveState -p MainPID -p ControlGroup -p MemoryCurrent -p MemoryPeak -p MemoryHigh -p MemoryMax -p MemorySwapCurrent "$unit" 2>/dev/null)"; then
      :
    else
      details=""
      diagnostic_errors+=("systemctl_${unit}")
    fi
    state="$(show_property ActiveState "$details")"
    pid="$(show_property MainPID "$details")"
    cg="$(show_property ControlGroup "$details")"
    current="$(show_property MemoryCurrent "$details")"
    peak="$(show_property MemoryPeak "$details")"
    high="$(show_property MemoryHigh "$details")"
    max="$(show_property MemoryMax "$details")"
    swap="$(show_property MemorySwapCurrent "$details")"
    anon=n/a
    file=n/a
    events=n/a
    cgroup_pressure=n/a
    if [[ "$cg" == /* && "$cg" != *".."* ]]; then
      cgdir="${OOM_WATCH_CGROUP_ROOT:-/sys/fs/cgroup}${cg}"
      if [[ -r "$cgdir/memory.stat" ]]; then
        anon="$(awk '$1 == "anon" {print $2; exit}' "$cgdir/memory.stat" 2>/dev/null || true)"
        file="$(awk '$1 == "file" {print $2; exit}' "$cgdir/memory.stat" 2>/dev/null || true)"
        [[ -n "$anon" ]] || anon=n/a
        [[ -n "$file" ]] || file=n/a
      fi
      if [[ -r "$cgdir/memory.events" ]]; then
        events="$(tr '\n' ',' 2>/dev/null <"$cgdir/memory.events" || echo n/a)"
      fi
      cgroup_pressure="$(read_pressure_file "$cgdir/memory.pressure")"
      read -r node_pid rss < <(read_node_process "$cgdir")
    else
      node_pid=n/a
      rss=n/a
    fi
    unit_summary+=("${unit}[state=${state:-na},pid=${pid:-na},node_pid=${node_pid},rss_kb=${rss},cur=${current:-na},peak=${peak:-na},high=${high:-na},max=${max:-na},swap=${swap:-na},anon=${anon},file=${file},events=${events},psi=${cgroup_pressure}]")
    if [[ "$current" =~ ^[0-9]+$ && "$high" =~ ^[0-9]+$ && "$high" -gt 0 ]]; then
      local threshold
      threshold="$(awk -v h="$high" -v r="$MEM_HIGH_RATIO" 'BEGIN { printf "%.0f", h * r }')"
      if (( current >= threshold )); then
        alerts+=("${unit}_mem=${current}/${high}")
      fi
    fi
  done

  rotate_if_large "$OUT"
  rotate_if_large "$ALERT_OUT"
  {
    echo "=== ${ts} ==="
    echo "host_swap_used_mib=${swap_used_mib} pswpin_pages=${swap_in} pswpout_pages=${swap_out} loadavg=${loadavg} iowait_pct=${iowait_pct:-n/a} psi_memory=${mem_pressure} psi_cpu=${cpu_pressure} psi_io=${io_pressure}"
    printf 'units: %s\n' "${unit_summary[*]:-none}"
    if docker_output="$(timeout 3s docker stats --no-stream --format 'docker={{.Name}} mem={{.MemUsage}} cpu={{.CPUPerc}}' 2>/dev/null)"; then
      printf '%s\n' "${docker_output:-docker_stats=empty}"
    else
      echo 'docker_stats=unavailable'
      diagnostic_errors+=(docker_stats)
    fi
    if journal_output="$(timeout 3s journalctl -u daibilet-api -u daibilet-web --since '12 min ago' -p err --no-pager 2>/dev/null)"; then
      if [[ -n "$journal_output" ]]; then
        grep -iE 'oom|killed process|Memory cgroup|out of memory' <<<"$journal_output" || echo '(no OOM/err matches)'
      else
        echo '(no recent API/web errors)'
      fi
    else
      echo '(API/web journal unavailable)'
      diagnostic_errors+=(journalctl)
    fi
    printf 'diagnostic_errors=%s\n' "${diagnostic_errors[*]:-none}"
  } >>"$OUT"
  if (( ${#alerts[@]} > 0 )); then
    echo "${ts} ALERT ${alerts[*]} swap_used_mib=${swap_used_mib}" >>"$ALERT_OUT"
  fi
}

if [[ "${1:-}" == "--_sample_child" ]]; then
  exec 9>"${LOG_DIR}/oom-watch.lock"
  flock -n 9 || exit 0
  sample_once
  exit 0
fi

record_sample_failure() {
  local status="$1" ts
  ts="$(date -u -Iseconds)"
  rotate_if_large "$ALERT_OUT"
  printf '%s SAMPLE_FAILED exit=%s\n' "$ts" "$status" >>"$ALERT_OUT"
}

run_sample() {
  local status=0
  if [[ ! "$SAMPLE_TIMEOUT_SEC" =~ ^[0-9]+$ ]] || (( SAMPLE_TIMEOUT_SEC < 1 || SAMPLE_TIMEOUT_SEC > 60 )); then
    status=2
  elif ! command -v timeout >/dev/null 2>&1; then
    status=127
  else
    timeout --signal=TERM --kill-after=2s "${SAMPLE_TIMEOUT_SEC}s" bash "$0" --_sample_child || status=$?
  fi
  if (( status != 0 )); then
    record_sample_failure "$status"
  fi
  return 0
}

if [[ "${1:-}" != "--watch" ]]; then
  run_sample
  exit 0
fi

interval="${2:-60}"
duration="${3:-3600}"
if [[ ! "$interval" =~ ^(30|60)$ || ! "$duration" =~ ^[0-9]+$ ]] || (( duration < interval || duration > 3600 )); then
  echo 'usage: oom-watch.sh --watch 30|60 duration_seconds (at least interval, at most 3600)' >&2
  exit 2
fi
end=$(( $(date +%s) + duration ))
while (( $(date +%s) < end )); do
  run_sample
  remaining=$(( end - $(date +%s) ))
  (( remaining > interval )) || break
  sleep "$interval"
done
