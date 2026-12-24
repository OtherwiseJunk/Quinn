import type { Request, Response, NextFunction } from "express";
import { env } from "../config.js";

export function requireBotSecret(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const secret = req.headers["x-bot-secret"];
  if (!secret || secret !== env.internalBotSecret) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}
