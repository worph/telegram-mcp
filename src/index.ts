import { createApi, DEFAULT_DISCOVERY_PORT } from "./api.js";
import { MAX_WAIT_SECONDS } from "./ask-service.js";
import { TelegramBot } from "./bot.js";
import { loadConfig, isPlaceholderConfig } from "./config.js";
import { MCPClientPool } from "./mcp-client.js";
import { MCPServer } from "./mcp-server.js";
import { PermissionService, WebPermissionService } from "./permission-service.js";
import { DEFAULT_PORT } from "./types.js";
import { flushHistory, loadHistory } from "./history.js";
import { errorMessage } from "./errors.js";

import { createRequire } from "module";
const _require = createRequire(import.meta.url);
const { createDiscoveryResponder } = _require("../mcp-announce.cjs");

async function main(): Promise<void> {
  console.log("Starting Telegram MCP...");

  let config = loadConfig();
  console.log("Config loaded");

  // Load persisted per-chat message history (powers the get_chat_history tool)
  loadHistory();

  const bot = new TelegramBot(config);
  const mcpClient = new MCPClientPool(config);
  const mcpServer = new MCPServer(bot);
  const permissionService = new PermissionService();
  const webPermissionService = new WebPermissionService();

  // Wire up dependencies
  bot.setMCPClient(mcpClient);
  bot.setPermissionService(permissionService);
  permissionService.setBot(bot);

  const doRestart = async (): Promise<void> => {
    console.log("Restarting...");
    await bot.stop();
    await mcpClient.disconnectAll();

    config = loadConfig();
    bot.updateConfig(config);
    mcpClient.updateConfig(config);

    let botError: unknown = null;
    try {
      await bot.start();
    } catch (err) {
      botError = err;
    }
    try {
      await mcpClient.connectAll();
    } catch (err) {
      console.warn("MCP client connection failed (will retry on message):", err);
    }
    console.log("Restart complete");
    if (botError) throw botError;
  };

  // Overlapping restarts would leave an orphaned poller, so run them one at a
  // time. Queued rather than shared: a restart requested after a config save
  // must load that config, which the one in flight may have missed.
  let lastRestart: Promise<void> = Promise.resolve();
  const restart = (): Promise<void> => {
    const run = lastRestart.then(doRestart);
    lastRestart = run.catch(() => { /* reported to its own caller */ });
    return run;
  };

  const app = createApi({
    bot,
    mcpClient,
    mcpServer,
    permissionService,
    webPermissionService,
    onRestart: restart,
  });

  const port = parseInt(process.env.PORT || String(config.server?.port || DEFAULT_PORT), 10);
  const server = app.listen(port, () => {
    console.log(`Web UI available at http://localhost:${port}`);
    console.log(`MCP Server available at http://localhost:${port}/mcp`);

    // Beacon discovery
    createDiscoveryResponder({
      name: "telegram-mcp",
      description: "Telegram bot bridge — send messages and photos via Telegram",
      tools: [
        { name: "send_message", description: "Send a text message to a Telegram chat", inputSchema: { type: "object", properties: { chatId: { type: "string" }, text: { type: "string" }, parseMode: { type: "string", enum: ["Markdown", "HTML"] } }, required: ["text"] } },
        { name: "send_photo", description: "Send a photo to a Telegram chat", inputSchema: { type: "object", properties: { chatId: { type: "string" }, url: { type: "string" }, caption: { type: "string" } }, required: ["url"] } },
        { name: "ask", description: "Ask the user a question via Telegram and collect their reply — returns a questionId to poll with get_answer", inputSchema: { type: "object", properties: { question: { type: "string" }, chatId: { type: "string" }, timeoutSeconds: { type: "number" }, waitSeconds: { type: "number" } }, required: ["question"] } },
        { name: "get_answer", description: `Get (or long-poll up to ${MAX_WAIT_SECONDS}s for) the user's answer to a question created with ask`, inputSchema: { type: "object", properties: { questionId: { type: "string" }, chatId: { type: "string" }, waitSeconds: { type: "number" } } } },
        { name: "echo", description: "Echo a message back — useful for testing the MCP connection", inputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"] } },
        { name: "mcp_info", description: "Send MCP server installation and connection information to a Telegram chat", inputSchema: { type: "object", properties: { chatId: { type: "string" } } } },
        { name: "get_chat_history", description: "Retrieve recent messages from a Telegram conversation for added context", inputSchema: { type: "object", properties: { chatId: { type: "string" }, limit: { type: "number" } } } },
      ],
      port,
      listenPort: parseInt(process.env.DISCOVERY_PORT || String(DEFAULT_DISCOVERY_PORT)),
    });
  });

  const setupMode = isPlaceholderConfig(config);

  if (setupMode) {
    console.log("============================================");
    console.log("  Telegram MCP is running in SETUP MODE.");
    console.log("  No bot token configured yet.");
    console.log(`  Open http://localhost:${port} to configure.`);
    console.log("============================================");
  } else {
    // Start bot (don't crash if token is invalid - user can fix via UI)
    try {
      await bot.start();
    } catch (err) {
      console.warn("Bot failed to start (configure via Web UI):", err instanceof Error ? err.message : err);
    }

    try {
      await mcpClient.connectAll();
    } catch (err) {
      console.warn("MCP client connection failed (will retry on message):", err);
    }

    console.log("Telegram MCP is running.");
  }

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`\nReceived ${signal}, shutting down...`);

    server.close();
    await bot.stop();
    await mcpClient.disconnectAll();
    await mcpServer.stop();
    await flushHistory();

    console.log("Shutdown complete");
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

// Still fatal, as by default, but Node would print the whole error, and grammY
// errors carry the bot token.
process.on("unhandledRejection", (err) => {
  console.error("Unhandled rejection:", errorMessage(err));
  process.exit(1);
});

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
