#!/usr/bin/env bash
set -euo pipefail

run_id=${1:?run id required}
raw_dir=${2:?raw output directory required}
interval=${3:-0.25}
worker_run_id=${DL_BENCH_WORKER_RUN_ID:-}
mkdir -p "$raw_dir"
out="$raw_dir/linux-processes.jsonl"
touch "$out"

while :; do
  now_ms=$(date +%s%3N)
  memory_current=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo 0)
  memory_peak=$(cat /sys/fs/cgroup/memory.peak 2>/dev/null || echo 0)
  cpu_usage=$(awk '$1 == "usage_usec" { print $2 }' /sys/fs/cgroup/cpu.stat 2>/dev/null || echo 0)
  for proc in /proc/[0-9]*; do
    pid=${proc##*/}
    [[ -r "$proc/environ" && -r "$proc/smaps_rollup" && -r "$proc/stat" ]] || continue
    if ! cat "$proc/environ" 2>/dev/null | tr '\0' '\n' | grep -Fqx "DL_BENCH_RUN_ID=$run_id"; then
      [[ -n "${worker_run_id:-}" ]] || continue
      if ! cat "$proc/environ" 2>/dev/null | tr '\0' '\n' | grep -Fqx "DL_BENCH_WORKER_RUN_ID=$worker_run_id"; then continue; fi
    fi
    rss_kb=$(awk '$1 == "Rss:" {print $2}' "$proc/smaps_rollup" 2>/dev/null || echo 0)
    pss_kb=$(awk '$1 == "Pss:" {print $2}' "$proc/smaps_rollup" 2>/dev/null || echo 0)
    stat_line=$(sed 's/^.*) //' "$proc/stat" 2>/dev/null || true)
    read -r cpu_user_ticks cpu_system_ticks _ <<< "$(awk '{print $12, $13}' <<< "$stat_line")"
    comm=$(cat "$proc/comm" 2>/dev/null | tr -d '\n' || echo unknown)
    printf '{"source":"linux-proc","runId":"%s","timestampMs":%s,"pid":%s,"comm":"%s","rssBytes":%s,"pssBytes":%s,"cpuUserTicks":%s,"cpuSystemTicks":%s,"cgroupMemoryCurrentBytes":%s,"cgroupMemoryPeakBytes":%s,"cgroupCpuUsageUs":%s}\n' \
      "$run_id" "$now_ms" "$pid" "$comm" "$((rss_kb * 1024))" "$((pss_kb * 1024))" \
      "${cpu_user_ticks:-0}" "${cpu_system_ticks:-0}" "$memory_current" "$memory_peak" "$cpu_usage" >> "$out"
  done
  sleep "$interval"
done
