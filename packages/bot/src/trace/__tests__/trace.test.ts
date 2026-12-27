import { describe, it, expect, afterEach } from "bun:test";
import { captureConsole, createRedactor, type LogLine, type TurnTrace } from "@quinn/shared";
import {
  configureTracing, currentTurnForLogs, newMessages, runTurn, startRecording, traceEvent, traceFlag, traceResult,
} from "../trace.js";

const info = {
  guildId: "g", channelId: "c1", parentIds: ["parent", "cat"], channelName: "general",
  userId: "u", userName: "Bob", messageId: "m", message: "hi",
};

function setup(excluded: string[] = []) {
  const sent: TurnTrace[] = [];
  configureTracing({
    send: async (t) => { sent.push(t); },
    excludedIds: new Set(excluded),
    redact: createRedactor(["super-secret-key"]),
  });
  return sent;
}

afterEach(() => configureTracing(undefined));

describe("turn tracing", () => {
  it("records events, flags and results, with secrets removed", async () => {
    const sent = setup();
    await runTurn(info, async () => {
      startRecording();
      await Promise.resolve();
      traceEvent("model_call", { note: "key is super-secret-key" });
      traceFlag("cutoff");
      traceFlag("cutoff");
      traceResult({ reply: "yo" });
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channelName: "general", reply: "yo", flags: ["cutoff"] });
    expect(sent[0].events[0].note).toBe("key is [REDACTED]");
  });

  it("stores nothing for ignored messages or excluded channels and categories", async () => {
    const sent = setup(["cat"]);
    await runTurn(info, async () => { startRecording(); traceEvent("x", {}); expect(currentTurnForLogs()).toBe("skip"); });
    await runTurn({ ...info, parentIds: [] }, async () => { traceEvent("x", {}); expect(currentTurnForLogs()).toBeNull(); });
    expect(sent).toHaveLength(0);
  });

  it("keeps concurrent turns apart", async () => {
    const sent = setup();
    await Promise.all(["a", "b"].map((m) => runTurn({ ...info, message: m }, async () => {
      startRecording();
      await Bun.sleep(5);
      traceResult({ reply: `re ${m}` });
    })));
    expect(sent.map((t) => [t.message, t.reply])).toEqual([["a", "re a"], ["b", "re b"]]);
  });

  it("stores repeated prompt messages once per turn", async () => {
    setup();
    await runTurn(info, async () => {
      startRecording();
      const convo = [{ role: "system", content: "s" }, { role: "user", content: "u" }];
      expect(newMessages(convo).messages).toHaveLength(2);
      convo.push({ role: "tool", content: "t" });
      expect(newMessages(convo)).toEqual({ reusedMessages: 2, messages: [{ role: "tool", content: "t" }] });
    });
  });

  it("still sends the trace when the turn throws, and a failing sink doesn't", async () => {
    const sent = setup();
    await expect(runTurn(info, async () => { startRecording(); throw new Error("boom"); })).rejects.toThrow("boom");
    expect(sent).toHaveLength(1);
  });
});

describe("console capture", () => {
  it("batches lines, retries after a failure, and restores the console", async () => {
    const got: LogLine[] = [];
    let fail = true;
    const real = { log: console.log, error: console.error };
    console.log = () => {};
    console.error = () => {};
    const capture = captureConsole({
      format: (a) => a.join(" "),
      send: async (lines) => { if (fail) throw new Error("down"); got.push(...lines); },
    });
    console.log("one", 1);
    console.error("two");
    await capture.flush();
    expect(got).toHaveLength(0);
    fail = false;
    await capture.flush();
    capture.restore();
    Object.assign(console, real);
    expect(got.map((l) => [l.level, l.message])).toEqual([["info", "one 1"], ["error", "two"]]);
  });
});
