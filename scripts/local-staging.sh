#!/usr/bin/env bash
set -euo pipefail

repo_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
state_dir=${STREAMFLOW_STAGING_STATE_DIR:-$HOME/.local/share/streamflow-staging}
env_file=$state_dir/staging.env
cd "$repo_dir"
umask 077

if [[ ${1:-} == init ]]; then
  mkdir -p "$state_dir/tls" "$state_dir/evidence" "$state_dir/backups"
  chmod 700 "$state_dir" "$state_dir/tls" "$state_dir/evidence" "$state_dir/backups"
  python3 - "$state_dir" <<'PY'
import os, pathlib, secrets, subprocess, sys
root = pathlib.Path(sys.argv[1]).resolve()
env = root / 'staging.env'
if not env.exists():
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()
    values = {
        'STREAMFLOW_APP_IMAGE': f'streamflow-staging-app:{revision[:12]}',
        'STREAMFLOW_WEB_IMAGE': f'streamflow-staging-web:{revision[:12]}',
        'STREAMFLOW_TLS_DIR': str(root / 'tls'),
        'STREAMFLOW_RELEASE_SHA': revision,
        'POSTGRES_PASSWORD': secrets.token_hex(24),
        'REDIS_PASSWORD': secrets.token_hex(24),
        'JWT_SECRET': secrets.token_hex(48),
        'MINIO_ROOT_USER': 'streamflow-staging',
        'MINIO_ROOT_PASSWORD': secrets.token_hex(24),
        'STREAMFLOW_SMOKE_ADMIN_EMAIL': 'staging-admin@streamflow.test',
        'STREAMFLOW_SMOKE_ADMIN_PASSWORD': 'StageA1-' + secrets.token_hex(20),
        'STREAMFLOW_SMOKE_USER_PASSWORD': 'StageU1-' + secrets.token_hex(20),
        'RECOMMENDATIONS_ENABLED': 'false',
        'RECOMMENDATIONS_ROLLOUT_PERCENT': '10',
        'RECOMMENDATIONS_EXPERIMENT_VERSION': 'staging-local-20261203',
    }
    with env.open('x') as output:
        for key, value in values.items():
            output.write(f'{key}="{value}"\n')
    env.chmod(0o600)
print(f'Protected staging configuration: {env}')
PY
  if [[ ! -f $state_dir/tls/server.crt || ! -f $state_dir/tls/server.key ]]; then
    openssl req -x509 -newkey rsa:2048 -nodes -days 90 \
      -keyout "$state_dir/tls/server.key" -out "$state_dir/tls/server.crt" \
      -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' \
      >"$state_dir/evidence/tls-generation.log" 2>&1
    chmod 600 "$state_dir/tls/server.key"
    chmod 644 "$state_dir/tls/server.crt"
  fi
  exit 0
fi

[[ -f $env_file ]] || { printf 'Run bash scripts/local-staging.sh init first.\n' >&2; exit 1; }
compose=(docker --context default compose --env-file "$env_file" \
  --project-name streamflow-staging -f infra/compose/compose.staging.yaml)
if [[ -f $state_dir/backups/automated/enabled ]]; then
  export STREAMFLOW_LOCAL_BACKUP_DIR=$state_dir/backups/automated
  compose+=(-f infra/compose/compose.staging.backup.yaml)
fi

case ${1:-status} in
  compose)
    shift
    "${compose[@]}" "$@"
    ;;
  bootstrap)
    python3 - "$env_file" <<'PY'
import os, pathlib, subprocess, sys
env_path = pathlib.Path(sys.argv[1])
env = os.environ.copy()
for line in env_path.read_text().splitlines():
    if line and not line.startswith('#'):
        key, value = line.split('=', 1)
        env[key] = value.strip('"')
source = '''
import { createDatabase } from "./backend/packages/database/dist/src/index.js";
import { hashPassword } from "./backend/apps/api/dist/auth/crypto.util.js";
const db = createDatabase(process.env.DATABASE_URL);
try {
  const email = process.env.STREAMFLOW_SMOKE_ADMIN_EMAIL;
  const passwordHash = await hashPassword(process.env.STREAMFLOW_SMOKE_ADMIN_PASSWORD);
  await db.client`INSERT INTO users (email, password_hash, role)
    VALUES (${email}, ${passwordHash}, 'ADMIN')
    ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'ADMIN'`;
  console.log("Designated staging administrator provisioned.");
} finally { await db.close(); }
'''
subprocess.run(['docker', '--context', 'default', 'compose', '--env-file', str(env_path),
    '--project-name', 'streamflow-staging', '-f', 'infra/compose/compose.staging.yaml',
    'run', '--rm', '--no-deps', '-T', '-e', 'STREAMFLOW_SMOKE_ADMIN_EMAIL',
    '-e', 'STREAMFLOW_SMOKE_ADMIN_PASSWORD', 'api-1', 'node', '--input-type=module', '-'],
    input=source, text=True, env=env, check=True)
PY
    ;;
  smoke)
    export NODE_EXTRA_CA_CERTS=$state_dir/tls/server.crt
    node --env-file="$env_file" scripts/staging-smoke.mjs \
      --api-base=https://127.0.0.1:18443 --web-base=https://127.0.0.1:18443 \
      --output="$state_dir/evidence/api-smoke.json" --state-file="$state_dir/smoke-state.json"
    ;;
  browser)
    export STREAMFLOW_STAGING_STATE_FILE=$state_dir/smoke-state.json
    export STREAMFLOW_STAGING_ARTIFACTS_DIR=$state_dir/evidence/browser
    export NODE_EXTRA_CA_CERTS=$state_dir/tls/server.crt
    pnpm --filter @streamflow/web exec playwright test --config=playwright.staging.config.ts
    ;;
  status)
    "${compose[@]}" ps -a
    ;;
  *)
    printf 'Usage: bash scripts/local-staging.sh {init|compose ...|bootstrap|smoke|browser|status}\n' >&2
    exit 1
    ;;
esac
