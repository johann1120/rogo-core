#!/usr/bin/env bash
# Opt-in real-Docker regression: scratch images, fake secrets and never-started
# containers only. No stack, checkout, registry image or shared resource changes.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/rogo-env-context.XXXXXX")
run=$(node -e 'console.log(require("node:crypto").randomUUID())')
prefix="rogo-env-context-${run//-/}"
containers=()
images=()
cleanup() {
  local id proof
  for id in "${containers[@]}"; do
    proof=$(docker container inspect -f '{{index .Config.Labels "rogo.test.run"}}' "$id" 2>/dev/null || true)
    if [ "$proof" = "$run" ]; then docker container rm "$id" >/dev/null; fi
  done
  for id in "${images[@]}"; do
    proof=$(docker image inspect -f '{{index .Config.Labels "rogo.test.run"}}' "$id" 2>/dev/null || true)
    if [ "$proof" = "$run" ]; then docker image rm "$id" >/dev/null; fi
  done
  rm -rf "$work"
}
trap cleanup EXIT
repo="$work/repo"
state="$work/state"
mkdir -p "$repo/apps/api/src" "$repo/apps/web/src" "$state"
for service in api web; do printf 'FROM scratch\nCOPY . /payload/\n' > "$repo/apps/$service/Dockerfile"; done
printf 'ignored.txt\n!.env\n!**/.env.*\n' > "$repo/.dockerignore"
printf '!apps/api/src/private checks.conf\n' > "$repo/apps/api/Dockerfile.dockerignore"
printf 'FAKE_ROOT_ENV_CANARY\n' > "$repo/.env"
printf 'FAKE_CHECKS_EXAMPLE_CANARY\n' > "$repo/.env.checks.example"
printf 'FAKE_NESTED_ENV_CANARY\n' > "$repo/apps/api/src/.env"
printf 'FAKE_CANONICAL_ENV_CANARY\n' > "$repo/apps/api/src/private checks.conf"
printf 'FAKE_WEB_ENV_CANARY\n' > "$repo/apps/web/src/.env.local"
printf 'safe-source\n' > "$repo/apps/api/src/kept.txt"
printf 'FAKE_IGNORED_CANARY\n' > "$repo/ignored.txt"
node "$here/e2e-build-context.mjs" "$repo" "$state" 'apps/api/src/private checks.conf'
for service in api web; do
  image="$prefix-$service"
  images+=("$image")
  docker build --no-cache --label "rogo.test.run=$run" -q -f "$state/build/$service.Dockerfile" -t "$image" "$repo" >"$work/$service.build.log" 2>&1
  id=$(docker create --label "rogo.test.run=$run" "$image" /never-started)
  containers+=("$id")
  docker export "$id" > "$work/$service.tar"
  node - "$work/$service.tar" <<'NODE'
const data = require('node:fs').readFileSync(process.argv[2]);
for (const value of ['FAKE_ROOT_ENV_CANARY','FAKE_CHECKS_EXAMPLE_CANARY','FAKE_NESTED_ENV_CANARY','FAKE_CANONICAL_ENV_CANARY','FAKE_WEB_ENV_CANARY','FAKE_IGNORED_CANARY']) {
  if (data.includes(Buffer.from(value))) throw new Error('A protected fixture value entered the managed image');
}
if (!data.includes(Buffer.from('safe-source'))) throw new Error('The build excluded ordinary source');
NODE
  echo "ok: $service image includes ordinary source and excludes all six fake secret/ignored values"
done
# Prove that this is a context boundary, rather than a Dockerfile that merely
# forgot to copy the sensitive path. Explicit COPY must fail at context lookup.
printf 'FROM scratch\nCOPY ["apps/api/src/private checks.conf", "/leak"]\n' > "$repo/apps/api/Dockerfile"
node "$here/e2e-build-context.mjs" "$repo" "$state" 'apps/api/src/private checks.conf'
if docker build --no-cache -q -f "$state/build/api.Dockerfile" "$repo" >"$work/explicit-copy.log" 2>&1; then
  echo 'FAIL: explicit COPY found a protected file in the build context' >&2
  exit 1
fi
grep -qF 'private checks.conf' "$work/explicit-copy.log"
grep -qE 'not found|excluded' "$work/explicit-copy.log"
echo 'ok: explicit COPY of the canonical env path is refused by the actual builder'
echo '3 passed: two managed images plus the actual context boundary'
