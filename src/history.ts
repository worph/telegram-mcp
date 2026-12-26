import * as fs from "fs";
import * as path from "path";

/**
 * Per-chat message history store. Telegram's Bot API cannot fetch chat history,
 * so we keep our own rolling transcript of messages the bot has seen (both
 * incoming user messages and outgoing bot replies) and expose it via the
 * `get_chat_history` MCP tool so an LLM can pull conversation context on demand.
 *
 * Persisted to disk (JSON) so it survives container restarts. Writes are
 * debounced to avoid hammering the disk on busy chats.
 */

export interface StoredMessage {
  role: "user" | "assistant";
  name?: string; // username / first name for users; omitted for the bot
  text: string;
  date: number; // unix seconds
}

const HISTORY_PATH =
  process.env.HISTORY_PATH || path.join(process.cwd(), "data", "history.json");
const DEFAULT_MAX_PER_CHAT = 50;
const parsedMaxPerChat = parseInt(process.env.HISTORY_MAX || String(DEFAULT_MAX_PER_CHAT), 10);
// An unparsable HISTORY_MAX would be NaN and silently disable the per-chat cap;
// fall back to the default instead. 0 or negative values keep their meaning.
const MAX_PER_CHAT = Number.isNaN(parsedMaxPerChat) ? DEFAULT_MAX_PER_CHAT : parsedMaxPerChat;
// Cap on the number of chats kept; the least recently written chat is evicted.
const MAX_CHATS = 1000;
const SAVE_DEBOUNCE_MS = 2000;

// Map insertion order doubles as LRU order: recordMessage re-inserts the chat
// it writes to, so the first key is always the least recently written chat.
// The store is persisted as an array of [chatId, messages] pairs so this order
// survives a restart (a plain object would list integer-like keys first).
const store = new Map<string, StoredMessage[]>();
let saveTimer: NodeJS.Timeout | null = null;
let saving: Promise<void> | null = null; // the write in flight, if any
let saveAgain = false;

function evictExcessChats(): void {
  while (store.size > MAX_CHATS) {
    const oldest = store.keys().next().value;
    if (oldest === undefined) break;
    store.delete(oldest);
  }
}

function lastDate(msgs: StoredMessage[]): number {
  const last = msgs[msgs.length - 1];
  return last && typeof last.date === "number" ? last.date : 0;
}

export function loadHistory(): void {
  try {
    if (!fs.existsSync(HISTORY_PATH)) return;
    const raw = fs.readFileSync(HISTORY_PATH, "utf-8");
    const data = JSON.parse(raw) as unknown;
    let entries: [string, unknown][];
    if (Array.isArray(data)) {
      // Current format: [chatId, messages] pairs, least recently written first.
      entries = data.filter(
        (e): e is [string, unknown] => Array.isArray(e) && typeof e[0] === "string"
      );
    } else if (data && typeof data === "object") {
      // Legacy object format: key order is not activity order, so order chats
      // by their last message date (oldest first).
      entries = Object.entries(data as Record<string, unknown>).sort(
        ([, a], [, b]) =>
          (Array.isArray(a) ? lastDate(a) : 0) - (Array.isArray(b) ? lastDate(b) : 0)
      );
    } else {
      entries = [];
    }
    store.clear();
    for (const [chatId, msgs] of entries) {
      if (Array.isArray(msgs)) store.set(chatId, (msgs as StoredMessage[]).slice(-MAX_PER_CHAT));
    }
    evictExcessChats();
    console.log(`Loaded chat history for ${store.size} chat(s) from ${HISTORY_PATH}`);
  } catch (err) {
    console.warn("Failed to load chat history:", err instanceof Error ? err.message : err);
  }
}

async function writeStore(): Promise<void> {
  try {
    const dir = path.dirname(HISTORY_PATH);
    await fs.promises.mkdir(dir, { recursive: true });
    // Array of pairs keeps Map (LRU) order across restarts.
    const payload = JSON.stringify([...store.entries()]);
    // Write to a temp file and rename so a crash mid-write cannot truncate history.json.
    const tmpPath = `${HISTORY_PATH}.tmp`;
    await fs.promises.writeFile(tmpPath, payload, "utf-8");
    await fs.promises.rename(tmpPath, HISTORY_PATH);
  } catch (err) {
    console.warn("Failed to persist chat history:", err instanceof Error ? err.message : err);
  }
}

function persist(): Promise<void> {
  if (saving) {
    // A write is in flight; write again once it finishes so the latest state lands.
    saveAgain = true;
    return saving;
  }
  saving = writeStore().finally(() => {
    saving = null;
    if (saveAgain) {
      saveAgain = false;
      scheduleSave();
    }
  });
  return saving;
}

function scheduleSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void persist();
  }, SAVE_DEBOUNCE_MS);
  saveTimer.unref?.();
}

/** Write any debounced changes now. Call before exiting the process. */
export async function flushHistory(): Promise<void> {
  while (saving) await saving;
  // An armed timer is what marks unsaved changes; without one, disk is current.
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  await persist();
}

export function recordMessage(chatId: string, msg: StoredMessage): void {
  if (!chatId || !msg.text) return;
  const list = store.get(chatId) ?? [];
  list.push(msg);
  if (list.length > MAX_PER_CHAT) list.splice(0, list.length - MAX_PER_CHAT);
  // Re-insert so this chat becomes the most recently written one.
  store.delete(chatId);
  store.set(chatId, list);
  evictExcessChats();
  scheduleSave();
}

export function getHistory(chatId: string, limit?: number): StoredMessage[] {
  const list = store.get(chatId) ?? [];
  if (limit && limit > 0 && limit < list.length) return list.slice(-limit);
  return [...list];
}
