# P1.2 and P2.1 browser acceptance follow-up

Date: 2026-11-26. These checks ran against the local synthetic demo stack. No production services or user accounts were used. The demo containers were stopped afterward; named demo volumes were retained.

## P1.2 — Recommendations pilot

Command:

```bash
RECOMMENDATIONS_ENABLED=true RECOMMENDATIONS_ROLLOUT_PERCENT=100 \
  pnpm --filter @streamflow/web exec playwright test trending.e2e.ts --grep real-stack --workers=1
```

Result: **1 passed**. A newly registered synthetic treatment account had no recommendation signals, so the flow exercised the recent-publication fallback. It verified account creation, recommendation request/cohort assignment, a signed impression, selection, native playback confirmation and updated administrator counters. This is local functional acceptance; it is not a real-user cohort experiment or a retention measurement. The local demo does not run Kafka/analytics.

## P2.1 — Saved movies and episode resume

Command:

```bash
STREAMFLOW_KKPHIM_LIVE=1 \
  pnpm --filter @streamflow/web exec playwright test kkphim-live.e2e.ts \
  --grep "saves KKPhim movies" --workers=1
```

Result: **1 passed** against the live KKPhim movie detail endpoint and local demo API/database. The browser flow registered an owner account, saved a movie, wrote progress for an episode, reopened it from the library and confirmed the same episode and saved position resumed. A second synthetic account received an empty KKPhim library. The test uses an external provider response; it does not certify provider uptime or every server's episode mapping.

## Workspace verification

- `pnpm --filter @streamflow/web test`: **141 passed**.
- `pnpm --filter @streamflow/web typecheck`: passed.
- `pnpm exec biome check frontend/apps/web/e2e/kkphim-live.e2e.ts`: passed.

The `0011` recommendations schema and `0012` KKPhim library schema still need to be applied in the target deployment before enabling those API versions. No real-user recommendation cohort or seven-day return baseline has been collected.
