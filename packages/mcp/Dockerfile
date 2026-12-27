FROM oven/bun:1
WORKDIR /app

COPY package.json bun.lock ./
COPY tsconfig.base.json ./
COPY packages/mcp ./packages/mcp
# --frozen-lockfile needs the manifest of every workspace in bun.lock
COPY packages/shared/package.json ./packages/shared/
COPY packages/bot/package.json ./packages/bot/
COPY packages/server/package.json ./packages/server/
COPY packages/ui/package.json ./packages/ui/

RUN bun install --frozen-lockfile

WORKDIR /app/packages/mcp
USER bun

CMD ["bun", "run", "src/index.ts"]
