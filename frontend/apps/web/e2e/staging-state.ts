import { readFileSync, statSync } from "node:fs";

export interface StagingAccount {
  email: string;
  password: string;
  userId: string;
}

export interface StagingState {
  apiBase: string;
  webBase: string;
  first: StagingAccount;
  second: StagingAccount;
  media: { id: string; title: string; type: "VIDEO" | "AUDIO"; durationMs: number };
}

export function loopbackHttpsOrigin(value: unknown): string {
  if (typeof value !== "string") throw new Error("Staging requires an HTTPS loopback origin.");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Staging requires an HTTPS loopback origin.");
  }
  if (
    url.protocol !== "https:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new Error("Staging requires an HTTPS loopback origin without credentials or a path.");
  return url.origin;
}

export function stagingState(): StagingState {
  const path = process.env.STREAMFLOW_STAGING_STATE_FILE;
  if (!path)
    throw new Error("STREAMFLOW_STAGING_STATE_FILE must name the private API smoke state.");
  let raw: unknown;
  try {
    const stat = statSync(path);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0)
      throw new Error("State permissions must be private.");
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // Never include the state contents, which contain passwords and access tokens.
    throw new Error("Cannot read staging state; provide a valid JSON file with mode 0600.");
  }
  if (!raw || typeof raw !== "object") throw new Error("Invalid staging smoke state.");
  const state = raw as StagingState;
  const apiBase = loopbackHttpsOrigin(state.apiBase);
  const webBase = loopbackHttpsOrigin(state.webBase);
  if (apiBase !== webBase) throw new Error("Staging web and API must share the same HTTPS origin.");
  for (const account of [state.first, state.second]) {
    if (
      !account ||
      ![account.email, account.password, account.userId].every(
        (value) => typeof value === "string" && value.length > 0,
      )
    )
      throw new Error("Staging state requires both designated accounts.");
  }
  if (state.first.userId === state.second.userId)
    throw new Error("Staging account isolation requires two distinct accounts.");
  if (
    !state.media ||
    !/^[\da-f-]{36}$/i.test(state.media.id) ||
    typeof state.media.title !== "string" ||
    !state.media.title ||
    !["VIDEO", "AUDIO"].includes(state.media.type) ||
    !Number.isFinite(state.media.durationMs) ||
    state.media.durationMs < 12_000
  )
    throw new Error("Staging requires a published playable media fixture of at least 12 seconds.");
  return { ...state, apiBase, webBase };
}
