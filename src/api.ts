import * as dgram from "dgram";
import express, { NextFunction, Request, Response, Router } from "express";
import * as path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
import { getBearerToken, safeEqual } from "./auth.js";
import { TelegramBot } from "./bot.js";
import { getMaskedConfig, loadConfig, restoreMaskedAuthTokens, saveConfig, validateConfig } from "./config.js";
import { MCPClientPool } from "./mcp-client.js";
import { MCPServer } from "./mcp-server.js";
import { PermissionService, WebPermissionService } from "./permission-service.js";
import { Config, HandlePermissionParams, localBaseUrl, WebPermissionResolveBody } from "./types.js";

// Beacon discovery: must match the responder in mcp-announce.cjs.
export const BEACON_MULTICAST_GROUP = "239.255.99.1";
export const DEFAULT_DISCOVERY_PORT = 9099;

export interface ApiDependencies {
  bot: TelegramBot;
  mcpClient: MCPClientPool;
  mcpServer: MCPServer;
  permissionService: PermissionService;
  webPermissionService: WebPermissionService;
  onRestart: () => Promise<void>;
}

export function createApi(deps: ApiDependencies): express.Application {
  const app = express();

  // Mount MCP server routes BEFORE json middleware (MCP needs raw body)
  app.use("/mcp", deps.mcpServer.createRouter());

  // Mount webhook route with its own JSON parser (before the global one, after MCP)
  app.post("/webhook", express.json(), (req, res, next) => {
    const handler = deps.bot.getWebhookMiddleware();
    if (handler) {
      handler(req, res, next);
    } else {
      res.status(404).json({ error: "Webhook not active" });
    }
  });

  app.use(express.json());
  app.use(express.static(path.join(__dirname, "../web")));

  if (!process.env.AUTH_PASSWORD) {
    console.warn("[auth] AUTH_PASSWORD is not set — the Web UI and /api are unauthenticated. Set it to protect config and permission approvals.");
  }

  const apiRouter = createApiRouter(deps);
  app.use("/api", requireApiAuth, apiRouter);

  app.get("/", (_req, res) => {
    res.sendFile(path.join(__dirname, "../web/index.html"));
  });

  return app;
}

// Shared-secret auth for /api. Enforced when AUTH_PASSWORD is set. The Web UI
// sends it as `Authorization: Bearer <AUTH_PASSWORD>` (EventSource cannot set
// headers, so the permission stream also accepts `?token=`).
function requireApiAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.AUTH_PASSWORD;
  if (!expected) {
    next();
    return;
  }
  // Permission requests are posted by the agent (claude-code-container) to
  // {{permissionCallbackUrl}} without credentials; approving them still needs auth.
  if (req.method === "POST" && req.path === "/permission") {
    next();
    return;
  }
  let provided = getBearerToken(req);
  if (!provided && req.method === "GET" && req.path === "/permission/stream" && typeof req.query.token === "string") {
    provided = req.query.token;
  }
  if (provided && safeEqual(provided, expected)) {
    next();
    return;
  }
  res.status(401).json({ error: "Unauthorized" });
}

function createApiRouter(deps: ApiDependencies): Router {
  const router = Router();

  router.get("/config", (_req: Request, res: Response) => {
    try {
      const config = loadConfig();
      const masked = getMaskedConfig(config);
      res.json(masked);
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : "Failed to load config",
      });
    }
  });

  router.post("/config", (req: Request, res: Response) => {
    try {
      const newConfig = req.body as Config;

      const currentConfig = loadConfig();
      if (newConfig.telegram.botToken.includes("*")) {
        newConfig.telegram.botToken = currentConfig.telegram.botToken;
      }
      restoreMaskedAuthTokens(newConfig, currentConfig);

      const validation = validateConfig(newConfig);
      if (!validation.valid) {
        res.status(400).json({ error: "Invalid config", details: validation.errors });
        return;
      }

      saveConfig(newConfig);

      deps.bot.updateConfig(newConfig);
      deps.mcpClient.updateConfig(newConfig);

      res.json({ success: true });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : "Failed to save config",
      });
    }
  });

  router.post("/restart", async (_req: Request, res: Response) => {
    try {
      await deps.onRestart();
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({
        error: error instanceof Error ? error.message : "Failed to restart",
      });
    }
  });

  router.get("/status", (_req: Request, res: Response) => {
    const botStatus = deps.bot.getStatus();
    const mcpConnected = deps.mcpClient.isConnected();

    res.json({
      bot: {
        ...botStatus,
        defaultChatId: deps.bot.getDefaultChatId(),
      },
      mcpClient: {
        connected: mcpConnected,
      },
    });
  });

  router.get("/public-url", (_req: Request, res: Response) => {
    const publicUrl = process.env.PUBLIC_URL?.replace(/\/$/, "") || "";
    res.json({ publicUrl, webhookUrl: publicUrl ? `${publicUrl}/webhook` : "" });
  });

  router.get("/mcp-server-info", (req: Request, res: Response) => {
    const baseUrl = (process.env.PUBLIC_URL || localBaseUrl()).replace(/\/$/, "");
    res.json({
      httpUrl: `${baseUrl}/mcp`,
      tools: [
        { name: "send_message", description: "Send a text message to a Telegram chat (chatId optional)", params: ["text", "parseMode?", "chatId?"] },
        { name: "send_photo", description: "Send a photo to a Telegram chat (chatId optional)", params: ["url", "caption?", "chatId?"] },
      ],
      claudeConfig: {
        mcpServers: {
          telegram: {
            type: "http",
            url: `${baseUrl}/mcp`,
          },
        },
      },
    });
  });

  router.get("/beacon/discover", (_req: Request, res: Response) => {
    const servers: Array<{
      name: string;
      description: string;
      url: string;
      auth?: { type: string; token?: string };
      tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
    }> = [];
    const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });

    socket.on("message", (data, rinfo) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === "announce") {
          servers.push({
            name: msg.name,
            description: msg.description || "",
            url: `http://${rinfo.address}:${msg.port}${msg.path || "/mcp"}`,
            // Auth descriptor travels in the local announce (e.g. claude-code
            // announces { type: "bearer", token: AUTH_PASSWORD }) — dropping it
            // here causes mystery 401s when the target enforces bearer auth.
            auth: msg.auth,
            tools: msg.tools || [],
          });
        }
      } catch {
        /* ignore malformed */
      }
    });

    // Respond and close exactly once: an async send failure (e.g. no multicast
    // route) emits 'error' while the collection timer is still armed, and a
    // second socket.close() throws ERR_SOCKET_DGRAM_NOT_RUNNING.
    let done = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (status: number, body: unknown): void => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      if (!res.headersSent) {
        res.status(status).json(body);
      }
    };

    socket.on("error", (err) => {
      finish(500, { error: err.message });
    });

    socket.bind(0, () => {
      try {
        socket.addMembership(BEACON_MULTICAST_GROUP);
      } catch (err) {
        finish(500, { error: "Multicast not available: " + (err instanceof Error ? err.message : String(err)) });
        return;
      }
      const discoveryMsg = Buffer.from(JSON.stringify({ type: "discovery" }));
      const discoveryPort = parseInt(process.env.DISCOVERY_PORT || String(DEFAULT_DISCOVERY_PORT), 10);
      socket.send(discoveryMsg, discoveryPort, BEACON_MULTICAST_GROUP);

      timer = setTimeout(() => {
        finish(200, { servers });
      }, 2000);
    });
  });

  router.post("/permission", async (req: Request, res: Response) => {
    try {
      const params = req.body as HandlePermissionParams;
      console.log(`[permission] Incoming request: queryId=${params.queryId} tool=${params.toolName} chatId=${params.chatId || "(empty/web)"} inputBytes=${params.toolInput ? JSON.stringify(params.toolInput).length : 0}`);
      if (!params.queryId || !params.toolName || !params.toolInput) {
        console.log(`[permission] Rejected: missing required parameters (queryId=${params.queryId}, toolName=${params.toolName}, toolInput=${!!params.toolInput})`);
        res.status(400).json({ error: "Missing required parameters: queryId, toolName, toolInput" });
        return;
      }

      if (params.timeout !== undefined && !Number.isFinite(Number(params.timeout))) {
        res.status(400).json({ error: "Invalid parameter: timeout must be a number of seconds" });
        return;
      }

      // Route by chatId: empty/absent/web-prefixed → web SSE, otherwise → Telegram
      const isWebChat = !params.chatId || params.chatId === "" || params.chatId.startsWith("web-");
      if (isWebChat) {
        console.log(`[permission] Routing to Web UI (SSE) — tool=${params.toolName} queryId=${params.queryId} chatId=${params.chatId || "(empty)"}`);
        const response = await deps.webPermissionService.requestPermission({
          queryId: params.queryId,
          toolName: params.toolName,
          toolInput: params.toolInput,
          description: params.description,
          timeout: params.timeout,
        });
        console.log(`[permission] Web resolved: queryId=${response.queryId} decision=${response.decision} timedOut=${response.timedOut}`);
        res.json(response);
      } else {
        console.log(`[permission] Routing to Telegram — tool=${params.toolName} chatId=${params.chatId} queryId=${params.queryId}`);
        const response = await deps.permissionService.requestPermission({
          queryId: params.queryId,
          chatId: params.chatId,
          toolName: params.toolName,
          toolInput: params.toolInput,
          description: params.description,
          timeout: params.timeout,
        });
        console.log(`[permission] Telegram resolved: queryId=${response.queryId} decision=${response.decision} timedOut=${response.timedOut}`);
        res.json(response);
      }
    } catch (error) {
      console.error(`[permission] Error processing request:`, error instanceof Error ? error.message : error);
      res.status(500).json({
        error: error instanceof Error ? error.message : "Permission request failed",
      });
    }
  });

  router.get("/permission/stream", (req: Request, res: Response) => {
    console.log("[permission] Web SSE client connected");
    deps.webPermissionService.connectClient(res);
  });

  router.post("/permission/web/resolve", (req: Request, res: Response) => {
    const body = req.body as WebPermissionResolveBody;
    if (!body.queryId || !body.decision || !body.csrfToken) {
      res.status(400).json({ error: "Missing required parameters: queryId, decision, csrfToken" });
      return;
    }

    if (!deps.webPermissionService.validateCsrfToken(body.csrfToken)) {
      res.status(403).json({ error: "Invalid CSRF token" });
      return;
    }

    const resolved = deps.webPermissionService.resolvePermission(body.queryId, body.decision);
    if (!resolved) {
      res.status(404).json({ error: "No pending permission for queryId" });
      return;
    }

    res.json({ success: true });
  });

  return router;
}
