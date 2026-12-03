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
UNITS=(daibilet-api daibilet-web daibilet-api-staging daibilet-web-staging daibilet-catalog-dto-rebuild)

mkdir -p "$LOG_DIR"
exec 9>"${LOG_DIR}/oom-watch.lock"
flock -n 9 || exit 0

rotate_if_large() {
  local file="$1" size
  [[ -f "$file" ]] || return 0
  size="$(stat -c %s "$file" 2>/dev/null || echo 0)"
  if [[ "$size" =~ ^[0-9]+$ ]] && (( size >= MAX_LOG_BYTES )); then
    mv -f "$file" "${file}.1"
  fi
}

show_property() {
  local key="$1" details="$2"
  awk -F= -v key="$key" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' <<<"$details"
}

sample_once() {
  local ts swap_used_mib swap_in swap_out loadavg mem_pressure cpu_pressure io_pressure iowait_pct
  local unit state pid cg current peak high max swap anon file events cgroup_pressure rss details
  local -a alerts=() unit_summary=()
  ts="$(date -u -Iseconds)"
  swap_used_mib="n/a"
  if [[ -r "$PROC_ROOT/meminfo" ]]; then
    local swap_total_kb swap_free_kb
    swap_total_kb="$(awk '/^SwapTotal:/ {print $2}' "$PROC_ROOT/meminfo")"
    swap_free_kb="$(awk '/^SwapFree:/ {print $2}' "$PROC_ROOT/meminfo")"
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
  mem_pressure="$(tr '\n' ';' <"$PROC_ROOT/pressure/memory" 2>/dev/null || echo na)"
  cpu_pressure="$(tr '\n' ';' <"$PROC_ROOT/pressure/cpu" 2>/dev/null || echo na)"
  io_pressure="$(tr '\n' ';' <"$PROC_ROOT/pressure/io" 2>/dev/null || echo na)"
  iowait_pct="$(vmstat -w 1 2 2>/dev/null | awk 'END { if (NF >= 16) print $16; else print "n/a" }')"

  for unit in "${UNITS[@]}"; do
    details="$(timeout 2s systemctl show --no-pager -p ActiveState -p MainPID -p ControlGroup -p MemoryCurrent -p MemoryPeak -p MemoryHigh -p MemoryMax -p MemorySwapCurrent "$unit" 2>/dev/null || true)"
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
      local cgdir="${OOM_WATCH_CGROUP_ROOT:-/sys/fs/cgroup}${cg}"
      if [[ -r "$cgdir/memory.stat" ]]; then
        anon="$(awk '$1 == "anon" {print $2}' "$cgdir/memory.stat" | head -1)"
        file="$(awk '$1 == "file" {print $2}' "$cgdir/memory.stat" | head -1)"
      fi
      [[ -r "$cgdir/memory.events" ]] && events="$(tr '\n' ',' <"$cgdir/memory.events")"
      [[ -r "$cgdir/memory.pressure" ]] && cgroup_pressure="$(tr '\n' ';' <"$cgdir/memory.pressure")"
    fi
    rss=n/a
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]]; then
      rss="$(ps -o rss= -p "$pid" 2>/dev/null | tr -d ' ' || true)"
      [[ -n "$rss" ]] || rss=n/a
    fi
    unit_summary+=("${unit}[state=${state:-na},pid=${pid:-na},rss_kb=${rss},cur=${current:-na},peak=${peak:-na},high=${high:-na},max=${max:-na},swap=${swap:-na},anon=${anon},file=${file},events=${events},psi=${cgroup_pressure}]")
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
    timeout 3s docker stats --no-stream --format 'docker={{.Name}} mem={{.MemUsage}} cpu={{.CPUPerc}}' 2>/dev/null || echo 'docker_stats=unavailable'
    timeout 3s journalctl -u daibilet-api -u daibilet-web --since '12 min ago' -p err --no-pager 2>/dev/null \
      | grep -iE 'oom|killed process|Memory cgroup|out of memory' || echo '(no OOM/err matches)'
  } >>"$OUT"
  if (( ${#alerts[@]} > 0 )); then
    echo "${ts} ALERT ${alerts[*]} swap_used_mib=${swap_used_mib}" >>"$ALERT_OUT"
  fi
}

if [[ "${1:-}" != "--watch" ]]; then
  sample_once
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
  sample_once
  remaining=$(( end - $(date +%s) ))
  (( remaining > interval )) || break
  sleep "$interval"
done
