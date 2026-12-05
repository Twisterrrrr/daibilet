#!/usr/bin/env bash
set -euo pipefail

run_id=${1:?run id required}
raw_dir=${2:?raw output directory required}
interval=${3:-0.25}
worker_run_id=${DL_BENCH_WORKER_RUN_ID:-}
mkdir -p "$raw_dir"
out="$raw_dir/linux-processes.jsonl"
touch "$out"

mount_line=$(awk '$0 ~ / - cgroup2 / {print $4 "\t" $5; exit}' /proc/self/mountinfo)
mount_root=${mount_line%%$'\t'*}
mount_point=${mount_line#*$'\t'}
mount_root=$(printf '%b' "$mount_root")
mount_point=$(printf '%b' "$mount_point")
cgroup_relative=$(awk -F: '$1 == "0" {print $3; exit}' /proc/self/cgroup)
if [[ -n "$mount_point" && -n "$cgroup_relative" ]]; then
  if [[ "$mount_root" != "/" && "$cgroup_relative" == "$mount_root"* ]]; then
    cgroup_suffix=${cgroup_relative#"$mount_root"}
  else
    cgroup_suffix=$cgroup_relative
  fi
  cgroup_dir=$(realpath -e "${mount_point%/}/${cgroup_suffix#/}" 2>/dev/null || true)
  if [[ "$cgroup_dir" != "$mount_point" && "$cgroup_dir" != "$mount_point/"* ]]; then cgroup_dir=""; fi
else
  cgroup_dir=""
fi
cgroup_scope=$(stat -Lc '%d:%i' "$cgroup_dir" 2>/dev/null || true)
json_escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
cgroup_path_json=$(json_escape "$cgroup_dir")

while :; do
  now_ms=$(date +%s%3N)
  memory_current=null
  memory_peak=null
  cpu_usage=null
  if [[ -n "$cgroup_dir" ]]; then
    memory_current=$(cat "$cgroup_dir/memory.current" 2>/dev/null || echo null)
    memory_peak=$(cat "$cgroup_dir/memory.peak" 2>/dev/null || echo null)
    cpu_usage=$(awk '$1 == "usage_usec" { print $2 }' "$cgroup_dir/cpu.stat" 2>/dev/null || echo null)
  fi
  for proc in /proc/[0-9]*; do
    pid=${proc##*/}
    [[ -r "$proc/environ" && -r "$proc/smaps_rollup" && -r "$proc/stat" && -r "$proc/cmdline" ]] || continue
    cmdline=$(tr '\0' ' ' < "$proc/cmdline" 2>/dev/null || true)
    [[ "$cmdline" =~ (^|/)(node|nodejs)([[:space:]]|$) ]] || continue
    proc_env=$(tr '\0' '\n' < "$proc/environ" 2>/dev/null || true)
    role=""
    if [[ -n "$worker_run_id" && "$cmdline" == *rebuild-public-catalog-dto-cache.mjs* ]] && grep -Fqx "DL_BENCH_WORKER_RUN_ID=$worker_run_id" <<< "$proc_env"; then role=worker
    elif grep -Fqx "DL_BENCH_RUN_ID=$run_id" <<< "$proc_env"; then role=api
    else continue; fi
    rss_kb=$(awk '$1 == "Rss:" {print $2}' "$proc/smaps_rollup" 2>/dev/null || echo 0)
    pss_kb=$(awk '$1 == "Pss:" {print $2}' "$proc/smaps_rollup" 2>/dev/null || echo 0)
    stat_line=$(sed 's/^.*) //' "$proc/stat" 2>/dev/null || true)
    read -r cpu_user_ticks cpu_system_ticks _ <<< "$(awk '{print $12, $13}' <<< "$stat_line")"
    comm=$(cat "$proc/comm" 2>/dev/null | tr -d '\n' || echo unknown)
    printf '{"source":"linux-proc","runId":"%s","timestampMs":%s,"pid":%s,"role":"%s","comm":"%s","rssBytes":%s,"pssBytes":%s,"cpuUserTicks":%s,"cpuSystemTicks":%s,"cgroupPath":"%s","cgroupScope":"%s","cgroupMemoryCurrentBytes":%s,"cgroupMemoryPeakBytes":%s,"cgroupCpuUsageUs":%s}\n' \
      "$run_id" "$now_ms" "$pid" "$role" "$comm" "$((rss_kb * 1024))" "$((pss_kb * 1024))" \
      "${cpu_user_ticks:-0}" "${cpu_system_ticks:-0}" "$cgroup_path_json" "$cgroup_scope" "$memory_current" "$memory_peak" "$cpu_usage" >> "$out"
  done
  sleep "$interval"
done
