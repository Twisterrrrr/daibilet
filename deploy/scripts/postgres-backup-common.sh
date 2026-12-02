#!/usr/bin/env bash
# Shared helpers for postgres backup / restore drill (MSK Docker PG).
set -euo pipefail

pg_dump_to_host() {
  local container="$1" user="$2" db="$3" host_path="$4"
  local in_container="/tmp/pg-dump-$$.dump"

  docker exec "$container" rm -f "$in_container" 2>/dev/null || true
  if ! docker exec "$container" pg_dump \
    -U "$user" \
    -d "$db" \
    --format=custom \
    --no-owner \
    --no-acl \
    -f "$in_container"; then
    docker exec "$container" rm -f "$in_container" 2>/dev/null || true
    return 1
  fi
  if ! docker exec "$container" pg_restore --list "$in_container" >/dev/null; then
    docker exec "$container" rm -f "$in_container" 2>/dev/null || true
    return 1
  fi
  if ! docker cp "${container}:${in_container}" "$host_path"; then
    docker exec "$container" rm -f "$in_container" 2>/dev/null || true
    return 1
  fi
  docker exec "$container" rm -f "$in_container"
}

pg_verify_custom_dump() {
  local container="$1" host_path="$2"
  local in_container="/tmp/pg-verify-$$.dump"

  docker exec "$container" rm -f "$in_container" 2>/dev/null || true
  if ! docker cp "$host_path" "${container}:${in_container}"; then
    docker exec "$container" rm -f "$in_container" 2>/dev/null || true
    return 1
  fi
  if ! docker exec "$container" pg_restore --list "$in_container" >/dev/null; then
    docker exec "$container" rm -f "$in_container" 2>/dev/null || true
    return 1
  fi
  docker exec "$container" rm -f "$in_container"
}

pg_verify_backup_checksum() {
  local archive="$1" marker="${2:-${1}.verified}"
  local marker_dump marker_bytes marker_sha256 actual_bytes actual_sha256

  [[ -s "$archive" && -f "$marker" ]] || {
    printf 'ERROR: archive or verified marker is missing/empty\n' >&2
    return 1
  }
  marker_dump="$(awk -F= '$1 == "dump" { print substr($0, index($0, "=") + 1); exit }' "$marker")"
  marker_bytes="$(awk -F= '$1 == "bytes" { print substr($0, index($0, "=") + 1); exit }' "$marker")"
  marker_sha256="$(awk -F= '$1 == "sha256" { print substr($0, index($0, "=") + 1); exit }' "$marker")"
  [[ "$marker_dump" == "$(basename "$archive")" ]] || {
    printf 'ERROR: verified marker does not match archive name\n' >&2
    return 1
  }
  [[ "$marker_bytes" =~ ^[0-9]+$ && "$marker_sha256" =~ ^[0-9a-f]{64}$ ]] || {
    printf 'ERROR: verified marker size or SHA-256 is malformed\n' >&2
    return 1
  }
  actual_bytes="$(stat -c '%s' "$archive")"
  [[ "$actual_bytes" == "$marker_bytes" ]] || {
    printf 'ERROR: archive size does not match verified marker\n' >&2
    return 1
  }
  actual_sha256="$(sha256sum "$archive" | cut -d' ' -f1)"
  [[ "$actual_sha256" == "$marker_sha256" ]] || {
    printf 'ERROR: archive SHA-256 does not match verified marker\n' >&2
    return 1
  }
}

pg_backup_retention() {
  local backup_dir="$1" keep_daily="$2" keep_weekly="$3" dry_run="${4:-0}"
  local old old_weekly target latest_target
  local -a daily_dumps weekly_links retained_weekly_links
  local -A protected_archives=()

  backup_dir="$(cd "$backup_dir" && pwd -P)"
  [[ "$keep_daily" =~ ^[0-9]+$ && "$keep_weekly" =~ ^[0-9]+$ ]] || {
    printf 'ERROR: retention limits must be non-negative integers\n' >&2
    return 2
  }

  # Prune weekly markers first; keep the archive targets of the remaining ones.
  mapfile -t weekly_links < <(find "$backup_dir" -maxdepth 1 -type l -regextype posix-extended -regex "$backup_dir/weekly-[0-9]{4}-W[0-9]{2}\.dump" -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)
  retained_weekly_links=("${weekly_links[@]:0:keep_weekly}")
  if (( ${#weekly_links[@]} > keep_weekly )); then
    for old_weekly in "${weekly_links[@]:keep_weekly}"; do
      if [[ "$dry_run" == "1" ]]; then
        printf 'RETENTION_DRY_RUN would remove weekly marker: %s\n' "$old_weekly"
      else
        rm -f -- "$old_weekly"
        printf 'retention: removed weekly %s\n' "$(basename "$old_weekly")"
      fi
    done
  else
    printf 'retention: weekly markers=%s keep=%s; no marker removal\n' "${#weekly_links[@]}" "$keep_weekly"
  fi

  for old_weekly in "${retained_weekly_links[@]}"; do
    target="$(readlink -f "$old_weekly" 2>/dev/null || true)"
    if [[ "$target" == "$backup_dir"/daibilet-????????T??????Z.dump && -f "$target" ]]; then
      protected_archives["$target"]=1
    fi
  done
  latest_target="$(readlink -f "${backup_dir}/LATEST.dump" 2>/dev/null || true)"
  if [[ -n "$latest_target" ]]; then
    protected_archives["$latest_target"]=1
  fi

  mapfile -t daily_dumps < <(find "$backup_dir" -maxdepth 1 -type f -regextype posix-extended -regex "$backup_dir/daibilet-[0-9]{8}T[0-9]{6}Z\.dump" -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)
  if (( ${#daily_dumps[@]} > keep_daily )); then
    for old in "${daily_dumps[@]:keep_daily}"; do
      if [[ "${protected_archives[$old]:-}" == "1" ]]; then
        printf 'retention: preserve recovery archive %s\n' "$(basename "$old")"
      elif [[ "$dry_run" == "1" ]]; then
        printf 'RETENTION_DRY_RUN would remove daily archive: %s\n' "$old"
      else
        rm -f -- "$old" "${old}.verified"
        printf 'retention: removed daily archive %s\n' "$(basename "$old")"
      fi
    done
  else
    printf 'retention: daily archives=%s keep=%s; no daily removal\n' "${#daily_dumps[@]}" "$keep_daily"
  fi
}

pg_restore_custom_dump() {
  local container="$1" user="$2" db="$3" host_path="$4"
  local in_container="/tmp/pg-restore-$$.dump"

  docker cp "$host_path" "${container}:${in_container}"
  docker exec "$container" pg_restore \
    -U "$user" \
    -d "$db" \
    --no-owner \
    --no-acl \
    --single-transaction \
    "$in_container"
  docker exec "$container" rm -f "$in_container"
}
