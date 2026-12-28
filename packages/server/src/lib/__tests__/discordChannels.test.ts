import { describe, it, expect } from "bun:test";
import { listChannelsAndThreads, DiscordApiError } from "../discordChannels.js";

const channel = (id: string, type: number, parent_id: string | null = null, extra = {}) =>
  ({ id, name: `n${id}`, type, parent_id, ...extra });

function discord(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const get = async (path: string) => {
    calls.push(path);
    return path in routes ? Response.json(routes[path]) : Response.json({ message: "Missing Access" }, { status: 403 });
  };
  return { get, calls };
}

describe("listChannelsAndThreads", () => {
  it("lists channels, active threads and configured archived threads", async () => {
    const { get, calls } = discord({
      "/guilds/g/channels": [channel("cat", 4), channel("text", 0, "cat"), channel("voice", 2), channel("forum", 15)],
      "/guilds/g/threads/active": { threads: [channel("t1", 11, "text"), channel("post", 11, "forum")] },
      "/channels/old": channel("old", 11, "text", { guild_id: "g" }),
      "/channels/foreign": channel("foreign", 0, null, { guild_id: "other" }),
    });
    const result = await listChannelsAndThreads("g", ["text", "t1", "old", "foreign", "deleted"], get);
    expect(result.map((c) => c.id)).toEqual(["cat", "text", "forum", "t1", "post", "old"]);
    expect(result[5]).toEqual({ id: "old", name: "nold", type: 11, parent_id: "text" });
    expect(calls).not.toContain("/channels/t1");
  });

  it("still lists channels when threads can't be loaded", async () => {
    const { get } = discord({ "/guilds/g/channels": [channel("text", 0)] });
    expect(await listChannelsAndThreads("g", [], get)).toHaveLength(1);
  });

  it("reports a failure to load channels", async () => {
    const { get } = discord({});
    await expect(listChannelsAndThreads("g", [], get)).rejects.toThrow(new DiscordApiError("Discord API error (403): Missing Access"));
  });
});
