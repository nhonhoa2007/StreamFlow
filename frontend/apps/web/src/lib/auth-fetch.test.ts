import { describe, expect, it, vi } from "vitest";
import { BrowserSession } from "./auth-fetch";

const origin = "https://streamflow.test";
const user = {
  id: "ec241db3-a497-4e6b-9b6f-b37956a96664",
  email: "user@example.test",
  role: "USER",
};
const authResponse = (accessToken: string) => Response.json({ accessToken, user });

describe("authenticated requests", () => {
  it("shares one refresh and sends each expired request once more with the new token", async () => {
    let refreshes = 0;
    const request = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/refresh")) return authResponse(++refreshes === 1 ? "old" : "new");
      return new Response(null, {
        status: new Headers(init?.headers).get("Authorization") === "Bearer new" ? 204 : 401,
      });
    });
    const session = new BrowserSession(request);
    await session.restore(origin);

    const paths = ["/v1/library/history", "/v1/playlists", "/v1/admin/media"];
    const results = await Promise.all(
      paths.map((path) => session.fetch(`${origin}${path}`, "old")),
    );
    expect(results.map((response) => response.status)).toEqual([204, 204, 204]);
    expect(refreshes).toBe(2);
    for (const path of paths) {
      expect(request.mock.calls.filter(([url]) => url === `${origin}${path}`)).toHaveLength(2);
    }
    expect(session.getSnapshot()?.accessToken).toBe("new");
  });

  it("clears the session when refresh is refused and returns the original 401", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(authResponse("old"))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    const session = new BrowserSession(request);
    await session.restore(origin);
    expect((await session.fetch(`${origin}/v1/auth/me`, "old")).status).toBe(401);
    expect(session.getSnapshot()).toBeNull();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("keeps the existing session on a temporary refresh network error", async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(authResponse("old"))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockRejectedValueOnce(new Error("offline"));
    const session = new BrowserSession(request);
    await session.restore(origin);
    expect((await session.fetch(`${origin}/v1/auth/me`, "old")).status).toBe(401);
    expect(session.getSnapshot()?.accessToken).toBe("old");
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("does not restore state or replay after logout during a refresh", async () => {
    let finishRefresh!: (response: Response) => void;
    let refreshStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(authResponse("old"))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishRefresh = resolve;
            refreshStarted();
          }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const session = new BrowserSession(request);
    await session.restore(origin);
    const pending = session.fetch(`${origin}/v1/auth/me`, "old");
    await started;
    const logout = session.logout(origin);
    finishRefresh(authResponse("new"));
    await logout;
    expect((await pending).status).toBe(401);
    expect(session.getSnapshot()).toBeNull();
    expect(request.mock.calls.filter(([url]) => url === `${origin}/v1/auth/me`)).toHaveLength(1);
  });

  it("serializes cookie rotation across two tabs using the same browser lock", async () => {
    let tail = Promise.resolve();
    const lock = <T>(_name: string, run: () => Promise<T>) => {
      const result = tail.then(run);
      tail = result.then(() => undefined);
      return result;
    };
    let active = 0;
    let rotations = 0;
    const request = vi.fn<typeof fetch>(async () => {
      active++;
      expect(active).toBe(1);
      await Promise.resolve();
      active--;
      return authResponse(`token-${++rotations}`);
    });
    const first = new BrowserSession(request, lock);
    const second = new BrowserSession(request, lock);
    await Promise.all([first.restore(origin), second.restore(origin)]);
    expect(first.getSnapshot()?.accessToken).toBe("token-1");
    expect(second.getSnapshot()?.accessToken).toBe("token-2");
  });
});
