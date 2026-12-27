import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("Kubernetes core manifests exist and define valid schema and namespace", () => {
  const nsPath = path.resolve("infra/kubernetes/namespace.yaml");
  const cmPath = path.resolve("infra/kubernetes/configmap.yaml");
  const secretPath = path.resolve("infra/kubernetes/secret.yaml");
  const svcPath = path.resolve("infra/kubernetes/api-service.yaml");

  assert.ok(fs.existsSync(nsPath), "namespace.yaml must exist");
  assert.ok(fs.existsSync(cmPath), "configmap.yaml must exist");
  assert.ok(fs.existsSync(secretPath), "secret.yaml must exist");
  assert.ok(fs.existsSync(svcPath), "api-service.yaml must exist");

  // 1. Namespace
  const nsContent = fs.readFileSync(nsPath, "utf-8");
  assert.match(nsContent, /kind:\s*Namespace/);
  assert.match(nsContent, /name:\s*streamflow/);

  // 2. ConfigMap
  const cmContent = fs.readFileSync(cmPath, "utf-8");
  assert.match(cmContent, /kind:\s*ConfigMap/);
  assert.match(cmContent, /namespace:\s*streamflow/);
  assert.match(cmContent, /NODE_ENV:\s*["']?production["']?/);
  assert.match(cmContent, /PORT:\s*["']?3000["']?/);

  // 3. Secret
  const secretContent = fs.readFileSync(secretPath, "utf-8");
  assert.match(secretContent, /kind:\s*Secret/);
  assert.match(secretContent, /namespace:\s*streamflow/);

  // 4. API Service
  const svcContent = fs.readFileSync(svcPath, "utf-8");
  assert.match(svcContent, /kind:\s*Service/);
  assert.match(svcContent, /namespace:\s*streamflow/);
  assert.match(svcContent, /type:\s*ClusterIP/);
  assert.match(svcContent, /port:\s*80/);
  assert.match(svcContent, /targetPort:\s*3000/);
});

test("Kubernetes workload deployments define probes, resources, and security context", () => {
  const apiDepPath = path.resolve("infra/kubernetes/api-deployment.yaml");
  const workersDepPath = path.resolve("infra/kubernetes/workers-deployment.yaml");

  assert.ok(fs.existsSync(apiDepPath), "api-deployment.yaml must exist");
  assert.ok(fs.existsSync(workersDepPath), "workers-deployment.yaml must exist");

  const apiContent = fs.readFileSync(apiDepPath, "utf-8");
  assert.match(apiContent, /kind:\s*Deployment/);
  assert.match(apiContent, /replicas:\s*2/);
  assert.match(apiContent, /runAsNonRoot:\s*true/);
  assert.match(apiContent, /runAsUser:\s*1001/);
  assert.match(apiContent, /podAntiAffinity:/);
  assert.match(apiContent, /livenessProbe:/);
  assert.match(apiContent, /readinessProbe:/);
  assert.match(apiContent, /resources:/);
  assert.match(apiContent, /limits:/);
  assert.match(apiContent, /requests:/);

  const workersContent = fs.readFileSync(workersDepPath, "utf-8");
  assert.match(workersContent, /kind:\s*Deployment/);
  assert.match(workersContent, /name:\s*streamflow-media-worker/);
  assert.match(workersContent, /name:\s*streamflow-event-relay/);
  assert.match(workersContent, /name:\s*streamflow-analytics-consumer/);
});

test("Kubernetes ingress, autoscaling, disruption budget, and kustomize bundle exist", () => {
  const ingressPath = path.resolve("infra/kubernetes/ingress.yaml");
  const hpaPath = path.resolve("infra/kubernetes/hpa.yaml");
  const pdbPath = path.resolve("infra/kubernetes/pdb.yaml");
  const kustomizePath = path.resolve("infra/kubernetes/kustomization.yaml");
  const migrationJobPath = path.resolve("infra/kubernetes/migration-job.yaml");

  assert.ok(fs.existsSync(ingressPath), "ingress.yaml must exist");
  assert.ok(fs.existsSync(hpaPath), "hpa.yaml must exist");
  assert.ok(fs.existsSync(pdbPath), "pdb.yaml must exist");
  assert.ok(fs.existsSync(kustomizePath), "kustomization.yaml must exist");
  assert.ok(fs.existsSync(migrationJobPath), "migration-job.yaml must exist");

  const ingressContent = fs.readFileSync(ingressPath, "utf-8");
  assert.match(ingressContent, /kind:\s*Ingress/);
  assert.match(ingressContent, /ingressClassName:\s*["']?nginx["']?/);
  assert.match(ingressContent, /tls:/);
  assert.match(ingressContent, /streamflow-api-service/);
  assert.match(ingressContent, /number:\s*80/);
  assert.match(
    ingressContent,
    /name: streamflow-private-preview[\s\S]*?enable-access-log: "false"[\s\S]*?path: \/v1\/preview/,
  );

  const hpaContent = fs.readFileSync(hpaPath, "utf-8");
  assert.match(hpaContent, /kind:\s*HorizontalPodAutoscaler/);
  assert.match(hpaContent, /minReplicas:\s*2/);
  assert.match(hpaContent, /maxReplicas:\s*10/);
  assert.match(hpaContent, /averageUtilization:\s*70/);

  const pdbContent = fs.readFileSync(pdbPath, "utf-8");
  assert.match(pdbContent, /kind:\s*PodDisruptionBudget/);
  assert.match(pdbContent, /minAvailable:\s*1/);

  const kustomizeContent = fs.readFileSync(kustomizePath, "utf-8");
  assert.match(kustomizeContent, /namespace\.yaml/);
  assert.match(kustomizeContent, /migration-job\.yaml/);
  assert.match(kustomizeContent, /api-deployment\.yaml/);
  assert.match(kustomizeContent, /hpa\.yaml/);
});

test("Kubernetes web workload manifests define hardened service, deployment, ingress, and PDB", () => {
  const webSvcPath = path.resolve("infra/kubernetes/web-service.yaml");
  const webDepPath = path.resolve("infra/kubernetes/web-deployment.yaml");
  const ingressPath = path.resolve("infra/kubernetes/ingress.yaml");
  const pdbPath = path.resolve("infra/kubernetes/pdb.yaml");
  const kustomizePath = path.resolve("infra/kubernetes/kustomization.yaml");

  assert.ok(fs.existsSync(webSvcPath), "web-service.yaml must exist");
  assert.ok(fs.existsSync(webDepPath), "web-deployment.yaml must exist");

  const webSvcContent = fs.readFileSync(webSvcPath, "utf-8");
  assert.match(webSvcContent, /kind:\s*Service/);
  assert.match(webSvcContent, /name:\s*streamflow-web-service/);
  assert.match(webSvcContent, /namespace:\s*streamflow/);
  assert.match(webSvcContent, /type:\s*ClusterIP/);
  assert.match(webSvcContent, /port:\s*80/);
  assert.match(webSvcContent, /targetPort:\s*3001/);

  const webDepContent = fs.readFileSync(webDepPath, "utf-8");
  assert.match(webDepContent, /kind:\s*Deployment/);
  assert.match(webDepContent, /name:\s*streamflow-web/);
  assert.match(webDepContent, /replicas:\s*2/);
  assert.match(webDepContent, /runAsNonRoot:\s*true/);
  assert.match(webDepContent, /runAsUser:\s*1001/);
  assert.match(webDepContent, /readOnlyRootFilesystem:\s*true/);
  assert.match(webDepContent, /podAntiAffinity:/);
  assert.match(webDepContent, /livenessProbe:/);
  assert.match(webDepContent, /readinessProbe:/);
  assert.match(webDepContent, /resources:/);
  assert.match(webDepContent, /SERVER_API_BASE_URL/);
  assert.match(webDepContent, /mountPath:\s*\/tmp/);
  assert.match(webDepContent, /mountPath:\s*\/app\/frontend\/apps\/web\/\.next\/cache/);

  const pdbContent = fs.readFileSync(pdbPath, "utf-8");
  assert.match(
    pdbContent,
    /name:\s*streamflow-web-pdb[\s\S]*?minAvailable:\s*1[\s\S]*?app\.kubernetes\.io\/name:\s*streamflow-web/,
  );

  const ingressContent = fs.readFileSync(ingressPath, "utf-8");
  assert.match(
    ingressContent,
    /name:\s*streamflow-web-ingress[\s\S]*?streamflow-web-service[\s\S]*?number:\s*80/,
  );

  const kustomizeContent = fs.readFileSync(kustomizePath, "utf-8");
  assert.match(kustomizeContent, /web-service\.yaml/);
  assert.match(kustomizeContent, /web-deployment\.yaml/);
  assert.doesNotMatch(kustomizeContent, /secret\.yaml/);
});

test("Kubernetes manifests avoid mutable :latest image tags", () => {
  function collectYamlFiles(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...collectYamlFiles(fullPath));
      } else if (entry.name.endsWith(".yaml") || entry.name.endsWith(".yml")) {
        files.push(fullPath);
      }
    }
    return files;
  }

  const yamlFiles = collectYamlFiles(path.resolve("infra/kubernetes"));
  assert.ok(yamlFiles.length > 0, "Expected Kubernetes YAML files");

  for (const file of yamlFiles) {
    const content = fs.readFileSync(file, "utf-8");
    const nonCommentLines = content
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    assert.doesNotMatch(
      nonCommentLines,
      /:latest\b/,
      `Mutable :latest image tag found in ${path.relative(process.cwd(), file)}`,
    );
  }
});

test("Kubernetes production overlay configures immutable images and Cloudflare R2/CDN", () => {
  const overlayDir = path.resolve("infra/kubernetes/overlays/production");
  const kustomizePath = path.join(overlayDir, "kustomization.yaml");
  const configPatchPath = path.join(overlayDir, "configmap-patch.yaml");
  const ingressPatchPath = path.join(overlayDir, "ingress-patch.yaml");
  const workersPatchPath = path.join(overlayDir, "workers-patch.yaml");

  for (const file of [kustomizePath, configPatchPath, ingressPatchPath, workersPatchPath]) {
    assert.ok(fs.existsSync(file), `${path.basename(file)} must exist`);
  }

  const kustomizeContent = fs.readFileSync(kustomizePath, "utf-8");
  assert.match(kustomizeContent, /\.\.\/\.\./);
  assert.match(kustomizeContent, /images:/);
  assert.match(kustomizeContent, /name:\s*streamflow-api/);
  assert.match(kustomizeContent, /name:\s*streamflow-web/);
  assert.doesNotMatch(kustomizeContent, /secret\.yaml/);

  const configPatchContent = fs.readFileSync(configPatchPath, "utf-8");
  assert.match(configPatchContent, /STORAGE_PROVIDER:\s*["']cloudflare_r2["']/);
  assert.match(configPatchContent, /STORAGE_BUCKET_NAME:\s*["']streamflow-media-prod["']/);
  assert.match(
    configPatchContent,
    /STORAGE_PRIVATE_BUCKET_NAME:\s*["']streamflow-media-prod-private["']/,
  );
  assert.match(configPatchContent, /STORAGE_PUBLIC_URL:/);
  assert.match(configPatchContent, /CORS_ORIGINS:/);
  assert.match(configPatchContent, /CLOUDFLARE_ZONE_ID:/);

  const workersPatchContent = fs.readFileSync(workersPatchPath, "utf-8");
  assert.match(
    workersPatchContent,
    /CLOUDFLARE_API_TOKEN[\s\S]*?key:\s*CLOUDFLARE_API_TOKEN[\s\S]*?optional:\s*false/,
  );

  const ingressPatchContent = fs.readFileSync(ingressPatchPath, "utf-8");
  assert.match(
    ingressPatchContent,
    /name:\s*streamflow-ingress[\s\S]*?api\.streamflow\.example\.com/,
  );
  assert.match(
    ingressPatchContent,
    /name:\s*streamflow-private-preview[\s\S]*?enable-access-log:\s*["']false["'][\s\S]*?api\.streamflow\.example\.com[\s\S]*?path:\s*\/v1\/preview/,
  );
  assert.match(
    ingressPatchContent,
    /name:\s*streamflow-web-ingress[\s\S]*?streamflow\.example\.com/,
  );
});
