#!/usr/bin/env bash
# Bring up the docker stack, wait for readiness, run the given command,
# tear the stack down. Used in CI to wrap e2e suites; locally just run
# `docker compose up -d` once and execute the test commands directly.

set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "usage: $0 <command...>" >&2
  exit 2
fi

cleanup() {
  echo "[with-stack] tearing down…"
  docker compose down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

echo "[with-stack] bringing up docker stack…"
docker compose up -d --build

echo "[with-stack] waiting for API at http://localhost:19301/api/clients…"
deadline=$(( $(date +%s) + 120 ))
until curl -fsS -o /dev/null http://localhost:19301/api/clients 2>/dev/null; do
  if [[ $(date +%s) -ge $deadline ]]; then
    echo "[with-stack] timed out waiting for API" >&2
    docker compose logs --tail=80 api >&2 || true
    exit 1
  fi
  sleep 2
done

echo "[with-stack] waiting for web at http://localhost:19300…"
deadline=$(( $(date +%s) + 120 ))
until curl -fsS -o /dev/null http://localhost:19300/ 2>/dev/null; do
  if [[ $(date +%s) -ge $deadline ]]; then
    echo "[with-stack] timed out waiting for web" >&2
    docker compose logs --tail=80 web >&2 || true
    exit 1
  fi
  sleep 2
done

echo "[with-stack] stack ready — running: $*"
"$@"
