import { type AuthResponse, AuthResponseSchema } from "@streamflow/contracts";

type CookieLock = <T>(name: string, operation: () => Promise<T>) => Promise<T>;

const browserCookieLock: CookieLock = async (name, operation) => {
  const locks = globalThis.navigator?.locks;
  return locks ? locks.request(name, operation) : operation();
};

function originOf(url: string): string {
  return new URL(url, globalThis.location?.href).origin;
}

export class BrowserSession {
  private auth: AuthResponse | null = null;
  private baseUrl: string | undefined;
  private generation = 0;
  private readonly tokenGenerations = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private refreshTask: { generation: number; promise: Promise<boolean> } | undefined;
  private cookieOperations = Promise.resolve();

  constructor(
    private readonly request: typeof fetch = (...args) => fetch(...args),
    private readonly lock: CookieLock = browserCookieLock,
  ) {}

  getSnapshot = () => this.auth;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private setAuth(auth: AuthResponse | null) {
    this.auth = auth;
    if (auth) this.tokenGenerations.set(auth.accessToken, this.generation);
    for (const listener of this.listeners) listener();
  }

  clear() {
    this.generation++;
    this.setAuth(null);
  }

  private withCookieLock<T>(baseUrl: string, operation: () => Promise<T>): Promise<T> {
    const result = this.cookieOperations.then(() =>
      this.lock(`streamflow-auth:${originOf(baseUrl)}`, operation),
    );
    this.cookieOperations = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  restore(baseUrl: string) {
    return this.refresh(baseUrl, this.generation);
  }

  private refresh(baseUrl: string, generation: number): Promise<boolean> {
    if (this.refreshTask?.generation === generation) return this.refreshTask.promise;

    const promise = this.withCookieLock(baseUrl, async () => {
      if (generation !== this.generation) return false;
      const response = await this.request(`${baseUrl}/v1/auth/refresh`, {
        method: "POST",
        credentials: "include",
      });
      if (response.status === 401 && generation === this.generation && this.auth) this.clear();
      if (!response.ok) return false;
      const parsed = AuthResponseSchema.safeParse(await response.json());
      if (!parsed.success || generation !== this.generation) return false;
      if (this.auth && this.auth.user.id !== parsed.data.user.id) this.generation++;
      this.baseUrl = baseUrl;
      this.setAuth(parsed.data);
      return true;
    })
      .catch(() => {
        // A connection failure leaves the current session eligible for another attempt.
        return false;
      })
      .finally(() => {
        if (this.refreshTask?.promise === promise) this.refreshTask = undefined;
      });
    this.refreshTask = { generation, promise };
    return promise;
  }

  async authenticate(
    baseUrl: string,
    action: "login" | "register",
    email: string,
    password: string,
  ) {
    const generation = this.generation;
    return this.withCookieLock(baseUrl, async () => {
      if (generation !== this.generation) return { success: false };
      const response = await this.request(`${baseUrl}/v1/auth/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, password }),
      });
      const data = await response.json();
      if (!response.ok) {
        return {
          success: false,
          error: data.message || (action === "login" ? "Login failed" : "Registration failed"),
        };
      }
      const auth = AuthResponseSchema.parse(data);
      if (generation !== this.generation) return { success: false };
      this.baseUrl = baseUrl;
      this.generation++;
      this.setAuth(auth);
      return { success: true };
    }).catch(() => ({ success: false, error: "Network error. Please try again." }));
  }

  logout(baseUrl: string) {
    this.clear();
    return this.withCookieLock(baseUrl, async () => {
      await this.request(`${baseUrl}/v1/auth/logout`, { method: "POST", credentials: "include" });
    }).catch(() => {});
  }

  async fetch(url: string, suppliedToken: string, init?: RequestInit): Promise<Response> {
    const send = (token: string) => {
      const headers = new Headers(init?.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return this.request(url, { ...init, headers });
    };
    const generation = this.tokenGenerations.get(suppliedToken);
    const baseUrl = this.baseUrl;
    if (generation === undefined || !baseUrl || originOf(url) !== originOf(baseUrl)) {
      return send(suppliedToken);
    }
    if (generation !== this.generation || !this.auth) return new Response(null, { status: 401 });

    const attemptedToken = this.auth.accessToken;
    const response = await send(attemptedToken);
    if (generation !== this.generation) return new Response(null, { status: 401 });
    if (response.status !== 401 || init?.signal?.aborted) return response;
    const renewed =
      attemptedToken !== this.auth?.accessToken || (await this.refresh(baseUrl, generation));
    if (!renewed || generation !== this.generation || !this.auth || init?.signal?.aborted)
      return response;
    const replay = await send(this.auth.accessToken);
    return generation === this.generation ? replay : new Response(null, { status: 401 });
  }
}

export const browserSession = new BrowserSession();

export function authenticatedFetch(url: string, token: string, init?: RequestInit) {
  return browserSession.fetch(url, token, init);
}
