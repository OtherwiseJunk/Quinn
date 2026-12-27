import express, {Response, Request, NextFunction} from "express";
import "./auth/passport.js"; // registers the passport strategy as a side effect
import passport from "passport";
import { sessionMiddleware } from "./auth/session.js";
import { requireBotSecret } from "./middleware/requireBotSecret.js";
import apiRouter from "./routes/index.js";

const app = express();

// nginx sits in front and reports the original protocol in X-Forwarded-Proto
app.set("trust proxy", 1);

// Traces hold whole prompts, so they need more than the default 100kb
app.use(["/api/bot/traces", "/api/bot/logs"], requireBotSecret, express.json({ limit: "10mb" }));
app.use(express.json());
app.use(sessionMiddleware);
app.use(passport.initialize());
app.use(passport.session());

app.use("/api", apiRouter);

// Global error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error" });
});

export default app;
