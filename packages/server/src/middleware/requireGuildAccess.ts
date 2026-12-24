import type { Request, Response, NextFunction } from "express";
import { env } from "../config.js";
import { getManagedGuildIds, DiscordTokenError } from "../lib/userGuilds.js";

/**
 * Verifies the authenticated user has admin access to the guild in :guildId.
 * The session lists the guilds from login time, so permission is re-checked with
 * Discord (cached for 5 minutes) and a removed admin loses access.
 * Owner bypass is checked against BOT_OWNER_ID at request time, not the cached session role.
 * Must be used after requireSession and requireRole('server_admin', 'bot_owner').
 */
export async function requireGuildAccess(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  const user = req.user!;

  if (user.discordUserId === env.botOwnerId) {
    next();
    return;
  }

  const { guildId } = req.params;
  if (!guildId || !user.adminGuilds.some((g) => g.id === guildId)) {
    res.status(403).json({ error: "You do not have access to this guild" });
    return;
  }

  const accessToken = req.session.discordAccessToken;
  if (!accessToken) {
    res.status(401).json({ error: "Session expired, please log in again" });
    return;
  }

  let managed: Set<string>;
  try {
    managed = await getManagedGuildIds(accessToken);
  } catch (err) {
    if (err instanceof DiscordTokenError) {
      res.status(401).json({ error: "Session expired, please log in again" });
      return;
    }
    console.error("Failed to verify guild access with Discord:", err);
    res.status(503).json({ error: "Could not verify your permissions with Discord, try again shortly" });
    return;
  }

  if (!managed.has(guildId)) {
    res.status(403).json({ error: "You do not have access to this guild" });
    return;
  }

  next();
}
