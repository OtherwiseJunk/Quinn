import { type Message, type TextChannel } from "discord.js";
import {
  getResolvedConfig,
  getContextBundle,
  isForbiddenUser,
  getForbiddenUserIds,
  getMemories,
  saveMemories,
  deleteMemoriesById,
  updateMemoriesById,
  disciplineUser,
  reportUsage,
  getJournal,
  addJournalEntry,
} from "../api/serverClient.js";
import { buildMessages, formatJournalEntry, isThoughtMessage } from "../groq/buildMessages.js";
import { runAgentLoop } from "../groq/agentLoop.js";
import type { AgentLoopResult } from "../groq/agentLoop.js";
import { callGroqRaw } from "../groq/groqClient.js";
import type { GroqUsage } from "../groq/groqClient.js";
import { webSearch, isWebSearchEnabled } from "../groq/webSearch.js";
import { isCodeExecutionEnabled, executeCode } from "../e2b/sandbox.js";
import { recordMessage } from "../groq/temperament.js";
import { containsForbiddenWord } from "./forbiddenWords.js";
import { shouldRespond } from "./responseDecision.js";
import { estimateCost } from "./usageMeter.js";
import {
  startTyping,
  calculateTypingDelay,
  delay,
} from "./typingSimulator.js";
import { sendReply, sendChannel } from "./chunkedSend.js";
import { lock, unlock } from "../lock/channelLock.js";
import { sampleRandom } from "@quinn/shared";
import type { GroqRequestContext, BotMemory, JournalEntry, NewJournalEntry, ResolvedChannelConfig, ResolvedActions } from "@quinn/shared";
import { env } from "../env.js";
import { resolveUserPronounSet, replacePronouns, pronounLabel, PronounSet } from "./pronounResolver.js";
import { runTurn, startRecording, traceFlag, traceResult } from "../trace/trace.js";
import { fetchReferenced } from "./referencedMessages.js";
import { describeTurn } from "./journalActions.js";
import { replaceDashes } from "./dashes.js";
import { listEmojiNames, renderCustomEmojis, resolveReaction } from "./customEmojis.js";

const MAX_MEMORIES = 15;
const JOURNAL_MESSAGE_CHARS = 200;
const JOURNAL_THOUGHT_CHARS = 500;

/** Short label for log lines: "user#channel" */
function tag(message: Message): string {
  const user =
    message.member?.displayName ??
    message.author.displayName ??
    message.author.username;
  const channel =
    "name" in message.channel ? (message.channel as TextChannel).name : message.channelId;
  return `${user}#${channel}`;
}

/** Debug log of journal entries in the form Quinn reads them, with the channel on every line so it can be grepped. */
function logJournal(channelName: string, title: string, entries: JournalEntry[]): void {
  if (entries.length === 0) return;
  const now = Date.now();
  const lines = [`${title} (${entries.length}):`, ...entries.flatMap((e) => formatJournalEntry(e, now).split("\n"))];
  console.log(lines.map((l) => `[${channelName}] ${l}`).join("\n"));
}

/** Fetch context bundle and memories for the trigger author + mentioned users. */
async function fetchMemories(
  guildId: string,
  message: Message,
): Promise<{
  context: GroqRequestContext;
  selfMemories: BotMemory[];
  userMemories: BotMemory[];
  mentionedUserMemories: Map<string, BotMemory[]>;
}> {
  const mentionedUserIds = message.mentions.users
    .filter((u) => u.id !== message.author.id && !u.bot)
    .map((u) => u.id);

  const [context, allSelfMemories, allUserMemories, ...mentionedMemoryArrays] = await Promise.all([
    getContextBundle(guildId, message.author.id),
    getMemories(guildId, null),
    getMemories(guildId, message.author.id),
    ...mentionedUserIds.map((uid) => getMemories(guildId, uid)),
  ]);

  const selfMemories = sampleRandom(allSelfMemories, MAX_MEMORIES);
  const userMemories = sampleRandom(allUserMemories, MAX_MEMORIES);
  const mentionedUserMemories = new Map<string, BotMemory[]>();
  for (let i = 0; i < mentionedUserIds.length; i++) {
    const mems = sampleRandom(mentionedMemoryArrays[i], MAX_MEMORIES);
    if (mems.length > 0) {
      mentionedUserMemories.set(mentionedUserIds[i], mems);
    }
  }

  return { context, selfMemories, userMemories, mentionedUserMemories };
}

/** Fetch channel history, filtering out thought messages and forbidden users. */
async function fetchHistory(
  message: Message,
  botUserId: string,
  guildId: string,
  limit: number,
): Promise<Message[]> {
  const fetchCount = Math.min(limit * 2, 100);
  const fetched = await message.channel.messages.fetch({ limit: fetchCount });
  const sorted = [...fetched.values()].toSorted(
    (a, b) => a.createdTimestamp - b.createdTimestamp
  );
  const nonThought = sorted.filter(
    (m) => !(m.author.id === botUserId && isThoughtMessage(m))
  );

  const historyUserIds = [
    ...new Set(nonThought.filter((m) => !m.author.bot).map((m) => m.author.id)),
  ];
  const forbiddenIds = await getForbiddenUserIds(guildId, historyUserIds);
  const safe = forbiddenIds.size > 0
    ? nonThought.filter((m) => !forbiddenIds.has(m.author.id))
    : nonThought;
  return safe.slice(-limit);
}

/**
 * Pronouns by user ID for everyone in the conversation. The trigger author's set is
 * resolved by the caller; others come from their Discord roles.
 */
function collectPronouns(
  message: Message,
  history: Message[],
  triggerSet: PronounSet | null,
): Map<string, string> {
  const pronouns = new Map<string, string>();
  if (triggerSet !== null) pronouns.set(message.author.id, pronounLabel(triggerSet));

  const members = [...(message.mentions.members?.values() ?? []), ...history.map((m) => m.member)];
  for (const member of members) {
    if (!member || member.user.bot || member.id === message.author.id || pronouns.has(member.id)) continue;
    const set = resolveUserPronounSet(null, member);
    if (set !== null) pronouns.set(member.id, pronounLabel(set));
  }
  return pronouns;
}

/** Fire-and-forget API usage reporting. */
function reportApiUsage(
  groqUsages: GroqUsage[],
  guildId: string,
  channelId: string,
  userId: string,
  label: string,
  e2bDurationMs?: number,
  e2bSuccess?: boolean,
  searchCount?: number,
): void {
  const totalPromptTokens = groqUsages.reduce((sum, u) => sum + u.promptTokens, 0);
  const totalCompletionTokens = groqUsages.reduce((sum, u) => sum + u.completionTokens, 0);
  const cost = estimateCost(groqUsages, e2bDurationMs, searchCount);
  reportUsage({
    guildId,
    channelId,
    userId,
    groqPromptTokens: totalPromptTokens,
    groqCompletionTokens: totalCompletionTokens,
    groqCalls: groqUsages.length,
    e2bExecutionMs: e2bDurationMs,
    e2bSuccess,
    estimatedCostUsd: cost,
  }).catch((err) => console.error(`[Quinn] ${label}: failed to report usage:`, err));
}

/** Persist new memories, deletions, and updates from Quinn's response. */
function persistMemories(
  actions: ResolvedActions,
  guildId: string,
  userId: string,
  label: string,
): void {
  if (actions.rememberUser.length > 0) {
    console.log(
      `[Quinn] ${label}: saving ${actions.rememberUser.length} user memories: ${actions.rememberUser.join("; ")}`
    );
    saveMemories(guildId, userId, actions.rememberUser).catch(
      (err) => console.error(`[Quinn] ${label}: failed to save user memories:`, err)
    );
  }
  if (actions.rememberSelf.length > 0) {
    console.log(
      `[Quinn] ${label}: saving ${actions.rememberSelf.length} self memories: ${actions.rememberSelf.join("; ")}`
    );
    saveMemories(guildId, null, actions.rememberSelf).catch(
      (err) => console.error(`[Quinn] ${label}: failed to save self memories:`, err)
    );
  }
  if (actions.forget.length > 0) {
    console.log(
      `[Quinn] ${label}: deleting ${actions.forget.length} memories: [${actions.forget.join(", ")}]`
    );
    deleteMemoriesById(guildId, actions.forget).catch(
      (err) => console.error(`[Quinn] ${label}: failed to delete memories:`, err)
    );
  }
  if (actions.updateMemories.length > 0) {
    console.log(
      `[Quinn] ${label}: updating ${actions.updateMemories.length} memories: [${actions.updateMemories.map((u) => `#${u.id}`).join(", ")}]`
    );
    updateMemoriesById(guildId, actions.updateMemories).catch(
      (err) => console.error(`[Quinn] ${label}: failed to update memories:`, err)
    );
  }
}

/** Apply discipline if Quinn requested it, mutating the reply content. Says what happened, for the journal. */
async function handleDiscipline(
  actions: ResolvedActions,
  guildId: string,
  userId: string,
  label: string,
): Promise<{ applied: boolean; summary: string } | undefined> {
  if (!actions.timeout) return undefined;
  const reason = `reason: "${actions.timeout.reason}"`;
  if (!actions.reply) {
    console.error(`[Quinn] ${label}: timeout requested but no reply present — loop contract violated`);
    return { applied: false, summary: `considered disciplining them but did not (${reason})` };
  }
  try {
    console.log(`[Quinn] ${label}: requesting discipline`);
    const { level, durationHours } = await disciplineUser(guildId, userId);
    if (level === 0) {
      actions.reply.content = (actions.reply.content || "").trimEnd() +
        "\n\n⚠️ *Consider this a warning.*";
      return { applied: true, summary: `gave them a warning (${reason})` };
    } else {
      actions.reply.content = (actions.reply.content || "").trimEnd() +
        `\n\n⏱️ *You have been timed out for ${durationHours} hour(s).*`;
      return { applied: true, summary: `timed them out for ${durationHours} hour(s) (${reason})` };
    }
  } catch (err) {
    console.error(`[Quinn] ${label}: failed to discipline user:`, err);
    return { applied: false, summary: `tried to discipline them but it failed (${reason})` };
  }
}

/** In-memory only, and trusts the model's timestamp completely. Wrong times are a feature. */
function scheduleMessages(
  actions: ResolvedActions,
  config: ResolvedChannelConfig,
  channel: TextChannel,
  userId: string,
  label: string,
): void {
  const mention = `<@${userId}>`;
  for (const { timestamp, content } of actions.scheduledMessages) {
    if (containsForbiddenWord(content, config.forbiddenWords)) {
      console.warn(`[Quinn] ${label}: discarded scheduled message (forbidden word in output)`);
      continue;
    }
    const text = content.includes(mention) ? content : `${mention} ${content}`;
    const delayMs = timestamp * 1000 - Date.now();
    console.log(
      `[Quinn] ${label}: scheduled message for ${timestamp} (in ${Math.round(delayMs / 1000)}s): ${JSON.stringify(content)}`
    );
    setTimeout(async () => {
      const offsetSec = Math.round(Date.now() / 1000 - timestamp);
      console.log(
        `[Quinn] ${label}: scheduled message firing (due ${timestamp}, ${Math.abs(offsetSec)}s ${offsetSec < 0 ? "early" : "late"}): ${JSON.stringify(content)}`
      );
      try {
        await sendChannel(channel, text);
        console.log(`[Quinn] ${label}: scheduled message sent, pinged ${userId}`);
      } catch (err) {
        console.error(`[Quinn] ${label}: failed to send scheduled message:`, err);
      }
    }, delayMs);
  }
}

/** Send Quinn's response: typing delay, optional thoughts, then the message. Says what happened, for the journal. */
async function sendResponse(
  actions: ResolvedActions,
  config: ResolvedChannelConfig,
  message: Message,
  channel: TextChannel,
  label: string,
): Promise<string> {
  if (!actions.reply) {
    console.log(`[Quinn] ${label}: decided not to respond (silent)${actions.silence ? `: ${actions.silence.thought}` : ""}`);
    return "stayed silent";
  }
  const reply = actions.reply;

  if (
    config.forbiddenWords.length > 0 &&
    containsForbiddenWord(reply.content, config.forbiddenWords)
  ) {
    console.warn(`[Quinn] ${label}: discarded response (forbidden word in output)`);
    traceFlag("blocked_reply");
    return "tried to reply but the word filter blocked it";
  }

  const typingDelay = calculateTypingDelay(reply.content.length);
  const stopTyping = startTyping(message.channel);
  try {
    await delay(typingDelay);
  } finally {
    stopTyping();
  }

  if (config.displayThoughts && reply.thought) {
    await sendChannel(channel, "```\n" + reply.thought + "\n```");
  }

  console.log(
    `[Quinn] ${label}: responding (${reply.responseType}, ${reply.content.length} chars)`
  );
  if (reply.responseType === "reply") {
    await sendReply(message, reply.content);
  } else {
    await sendChannel(channel, reply.content);
  }
  recordMessage();
  return "replied";
}

function authorName(message: Message): string {
  return message.member?.displayName ?? message.author.displayName ?? message.author.username;
}

export function processMessage(
  message: Message,
  botMentioned: boolean,
  skipHistory = false,
): Promise<void> {
  const channel = message.channel as TextChannel;
  return runTurn(
    {
      guildId: message.guildId ?? "",
      channelId: message.channelId,
      parentIds: [channel.parentId, channel.parent?.parentId].filter((id) => typeof id === "string"),
      channelName: channel.name,
      userId: message.author.id,
      userName: authorName(message),
      messageId: message.id,
      message: message.content,
    },
    () => processTurn(message, botMentioned, skipHistory),
  );
}

async function processTurn(
  message: Message,
  botMentioned: boolean,
  skipHistory: boolean,
): Promise<void> {
  const { guildId, channelId } = message;
  if (!guildId) return;
  const channel = message.channel as TextChannel;
  const label = tag(message);

  lock(channelId);

  try {
    const forbidden = await isForbiddenUser(guildId, message.author.id);
    if (forbidden) {
      console.log(`[Quinn] ${label}: skipped (forbidden user)`);
      return;
    }

    const config = await getResolvedConfig(guildId, channelId);
    if (!shouldRespond(config, botMentioned)) return;
    startRecording();

    console.log(
      `[Quinn] ${label}: processing (mentioned=${botMentioned}, respondToAll=${config.respondToAll})`
    );

    if (
      config.forbiddenWords.length > 0 &&
      containsForbiddenWord(message.content, config.forbiddenWords)
    ) {
      console.log(`[Quinn] ${label}: blocked (forbidden word in input)`);
      traceResult({ actions: ["refused: message contained a forbidden word"] });
      await message.reply(config.forbiddenWordReply).catch(() => {});
      return;
    }

    // Fetch context + memories
    const { context, selfMemories, userMemories, mentionedUserMemories } =
      await fetchMemories(guildId, message);

    console.log(
      `[Quinn] ${label}: context loaded (selfMemories=${selfMemories.length}, userMemories=${userMemories.length}, mentionedUsers=${mentionedUserMemories.size})`
    );

    if (config.activePrompt) {
      context.serverPrompt = config.activePrompt;
    }

    // Fetch channel history
    const botUserId = message.client.user!.id;
    let history: Message[] = [];
    if (skipHistory) {
      console.log(`[Quinn] ${label}: skipping history (queued message)`);
    } else {
      history = await fetchHistory(message, botUserId, guildId, context.contextMessageLimit);
    }

    // Loaded for queued messages too: "analyze this" means nothing without it
    const referenced = await fetchReferenced(message);
    const all = [referenced.repliedTo, ...referenced.linked].filter((m) => m !== undefined);
    if (all.length > 0) {
      const forbiddenIds = await getForbiddenUserIds(guildId, [...new Set(all.filter((m) => !m.author.bot).map((m) => m.author.id))]);
      if (referenced.repliedTo && forbiddenIds.has(referenced.repliedTo.author.id)) referenced.repliedTo = undefined;
      referenced.linked = referenced.linked.filter((m) => !forbiddenIds.has(m.author.id));
      console.log(`[Quinn] ${label}: repliedTo=${referenced.repliedTo?.id ?? "none"}, linked=${referenced.linked.length}`);
    }
    const contextMessages = [...history, ...referenced.linked, ...(referenced.repliedTo ? [referenced.repliedTo] : [])];

    // Resolved once: "any" picks a random set, and prompt and thought must agree on it
    const pronounSet = resolveUserPronounSet(context.userContext, message.member ?? null);
    context.pronouns = collectPronouns(message, contextMessages, pronounSet);
    context.customEmojiNames = listEmojiNames(channel.guild);

    // A missing journal costs consistency, not the reply
    context.journal = await getJournal(guildId, channelId, message.author.id).catch((err) => {
      console.error(`[Quinn] ${label}: failed to load journal:`, err);
      return undefined;
    });
    if (context.journal) {
      logJournal(channel.name, "journal read", context.journal.entries);
      logJournal(channel.name, "discipline read", context.journal.discipline);
    }

    // Build messages + call Groq
    const groqMessages = buildMessages(
      context, history, message, botUserId,
      selfMemories, userMemories, message.author.id,
      mentionedUserMemories, Date.now(), referenced
    );

    // Web-search side calls carry their own usage; collect them outside the loop.
    let searchCount = 0;
    const sideUsages: GroqUsage[] = [];
    const webSearchDep = isWebSearchEnabled()
      ? async (q: string) => {
          const userText = [...contextMessages, message].filter((m) => !m.author.bot).map((m) => m.content).join("\n");
          const r = await webSearch(q, userText);
          searchCount++;
          sideUsages.push(r.usage);
          return r.text;
        }
      : undefined;

    const stopTyping = startTyping(message.channel);
    let loopResult: AgentLoopResult;
    try {
      loopResult = await runAgentLoop(
        groqMessages,
        { orchestratorModel: env.groqOrchestratorModel, replyModel: env.groqReplyModel },
        {
          callModel: callGroqRaw,
          executeCode: isCodeExecutionEnabled() ? executeCode : undefined,
          webSearch: webSearchDep,
          onStatus: (text) => { sendChannel(channel, text).catch(() => {}); },
        },
      );
    } finally {
      stopTyping();
    }
    const { actions } = loopResult;
    const groqUsages: GroqUsage[] = [...loopResult.usages, ...sideUsages];

    // Pronouns: thought lives on the reply now
    if (actions.reply && pronounSet !== null && pronounSet !== PronounSet.They) {
      actions.reply.thought = replacePronouns(actions.reply.thought, pronounSet, PronounSet.They);
    }

    reportApiUsage(groqUsages, guildId, channelId, message.author.id, label,
      loopResult.e2bDurationMs, loopResult.e2bSuccess, searchCount);

    if (actions.reply) {
      actions.reply.content = replaceDashes(renderCustomEmojis(actions.reply.content, channel.guild));
      actions.reply.thought = replaceDashes(actions.reply.thought); // can be shown in the channel
    }
    for (const scheduled of actions.scheduledMessages) {
      scheduled.content = replaceDashes(renderCustomEmojis(scheduled.content, channel.guild));
    }

    if (actions.react) {
      const emoji = resolveReaction(actions.react.emoji, channel.guild);
      if (emoji) {
        console.log(`[Quinn] ${label}: reacting with ${emoji}`);
        await message.react(emoji).catch((err) =>
          console.warn(`[Quinn] ${label}: reaction ${emoji} failed:`, err instanceof Error ? err.message : err)
        );
      } else {
        console.log(`[Quinn] ${label}: skipped reaction, unknown emoji ${actions.react.emoji}`);
      }
    }

    persistMemories(actions, guildId, message.author.id, label);
    scheduleMessages(actions, config, channel, message.author.id, label);
    const discipline = await handleDiscipline(actions, guildId, message.author.id, label);
    const replyOutcome = await sendResponse(actions, config, message, channel, label);

    // Awaited so that a queued message, processed right after unlock, already sees it
    const thought = actions.reply?.thought ?? actions.silence?.thought ?? null;
    const entry: NewJournalEntry = {
      userId: message.author.id,
      userName: authorName(message),
      message: message.content.slice(0, JOURNAL_MESSAGE_CHARS),
      thought: thought?.slice(0, JOURNAL_THOUGHT_CHARS) ?? null,
      actions: describeTurn(actions, {
        reply: replyOutcome,
        discipline: discipline?.summary,
        searchCount,
        codeSuccess: loopResult.e2bSuccess,
      }),
      isDiscipline: discipline?.applied ?? false,
    };
    traceResult({ thought, reply: actions.reply?.content ?? null, actions: entry.actions });
    if (entry.isDiscipline) traceFlag("discipline");
    if (!actions.reply && !actions.silence && !actions.react) traceFlag("unexplained_silence");
    logJournal(
      channel.name,
      entry.isDiscipline ? "journal + discipline write" : "journal write",
      [{ ...entry, id: 0, createdAt: new Date().toISOString() }],
    );
    await addJournalEntry(guildId, channelId, entry).catch((err) => console.error(`[Quinn] ${label}: failed to write journal:`, err));
  } catch (err) {
    traceFlag("error");
    traceResult({ error: err instanceof Error ? (err.stack ?? err.message) : String(err) });
    console.error(`[Quinn] ${label}: error processing message:`, err);
  } finally {
    const queued = unlock(channelId);
    if (queued) {
      console.log(`[Quinn] ${label}: processing queued mention (no history)`);
      const queuedMentioned = queued.mentions.has(message.client.user!.id);
      processMessage(queued, queuedMentioned, true).catch((err) =>
        console.error(`[Quinn] error processing queued mention:`, err)
      );
    }
  }
}
