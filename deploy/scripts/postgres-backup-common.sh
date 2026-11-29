#!/usr/bin/env bash
# Shared helpers for postgres backup / restore drill (MSK Docker PG).
set -euo pipefail

pg_dump_to_host() {
  local container="$1" user="$2" db="$3" host_path="$4"
  local in_container="/tmp/pg-dump-$$.dump"

  docker exec "$container" rm -f "$in_container" 2>/dev/null || true
  docker exec "$container" pg_dump \
    -U "$user" \
    -d "$db" \
    --format=custom \
    --no-owner \
    --no-acl \
    -f "$in_container"
  docker exec "$container" pg_restore --list "$in_container" >/dev/null
  docker cp "${container}:${in_container}" "$host_path"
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

pg_backup_retention() {
  local backup_dir="$1" keep_daily="$2" keep_weekly="$3" dry_run="${4:-0}"
  local old old_weekly target latest_target
  local -a daily_dumps weekly_links
  local -A protected_archives=()

  backup_dir="$(cd "$backup_dir" && pwd -P)"

  # Prune weekly markers first; keep the archive targets of the remaining ones.
  mapfile -t weekly_links < <(find "$backup_dir" -maxdepth 1 -type l -name 'weekly-*.dump' -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)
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

  mapfile -t weekly_links < <(find "$backup_dir" -maxdepth 1 -type l -name 'weekly-*.dump' -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)
  for old_weekly in "${weekly_links[@]}"; do
    target="$(readlink -f "$old_weekly" 2>/dev/null || true)"
    if [[ -n "$target" ]]; then
      protected_archives["$target"]=1
    fi
  done
  latest_target="$(readlink -f "${backup_dir}/LATEST.dump" 2>/dev/null || true)"
  if [[ -n "$latest_target" ]]; then
    protected_archives["$latest_target"]=1
  fi

  mapfile -t daily_dumps < <(find "$backup_dir" -maxdepth 1 -type f -name 'daibilet-????????T??????Z.dump' -printf '%T@ %p\n' 2>/dev/null | sort -rn | cut -d' ' -f2-)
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
