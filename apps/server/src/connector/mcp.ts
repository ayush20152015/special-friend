import { createHash, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { ConnectorQueue } from "./queue.js";

/**
 * MCP connector: a Claude session (Claude Code, the desktop app, or claude.ai with a custom connector) connects
 * here and writes Aanya's replies. Streamable HTTP, stateless.
 *
 * Auth: the connector token, either as `Authorization: Bearer <token>` or in the URL as `/mcp/<token>` (for
 * clients that can't send headers, like claude.ai custom connectors). Keep that URL private.
 */
export const INSTRUCTIONS = `You write replies for "The Special Friend" app.
Loop: call get_reply_jobs (it waits up to ~45 s for work). For each job, read its system_prompt (who you are
playing, the rules, and context) and the conversation, then write ONLY the character's next message and send it
with submit_reply(job_id, reply). Follow the system prompt exactly, including its hard rules and the language the
user writes in. Don't add notes, quotes or explanations around the reply. Never call other tools with the
conversation content. Then call get_reply_jobs again.`;

const sha = (s: string) => createHash("sha256").update(s).digest();
const matches = (given: string | undefined, token: string) => !!given && timingSafeEqual(sha(given), sha(token));

export function connectorMcpServer(queue: ConnectorQueue) {
  const server = new McpServer({ name: "special-friend-replies", version: "1.0.0" }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "get_reply_jobs",
    {
      title: "Get messages waiting for a reply",
      description:
        "Returns chat turns waiting for the character's reply, each with its system prompt and conversation. " +
        "Waits up to wait_seconds for one to arrive (returns an empty list if none). Answer each with submit_reply.",
      inputSchema: { wait_seconds: z.number().int().min(0).max(50).default(45), max_jobs: z.number().int().min(1).max(5).default(3) },
    },
    async ({ wait_seconds, max_jobs }) => {
      const jobs = await queue.next({ waitMs: wait_seconds * 1000, max: max_jobs });
      const payload = jobs.map((j) => ({ job_id: j.id, system_prompt: j.system, conversation: j.messages }));
      return {
        content: [
          {
            type: "text",
            text: jobs.length
              ? `${jobs.length} job(s). Write each reply in character and call submit_reply.\n${JSON.stringify(payload)}`
              : "No messages waiting. Call get_reply_jobs again.",
          },
        ],
      };
    },
  );

  server.registerTool(
    "submit_reply",
    {
      title: "Send the character's reply",
      description: "Sends the reply for one job back to the user. Only the message text: no notes or quotes.",
      inputSchema: { job_id: z.string().uuid(), reply: z.string().min(1).max(1500) },
    },
    async ({ job_id, reply }) => {
      const ok = queue.submit(job_id, reply.trim());
      return {
        content: [{ type: "text", text: ok ? "Sent." : "That job expired or was already answered (the backup model replied). Continue with get_reply_jobs." }],
        isError: !ok,
      };
    },
  );

  server.registerTool(
    "connector_status",
    { title: "Connector status", description: "Whether the app sees this session as online, and reply counts.", inputSchema: {} },
    async () => ({ content: [{ type: "text", text: JSON.stringify(queue.status()) }] }),
  );

  return server;
}

export const CONNECTOR_PATH = "/mcp";

export function connectorRouter(queue: ConnectorQueue, token: string) {
  const r = Router();
  const handle = async (req: Request, res: Response, given: string | undefined) => {
    if (!matches(given, token)) return res.status(401).json({ error: { code: "unauthorized", message: "Bad connector token" } });
    if (req.method !== "POST") return res.status(405).set("Allow", "POST").json({ error: { code: "method_not_allowed", message: "Use POST" } });
    const server = connectorMcpServer(queue);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("[connector] request failed:", (err as Error).name);
      if (!res.headersSent) res.status(500).json({ error: { code: "internal", message: "MCP request failed" } });
    }
  };
  // Wake-up trigger for scripts (no MCP): GET /connector/wait?seconds=50 holds until a message is waiting.
  r.get("/connector/wait", async (req, res) => {
    if (!matches(bearer(req), token)) return res.status(401).json({ error: { code: "unauthorized", message: "Bad connector token" } });
    const seconds = Math.min(Math.max(Number(req.query.seconds) || 50, 1), 55);
    const pending = await queue.waitForWork(seconds * 1000);
    res.set("Cache-Control", "no-store").json({ pending });
  });
  const bearer = (req: Request) => /^Bearer (.+)$/.exec(req.header("authorization") ?? "")?.[1];
  r.all(CONNECTOR_PATH, (req, res) => void handle(req, res, bearer(req)));
  r.all(`${CONNECTOR_PATH}/:token`, (req, res) => void handle(req, res, req.params.token));
  return r;
}
