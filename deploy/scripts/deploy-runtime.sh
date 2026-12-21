#!/usr/bin/env bash
# Shared deploy helpers for root and deploy@ (MSK GHA artifact swap / deploy-prod-next).

systemctl_deploy() {
  local systemctl_bin
  systemctl_bin="$(command -v systemctl || printf '%s\n' /usr/bin/systemctl)"
  if [[ "$(id -u)" -eq 0 ]]; then
    "$systemctl_bin" "$@"
  else
    sudo -n "$systemctl_bin" "$@"
  fi
}

nginx_deploy() {
  local nginx_bin
  nginx_bin="$(command -v nginx || printf '%s\n' /usr/sbin/nginx)"
  if [[ "$(id -u)" -eq 0 ]]; then
    "$nginx_bin" "$@"
  else
    sudo -n "$nginx_bin" "$@"
  fi
}

python3_deploy() {
  local python_bin
  python_bin="$(command -v python3 || printf '%s\n' /usr/bin/python3)"
  if [[ "$(id -u)" -eq 0 ]]; then
    "$python_bin" "$@"
  else
    sudo -n "$python_bin" "$@"
  fi
}

deploy_lock_dir() {
  echo "${APP_DIR:-/opt/daibilet}/var/lock"
}

ensure_deploy_lock_dir() {
  mkdir -p "$(deploy_lock_dir)"
}

# Next cache files may be owned by the web service user; deploy@ needs sudo fallback.
rm_rf_deploy() {
  local target="$1"
  local rm_bin
  rm_bin="$(command -v rm || printf '%s\n' /usr/bin/rm)"
  [[ -e "$target" ]] || return 0
  if "$rm_bin" -rf -- "$target" 2>/dev/null; then
    return 0
  fi
  if sudo -n "$rm_bin" -rf -- "$target" 2>/dev/null; then
    echo "Removed ${target} (sudo)"
    return 0
  fi
  echo "ERROR: cannot remove ${target}" >&2
  return 1
}

purge_nginx_proxy_cache() {
  local cache_dir="/var/cache/nginx/daibilet"
  local rm_bin
  rm_bin="$(command -v rm || printf '%s\n' /usr/bin/rm)"
  [[ -d "$cache_dir" ]] || return 0
  if [[ "$(id -u)" -eq 0 ]]; then
    "$rm_bin" -rf -- "${cache_dir:?}"/*
    echo "Purged nginx proxy_cache ${cache_dir}"
  elif sudo -n "$rm_bin" -rf -- "${cache_dir:?}"/* 2>/dev/null; then
    echo "Purged nginx proxy_cache ${cache_dir} (sudo)"
  else
    echo "WARN: nginx proxy_cache purge skipped (no permission on ${cache_dir})"
  fi
}

# Nginx serves /_next/static from disk as `www-data`. Artifacts or staging dirs
# created under a restricted umask can keep 700 directory modes; nginx then
# answers 403 (EACCES) for every CSS/JS/font while HTML stays 200 and the site
# renders unstyled (production incident 2026-12-21). Normalize and assert.
ensure_next_static_readable_deploy() {
  local static_dir="$1"
  local chmod_bin find_bin bad
  chmod_bin="$(command -v chmod || printf '%s\n' /usr/bin/chmod)"
  find_bin="$(command -v find || printf '%s\n' /usr/bin/find)"
  if [[ ! -d "$static_dir" ]]; then
    echo "ERROR: .next/static missing: ${static_dir}" >&2
    return 1
  fi
  if ! "$chmod_bin" -R u+rwX,go+rX -- "$static_dir"; then
    echo "ERROR: chmod failed for ${static_dir}" >&2
    return 1
  fi
  bad="$("$find_bin" "$static_dir" -type d ! -perm -0005 -print -quit 2>/dev/null || true)"
  if [[ -n "$bad" ]]; then
    echo "ERROR: .next/static directory not readable by nginx: ${bad}" >&2
    return 1
  fi
  bad="$("$find_bin" "$static_dir" -type f ! -perm -0004 -print -quit 2>/dev/null || true)"
  if [[ -n "$bad" ]]; then
    echo "ERROR: .next/static file not readable by nginx: ${bad}" >&2
    return 1
  fi
  echo "Normalized .next/static permissions for nginx: ${static_dir}"
}

# Nginx serves persistent /images/ files from apps/web/public/images. Deploys
# must never hydrate this directory from legacy apps/public or mutate ownership.
ensure_public_assets_deploy() {
  local app_dir="${APP_DIR:-/opt/daibilet}"
  local images_dir="${app_dir}/apps/web/public/images"
  if [[ ! -d "$images_dir" ]]; then
    echo "ERROR: persistent nginx image root is missing: ${images_dir}" >&2
    return 1
  fi
  echo "Using persistent nginx image root: ${images_dir} (legacy hydration disabled)"
}
