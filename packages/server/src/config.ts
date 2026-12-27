function require(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function days(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a whole number of days, at least 1`);
  return value;
}

export const env = {
  databaseUrl: require("DATABASE_URL"),
  discordClientId: require("DISCORD_CLIENT_ID"),
  discordClientSecret: require("DISCORD_CLIENT_SECRET"),
  sessionSecret: require("SESSION_SECRET"),
  internalBotSecret: require("INTERNAL_BOT_SECRET"),
  botOwnerId: require("BOT_OWNER_ID"),
  discordBotToken: process.env.DISCORD_TOKEN ?? null,
  // Debug traces: full detail and logs, then summaries only, then nothing
  traceDetailDays: days("TRACE_DETAIL_DAYS", 7),
  traceSummaryDays: days("TRACE_SUMMARY_DAYS", 30),
  mcpDbPassword: process.env.MCP_DB_PASSWORD || null,
  port: parseInt(process.env.SERVER_PORT ?? "3000", 10),
  // The public URL of this server, used for the Discord OAuth callback
  publicUrl: process.env.PUBLIC_URL ?? "http://localhost:3000",
  // Where to redirect after login — differs between dev (Vite :5173) and prod (same origin via nginx)
  uiUrl: process.env.UI_URL ?? "http://localhost:5173",
};
