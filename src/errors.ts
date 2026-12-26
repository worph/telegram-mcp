/**
 * Loggable text of an error. grammY errors must never be logged whole: their
 * nested `ctx` / `error` objects carry the bot token, the outer message does not.
 */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
