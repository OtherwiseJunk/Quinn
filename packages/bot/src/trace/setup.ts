import { format } from "node:util";
import { captureConsole, createRedactor } from "@quinn/shared";
import { env } from "../env.js";
import { sendLogs, sendTrace } from "../api/serverClient.js";
import { configureTracing, currentTurnForLogs } from "./trace.js";

/** Starts storing turn traces and console output on the server. */
export function setupTracing(): void {
  const redact = createRedactor([env.discordToken, env.internalBotSecret, env.groqApiKey, env.e2bApiKey]);
  configureTracing({ send: sendTrace, excludedIds: env.traceExcludedIds, redact });
  captureConsole({
    format: (args) => format(...args),
    send: sendLogs,
    currentTurn: currentTurnForLogs,
    redact,
  });
}
