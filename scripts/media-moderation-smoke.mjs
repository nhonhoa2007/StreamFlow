#!/usr/bin/env node
import path from "node:path";
import { pathToFileURL } from "node:url";

const NONLOCAL_ACK = "I_UNDERSTAND";

export function parseSmokeArgs(argv, env = process.env) {
  const values = new Map();
  for (const argument of argv) {
    if (argument === "--") continue;
    if (!argument.startsWith("--") || !argument.includes("=")) {
      throw new Error("Use --name=value for smoke options");
    }
    const [name, ...parts] = argument.slice(2).split("=");
    values.set(name, parts.join("="));
  }
  const email = env.SMOKE_TEST_EMAIL;
  const password = env.SMOKE_TEST_PASSWORD;
  if (Boolean(email) !== Boolean(password)) {
    throw new Error("SMOKE_TEST_EMAIL and SMOKE_TEST_PASSWORD must both be set");
  }
  const storageMode = values.get("storage-mode") ?? "local";
  if (storageMode !== "local" && storageMode !== "r2") {
    throw new Error("storage-mode must be local or r2");
  }
  return {
    apiBase: (values.get("api-base") ?? "http://localhost:3000").replace(/\/+$/, ""),
    webBase: (values.get("web-base") ?? "http://localhost:3001").replace(/\/+$/, ""),
    storageMode,
    allowNonlocal: values.get("allow-nonlocal-target") === NONLOCAL_ACK,
    email,
    password,
  };
}

function checkedUrl(value) {
  const url = URL.parse(value);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  ) {
    throw new Error(
      "Smoke targets must be HTTP(S) URLs without credentials, queries, or fragments",
    );
  }
  return url;
}

function isLocalUrl(value) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(checkedUrl(value).hostname);
}

export function validateSmokeTargets(options) {
  const nonlocal = !isLocalUrl(options.apiBase) || !isLocalUrl(options.webBase);
  if (nonlocal && !options.allowNonlocal) {
    throw new Error(
      `Smoke check is refusing nonlocal target. Use --allow-nonlocal-target=${NONLOCAL_ACK} only with an authorized test target.`,
    );
  }
  if (options.storageMode === "r2" && !options.allowNonlocal) {
    throw new Error(
      `Smoke check is refusing storage-mode=r2 without --allow-nonlocal-target=${NONLOCAL_ACK}.`,
    );
  }
}

async function fetchChecked(url, options, label) {
  let response;
  try {
    response = await fetch(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new Error(`${label} could not be reached`);
  }
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
  return response;
}

async function smoke(options) {
  validateSmokeTargets(options);

  const readyResponse = await fetchChecked(
    `${options.apiBase}/health/ready`,
    undefined,
    "API readiness",
  );
  const ready = await readyResponse.json();
  if (ready.status !== "ready") throw new Error("API readiness response was not ready");

  const catalogResponse = await fetchChecked(
    `${options.apiBase}/v1/media?limit=1`,
    undefined,
    "Public media catalog",
  );
  const catalog = await catalogResponse.json();
  if (!Array.isArray(catalog.items)) throw new Error("Public catalog response has no items array");

  const item = catalog.items[0];
  if (item) {
    const manifestResponse = await fetchChecked(
      `${options.apiBase}/v1/playback/${encodeURIComponent(item.id)}/manifest`,
      undefined,
      "Public playback manifest",
    );
    const manifest = await manifestResponse.json();
    const master = checkedUrl(manifest.masterPlaylistUrl);
    if (options.storageMode === "local" && !isLocalUrl(master.href)) {
      throw new Error("Local smoke check is refusing a nonlocal playback URL");
    }
    const playlist = await fetchChecked(master, undefined, "Public HLS playlist");
    if (!(await playlist.text()).startsWith("#EXTM3U")) {
      throw new Error("Public HLS playlist does not start with #EXTM3U");
    }
    console.log("Public HLS playlist is readable");
  }

  await fetchChecked(options.webBase, undefined, "Web app");

  if (options.email && options.password) {
    const loginResponse = await fetchChecked(
      `${options.apiBase}/v1/auth/login`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: options.email, password: options.password }),
      },
      "Smoke account login",
    );
    const auth = await loginResponse.json();
    if (typeof auth.accessToken !== "string")
      throw new Error("Smoke account login returned no token");
    const cookie = loginResponse.headers.get("set-cookie")?.split(";")[0];
    try {
      await fetchChecked(
        `${options.apiBase}/v1/me/media`,
        { headers: { authorization: `Bearer ${auth.accessToken}` } },
        "Creator media endpoint",
      );
    } finally {
      if (cookie) {
        await fetchChecked(
          `${options.apiBase}/v1/auth/logout`,
          { method: "POST", headers: { cookie } },
          "Smoke account logout",
        );
      }
    }
  }

  console.log("Smoke checks passed: API readiness, public catalog, web app");
  if (options.email) console.log("Smoke account login, creator media, and logout passed");
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const options = parseSmokeArgs(process.argv.slice(2));
    await smoke(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Smoke checks failed");
    process.exitCode = 1;
  }
}
