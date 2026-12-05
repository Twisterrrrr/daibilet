#!/usr/bin/env bash
# Install daily Postgres backup cron on MSK (run as root once).
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/daibilet}"
CRON_SRC="${APP_DIR}/deploy/cron/daibilet-postgres-backup"
CRON_DST="/etc/cron.d/daibilet-postgres-backup"
CHECK_ONLY=0

case "${1:-}" in
  "") ;;
  --check) CHECK_ONLY=1 ;;
  *) echo "Usage: $0 [--check]" >&2; exit 2 ;;
esac

validate_cron_file() {
  local file="$1" last_byte

  [[ -f "$file" && -r "$file" ]] || {
    echo "ERROR: cron file is missing or unreadable: $file" >&2
    return 1
  }
  last_byte="$(tail -c 1 "$file" | od -An -t x1 | tr -d ' \n')"
  [[ "$last_byte" == "0a" ]] || {
    echo "ERROR: cron file must end with LF: $file" >&2
    return 1
  }
  if LC_ALL=C grep -q $'\r' "$file"; then
    echo "ERROR: cron file must use LF line endings: $file" >&2
    return 1
  fi

  awk '
    function fail(message) {
      printf "%s:%d: %s\n", FILENAME, FNR, message > "/dev/stderr"
      invalid = 1
    }
    function numeric(value) { return value ~ /^[0-9]+$/ }
    function valid_field(field, min_value, max_value, count, items, i, step_count, step_parts, step, base, range_count, bounds, low, high) {
      count = split(field, items, ",")
      if (count < 1) return 0
      for (i = 1; i <= count; i++) {
        step_count = split(items[i], step_parts, "/")
        if (step_count > 2 || items[i] == "") return 0
        base = step_parts[1]
        if (step_count == 2 && (!numeric(step_parts[2]) || step_parts[2] < 1)) return 0
        if (base == "*") continue
        range_count = split(base, bounds, "-")
        if (range_count == 1) {
          if (!numeric(base) || base < min_value || base > max_value) return 0
          continue
        }
        if (range_count != 2 || !numeric(bounds[1]) || !numeric(bounds[2])) return 0
        low = bounds[1] + 0
        high = bounds[2] + 0
        if (low < min_value || high > max_value || low > high) return 0
      }
      return 1
    }
    BEGIN { minv[1]=0; maxv[1]=59; minv[2]=0; maxv[2]=23; minv[3]=1; maxv[3]=31; minv[4]=1; maxv[4]=12; minv[5]=0; maxv[5]=7 }
    /^[[:space:]]*($|#)/ { next }
    /^[A-Za-z_][A-Za-z0-9_]*=/ { if (NF != 1) fail("invalid cron environment assignment"); next }
    {
      if (NF < 7) { fail("system cron entries need five schedule fields, a user, and a command"); next }
      if ($6 != "root") fail("backup cron entries must run as root")
      for (i=1; i<=5; i++) if (!valid_field($i, minv[i], maxv[i])) fail("invalid schedule field " i ": " $i)
    }
    END { if (invalid) exit 1 }
  ' "$file"
}

if [[ ! -f "$CRON_SRC" ]]; then
  echo "ERROR: missing $CRON_SRC" >&2
  exit 1
fi
validate_cron_file "$CRON_SRC"
for script in \
  "${APP_DIR}/deploy/cron/postgres-backup.sh" \
  "${APP_DIR}/deploy/cron/check-postgres-backup-health.sh" \
  "${APP_DIR}/deploy/scripts/postgres-backup-common.sh" \
  "${APP_DIR}/deploy/scripts/postgres-restore-drill.sh" \
  "${APP_DIR}/deploy/scripts/install-postgres-backup-cron.sh"; do
  [[ -r "$script" ]] || { echo "ERROR: missing script $script" >&2; exit 1; }
  bash -n "$script"
done

if [[ "$CHECK_ONLY" == "1" ]]; then
  echo "Cron config and backup script syntax OK: $CRON_SRC"
  exit 0
fi

[[ "$(id -u)" == "0" ]] || { echo "ERROR: run installer as root" >&2; exit 1; }

chmod +x "${APP_DIR}/deploy/cron/postgres-backup.sh"
chmod +x "${APP_DIR}/deploy/cron/check-postgres-backup-health.sh"
chmod +x "${APP_DIR}/deploy/scripts/postgres-restore-drill.sh"
mkdir -p /var/log/daibilet /var/backups/daibilet/postgres /var/lib/daibilet/postgres-backup
chmod 700 /var/lib/daibilet/postgres-backup

cron_tmp="${CRON_DST}.tmp.$$"
trap 'rm -f -- "$cron_tmp"' EXIT
install -o root -g root -m 0644 "$CRON_SRC" "$cron_tmp"
validate_cron_file "$cron_tmp"
mv -f -- "$cron_tmp" "$CRON_DST"
[[ "$(stat -c '%a:%U:%G' "$CRON_DST")" == "644:root:root" ]] || {
  echo "ERROR: incorrect cron file owner or mode after install" >&2
  exit 1
}
validate_cron_file "$CRON_DST"
echo "Installed $CRON_DST"
echo "Preview retention: /bin/bash ${APP_DIR}/deploy/cron/postgres-backup.sh --retention-dry-run"
echo "Test backup only after reviewing the retention preview: /bin/bash ${APP_DIR}/deploy/cron/postgres-backup.sh"
echo "Drill: CONFIRM=restore-drill ${APP_DIR}/deploy/scripts/postgres-restore-drill.sh"
