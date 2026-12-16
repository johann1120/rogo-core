#!/usr/bin/env bash
# `pnpm test:live` (llm-provider-design D16; implementation plan 6.3): the `live`
# vitest project inside the LOCAL api container, with a throwaway Ollama beside
# it for the `ollama` kind's case — no Ollama host runs on our boxes.
#
# The Ollama container joins the api's network, so the api reaches it by name;
# its model download stays in the named volume `rogo-live-ollama-models`
# between runs; the container is removed when the run ends, pass or fail.
#
# `qwen3:0.6b` sets no `num_ctx`, and `OLLAMA_CONTEXT_LENGTH` does not show in
# `/api/show`, so a model derived from it states its window there: that is the
# window discovery reads. 16,384 because a dsh turn's prompt alone is ~8k
# tokens. Arguments go to vitest (a spec file, `-t <name>`).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

name=rogo-live-ollama
image=ollama/ollama:0.35.0
context=16384
base_model=qwen3:0.6b
model=rogo-live-qwen3

api=$(docker compose ps -q api)
if [ -z "$api" ]; then
  echo "test:live: the local api container is not running — start the stack first" >&2
  exit 1
fi
network=$(docker inspect "$api" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' | awk '{print $1}')

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

echo "test:live: starting $name ($image) on $network"
docker run -d --name "$name" --network "$network" \
  -v rogo-live-ollama-models:/root/.ollama \
  -e OLLAMA_CONTEXT_LENGTH="$context" \
  "$image" >/dev/null
for _ in $(seq 1 60); do
  if docker exec "$name" ollama list >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$name" ollama pull "$base_model" >/dev/null
docker exec "$name" sh -c \
  "printf 'FROM $base_model\nPARAMETER num_ctx $context\n' > /tmp/Modelfile && ollama create $model -f /tmp/Modelfile" \
  >/dev/null

docker compose exec -T \
  -e NODE_OPTIONS= -e LOG_LEVEL=warn \
  -e ROGO_API_URL=http://127.0.0.1:4500/api \
  -e ROGO_LIVE_OLLAMA_URL="http://$name:11434/v1" \
  -e ROGO_LIVE_OLLAMA_MODEL="$model" \
  -e ROGO_LIVE_OLLAMA_CONTEXT="$context" \
  api pnpm --filter @rogo/api test:live "$@"
