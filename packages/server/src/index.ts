import { format } from "node:util";
import { captureConsole, createRedactor } from "@quinn/shared";
import app from "./app.js";
import { env } from "./config.js";
import { pool } from "./db/pool.js";
import { ensureJournalTable, cleanupJournal } from "./db/journal.js";
import { ensureTraceTables, ensureMcpRole, insertLogs, cleanupTraces } from "./db/traces.js";
import { cleanupExpired, decayDiscipline } from "./db/botTimeouts.js";

pool.connect()
  .then(async (client) => {
    client.release();
    await ensureJournalTable();
    await ensureTraceTables();
    captureConsole({
      format: (args) => format(...args),
      send: (lines) => insertLogs("server", lines),
      redact: createRedactor([
        env.internalBotSecret, env.sessionSecret, env.discordClientSecret, env.discordBotToken, env.databaseUrl, env.mcpDbPassword,
      ]),
    });
    if (env.mcpDbPassword) {
      // Debugging access is optional; Quinn must start without it
      await ensureMcpRole(env.mcpDbPassword).catch((err) =>
        console.error("[Quinn] Failed to set up the MCP database login:", err)
      );
    }
    console.log("Database connection established");
    app.listen(env.port, () => {
      console.log(`Server running on port ${env.port}`);

      setInterval(() => {
        cleanupExpired().catch((err) =>
          console.error("[Quinn] Failed to clean up expired timeouts:", err)
        );
      }, 5 * 60 * 1000);

      setInterval(() => {
        decayDiscipline().catch((err) =>
          console.error("[Quinn] Failed to decay discipline:", err)
        );
        cleanupTraces().catch((err) =>
          console.error("[Quinn] Failed to clean up traces:", err)
        );
        cleanupJournal().catch((err) =>
          console.error("[Quinn] Failed to clean up journal:", err)
        );
      }, 60 * 60 * 1000);

    });
  })
  .catch((err) => {
    console.error("Failed to connect to or prepare the database:", err);
    process.exit(1);
  });
