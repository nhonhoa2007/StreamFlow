# StreamFlow Kubernetes Production Overlay

This Kustomize overlay adapts the base manifests in `infra/kubernetes/` for a
production cluster using Cloudflare R2 object storage and Cloudflare CDN cache
purging.

## Pre-deployment checklist

1. **Replace environment placeholders** in `configmap-patch.yaml` and
   `ingress-patch.yaml`:
   - Replace `example.com` hosts (`api.streamflow.example.com`,
     `streamflow.example.com`, `media.streamflow.example.com`) with your real
     origins.
   - Replace `REPLACE_WITH_R2_ACCOUNT_ID` and `REPLACE_WITH_CLOUDFLARE_ZONE_ID`
     with your Cloudflare account and zone IDs.
2. **Pin immutable image digests** in `kustomization.yaml` (never use
   `:latest`). Ensure the `streamflow-web` image is built with the matching
   build-time `NEXT_PUBLIC_API_BASE_URL` matching `API_PUBLIC_ORIGIN`.
3. **Create secrets out of band** (never commit `secret.yaml` or add it to any
   `kustomization.yaml`):
   - Create `streamflow-secret` with `DATABASE_URL`, `JWT_SECRET`,
     `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, and
     `CLOUDFLARE_API_TOKEN` (required by `workers-patch.yaml`).
   - Provision TLS secrets `streamflow-tls-secret` and
     `streamflow-web-tls-secret`.
4. **Run database migrations first**, verify `streamflow-db-migration` completes
   successfully, then roll out workloads.

## Apply

```bash
kubectl apply -k infra/kubernetes/overlays/production
```
