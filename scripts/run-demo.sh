#!/usr/bin/env bash
set -euo pipefail

for tool in docker pnpm ffmpeg ffprobe curl; do
  if ! command -v "$tool" >/dev/null; then
    printf 'Install %s before running make demo.\n' "$tool" >&2
    exit 1
  fi
done

compose=(docker compose --env-file /dev/null -f infra/compose/compose.demo.yaml)
fixtures=$(mktemp -d)
children=()
cleanup() {
  if ((${#children[@]})); then
    kill "${children[@]}" 2>/dev/null || true
    wait "${children[@]}" 2>/dev/null || true
  fi
  rm -rf -- "$fixtures"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

export NODE_ENV=development
export HOST=127.0.0.1 PORT=13000
export STREAMFLOW_DEMO_POSTGRES_PORT=${STREAMFLOW_DEMO_POSTGRES_PORT:-15432}
export STREAMFLOW_DEMO_REDIS_PORT=${STREAMFLOW_DEMO_REDIS_PORT:-16379}
export STREAMFLOW_DEMO_STORAGE_PORT=${STREAMFLOW_DEMO_STORAGE_PORT:-19000}
export DATABASE_URL=postgres://streamflow:streamflow-demo@127.0.0.1:${STREAMFLOW_DEMO_POSTGRES_PORT}/streamflow_demo
export REDIS_URL=redis://127.0.0.1:${STREAMFLOW_DEMO_REDIS_PORT}
export MEDIA_TASK_QUEUE_NAME=streamflow-demo
export STORAGE_PROVIDER=minio STORAGE_ENDPOINT=http://127.0.0.1:${STREAMFLOW_DEMO_STORAGE_PORT}
export STORAGE_BUCKET_NAME=streamflow-demo STORAGE_PRIVATE_BUCKET_NAME=streamflow-demo-private
export STORAGE_ACCESS_KEY_ID=streamflow-demo
export STORAGE_SECRET_ACCESS_KEY=streamflow-demo-local
export STORAGE_PUBLIC_URL="$STORAGE_ENDPOINT/$STORAGE_BUCKET_NAME"
export NEXT_PUBLIC_API_BASE_URL="http://$HOST:$PORT" CORS_ORIGINS=http://127.0.0.1:13001
export JWT_SECRET
JWT_SECRET=${STREAMFLOW_DEMO_JWT_SECRET:-$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')}

"${compose[@]}" up -d --wait --wait-timeout 60 postgres redis minio
"${compose[@]}" run --rm --no-deps createbuckets
pnpm exec turbo build --filter=@streamflow/api --filter=@streamflow/media-worker
pnpm --filter @streamflow/database db:migrate

ffmpeg -hide_banner -loglevel error -f lavfi -i 'testsrc2=size=640x360:rate=24' \
  -f lavfi -i 'sine=frequency=440:sample_rate=48000' -t 6 \
  -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart "$fixtures/demo.mp4"
ffmpeg -hide_banner -loglevel error -f lavfi -i 'sine=frequency=660:sample_rate=44100' \
  -t 6 -c:a libmp3lame "$fixtures/demo.mp3"

node backend/apps/api/dist/main.js &
children+=("$!")
node backend/apps/media-worker/dist/index.js &
children+=("$!")
wait_for_http() {
  local url=$1
  for ((attempt = 0; attempt < 60; attempt++)); do
    if curl --fail --silent --max-time 2 --output /dev/null "$url"; then return; fi
    for pid in "${children[@]}"; do
      kill -0 "$pid" 2>/dev/null || { printf 'A demo process stopped before readiness.\n' >&2; return 1; }
    done
    sleep 1
  done
  printf 'Timed out waiting for %s\n' "$url" >&2
  return 1
}

wait_for_http "$NEXT_PUBLIC_API_BASE_URL/health/ready"
node scripts/demo-media.mjs "$fixtures"
node frontend/apps/web/node_modules/next/dist/bin/next dev frontend/apps/web -H 127.0.0.1 -p 13001 &
children+=("$!")
wait_for_http "$CORS_ORIGINS/"
printf 'StreamFlow demo ready at %s\n' "$CORS_ORIGINS"
wait -n "${children[@]}"
