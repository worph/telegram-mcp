# Telegram MCP

A bidirectional Telegram bot that integrates with the Model Context Protocol (MCP). Allows LLMs to send Telegram messages and receive user messages via MCP tool calls.

## Overview

```
┌────────────┐      ┌─────────────────────────────────────────┐
│  Telegram  │◄────►│            telegram-mcp container       │
│    User    │      │  ┌───────────┐  ┌───────────────────┐  │
└────────────┘      │  │  grammY   │  │    MCP Server     │  │
                    │  │   Bot     │──│  • send_message   │  │
                    │  └─────┬─────┘  │  • send_photo     │  │
                    │        │        └───────────────────┘  │
                    │        │ on message                    │
                    │        ▼                               │
                    │  ┌───────────┐      ┌──────────────┐  │
                    │  │MCP Client │─────►│  Target LLM  │  │
                    │  │(configured)│◄─────│     MCP      │  │
                    │  └───────────┘      └──────────────┘  │
                    │        ▲                               │
                    │        │ config                        │
                    │  ┌─────┴─────┐                         │
                    │  │  Web UI   │ :9634                   │
                    │  └───────────┘                         │
                    └─────────────────────────────────────────┘
```

## Features

- **Bidirectional communication**: Receive Telegram messages and send responses via MCP
- **Configurable MCP target**: Route messages to any MCP-compatible LLM server
- **Web UI**: Simple configuration interface for Telegram and MCP settings
- **Docker-ready**: Containerized deployment
- **Single-user focused**: Lightweight, no complex auth or multi-tenancy

## How It Works

1. User sends a message on Telegram
2. The bot receives the message via grammY (polling or webhook)
3. The message is forwarded to a configured MCP target (e.g., an LLM MCP server)
4. The LLM processes the message and calls `send_message` tool to respond
5. The response is sent back to the user on Telegram

## Quick Start

### Prerequisites

- Docker
- A Telegram bot token (from [@BotFather](https://t.me/BotFather))
- An MCP-compatible LLM server

### Running with Docker (Recommended)

```bash
# Create the shared external networks used by docker-compose.yml (once per host)
docker network create mcp-network && docker network create mcp-net

# Copy and edit config (the container reads data/config.json)
mkdir -p data
cp config.example.json data/config.json

# The container runs as UID/GID 1000 and must be able to write to data/
sudo chown -R 1000:1000 data

# Start with Docker Compose
docker compose up -d

# View logs
docker logs -f telegram-mcp
```

The Web UI will be available at `http://localhost:9634`. If `data/config.json` is missing, the container creates a placeholder config there that you can fill in through the Web UI.

#### Upgrading from an image that ran as root

The container now runs as the unprivileged `node` user (UID/GID 1000) instead of root. Files in an existing `./data` bind mount may still belong to root, so change their owner once when upgrading:

```bash
docker compose down
sudo chown -R 1000:1000 ./data
docker compose up --build -d
```

Without this, saving the config in the Web UI and persisting the chat history can fail with `EACCES`, and the container cannot start if `data/config.json` is missing or unreadable to that user.

### Running without Docker

```bash
# Install dependencies
pnpm install

# Build
pnpm run build

# Copy and edit config
cp config.example.json config.json

# Start the server
pnpm start
```

## Configuration

Access the Web UI at `http://localhost:9634` to configure:

### Telegram Settings

| Field | Description |
|-------|-------------|
| Bot Token | Token from BotFather |
| Mode | `polling` (simple) or `webhook` (production); defaults to `webhook` when `PUBLIC_URL` is set |
| Webhook URL | Public URL for webhook mode (defaults to `<PUBLIC_URL>/webhook`) |
| Default Chat ID (`chatId`) | Optional chat the tools send to when no `chatId` is given (otherwise the last active chat) |

### Access Control

The bot is **private by default**: only users in the allowed list can interact
with it (messages, commands, permission buttons), in direct or group chats.
Configure it at the top of the MCP Target card in the Web UI, or in `config.json`:

```json
{
  "telegram": {
    "accessMode": "private",
    "allowedUsers": ["123456789", "@somename"]
  }
}
```

| Field | Description |
|-------|-------------|
| `accessMode` | `private` (default) or `public` (anyone can use the bot) |
| `allowedUsers` | Numeric user IDs or usernames (with or without `@`, case-insensitive) |

Unauthorized users messaging the bot directly get a reply containing their
user ID, so you can onboard yourself easily: message the bot, then paste the
ID into the allowed list. User IDs are more secure than usernames, since
usernames can be changed or reassigned.

### MCP Target Settings

| Field | Description |
|-------|-------------|
| Transport | `http` (Streamable HTTP) |
| URL | The MCP server endpoint |
| Tool Name | The tool to call on incoming messages (e.g., `query_claude`) |
| Auth Token | Optional bearer token for authentication |
| Prompt Template (`promptTemplate`) | Optional text whose `{{variables}}` are resolved and exposed to params as `{{template}}` |

### Parameter Mapping

Configure how Telegram message data maps to MCP tool parameters:

| Template Variable | Value |
|-------------------|-------|
| `{{text}}` | Message text content (the `callbackData` of the tapped button on a button tap) |
| `{{chatId}}` | Telegram chat ID |
| `{{userId}}` | Telegram user ID |
| `{{username}}` | Sender's username |
| `{{firstName}}` | Sender's first name |
| `{{lastName}}` | Sender's last name |
| `{{messageId}}` | Telegram message ID |
| `{{date}}` | Unix timestamp |
| `{{isBot}}` | Whether sender is a bot |
| `{{languageCode}}` | Sender's language code |
| `{{permissionCallbackUrl}}` | URL for permission callbacks |
| `{{template}}` | Resolved `promptTemplate` (the message text if none is set) |
| `{{callbackData}}` | The `callbackData` of the tapped button (button taps only) |
| `{{callbackQueryId}}` | Telegram callback query ID (button taps only) |
| `{{callbackMessageId}}` | ID of the message the button was attached to — pass it to `edit_message` (button taps only) |
| `{{callbackMessageText}}` | Text of that message — carry larger context here, since `callbackData` is capped at 64 bytes (button taps only) |

Taps on inline buttons sent with `send_message` are forwarded to the target the same way as text messages; the `callback*` variables are not set for normal messages (an unresolved `{{variable}}` is left as-is in the params).

Example mapping:
```json
{
  "message": "{{text}}",
  "context": {
    "chatId": "{{chatId}}",
    "user": "{{firstName}}"
  }
}
```

### Per-Chat Targets

`chatTargets` is an optional array of per-chat overrides in `config.json`. Each entry is a full MCP target (`transport`, `url`, `tool`, `params`, optional `authToken`/`promptTemplate`) plus a `chatIds` list, and may set its own `accessMode`/`allowedUsers` for those chats (the global `telegram` access applies when omitted). An incoming message uses the first entry whose `chatIds` contains its chat, otherwise the top-level `target`. See `config.example.json` for an example.

## MCP Tools Exposed

This server exposes the following MCP tools for LLMs to use:

### `send_message`

Send a text message to a Telegram chat. Returns the `messageId` of the sent message.

```typescript
{
  chatId?: string;     // Target chat ID (optional — defaults to the configured or last active chat)
  text: string;        // Message content (supports Markdown)
  parseMode?: string;  // "Markdown" or "HTML"
  buttons?: {          // Optional inline keyboard: an array of button rows
    text: string;          // Button label
    callbackData?: string; // Payload forwarded to the target on tap as {{callbackData}} (<=64 bytes)
    url?: string;          // Open this URL instead of sending a callback
    lockOnTap?: boolean;   // One-shot button (callbackData only): the first tap locks the message before forwarding
  }[][];
  disablePreview?: boolean; // Suppress the Telegram link-preview card
}
```

### `edit_message`

Edit a message previously sent by the bot — change its text and/or its inline buttons (e.g. to lock an approval message after a decision).

```typescript
{
  chatId?: string;     // Chat containing the message (optional — defaults to the configured or last active chat)
  messageId: number;   // messageId returned by send_message (or {{callbackMessageId}})
  text?: string;       // New text (omit to only update the buttons)
  parseMode?: string;  // "Markdown" or "HTML"
  buttons?: ...;       // New inline keyboard, same shape as send_message.buttons (omit to remove all buttons)
  disablePreview?: boolean; // Suppress the Telegram link-preview card
}
```

### `send_photo`

Send a photo to a Telegram chat.

```typescript
{
  chatId?: string;   // Target chat ID (optional — defaults to the configured or last active chat)
  url: string;       // Image URL
  caption?: string;  // Optional caption
}
```

### `ask`

Ask the user a question via Telegram and collect their reply (human-in-the-loop). The question is sent with ForceReply and the call returns immediately with a `questionId`; the user's reply is captured as the answer instead of being forwarded to the target MCP.

```typescript
{
  question: string;        // The question to ask
  chatId?: string;         // Target chat ID (optional — defaults to the configured or last active chat)
  timeoutSeconds?: number; // How long the question stays open (default and max 86400 = 24h)
  waitSeconds?: number;    // Wait up to 240s for a quick answer within this same call (default 0)
}
```

### `get_answer`

Fetch (or long-poll for) the answer to a question created with `ask`.

```typescript
{
  questionId?: string;  // From ask (optional — defaults to the most recent question)
  chatId?: string;      // Scope "most recent question" to a chat when questionId is omitted
  waitSeconds?: number; // Long-poll up to 240s per call (default 0 = return current status)
}
```

Both tools return JSON: `{ questionId, status: "pending" | "answered" | "expired", question, answer?, answeredBy?, expiresInSeconds? }`.

#### How the answer is matched

The user's reply is matched to a pending question by the Telegram reply (ForceReply makes clients target the question message automatically). A plain message (not a reply) answers the **oldest** pending question in the chat. A reply to an unrelated message is forwarded to the target MCP as usual. Captured answers are acknowledged with a 👍 reaction.

#### Waiting patterns (e.g. Claude Code)

No long-open connection is needed — each call stays under typical MCP client and reverse-proxy timeouts, so no `MCP_TOOL_TIMEOUT` tuning is required:

- **Answer expected within minutes**: call `ask`, then loop on `get_answer(questionId, waitSeconds: 240)` until `status` is `"answered"`.
- **Answer may take hours**: poll `get_answer` periodically (e.g. from a `/loop` or scheduled check) — answers are retained until the question's expiry (plus ~1h grace), so a client that lost its connection or session can recover the answer later.
- Questions expire after `timeoutSeconds` (default 24h); pending questions do not survive a server restart.

### `echo`

Echo a message back (useful for testing).

```typescript
{
  message: string;   // Message to echo
}
```

### `mcp_info`

Send MCP server connection info to a Telegram chat.

```typescript
{
  chatId?: string;   // Target chat ID (optional)
}
```

### `get_chat_history`

Retrieve recent messages (user messages and bot replies) from a Telegram chat, most recent last. Only messages seen since the bot started storing history are available.

```typescript
{
  chatId?: string;   // Target chat ID (optional — defaults to the configured or last active chat)
  limit?: number;    // Maximum number of recent messages to return (default 20)
}
```

## Project Structure

```
telegram-mcp/
├── src/
│   ├── index.ts               # Entry point, wires everything together
│   ├── bot.ts                 # grammY Telegram bot
│   ├── mcp-server.ts          # MCP server exposing Telegram tools (Streamable HTTP)
│   ├── mcp-client.ts          # MCP client for calling target LLM
│   ├── mcp-info.ts            # MCP connection info generator
│   ├── ask-service.ts         # Pending-question registry for ask/get_answer
│   ├── history.ts             # Rolling per-chat message history store
│   ├── api.ts                 # Express app with REST API for Web UI
│   ├── auth.ts                # Bearer-token helpers for AUTH_PASSWORD / MCP_AUTH_TOKEN
│   ├── config.ts              # Configuration management
│   ├── permission-service.ts  # Telegram & Web permission flows
│   ├── template.ts            # {{variable}} template resolution
│   └── types.ts               # Zod schemas and TypeScript interfaces
├── web/
│   ├── index.html             # Configuration UI
│   └── app.js                 # UI logic
├── test/                      # node --test suites run by pnpm test
├── mcp-announce.cjs           # UDP discovery responder (DISCOVERY_PORT)
├── config.json                # Runtime configuration (gitignored)
├── config.example.json        # Example configuration
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## Adding to Claude Code as an MCP Server

Once the Telegram MCP server is running, you can connect it to Claude Code so the LLM can use the Telegram tools directly.

### Via CLI

```bash
claude mcp add-json telegram-mcp '{"type":"url","url":"http://localhost:9634/mcp"}'
```

### Via `.mcp.json`

Create or edit `.mcp.json` in your project root:

```json
{
  "mcpServers": {
    "telegram-mcp": {
      "type": "url",
      "url": "http://localhost:9634/mcp"
    }
  }
}
```

Then restart Claude Code and approve the server when prompted (or manage it via `/mcp`).

## Development

```bash
# Rebuild and restart after code changes
docker compose up --build -d

# View logs
docker logs -f telegram-mcp

# Stop
docker compose down
```

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | Web UI / API port | `9634` |
| `CONFIG_PATH` | Path to config file | `./config.json` (`/app/data/config.json` in the Docker image) |
| `PUBLIC_URL` | Public URL for external access; when set, `mode` defaults to `webhook` and Telegram posts to `<PUBLIC_URL>/webhook` unless `webhookUrl` is set | (none) |
| `HISTORY_PATH` | Chat history file behind `get_chat_history` | `./data/history.json` |
| `HISTORY_MAX` | Messages kept per chat in the history | `50` |
| `DISCOVERY_PORT` | UDP port for the MCP discovery beacon | `9099` |
| `AUTH_PASSWORD` | When set, the Web UI and `/api/*` require it (`Authorization: Bearer <AUTH_PASSWORD>`; the UI prompts for it). `POST /api/permission` stays open for agents | (none — unauthenticated) |
| `MCP_AUTH_TOKEN` | When set, `/mcp` requires `Authorization: Bearer <MCP_AUTH_TOKEN>` (add it as a header in MCP client configs, and as `authToken` for a target pointing at this server) | (none — unauthenticated) |

## License

MIT
