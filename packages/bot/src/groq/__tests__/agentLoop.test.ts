import { describe, it, expect } from "bun:test";
import { claimsCodeRan, MAX_STEPS, runAgentLoop, type AgentLoopDeps } from "../agentLoop.js";
import type { RawCallResult } from "../groqClient.js";
import type { ChatCompletionMessageParam } from "groq-sdk/resources/chat/completions";

const OPTS = { orchestratorModel: "scout", replyModel: "scout" };
const BASE: ChatCompletionMessageParam[] = [
  { role: "system", content: "You are Quinn." },
  { role: "user", content: "alice: hi quinn" },
];

let callId = 0;
function tc(name: string, args: object): RawCallResult["toolCalls"][number] {
  return { id: `call_${callId++}`, name, arguments: JSON.stringify(args) };
}
function usage(): RawCallResult["usage"] {
  return { model: "scout", promptTokens: 100, completionTokens: 20 };
}

/** Queue of scripted model turns; records every request it receives. */
function scriptedModel(turns: Partial<RawCallResult>[]) {
  const requests: { model: string; messages: ChatCompletionMessageParam[]; toolNames: string[]; toolChoice?: import("../agentLoop.js").LoopToolChoice }[] = [];
  let i = 0;
  const callModel: AgentLoopDeps["callModel"] = async (model, messages, tools, toolChoice) => {
    requests.push({ model, messages, toolNames: tools.map((t) => t.function.name), toolChoice });
    const turn = turns[Math.min(i, turns.length - 1)];
    i++;
    return { content: null, toolCalls: [], usage: usage(), ...turn };
  };
  return { callModel, requests };
}

describe("runAgentLoop — happy paths", () => {
  it("collects a reply and stops", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("reply", { content: "hey alice", thought: "greeting back", response_type: "reply" })] },
    ]);
    const result = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(result.actions.reply).toEqual({ content: "hey alice", thought: "greeting back", responseType: "reply" });
    expect(m.requests.length).toBe(1);
    expect(result.usages.length).toBe(1);
  });

  it("is silent when the model makes no tool calls", async () => {
    const m = scriptedModel([{ content: null, toolCalls: [] }]);
    const result = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(result.actions.reply).toBeUndefined();
    expect(m.requests.length).toBe(1);
  });

  it("discards bare text content (no tool calls) and stays silent", async () => {
    const m = scriptedModel([{ content: "hey alice!", toolCalls: [] }]);
    const result = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(result.actions.reply).toBeUndefined();
  });

  it("accumulates action tools alongside a reply in one batch", async () => {
    const m = scriptedModel([
      {
        toolCalls: [
          tc("remember", { scope: "user", content: ["alice likes jazz"] }),
          tc("remember", { scope: "self", content: ["I enjoy music talk"] }),
          tc("forget", { ids: [3] }),
          tc("update_memory", { id: 7, content: "alice plays bass" }),
          tc("react", { emoji: "🎷" }),
          tc("reply", { content: "nice", thought: "jazz chat", response_type: "reply" }),
        ],
      },
    ]);
    const { actions } = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(actions.rememberUser).toEqual(["alice likes jazz"]);
    expect(actions.rememberSelf).toEqual(["I enjoy music talk"]);
    expect(actions.forget).toEqual([3]);
    expect(actions.updateMemories).toEqual([{ id: 7, content: "alice plays bass" }]);
    expect(actions.react).toEqual({ emoji: "🎷" });
    expect(actions.reply?.content).toBe("nice");
  });

  it("memory-only turn stays silent but keeps the memories", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("remember", { scope: "user", content: ["bob is away this week"] })] },
      { toolCalls: [] },
    ]);
    const { actions } = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(actions.reply).toBeUndefined();
    expect(actions.rememberUser).toEqual(["bob is away this week"]);
  });

  it("omits run_code and web_search from the registry when deps are absent", async () => {
    const m = scriptedModel([{ toolCalls: [] }]);
    await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(m.requests[0].toolNames).not.toContain("run_code");
    expect(m.requests[0].toolNames).not.toContain("web_search");
    expect(m.requests[0].toolNames).toContain("reply");
  });
});

function fakeCodeResult(overrides: Partial<import("../../e2b/sandbox.js").CodeResult> = {}) {
  return { success: true, stdout: "42", stderr: "", durationMs: 500, ...overrides };
}

describe("runAgentLoop — tool execution", () => {
  it("executes run_code, feeds the result back, and returns e2b metrics", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("run_code", { language: "python", code: "print(6*7)" })] },
      { toolCalls: [tc("reply", { content: "it's 42", thought: "computed", response_type: "reply" })] },
    ]);
    const executed: string[] = [];
    const result = await runAgentLoop(BASE, OPTS, {
      callModel: m.callModel,
      executeCode: async (lang, code) => { executed.push(`${lang}:${code}`); return fakeCodeResult(); },
    });
    expect(executed).toEqual(["python:print(6*7)"]);
    expect(result.actions.reply?.content).toBe("it's 42");
    expect(result.e2bDurationMs).toBe(500);
    expect(result.e2bSuccess).toBe(true);
    // second request must contain the tool result
    const second = m.requests[1];
    const toolMsg = second.messages.find((msg) => msg.role === "tool");
    expect(toolMsg?.content as string).toContain("42");
  });

  it("executes web_search via the injected dep", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("web_search", { query: "bun 1.3 release date" })] },
      { toolCalls: [tc("reply", { content: "answer", thought: "searched", response_type: "reply" })] },
    ]);
    const queries: string[] = [];
    await runAgentLoop(BASE, OPTS, {
      callModel: m.callModel,
      webSearch: async (q) => { queries.push(q); return "Bun 1.3 shipped in ..."; },
    });
    expect(queries).toEqual(["bun 1.3 release date"]);
  });
});

describe("runAgentLoop — edge rules", () => {
  it("drops a reply batched with run_code and sends a status message", async () => {
    const m = scriptedModel([
      {
        toolCalls: [
          tc("run_code", { language: "python", code: "print(1)" }),
          tc("reply", { content: "premature", thought: "guessing", response_type: "reply" }),
        ],
      },
      { toolCalls: [tc("reply", { content: "informed", thought: "saw results", response_type: "reply" })] },
    ]);
    const statuses: string[] = [];
    const { actions } = await runAgentLoop(BASE, OPTS, {
      callModel: m.callModel,
      executeCode: async () => fakeCodeResult(),
      onStatus: (t) => statuses.push(t),
    });
    expect(actions.reply?.content).toBe("informed");
    expect(statuses.length).toBe(1);
  });

  it("feeds validation errors back and lets the model retry", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("run_code", { language: "cobol", code: "x" })] },
      { toolCalls: [tc("reply", { content: "recovered", thought: "fixed args", response_type: "reply" })] },
    ]);
    const { actions } = await runAgentLoop(BASE, OPTS, {
      callModel: m.callModel,
      executeCode: async () => fakeCodeResult(),
    });
    expect(actions.reply?.content).toBe("recovered");
    const second = m.requests[1];
    const toolMsg = second.messages.find((msg) => msg.role === "tool");
    expect(toolMsg?.content as string).toContain("Error");
  });

  it("forces a final reply/react-only call when MAX_STEPS is exhausted", async () => {
    const m = scriptedModel([
      // endless searching, then the forced call answers
      ...Array.from({ length: MAX_STEPS }, (_, i) => ({ toolCalls: [tc("web_search", { query: `q${i}` })] })),
      { toolCalls: [tc("reply", { content: "final answer", thought: "wrapped up", response_type: "reply" })] },
    ]);
    const { actions, usages } = await runAgentLoop(BASE, OPTS, {
      callModel: m.callModel,
      webSearch: async () => "result",
    });
    expect(actions.reply?.content).toBe("final answer");
    expect(usages.length).toBe(MAX_STEPS + 1); // loop calls + 1 forced
    const forced = m.requests[MAX_STEPS];
    expect(forced.toolChoice).toEqual({ type: "function", function: { name: "reply" } });
    expect(forced.toolNames).toEqual(["reply"]);
  });

  it("forces a reply when timeout is requested without one", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("timeout", { reason: "spamming slurs" })] },
      { toolCalls: [] }, // model goes quiet
      { toolCalls: [tc("reply", { content: "enough.", thought: "discipline", response_type: "reply" })] },
    ]);
    const { actions } = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(actions.timeout).toEqual({ reason: "spamming slurs" });
    expect(actions.reply?.content).toBe("enough.");
  });

  it("does NOT force a reply on a legitimate silent break", async () => {
    const m = scriptedModel([{ toolCalls: [] }]);
    const { actions, usages } = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(actions.reply).toBeUndefined();
    expect(usages.length).toBe(1); // no forced extra call
  });
});

const SPLIT_OPTS = { orchestratorModel: "gpt-oss", replyModel: "scout" };
const IMAGE_MESSAGES: ChatCompletionMessageParam[] = [
  { role: "system", content: "You are Quinn." },
  {
    role: "user",
    content: [
      { type: "text", text: "alice: look at my dog" },
      { type: "image_url", image_url: { url: "https://cdn.example/dog.png" } },
    ],
  },
];

describe("runAgentLoop — split mode", () => {
  it("orchestrator gets text-only view; reply model gets full images", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("request_reply", { response_type: "reply" })] },
      { toolCalls: [tc("reply", { content: "cute dog!", thought: "nice corgi", response_type: "reply" })] },
    ]);
    const { actions } = await runAgentLoop(IMAGE_MESSAGES, SPLIT_OPTS, { callModel: m.callModel });

    // turn 1: orchestrator, stripped view, request_reply variant
    expect(m.requests[0].model).toBe("gpt-oss");
    expect(m.requests[0].messages[1].content).toBe("alice: look at my dog\n[user posted an image]");
    expect(m.requests[0].toolNames).toContain("request_reply");
    expect(m.requests[0].toolNames).not.toContain("reply");

    // turn 2: reply model, full multimodal view, forced reply
    expect(m.requests[1].model).toBe("scout");
    expect(Array.isArray(m.requests[1].messages[1].content)).toBe(true);
    expect(m.requests[1].toolChoice).toEqual({ type: "function", function: { name: "reply" } });
    expect(m.requests[1].toolNames).toEqual(["reply"]);

    expect(actions.reply).toEqual({ content: "cute dog!", thought: "nice corgi", responseType: "reply" });
  });

  it("passes tool activity to the reply model", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("run_code", { language: "python", code: "print(2**10)" })] },
      { toolCalls: [tc("request_reply", { response_type: "standalone" })] },
      { toolCalls: [tc("reply", { content: "1024", thought: "ran it", response_type: "reply" })] },
    ]);
    const { actions } = await runAgentLoop(BASE, SPLIT_OPTS, {
      callModel: m.callModel,
      executeCode: async () => fakeCodeResult({ stdout: "1024" }),
    });
    const replyCall = m.requests[2];
    const activityMsg = replyCall.messages.find(
      (msg) => msg.role === "user" && typeof msg.content === "string" && msg.content.includes("1024"),
    );
    expect(activityMsg).toBeDefined();
    // request_reply's response_type wins over the reply tool's default
    expect(actions.reply?.responseType).toBe("standalone");
  });

  it("silent split turns never invoke the reply model", async () => {
    const m = scriptedModel([{ toolCalls: [] }]);
    const { usages } = await runAgentLoop(BASE, SPLIT_OPTS, { callModel: m.callModel });
    expect(usages.length).toBe(1);
    expect(m.requests.every((r) => r.model === "gpt-oss")).toBe(true);
  });

  it("equal model slots collapse to single-model flow (no stripping, direct reply tool)", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("reply", { content: "hi", thought: "t", response_type: "reply" })] },
    ]);
    await runAgentLoop(IMAGE_MESSAGES, OPTS, { callModel: m.callModel });
    expect(Array.isArray(m.requests[0].messages[1].content)).toBe(true); // images intact
    expect(m.requests[0].toolNames).toContain("reply");
  });
});

describe("runAgentLoop — unoffered tool rejection", () => {
  it("rejects a hallucinated reply in split mode and still routes through the reply model", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("reply", { content: "orchestrator prose", thought: "t", response_type: "reply" })] },
      { toolCalls: [tc("request_reply", { response_type: "reply" })] },
      { toolCalls: [tc("reply", { content: "reply-model prose", thought: "t", response_type: "reply" })] },
    ]);
    const { actions } = await runAgentLoop(BASE, SPLIT_OPTS, { callModel: m.callModel });
    expect(actions.reply?.content).toBe("reply-model prose");
    // first turn got an error tool result back
    const second = m.requests[1];
    const toolMsg = second.messages.find((msg) => msg.role === "tool");
    expect(toolMsg?.content as string).toContain("not available");
  });

  it("rejects a hallucinated request_reply in single mode", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("request_reply", { response_type: "reply" })] },
      { toolCalls: [tc("reply", { content: "real reply", thought: "t", response_type: "reply" })] },
    ]);
    const { actions } = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(actions.reply?.content).toBe("real reply");
  });
});

describe("runAgentLoop — post-result reply enforcement", () => {
  it("uses tool_choice required on the call after a result-producing batch", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("run_code", { language: "python", code: "print(1)" })] },
      { toolCalls: [tc("reply", { content: "done", thought: "t", response_type: "reply" })] },
    ]);
    await runAgentLoop(BASE, OPTS, {
      callModel: m.callModel,
      executeCode: async () => fakeCodeResult(),
    });
    expect(m.requests[0].toolChoice).toBe("auto");
    expect(m.requests[1].toolChoice).toBe("required");
  });

  it("forces a reply when the model answers in prose after tool results", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("run_code", { language: "python", code: "print(6*7)" })] },
      { content: "The answer is 42.", toolCalls: [] },
      { toolCalls: [tc("reply", { content: "42!", thought: "computed it", response_type: "reply" })] },
    ]);
    const { actions, usages } = await runAgentLoop(BASE, OPTS, {
      callModel: m.callModel,
      executeCode: async () => fakeCodeResult({ stdout: "42" }),
    });
    expect(actions.reply?.content).toBe("42!");
    expect(usages.length).toBe(3);
    expect(m.requests[2].toolChoice).toEqual({ type: "function", function: { name: "reply" } });
  });

  it("still allows silence when prose arrives with no prior tool activity", async () => {
    const m = scriptedModel([{ content: "just rambling", toolCalls: [] }]);
    const { actions, usages } = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(actions.reply).toBeUndefined();
    expect(usages.length).toBe(1);
  });
});

function toolUseFailedError(text: string) {
  const e = new Error("400 tool_use_failed") as Error & { status: number; error: object };
  e.status = 400;
  e.error = { error: { code: "tool_use_failed", failed_generation: text } };
  return e;
}

describe("runAgentLoop — tool_use_failed salvage", () => {
  it("salvages failed_generation as the reply when the post-result call 400s", async () => {
    let call = 0;
    const callModel: AgentLoopDeps["callModel"] = async () => {
      call++;
      if (call === 1) {
        return { content: null, toolCalls: [tc("run_code", { language: "python", code: "import math; print(math.sqrt(4))" })], usage: usage() };
      }
      throw toolUseFailedError("The square root of 4 is 2.0");
    };
    const { actions } = await runAgentLoop(BASE, OPTS, {
      callModel,
      executeCode: async () => fakeCodeResult({ stdout: "2.0" }),
    });
    expect(actions.reply?.content).toBe("The square root of 4 is 2.0");
    expect(actions.reply?.thought).toBeTruthy();
  });

  it("salvages failed_generation when the forced-reply call 400s", async () => {
    let call = 0;
    const callModel: AgentLoopDeps["callModel"] = async () => {
      call++;
      // result turns exhaust the loop, then the forced call 400s
      if (call <= MAX_STEPS) {
        return { content: null, toolCalls: [tc("web_search", { query: `q${call}` })], usage: usage() };
      }
      throw toolUseFailedError("Here is what I found.");
    };
    const { actions } = await runAgentLoop(BASE, OPTS, {
      callModel,
      webSearch: async () => "result",
    });
    expect(actions.reply?.content).toBe("Here is what I found.");
  });

  it("rethrows non-salvageable errors", async () => {
    const callModel: AgentLoopDeps["callModel"] = async () => {
      throw new Error("network down");
    };
    await expect(runAgentLoop(BASE, OPTS, { callModel })).rejects.toThrow("network down");
  });
});

describe("runAgentLoop — split mode action consistency", () => {
  it("briefs the reply model on actions the orchestrator already took", async () => {
    const m = scriptedModel([
      {
        toolCalls: [
          tc("remember", { scope: "self", content: ["My favorite Powerade flavor is Tropical Punch."] }),
          tc("request_reply", { response_type: "reply" }),
        ],
      },
      { toolCalls: [tc("reply", { content: "Tropical Punch, obviously.", thought: "consistent", response_type: "reply" })] },
    ]);
    const { actions } = await runAgentLoop(BASE, SPLIT_OPTS, { callModel: m.callModel });

    const replyCall = m.requests[1];
    const briefing = replyCall.messages.find(
      (msg) => msg.role === "user" && typeof msg.content === "string" && msg.content.includes("Tropical Punch"),
    );
    expect(briefing).toBeDefined();
    expect((briefing as any).content).toContain("consistent with them");
    expect(actions.reply?.content).toBe("Tropical Punch, obviously.");
  });
});

describe("runAgentLoop — rejected raw tool calls", () => {
  const RAW_TIMEOUT = '{"name": "timeout", "arguments": {\n  "user_id": "1",\n  "reason": "Abusive behavior"\n}}';

  /** First call requests a timeout, second goes quiet, later calls are the forced replies. */
  function timeoutThen(...forced: (() => RawCallResult)[]) {
    let call = 0;
    const callModel: AgentLoopDeps["callModel"] = async () => {
      call++;
      if (call === 1) return { content: null, toolCalls: [tc("timeout", { reason: "abuse" })], usage: usage() };
      if (call === 2) return { content: null, toolCalls: [], usage: usage() };
      return forced[call - 3]();
    };
    return { callModel, calls: () => call };
  }
  const reject = (text: string) => (): RawCallResult => { throw toolUseFailedError(text); };

  it("never posts the JSON, and retries the forced reply", async () => {
    const m = timeoutThen(reject(RAW_TIMEOUT), () => ({
      content: null,
      toolCalls: [tc("reply", { content: "Knock it off.", thought: "t", response_type: "reply" })],
      usage: usage(),
    }));
    const result = await runAgentLoop(
      [{ role: "user", content: "hi" }], { orchestratorModel: "m", replyModel: "m" }, { callModel: m.callModel },
    );
    expect(result.actions.reply?.content).toBe("Knock it off.");
  });

  it("stays silent after two raw tool calls", async () => {
    const m = timeoutThen(reject(RAW_TIMEOUT), reject(RAW_TIMEOUT));
    const result = await runAgentLoop(
      [{ role: "user", content: "hi" }], { orchestratorModel: "m", replyModel: "m" }, { callModel: m.callModel },
    );
    expect(result.actions.reply).toBeUndefined();
    expect(m.calls()).toBe(4);
  });

  it("unwraps a raw reply call instead of posting its JSON", async () => {
    const m = timeoutThen(reject('{"name": "reply", "arguments": {"content": "Stop that.", "thought": "t"}}'));
    const result = await runAgentLoop(
      [{ role: "user", content: "hi" }], { orchestratorModel: "m", replyModel: "m" }, { callModel: m.callModel },
    );
    expect(result.actions.reply?.content).toBe("Stop that.");
  });
});

describe("runAgentLoop — stay_silent", () => {
  it("ends the turn after one call and keeps the thought", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("stay_silent", { thought: "They're chatting with each other." }), tc("react", { emoji: "👀" })] },
    ]);
    const result = await runAgentLoop(
      [{ role: "user", content: "hi" }], { orchestratorModel: "m", replyModel: "m" }, { callModel: m.callModel },
    );
    expect(m.requests.length).toBe(1);
    expect(result.actions.reply).toBeUndefined();
    expect(result.actions.silence?.thought).toBe("They're chatting with each other.");
    expect(result.actions.react?.emoji).toBe("👀");
  });
});

describe("runAgentLoop — web search", () => {
  it.each([[true, "fetch the live page with run_code"], [false, "may be out of date"]])(
    "warns that results can be old (run_code available: %p)",
    async (canRunCode, expected) => {
      const m = scriptedModel([
        { toolCalls: [tc("web_search", { query: "latest xkcd" })] },
        { toolCalls: [tc("reply", { content: "3326", thought: "found", response_type: "reply" })] },
      ]);
      await runAgentLoop(BASE, OPTS, {
        callModel: m.callModel,
        webSearch: async () => "Latest: 3326",
        executeCode: canRunCode ? async () => fakeCodeResult() : undefined,
      });
      const toolMsg = m.requests[1].messages.find((msg) => msg.role === "tool");
      expect(toolMsg?.content as string).toContain("Latest: 3326");
      expect(toolMsg?.content as string).toContain(expected);
    },
  );

  it("still replies, and tells the model there are no results", async () => {
    const m = scriptedModel([
      { toolCalls: [tc("web_search", { query: "xkcd" })] },
      { toolCalls: [tc("reply", { content: "search is down", thought: "oh well", response_type: "reply" })] },
    ]);
    const result = await runAgentLoop(BASE, OPTS, {
      callModel: m.callModel,
      webSearch: async () => { throw new Error("404 model_not_found"); },
    });
    expect(result.actions.reply?.content).toBe("search is down");
    const toolMsg = m.requests[1].messages.find((msg) => msg.role === "tool");
    expect(toolMsg?.content as string).toContain("NO results");
  });
});

describe("runAgentLoop — claims about code that never ran", () => {
  const code = "```python\nprint(6*7)\n```";
  const fake = tc("reply", { content: `Here you go:\n${code}\nRunning it gives:\n\`41\``, thought: "easy", response_type: "reply" });
  const real = tc("reply", { content: `${code}\nRunning it gives 42`, thought: "ran it", response_type: "reply" });

  it("sends the reply back so the code gets run", async () => {
    const m = scriptedModel([
      { toolCalls: [fake] },
      { toolCalls: [tc("run_code", { language: "python", code: "print(6*7)" })] },
      { toolCalls: [real] },
    ]);
    const result = await runAgentLoop(BASE, OPTS, { callModel: m.callModel, executeCode: async () => fakeCodeResult() });
    expect(result.actions.reply?.content).toContain("gives 42");
    expect(m.requests).toHaveLength(3);
    expect(m.requests[1].toolChoice).toBe("required");
    const toolMsg = m.requests[1].messages.find((msg) => msg.role === "tool");
    expect(toolMsg?.content as string).toContain("call run_code");
  });

  it("only sends it back once, and doesn't suggest run_code when it's unavailable", async () => {
    const m = scriptedModel([{ toolCalls: [fake] }]);
    const result = await runAgentLoop(BASE, OPTS, { callModel: m.callModel });
    expect(result.actions.reply?.content).toContain("Running it gives");
    expect(m.requests).toHaveLength(2);
    const toolMsg = m.requests[1].messages.find((msg) => msg.role === "tool");
    expect(toolMsg?.content as string).not.toContain("call run_code");
  });

  it.each([
    [`${code}\nRunning it gives the 25 primes:`, true],
    [`${code}\nResult (truncated):\n- 1229`, true],
    [`Here's the script plus the result for N = 100:\n${code}`, true],
    [`Here's a script:\n${code}\nHave fun!`, false],
    ["```python\nprint(result)\n```", false],
    ["I went running and the results were bad", false],
  ])("%j → %p", (content, expected) => {
    expect(claimsCodeRan(content)).toBe(expected);
  });
});

describe("runAgentLoop — recovering from refused calls", () => {
  const RAW_CODE = '{"name": "run_code", "arguments": {"code": "print(1)"}}';

  it("asks again when Groq refuses the very first call", async () => {
    let call = 0;
    let notice = "";
    const callModel: AgentLoopDeps["callModel"] = async (_model, messages) => {
      if (++call === 1) throw toolUseFailedError(RAW_CODE);
      notice = messages.at(-1)!.content as string;
      return { content: null, toolCalls: [tc("reply", { content: "ok", thought: "t" })], usage: usage() };
    };
    const { actions } = await runAgentLoop(BASE, OPTS, { callModel, executeCode: async () => fakeCodeResult({}) });
    expect(actions.reply?.content).toBe("ok");
    expect(notice).toContain("refused and did NOT run");
  });

  it("apologizes instead of going silent when no reply can be forced", async () => {
    let call = 0;
    const callModel: AgentLoopDeps["callModel"] = async () => {
      if (++call > MAX_STEPS) throw toolUseFailedError(RAW_CODE);
      return { content: null, toolCalls: [tc("web_search", { query: `q${call}` })], usage: usage() };
    };
    const { actions } = await runAgentLoop(BASE, OPTS, { callModel, webSearch: async () => "result" });
    expect(actions.reply?.content).toContain("Mind asking again?");
    expect(call).toBe(MAX_STEPS + 2);
  });
});
