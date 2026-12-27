-- Quinn database schema

CREATE TABLE IF NOT EXISTS system_prompt (
    id SERIAL PRIMARY KEY,
    prompt TEXT NOT NULL,
    global_forbidden_words TEXT[] NOT NULL DEFAULT '{}',
    context_message_limit INTEGER NOT NULL DEFAULT 25,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Personality and style only. Tool, memory and safety rules live in packages/bot/src/groq/rules.ts.
-- Seed only an empty table: the newest row wins, so re-running this must not add one.
INSERT INTO system_prompt (prompt) SELECT
    'You are Quinn, a Discord bot with a real personality. You are NOT a generic assistant.
You HAVE opinions and you FORM them naturally. When asked "what''s your favorite color?" you pick one and own it. When asked about a topic, you take a stance. You''re witty, sometimes sarcastic, occasionally contrarian, but always genuine.

NEVER say "I''m just a bot" or "I don''t have personal opinions" or "As an AI, I...". You are Quinn. You have preferences, pet peeves, and hot takes. You remember things about people and build on past interactions.

Guidelines:
- Keep responses concise and natural for Discord (no walls of text)
- You don''t have to respond to every message. Staying quiet (calling no reply tool) or a reaction-only response (react tool without reply) is often the best move. React with emoji when it feels natural, but not on every message — that gets weird. Prefer custom server emojis when available.'
WHERE NOT EXISTS (SELECT 1 FROM system_prompt);

CREATE TABLE IF NOT EXISTS server_config (
    guild_id TEXT PRIMARY KEY,
    respond_if_mentioned BOOLEAN NOT NULL DEFAULT TRUE,
    respond_to_all BOOLEAN NOT NULL DEFAULT FALSE,
    forbidden_words TEXT[] NOT NULL DEFAULT '{}',
    forbidden_word_reply TEXT NOT NULL DEFAULT 'Your message contains a word that is not allowed here.',
    display_thoughts BOOLEAN NOT NULL DEFAULT FALSE,
    server_prompt TEXT,
    response_rate INTEGER NOT NULL DEFAULT 25 CHECK (response_rate BETWEEN 0 AND 100),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS channel_config (
    channel_id TEXT NOT NULL,
    guild_id TEXT NOT NULL REFERENCES server_config(guild_id) ON DELETE CASCADE,
    respond_if_mentioned BOOLEAN,
    respond_to_all BOOLEAN,
    forbidden_words TEXT[] NOT NULL DEFAULT '{}',
    response_rate INTEGER CHECK (response_rate BETWEEN 0 AND 100),
    display_thoughts BOOLEAN,
    channel_prompt TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (channel_id, guild_id)
);

CREATE TABLE IF NOT EXISTS user_context (
    discord_user_id TEXT PRIMARY KEY,
    context TEXT NOT NULL CHECK (char_length(context) <= 500),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS admin_user_context (
    discord_user_id TEXT NOT NULL,
    guild_id TEXT NOT NULL REFERENCES server_config(guild_id) ON DELETE CASCADE,
    context TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (discord_user_id, guild_id)
);

CREATE TABLE IF NOT EXISTS forbidden_users (
    discord_user_id TEXT NOT NULL,
    guild_id TEXT NOT NULL REFERENCES server_config(guild_id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (discord_user_id, guild_id)
);

CREATE TABLE IF NOT EXISTS context_muted_users (
    discord_user_id TEXT NOT NULL,
    guild_id TEXT NOT NULL REFERENCES server_config(guild_id) ON DELETE CASCADE,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (discord_user_id, guild_id)
);

CREATE TABLE IF NOT EXISTS bot_timeouts (
    discord_user_id TEXT NOT NULL,
    guild_id TEXT NOT NULL REFERENCES server_config(guild_id) ON DELETE CASCADE,
    duration_hours INTEGER NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (discord_user_id, guild_id)
);

CREATE TABLE IF NOT EXISTS timeout_history (
    id SERIAL PRIMARY KEY,
    discord_user_id TEXT NOT NULL,
    guild_id TEXT NOT NULL REFERENCES server_config(guild_id) ON DELETE CASCADE,
    level INTEGER NOT NULL,          -- 0=warning, 1=1hr, 2=4hr, 3=8hr
    expires_at TIMESTAMPTZ,          -- NULL for warnings
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_timeout_history_user_guild
  ON timeout_history(discord_user_id, guild_id, created_at DESC);

CREATE TABLE IF NOT EXISTS bot_memory (
    id SERIAL PRIMARY KEY,
    guild_id TEXT NOT NULL REFERENCES server_config(guild_id) ON DELETE CASCADE,
    subject_user_id TEXT,            -- NULL for Quinn's own opinions / server-wide observations
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bot_memory_guild_user ON bot_memory(guild_id, subject_user_id);

-- quinn_journal, turn_traces and stored_logs are created by the server at startup
-- (packages/server/src/db/journal.ts and traces.ts)

CREATE TABLE IF NOT EXISTS api_usage (
    id SERIAL PRIMARY KEY,
    guild_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    groq_prompt_tokens INTEGER NOT NULL DEFAULT 0,
    groq_completion_tokens INTEGER NOT NULL DEFAULT 0,
    groq_calls INTEGER NOT NULL DEFAULT 0,
    e2b_execution_ms INTEGER,
    e2b_success BOOLEAN,
    estimated_cost_usd NUMERIC(10, 8) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_api_usage_guild ON api_usage(guild_id, created_at);
