import { describe, it, expect, mock, beforeEach } from "bun:test";

const queryMock = mock();

mock.module("../pool.js", () => ({
  pool: { query: queryMock },
}));

const { upsertChannelConfig } = await import("../channelConfig.js");
const { upsertServerConfig } = await import("../serverConfig.js");

beforeEach(() => {
  queryMock.mockReset();
  queryMock.mockResolvedValue({ rows: [{ forbidden_words: [] }] });
});

describe("config upserts", () => {
  it("includes channel settings in the INSERT so a first save is kept", async () => {
    await upsertChannelConfig("c1", "g1", { respondToAll: true, responseRate: 80 });
    const [sql, values] = queryMock.mock.calls[0];
    expect(sql).toContain("(channel_id, guild_id, respond_to_all, response_rate) VALUES ($1, $2, $3, $4)");
    expect(sql).toContain("respond_to_all = EXCLUDED.respond_to_all");
    expect(values).toEqual(["c1", "g1", true, 80]);
  });

  it("includes server settings in the INSERT so a first save is kept", async () => {
    await upsertServerConfig("g1", { serverPrompt: "hi" });
    const [sql, values] = queryMock.mock.calls[0];
    expect(sql).toContain("(guild_id, server_prompt) VALUES ($1, $2)");
    expect(values).toEqual(["g1", "hi"]);
  });
});
