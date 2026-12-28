import type { ResolvedActions } from "@quinn/shared";

export interface TurnOutcome {
  /** What became of the reply, e.g. "replied" or why it wasn't sent. */
  reply: string;
  discipline?: string;
  searchCount: number;
  /** Whether every code run worked; undefined if none was attempted. */
  codeSuccess?: boolean;
}

/** The factual "did" half of a journal entry, built from what actually happened. */
export function describeTurn(actions: ResolvedActions, outcome: TurnOutcome): string[] {
  const did: string[] = [outcome.reply];
  if (outcome.discipline) did.push(outcome.discipline);
  if (actions.react) did.push(`reacted with ${actions.react.emoji}`);
  if (outcome.searchCount > 0) did.push("searched the web");
  if (outcome.codeSuccess !== undefined) did.push(outcome.codeSuccess ? "ran code" : "tried to run code, but a run failed");
  for (const m of actions.rememberUser) did.push(`remembered about them: "${m}"`);
  for (const m of actions.rememberSelf) did.push(`remembered about yourself: "${m}"`);
  for (const u of actions.updateMemories) did.push(`updated memory #${u.id} to: "${u.content}"`);
  if (actions.forget.length > 0) did.push(`forgot memories ${actions.forget.map((id) => `#${id}`).join(", ")}`);
  for (const s of actions.scheduledMessages) did.push(`scheduled a message for <t:${s.timestamp}:f>: "${s.content}"`);
  return did;
}
