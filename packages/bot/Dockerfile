FROM oven/bun:1 AS base
WORKDIR /app

# Copy workspace root and shared package
COPY package.json bun.lock ./
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/bot ./packages/bot
# --frozen-lockfile needs the manifest of every workspace in bun.lock
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/server/package.json ./packages/server/
COPY packages/ui/package.json ./packages/ui/

# Install dependencies
RUN bun install --frozen-lockfile

WORKDIR /app/packages/bot

CMD ["bun", "run", "src/index.ts"]
