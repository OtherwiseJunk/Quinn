import { describe, it, expect, mock, afterEach } from "bun:test";

// Mock config before importing the middleware
mock.module("../../config.js", () => ({
  env: { botOwnerId: "owner-123" },
}));

const { requireGuildAccess } = await import("../requireGuildAccess.js");

function fakeReq(user: any, params: Record<string, string> = {}, token?: string) {
  return { user, params, session: { discordAccessToken: token } } as any;
}

function fakeRes() {
  const res: any = {};
  res.status = mock((_code: number) => res);
  res.json = mock((_body: any) => res);
  return res;
}

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubDiscord(status: number, guilds: object[] = []) {
  const fetchMock = mock(async () => new Response(JSON.stringify(guilds), { status }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

const admin = {
  discordUserId: "user-456",
  adminGuilds: [{ id: "g1", name: "Guild 1", icon: null }],
};

describe("requireGuildAccess", () => {
  it("calls next() for bot owner (bypass)", async () => {
    const next = mock();
    const req = fakeReq(
      { discordUserId: "owner-123", adminGuilds: [] },
      { guildId: "any-guild" }
    );
    await requireGuildAccess(req, fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("calls next() when Discord confirms Manage Server", async () => {
    stubDiscord(200, [{ id: "g1", owner: false, permissions: "32" }]);
    const next = mock();
    await requireGuildAccess(fakeReq(admin, { guildId: "g1" }, "t-ok"), fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("returns 403 when the user lost Manage Server since login", async () => {
    stubDiscord(200, [{ id: "g1", owner: false, permissions: "0" }]);
    const next = mock();
    const res = fakeRes();
    await requireGuildAccess(fakeReq(admin, { guildId: "g1" }, "t-demoted"), res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("returns 401 when the session has no token or Discord rejects it", async () => {
    stubDiscord(401);
    for (const token of [undefined, "t-revoked"]) {
      const next = mock();
      const res = fakeRes();
      await requireGuildAccess(fakeReq(admin, { guildId: "g1" }, token), res, next);
      expect(res.status).toHaveBeenCalledWith(401);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it("fails closed with 503 when Discord is down, then recovers", async () => {
    stubDiscord(500);
    const next = mock();
    const res = fakeRes();
    await requireGuildAccess(fakeReq(admin, { guildId: "g1" }, "t-flaky"), res, next);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();

    stubDiscord(200, [{ id: "g1", owner: true }]);
    await requireGuildAccess(fakeReq(admin, { guildId: "g1" }, "t-flaky"), fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("shares one Discord call between parallel requests", async () => {
    const fetchMock = stubDiscord(200, [{ id: "g1", owner: true }]);
    const next = mock();
    await Promise.all([1, 2, 3].map(() =>
      requireGuildAccess(fakeReq(admin, { guildId: "g1" }, "t-parallel"), fakeRes(), next)
    ));
    expect(next).toHaveBeenCalledTimes(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns 403 when guild not in adminGuilds", async () => {
    const next = mock();
    const res = fakeRes();
    const req = fakeReq(
      {
        discordUserId: "user-456",
        adminGuilds: [{ id: "g1", name: "Guild 1", icon: null }],
      },
      { guildId: "g2" }
    );
    await requireGuildAccess(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      error: "You do not have access to this guild",
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("returns 403 when guildId param is missing", async () => {
    const next = mock();
    const res = fakeRes();
    const req = fakeReq(
      { discordUserId: "user-456", adminGuilds: [] },
      {}
    );
    await requireGuildAccess(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });
});
