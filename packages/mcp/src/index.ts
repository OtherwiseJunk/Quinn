import pg from "pg";
import { createHandler } from "./http.js";

const PORT = 3211;
const MIN_KEY_LENGTH = 32;
const apiKey = process.env.MCP_API_KEY ?? "";

function start(): void {
  if (apiKey.length < MIN_KEY_LENGTH || !process.env.PGPASSWORD) {
    // Stay up instead of crash-looping: debugging access is optional
    console.warn(`MCP server disabled: set MCP_API_KEY (at least ${MIN_KEY_LENGTH} characters) and MCP_DB_PASSWORD in .env`);
    Bun.serve({ port: PORT, fetch: () => Response.json({ error: "Disabled: not configured" }, { status: 503 }) });
    return;
  }
  // Connection settings come from the PG* environment variables
  const pool = new pg.Pool({ max: 3 });
  pool.on("error", (err) => console.error("Idle database connection failed:", err));
  Bun.serve({ port: PORT, fetch: createHandler(apiKey, (sql, params) => pool.query(sql, params)) });
  console.log(`Quinn debug MCP server listening on port ${PORT}`);
}

start();
