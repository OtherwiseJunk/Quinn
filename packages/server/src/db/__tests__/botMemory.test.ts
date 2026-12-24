import { describe, it, expect, mock, beforeEach } from "bun:test";

const queryMock = mock();
const releaseMock = mock();

mock.module("../pool.js", () => ({
  pool: { query: queryMock, connect: async () => ({ query: queryMock, release: releaseMock }) },
}));

const { addMemories, updateMemory, deleteMemories, consolidateMemories } = await import("../botMemory.js");

// Use a unique guildId per test to avoid cross-test cache collisions
// (the module's internal Cache persists between tests)
let testId = 0;
function uniqueGuild() {
  return `g-${++testId}`;
}

beforeEach(() => {
  queryMock.mockReset();
  releaseMock.mockReset();
});

// Helper: simulate getMemories returning existing memories
function mockExistingMemories(guildId: string, memories: string[]) {
  queryMock.mockResolvedValueOnce({
    rows: memories.map((content, i) => ({
      id: i + 1,
      guild_id: guildId,
      subject_user_id: "u1",
      content,
      created_at: new Date(),
      updated_at: new Date(),
    })),
  });
}

describe("addMemories", () => {
  it("inserts novel memories when no existing ones", async () => {
    const gid = uniqueGuild();
    mockExistingMemories(gid, []);
    queryMock.mockResolvedValueOnce({ rows: [] }); // INSERT

    await addMemories(gid, "u1", ["Likes cats", "Plays guitar"]);

    expect(queryMock).toHaveBeenCalledTimes(2);
    const insertCall = queryMock.mock.calls[1];
    expect(insertCall[1]).toEqual([gid, "u1", "Likes cats", gid, "u1", "Plays guitar"]);
  });

  it("skips exact duplicate after normalization", async () => {
    const gid = uniqueGuild();
    mockExistingMemories(gid, ["Likes cats"]);

    await addMemories(gid, "u1", ["likes cats"]);

    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("skips substring duplicate (new ⊂ existing)", async () => {
    const gid = uniqueGuild();
    mockExistingMemories(gid, ["They really like cats a lot"]);

    await addMemories(gid, "u1", ["like cats"]);

    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("skips substring duplicate (existing ⊂ new)", async () => {
    const gid = uniqueGuild();
    mockExistingMemories(gid, ["like cats"]);

    await addMemories(gid, "u1", ["They really like cats a lot"]);

    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("ignores punctuation and case during comparison", async () => {
    const gid = uniqueGuild();
    mockExistingMemories(gid, ["Likes cats!"]);

    await addMemories(gid, "u1", ["LIKES CATS"]);

    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("skips empty strings after normalization", async () => {
    const gid = uniqueGuild();
    mockExistingMemories(gid, []);

    await addMemories(gid, "u1", ["", "  ", "!!!"]);

    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("deduplicates within the same batch", async () => {
    const gid = uniqueGuild();
    mockExistingMemories(gid, []);
    queryMock.mockResolvedValueOnce({ rows: [] }); // INSERT

    await addMemories(gid, "u1", ["Likes cats", "likes cats", "LIKES CATS"]);

    expect(queryMock).toHaveBeenCalledTimes(2);
    const insertCall = queryMock.mock.calls[1];
    expect(insertCall[1]).toEqual([gid, "u1", "Likes cats"]);
  });

  it("inserts only the novel subset when some are dupes", async () => {
    const gid = uniqueGuild();
    mockExistingMemories(gid, ["Likes cats"]);
    queryMock.mockResolvedValueOnce({ rows: [] }); // INSERT

    await addMemories(gid, "u1", ["likes cats", "Plays guitar", "Hates rain"]);

    expect(queryMock).toHaveBeenCalledTimes(2);
    const insertCall = queryMock.mock.calls[1];
    expect(insertCall[1]).toEqual([
      gid, "u1", "Plays guitar",
      gid, "u1", "Hates rain",
    ]);
  });
});

describe("updateMemory", () => {
  it("updates by id within the guild", async () => {
    queryMock.mockResolvedValueOnce({ rows: [] });

    await updateMemory("g1", 42, "Updated content");

    expect(queryMock).toHaveBeenCalledTimes(1);
    const call = queryMock.mock.calls[0];
    expect(call[0]).toContain("UPDATE bot_memory");
    expect(call[1]).toEqual([42, "Updated content", "g1"]);
    expect(call[0]).toContain("guild_id = $3");
  });
});

describe("deleteMemories", () => {
  it("deletes only within the guild", async () => {
    queryMock.mockResolvedValueOnce({ rows: [] });
    await deleteMemories("g1", [1, 2]);
    const call = queryMock.mock.calls[0];
    expect(call[0]).toContain("guild_id = $2");
    expect(call[1]).toEqual([[1, 2], "g1"]);
  });
});

describe("consolidateMemories", () => {
  it("deletes and inserts in one transaction, without the duplicate filter", async () => {
    queryMock.mockResolvedValue({ rows: [] });
    await consolidateMemories("g1", [1, 2], [
      { content: "Likes cats", subjectUserId: "u1" },
      { content: "likes cats", subjectUserId: "u1" },
    ]);
    const sql = queryMock.mock.calls.map((c) => (c[0] as string).split(" ")[0]);
    expect(sql).toEqual(["BEGIN", "DELETE", "INSERT", "INSERT", "COMMIT"]);
    expect(queryMock.mock.calls[1][1]).toEqual([[1, 2], "g1"]);
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });

  it("rolls back and releases the client when an insert fails", async () => {
    queryMock.mockImplementation(async (sql: string) => {
      if (sql.startsWith("INSERT")) throw new Error("boom");
      return { rows: [] };
    });
    await expect(
      consolidateMemories("g1", [1], [{ content: "x", subjectUserId: null }])
    ).rejects.toThrow("boom");
    const sql = queryMock.mock.calls.map((c) => c[0] as string);
    expect(sql.at(-1)).toBe("ROLLBACK");
    expect(sql).not.toContain("COMMIT");
    expect(releaseMock).toHaveBeenCalledTimes(1);
  });
});
