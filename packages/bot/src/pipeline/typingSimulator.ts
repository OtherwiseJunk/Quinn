import type { TextBasedChannel } from "discord.js";

const MIN_DELAY = 500;
// Above the first, delays grow ever more slowly towards the second without reaching it
const LINEAR_UP_TO = 8_000;
const DELAY_LIMIT = 9_000;
const MS_PER_CHAR = 50;
const TYPING_REFRESH_INTERVAL = 8_000;

/**
 * Starts the typing indicator and returns a function to stop it.
 * Refreshes every 8s to keep the indicator active during long waits.
 */
export function startTyping(channel: TextBasedChannel): () => void {
  let stopped = false;

  const sendTyping = () => {
    if (!stopped && "sendTyping" in channel) {
      (channel as { sendTyping: () => Promise<void> }).sendTyping().catch(() => {});
    }
  };

  sendTyping();
  const interval = setInterval(sendTyping, TYPING_REFRESH_INTERVAL);

  return () => {
    stopped = true;
    clearInterval(interval);
  };
}

/**
 * Calculates a realistic typing delay: 50ms per character, give or take half a second.
 * Anything that would take over 8s is squeezed in between 8s and 9s.
 */
export function calculateTypingDelay(contentLength: number): number {
  const variance = (Math.random() - 0.5) * 1000;
  const typed = Math.max(MIN_DELAY, contentLength * MS_PER_CHAR + variance);
  if (typed <= LINEAR_UP_TO) return typed;
  const room = DELAY_LIMIT - LINEAR_UP_TO;
  return DELAY_LIMIT - (room * room) / (room + typed - LINEAR_UP_TO);
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
