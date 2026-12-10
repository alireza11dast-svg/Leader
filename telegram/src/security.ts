/**
 * Telegram Bot API accepts webhook secret_token only in [A-Za-z0-9_-],
 * with a length between 1 and 256. HORUS requires at least 16 characters.
 */
export function isValidTelegramWebhookSecret(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{16,256}$/.test(value);
}
