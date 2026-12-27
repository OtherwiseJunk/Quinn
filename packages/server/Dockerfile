FROM oven/bun:1 AS base
WORKDIR /app

# Copy workspace root and shared package
COPY package.json bun.lock ./
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY packages/server ./packages/server
# --frozen-lockfile needs the manifest of every workspace in bun.lock
COPY packages/mcp/package.json ./packages/mcp/
COPY packages/bot/package.json ./packages/bot/
COPY packages/ui/package.json ./packages/ui/

# Install dependencies
RUN bun install --frozen-lockfile

WORKDIR /app/packages/server

CMD ["bun", "run", "src/index.ts"]
