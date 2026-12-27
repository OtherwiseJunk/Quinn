import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createServer, type Query } from "./tools.js";

const digest = (s: string) => createHash("sha256").update(s).digest();

export function createHandler(apiKey: string, query: Query): (req: Request) => Promise<Response> {
  const expected = digest(`Bearer ${apiKey}`);

  return async (req) => {
    const { pathname } = new URL(req.url);
    if (pathname === "/health") return Response.json({ status: "ok" });
    if (!timingSafeEqual(digest(req.headers.get("authorization") ?? ""), expected)) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (pathname !== "/mcp") return Response.json({ error: "Not found" }, { status: 404 });
    // Stateless, so there is no server-to-client stream to open or session to delete
    if (req.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405, headers: { Allow: "POST" } });
    }
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await createServer(query).connect(transport);
    return transport.handleRequest(req);
  };
}
