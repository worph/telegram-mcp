import * as os from "os";
import { MAX_WAIT_SECONDS } from "./ask-service.js";

export function getMcpInfo(): string {
  const publicUrl = process.env.PUBLIC_URL;
  const hostname = os.hostname();
  const port = process.env.PORT || "9634";
  const localUrl = `http://${hostname}:${port}`;

  const endpointLines = [];
  if (publicUrl) {
    endpointLines.push(`• Public: \`${publicUrl}/mcp\``);
  }
  endpointLines.push(`• Docker (local network): \`${localUrl}/mcp\``);

  const configUrl = publicUrl ? `${publicUrl}/mcp` : `${localUrl}/mcp`;

  return `
🔌 *Telegram MCP Server — Connection Info*

*Status:* Connected and ready to use
*Server:* telegram-mcp v1.0.0

━━━━━━━━━━━━━━━━━━━━━━

🛠️ *Your Available Tools*

These tools are already connected to your MCP client. Just call them directly — no additional setup needed.

1. \`send_message\` — Send a text message to Telegram
   • \`text\` (required): Message content
   • \`parseMode\`: "Markdown" or "HTML"
   • \`buttons\`: Optional inline keyboard (rows of \`{text, callbackData}\` or \`{text, url}\`); a tap is forwarded to the target MCP as \`{{callbackData}}\`
   • \`chatId\` (optional): Defaults to the last active chat
   • Returns the \`messageId\` (use it with \`edit_message\`)

2. \`edit_message\` — Edit a message's text and/or buttons
   • \`messageId\` (required): From the original \`send_message\`
   • \`text\`: New text (omit to only change buttons)
   • \`buttons\`: New inline keyboard (omit to remove the buttons — e.g. to "lock" an approval)

3. \`send_photo\` — Send a photo to Telegram
   • \`url\` (required): Photo URL
   • \`caption\`: Optional caption
   • \`chatId\` (optional): Defaults to the last active chat

4. \`ask\` — Ask the user a question and collect their reply
   • \`question\` (required): The question text
   • \`waitSeconds\`: Wait up to ${MAX_WAIT_SECONDS}s for a quick answer in the same call
   • Returns a \`questionId\` — poll \`get_answer\` until answered (questions stay open up to 24h)

5. \`get_answer\` — Fetch / long-poll the answer to a question
   • \`questionId\`: From \`ask\` (defaults to the most recent question)
   • \`waitSeconds\`: Long-poll up to ${MAX_WAIT_SECONDS}s per call

6. \`get_chat_history\` — Retrieve recent messages the bot has seen
   • \`limit\`: Max messages to return (default 20)

7. \`mcp_info\` — Show this info again

_You do not need to specify chatId — the bot automatically routes messages to the correct chat._

━━━━━━━━━━━━━━━━━━━━━━

📋 *Setup Reference (for adding to new MCP clients)*

*Endpoints:*
${endpointLines.join("\n")}

_Use the Docker URL if your MCP client runs on the same Docker network. Use the Public URL for external access._

*Client config example:*
\`\`\`json
{
  "mcpServers": {
    "telegram": {
      "type": "http",
      "url": "${configUrl}"
    }
  }
}
\`\`\`
`.trim();
}
