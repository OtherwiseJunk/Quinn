import type { ChatCompletionMessageParam, ChatCompletionTool } from "groq-sdk/resources/chat/completions";
import type { ResolvedActions } from "@quinn/shared";
import { emptyActions } from "@quinn/shared";
import type { RawCallResult, GroqUsage } from "./groqClient.js";
import type { CodeResult } from "../e2b/sandbox.js";
import { formatCodeResult } from "../e2b/sandbox.js";
import { buildToolRegistry, validateToolCall, type ValidatedToolCall } from "./tools.js";
import { traceEvent, traceFlag } from "../trace/trace.js";
import { stripImages } from "./buildMessages.js";

export const MAX_STEPS = 6;

/** How often the model may redo a tool call that Groq refused. */
const MAX_REJECTED_CALLS = 2;

const FALLBACK_REPLY = "Sorry, I looked into it but couldn't put a proper answer together. Mind asking again?";

/**
 * Tool-decision calls run cool: temperament heat (0.7+) corrupts tool-call
 * JSON on small models. Prose-only calls (split reply) keep temperament.
 */
export const TOOL_CALL_MAX_TEMPERATURE = 0.4;

export type LoopToolChoice =
  | "auto"
  | "required"
  | { type: "function"; function: { name: string } };

export interface AgentLoopDeps {
  callModel: (
    model: string,
    messages: ChatCompletionMessageParam[],
    tools: ChatCompletionTool[],
    toolChoice?: LoopToolChoice,
    maxTemperature?: number,
  ) => Promise<RawCallResult>;
  executeCode?: (language: "python" | "javascript" | "bash", code: string) => Promise<CodeResult>;
  webSearch?: (query: string) => Promise<string>;
  onStatus?: (text: string) => void;
}

export interface AgentLoopOptions {
  orchestratorModel: string;
  replyModel: string;
}

export interface AgentLoopResult {
  actions: ResolvedActions;
  usages: GroqUsage[];
  e2bDurationMs?: number;
  e2bSuccess?: boolean;
}

const RESULT_TOOLS = new Set(["run_code", "web_search"]);

const CODE_BLOCK_RE = /```[\s\S]*?(?:```|$)/g;
const RUN_CLAIM_RE = /\b(?:ran|running|executed|executing|outputs?|results?|yields)\b/i;

/**
 * Whether a reply shows code and talks about its output. The model does this without
 * running anything, even when told not to, and the code it shows can be broken.
 * Too eager on purpose: a false alarm only costs one extra model call.
 */
export function claimsCodeRan(content: string): boolean {
  const prose = content.replace(CODE_BLOCK_RE, "");
  return prose !== content && RUN_CLAIM_RE.test(prose);
}
const REPLY_TOOLS = new Set(["reply", "request_reply"]);

/**
 * Groq rejects a generation with 400 tool_use_failed when the model answers
 * in prose under tool_choice "required" — the prose lands in failed_generation.
 */
function extractFailedGeneration(err: unknown): string | undefined {
  const e = err as { error?: { error?: { code?: string; failed_generation?: string } } };
  const inner = e?.error?.error;
  if (inner?.code === "tool_use_failed" && typeof inner.failed_generation === "string" && inner.failed_generation.trim() !== "") {
    return inner.failed_generation;
  }
  return undefined;
}

/** Groq's explanation of why it refused a tool call, e.g. a missing argument. */
function rejectionReason(err: unknown): string {
  const e = err as { error?: { error?: { message?: string } } };
  return e?.error?.error?.message ?? "invalid tool call";
}

type Salvage =
  | { kind: "reply"; content: string; thought: string }
  | { kind: "tool_call" }; // a raw tool call other than reply: must never be shown to users

/** Recover a reply from a rejected generation. It may be prose, or the JSON of a tool call. */
function salvageReply(err: unknown, proseThought: string): Salvage | undefined {
  const text = extractFailedGeneration(err);
  if (text === undefined) return undefined;
  if (!/"name"\s*:\s*"\w+"/.test(text) || !/"(arguments|parameters)"\s*:/.test(text)) {
    return { kind: "reply", content: text, thought: proseThought };
  }
  try {
    const call = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
      name?: string; arguments?: unknown; parameters?: unknown;
    };
    const args = call.arguments ?? call.parameters;
    const validated = validateToolCall(call.name ?? "", typeof args === "string" ? args : JSON.stringify(args));
    if (validated.ok && validated.call.name === "reply") {
      return { kind: "reply", content: validated.call.args.content, thought: validated.call.args.thought };
    }
  } catch {
    // malformed JSON: still a tool call, still not for users
  }
  return { kind: "tool_call" };
}

function applyActionTool(call: ValidatedToolCall, actions: ResolvedActions): string {
  switch (call.name) {
    case "reply":
      actions.reply = {
        content: call.args.content,
        thought: call.args.thought,
        responseType: call.args.response_type,
      };
      return "Reply recorded.";
    case "stay_silent":
      actions.silence = { thought: call.args.thought };
      return "Staying silent.";
    case "react":
      actions.react = { emoji: call.args.emoji };
      return "Reaction recorded.";
    case "remember":
      if (call.args.scope === "self") actions.rememberSelf.push(...call.args.content);
      else actions.rememberUser.push(...call.args.content);
      return "Memories saved.";
    case "forget":
      actions.forget.push(...call.args.ids);
      return "Memories deleted.";
    case "update_memory":
      actions.updateMemories.push({ id: call.args.id, content: call.args.content });
      return "Memory updated.";
    case "timeout":
      actions.timeout = { reason: call.args.reason };
      return "Discipline requested.";
    case "schedule_message":
      actions.scheduledMessages.push({ timestamp: call.args.timestamp, content: call.args.content });
      return "Message scheduled.";
    default:
      return "Recorded.";
  }
}

export async function runAgentLoop(
  messages: ChatCompletionMessageParam[],
  opts: AgentLoopOptions,
  deps: AgentLoopDeps,
): Promise<AgentLoopResult> {
  const splitMode = opts.orchestratorModel !== opts.replyModel;
  const tools = buildToolRegistry({
    codeExecutionEnabled: Boolean(deps.executeCode),
    webSearchEnabled: Boolean(deps.webSearch),
    splitMode,
  });
  const offeredTools = new Set(tools.map((t) => t.function.name));

  const convo: ChatCompletionMessageParam[] = splitMode ? stripImages(messages) : [...messages];
  const actions = emptyActions();
  const usages: GroqUsage[] = [];
  const toolActivity: string[] = [];
  let replyRequested: { responseType: "reply" | "standalone" } | undefined;
  let e2bDurationMs: number | undefined;
  let e2bSuccess: boolean | undefined;
  let statusSent = false;
  let claimRejected = false;
  let rejectedCalls = 0;
  let exhausted = true;
  let lastBatchProducedResults = false;

  for (let step = 0; step < MAX_STEPS; step++) {
    // After a result-producing batch the model must act on the results —
    // scout otherwise answers in bare prose, which we would have to discard.
    const toolChoice = lastBatchProducedResults ? "required" : "auto";
    let r: RawCallResult;
    try {
      r = await deps.callModel(opts.orchestratorModel, convo, tools, toolChoice, TOOL_CALL_MAX_TEMPERATURE);
    } catch (err) {
      const salvaged = salvageReply(err, "(recovered: model answered in prose after tool results)");
      if (salvaged?.kind === "tool_call" && rejectedCalls < MAX_REJECTED_CALLS) {
        rejectedCalls++;
        const reason = rejectionReason(err);
        console.warn(`[Quinn] agentLoop step ${step}: tool call refused, asking for another: ${reason}`);
        convo.push({
          role: "user",
          content: `[Automatic notice, not from a user: your last tool call was refused and did NOT run. ${reason}. Try again with every required argument.]`,
        });
        continue;
      }
      if (salvaged && toolActivity.length > 0 && actions.reply === undefined) {
        if (salvaged.kind === "tool_call") {
          console.warn("[Quinn] agentLoop: tool_use_failed on a raw tool call — forcing reply");
          break; // exhausted stays true
        }
        console.warn(`[Quinn] agentLoop: tool_use_failed — salvaging answer as reply:\n${salvaged.content}`);
        actions.reply = { content: salvaged.content, thought: salvaged.thought, responseType: "reply" };
        exhausted = false;
        break;
      }
      throw err;
    }
    usages.push(r.usage);
    console.log(
      `[Quinn] agentLoop step ${step}: tools=[${r.toolCalls.map((tc) => tc.name).join(", ")}]` +
      (r.content ? ` text=${JSON.stringify(r.content.slice(0, 120))}` : "")
    );

    if (r.toolCalls.length === 0) {
      if (r.content && toolActivity.length > 0) {
        // Model answered in prose after gathering tool results: the answer
        // exists but not as a reply call. Fall through to the forced-reply
        // path (exhausted stays true) instead of eating the answer.
        console.warn(`[Quinn] agentLoop: prose answer after tool results (${r.content.length} chars) — forcing reply`);
      } else {
        if (r.content) {
          console.log(`[Quinn] agentLoop: discarded bare text (${r.content.length} chars)`);
          console.log(r);
        }
        exhausted = false;
      }
      break;
    }

    convo.push({
      role: "assistant",
      content: r.content ?? "",
      tool_calls: r.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function" as const,
        function: { name: tc.name, arguments: tc.arguments },
      })),
    });

    const batchHasResultTool = r.toolCalls.some((tc) => RESULT_TOOLS.has(tc.name));
    let batchProducedResults = false;

    for (const rawCall of r.toolCalls) {
      const pushResult = (content: string) =>
        convo.push({ role: "tool", tool_call_id: rawCall.id, content });

      if (!offeredTools.has(rawCall.name)) {
        traceFlag("invalid_tool_call");
        console.warn(`[Quinn] agentLoop: tool '${rawCall.name}' was not offered in this request`);
        pushResult(`Error: tool '${rawCall.name}' is not available. Use one of the offered tools.`);
        continue;
      }

      const validated = validateToolCall(rawCall.name, rawCall.arguments);
      if (!validated.ok) {
        traceFlag("invalid_tool_call");
        console.warn(`[Quinn] agentLoop: invalid ${rawCall.name} call: ${validated.error}`);
        pushResult(`Error: ${validated.error}. Fix the arguments and try again.`);
        continue;
      }
      const call = validated.call;
      console.log(`[Quinn] agentLoop step ${step}: ${call.name} args=${rawCall.arguments.slice(0, 400)}`);

      // Rule: reply may not land in the same batch as a result-producing tool.
      if (REPLY_TOOLS.has(call.name) && batchHasResultTool) {
        if (!statusSent && deps.onStatus) {
          deps.onStatus("*working on it…*");
          statusSent = true;
        }
        console.log(`[Quinn] agentLoop step ${step}: reply deferred (batched with a result tool)`);
        pushResult("Reply deferred: review the tool results first, then reply.");
        continue;
      }

      // Rule: no presenting output of code that never ran. Sent back once, then let through.
      if (call.name === "reply" && e2bDurationMs === undefined && !claimRejected && claimsCodeRan(call.args.content)) {
        claimRejected = true;
        traceFlag("unrun_code_claim");
        console.warn(`[Quinn] agentLoop step ${step}: reply sent back, it describes output of code that never ran`);
        pushResult(
          "Reply NOT sent: it shows code and describes its output, but you never ran it. " +
          (deps.executeCode
            ? "If the user asked you to run it, or you want to state its output, call run_code with exactly that code now, then reply with the real output. Otherwise "
            : "You can't run code right now, so ") +
          "reply again without stating or implying that you ran it."
        );
        batchProducedResults = true;
        continue;
      }

      if (call.name === "run_code" && deps.executeCode) {
        const codeResult = await deps.executeCode(call.args.language, call.args.code);
        traceEvent("run_code", { ...call.args, result: codeResult });
        if (!codeResult.success) traceFlag(codeResult.sandboxFailed ? "sandbox_failed" : "code_error");
        e2bDurationMs = (e2bDurationMs ?? 0) + codeResult.durationMs;
        e2bSuccess = codeResult.success && (e2bSuccess ?? true);
        console.log(
          `[Quinn] agentLoop: run_code ${call.args.language} ${codeResult.success ? "ok" : "FAILED"} (${codeResult.durationMs}ms)\n` +
          `--- code ---\n${call.args.code}\n` +
          `--- stdout ---\n${codeResult.stdout || "(empty)"}` +
          (codeResult.stderr ? `\n--- stderr ---\n${codeResult.stderr}` : "") +
          (codeResult.error ? `\n--- error ---\n${codeResult.error}` : "")
        );
        const formatted = formatCodeResult(call.args.language, call.args.code, codeResult);
        toolActivity.push(formatted);
        pushResult(formatted);
        batchProducedResults = true;
        continue;
      }

      if (call.name === "web_search" && deps.webSearch) {
        const query = call.args.query;
        const searchResult = await deps.webSearch(query).catch((err: unknown) => {
          traceFlag("search_failed");
          traceEvent("web_search_error", { query, message: String(err) });
          console.error(`[Quinn] agentLoop: web_search "${query}" failed:`, err);
          return undefined;
        });
        if (searchResult === undefined) {
          const failure = `Web search for "${query}" failed, so there are NO results. Tell the user the search failed. Do NOT make up results or links.`;
          toolActivity.push(failure);
          pushResult(failure);
          batchProducedResults = true;
          continue;
        }
        console.log(
          `[Quinn] agentLoop: web_search "${call.args.query}" → ${searchResult.length} chars\n` +
          `--- result head ---\n${searchResult.slice(0, 400)}`
        );
        // Said here as well as in the rules: right before replying is when the model listens
        const warning = deps.executeCode
          ? "\n\nWARNING: these pages can be weeks-old copies, even if they say \"latest\". If the user wants what is newest or current on a specific site, don't reply yet: fetch the live page with run_code first."
          : "\n\nWARNING: these pages can be weeks-old copies, even if they say \"latest\". If the user wants what is newest or current, tell them this may be out of date.";
        const formatted = `Web search results for "${call.args.query}":\n${searchResult}${warning}`;
        toolActivity.push(formatted);
        pushResult(formatted);
        batchProducedResults = true;
        continue;
      }

      if (call.name === "request_reply") {
        replyRequested = { responseType: call.args.response_type };
        pushResult("Reply recorded.");
        continue;
      }

      pushResult(applyActionTool(call, actions));
    }

    const wantsReply = actions.reply !== undefined || replyRequested !== undefined;
    if ((wantsReply || actions.silence !== undefined) && !batchProducedResults) {
      exhausted = false;
      break;
    }
    lastBatchProducedResults = batchProducedResults;
  }

  // Rule: MAX_STEPS exhausted with no reply → one forced reply/react call.
  // Rule: timeout without reply → forced reply call.
  const needsForcedReply =
    (exhausted || actions.timeout !== undefined) &&
    actions.reply === undefined &&
    replyRequested === undefined;

  if (needsForcedReply && !(exhausted && actions.timeout === undefined && usages.length === 0)) {
    traceFlag("forced_reply");
    await forceReply(convo, opts, deps, actions, usages, splitMode);
    // Going quiet looks broken after someone asked a question. A timeout is different:
    // it's only applied along with a reply, so there silence is the safe outcome.
    if (actions.reply === undefined && actions.timeout === undefined) {
      traceFlag("fallback_reply");
      actions.reply = { content: FALLBACK_REPLY, thought: "I couldn't get an answer written, so I said so.", responseType: "reply" };
    }
  } else if (splitMode && replyRequested) {
    const generated = await generateSplitReply(messages, toolActivity, actions, opts, deps, usages);
    if (generated) {
      actions.reply = { ...generated, responseType: replyRequested.responseType };
    }
  }

  console.log(
    `[Quinn] agentLoop done: calls=${usages.length}, reply=${actions.reply ? `${actions.reply.content.length} chars` : "none"}, ` +
    `react=${actions.react?.emoji ?? "no"}, memories+${actions.rememberUser.length + actions.rememberSelf.length}, ` +
    `forget=${actions.forget.length}, update=${actions.updateMemories.length}, timeout=${actions.timeout ? "YES" : "no"}`
  );
  return { actions, usages, e2bDurationMs, e2bSuccess };
}

/** Forced final call restricted to reply/react. Used on MAX_STEPS exhaustion and timeout-without-reply. */
async function forceReply(
  convo: ChatCompletionMessageParam[],
  opts: AgentLoopOptions,
  deps: AgentLoopDeps,
  actions: ResolvedActions,
  usages: GroqUsage[],
  splitMode: boolean,
): Promise<void> {
  const finalTools = buildToolRegistry({
    codeExecutionEnabled: false,
    webSearchEnabled: false,
    splitMode: false, // always the full reply tool: we need content now
  }).filter((t) => t.function.name === "reply");

  const finalMessages: ChatCompletionMessageParam[] = [
    ...convo,
    { role: "user", content: "Wrap up now: call reply with your response. Your other actions are already done; reply is the only tool available. If you didn't find what you needed, say so plainly instead of filling in from memory." },
  ];
  const model = splitMode ? opts.replyModel : opts.orchestratorModel;
  let r: RawCallResult | undefined;
  for (let attempt = 1; r === undefined; attempt++) {
    try {
      r = await deps.callModel(
        model, finalMessages, finalTools,
        { type: "function", function: { name: "reply" } },
        TOOL_CALL_MAX_TEMPERATURE,
      );
    } catch (err) {
      const salvaged = salvageReply(err, "(recovered: model answered in prose on the forced reply)");
      if (!salvaged) throw err;
      if (salvaged.kind === "reply") {
        console.warn(`[Quinn] agentLoop: forced reply tool_use_failed — salvaging answer (${salvaged.content.length} chars)`);
        actions.reply = { content: salvaged.content, thought: salvaged.thought, responseType: "reply" };
        return;
      }
      console.warn(`[Quinn] agentLoop: forced reply attempt ${attempt} returned a raw non-reply tool call — discarded`);
      if (attempt >= 2) return; // the caller decides what to do without a reply
      finalMessages.push({
        role: "user",
        content: "That was not a reply call, so it was refused. No other tool exists now. Call reply, using only what you already have.",
      });
    }
  }
  usages.push(r.usage);

  for (const rawCall of r.toolCalls) {
    const validated = validateToolCall(rawCall.name, rawCall.arguments);
    if (validated.ok && (validated.call.name === "reply" || validated.call.name === "react")) {
      applyActionTool(validated.call, actions);
    }
  }

  if (actions.reply === undefined) {
    console.error("[Quinn] agentLoop: forced reply call produced no valid reply — turn will be silent", {
      content: r.content,
      toolCalls: r.toolCalls.map((t) => t.name),
    });
  }
}

/** Renders the actions the orchestrator already took this turn, so the reply prose stays consistent with them. */
function describeActions(actions: ResolvedActions): string[] {
  const lines: string[] = [];
  for (const m of actions.rememberSelf) lines.push(`- saved a memory about yourself: "${m}"`);
  for (const m of actions.rememberUser) lines.push(`- saved a memory about this user: "${m}"`);
  for (const u of actions.updateMemories) lines.push(`- updated memory #${u.id} to: "${u.content}"`);
  if (actions.forget.length > 0) lines.push(`- deleted memories: ${actions.forget.map((id) => `#${id}`).join(", ")}`);
  for (const s of actions.scheduledMessages) lines.push(`- scheduled a message for Unix time ${s.timestamp}: "${s.content}"`);
  if (actions.react) lines.push(`- reacted to the message with ${actions.react.emoji}`);
  if (actions.timeout) lines.push(`- requested discipline for this user (reason: ${actions.timeout.reason})`);
  return lines;
}

/** Split mode: reply model sees the FULL multimodal messages plus tool activity and the actions already taken, and must produce the reply. */
async function generateSplitReply(
  fullMessages: ChatCompletionMessageParam[],
  toolActivity: string[],
  actions: ResolvedActions,
  opts: AgentLoopOptions,
  deps: AgentLoopDeps,
  usages: GroqUsage[],
): Promise<{ content: string; thought: string } | undefined> {
  const replyTools = buildToolRegistry({
    codeExecutionEnabled: false,
    webSearchEnabled: false,
    splitMode: false,
  }).filter((t) => t.function.name === "reply");

  const briefing: string[] = [];
  if (toolActivity.length > 0) {
    briefing.push(toolActivity.join("\n\n"));
  }
  const actionLines = describeActions(actions);
  if (actionLines.length > 0) {
    briefing.push(
      `This turn you already took these actions:\n${actionLines.join("\n")}\nYour reply MUST be consistent with them.`
    );
  }

  const replyMessages: ChatCompletionMessageParam[] = [...fullMessages];
  if (briefing.length > 0) {
    replyMessages.push({
      role: "assistant",
      content: "I gathered some information before answering:",
    });
    replyMessages.push({
      role: "user",
      content: briefing.join("\n\n") + "\n\nUse the information above. Call reply with your response now.",
    });
  } else {
    replyMessages.push({ role: "user", content: "Call reply with your response now." });
  }

  const r = await deps.callModel(
    opts.replyModel, replyMessages, replyTools,
    { type: "function", function: { name: "reply" } },
    // no temperature cap: this is the prose/personality call
  );
  usages.push(r.usage);

  for (const rawCall of r.toolCalls) {
    const validated = validateToolCall(rawCall.name, rawCall.arguments);
    if (validated.ok && validated.call.name === "reply") {
      return { content: validated.call.args.content, thought: validated.call.args.thought };
    }
  }
  console.warn("[Quinn] agentLoop: split reply model produced no valid reply");
  return undefined;
}
